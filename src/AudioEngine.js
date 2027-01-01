// ─── Audio Engine ───────────────────────────────────────────────────────────
// Web Audio API based modular synthesis engine

import { applyAttenuatorCurve, PORT_ATTENUATOR_TYPES, unipolarValue } from "./moduleDefs";
import { BANK_FREQS, BANK_Q, VOWELS, bandwidthToQ, ladderFeedback, vowelValue, gcGain, resonanceDb } from "./filterCurves";
import { SIGNAL_TOP, masterRate, pulseRate, slaveRatio } from "./lfoRates";
import { E4_FREQ, noteSignal } from "./units";
import { createKeyTracker } from "./keyTracker";
import { createMidiClock } from "./midiClock";
import { createAudioInput } from "./audioInput";
import { ENVELOPE_TIMES } from "./envelopeTimes";
import { EXPANDER_OFF, THRESHOLD_OFF } from "./dynamics";
import { QUANTIZER_OFF, driveBend, driveBlend, driveGain, fold, quantize, wrapGain, PARTIALS, rolloff, spectralPeak } from "./shaping";

const PITCH_LIMIT = 1; // 64 semitones, all pitch inputs together (manual, page 36)
const SLAVE_LIMIT = 16; // a slave goes wherever its master does
const FILTER_LIMIT = 2; // and 128 for a filter's frequency
const LOOP_DELAY = 128; // samples, the shortest that lets a loop of cables sound
const RESONANCE = 42; // where FilterC and FilterE start: a peak of 4 dB
const HEADROOM = 4; // 0 dB on a meter: 256 units, where the system clips
const CVA = Symbol("CVA"); // the bus from the output modules to PolyAreaIn
const BEND_SEMITONES = 2; // how far the pitch wheel reaches on a new Keyboard
const GATE_DROP = 0.005; // seconds a gate goes low between two keys
const CLOCK_START = 0.05; // seconds until a loaded patch starts, so its clocks do so together
// How long a sequencer's gate stays up, in seconds.
const EVENT_LENGTH = 0.02;
const NOTE_LENGTH = 0.06;
const SILENCE = 0.0001; // where a drum's decay ends
const LOGIC_MODES = ["and", "or", "xor"]; // in logic-processor's order
const KEY_PARAMS = ["C", "Cs", "D", "Ds", "E", "F", "Fs", "G", "Gs", "A", "Bb", "B"].map((note) => `key${note}`);
// The Envelope group. A time knob has the original's 128 positions (envelopeTimes.js).
const CURVE_INT = { lin: 0, log: 1, exp: 2 }; // envelope-processor
const curveNumber = (v) => CURVE_INT[v] ?? CURVE_INT.lin;
const isOn = (v) => (v === "on" ? 1 : 0);
const SEGMENTS = ["bipolar", "uniexp", "unilin"]; // in envelope-processor's order
const MULTI_TIME = ENVELOPE_TIMES[29];
const envelopeTime = (value, label) => ({ value, min: ENVELOPE_TIMES[0], max: ENVELOPE_TIMES[127], taper: "envelope", label });
const ADSR_PARAMS = () => ({
  attack: envelopeTime(0.0005, "Atk"),
  decay: envelopeTime(0.52, "Dec"),
  sustain: { value: 1, min: 0, max: 1, label: "Sus" },
  release: envelopeTime(0.0005, "Rel"),
});
const LFO_WAVES = ["sine", "triangle", "sawtooth", "sawDown", "square"]; // in lfo-processor's order
const SLAVE_WAVES = { LFOSlvB: "sawtooth", LFOSlvC: "sine", LFOSlvD: "square", LFOSlvE: "triangle" };
const PULSE_TRAVEL = 0.98; // of a pulse width knob, 1% to 99%
const monoParam = () => ({ value: "off", options: ["off", "on"], label: "Mono" });
const LFO_SETTINGS = ({ waveform, phase, pulseWidth }) => ({
  ...(waveform ? { waveform: ["wave", (v) => Math.max(0, LFO_WAVES.indexOf(v))] } : {}),
  ...(phase ? { phase: ["phase", (v) => v] } : {}),
  ...(pulseWidth ? { pulseWidth: ["width", (v) => v] } : {}),
});

// sync-osc-processor waveform encoding
const WAVE_INT = { sine: 0, sawtooth: 1, square: 2, triangle: 3 };

const BEND_RANGE = 8; // times full level (see _bend)
const DIODE_MIX = { bypass: [1, 0], half: [0.5, 0.5], full: [0, 1] }; // [signal, absolute value]
const LADDER_POLES = { "12dB": 2, "18dB": 3, "24dB": 4 };
const LEVEL_SHIFT = { bipolar: 0, negative: -0.5, positive: 0.5 }; // 32 units either way

// The lowpass and highpass take their Q in dB, the bandpass and notch as a ratio.
const isPass = (filter) => filter.type === "lowpass" || filter.type === "highpass";
const biquadQ = (filter, dB) => (isPass(filter) ? dB : Math.pow(10, dB / 20));

// What a ClkGen sends its slaves: 1 BPM is 1 Hz on a slave LFO at 1:1 (manual,
// page 125), and those run five octaves below the signal.
const clockPitch = (bpm) => (Math.log2((bpm * 32) / E4_FREQ) * 12) / 64;

// A slave's own tuning, which counts from the master at its Mst input. Without
// one that signal is 0, so it counts from E4.
const slaveFreq = ({ partials, detune, fine, octShift }) =>
  E4_FREQ * partials.value * Math.pow(2, detune.value / 12 + fine.value / 1200 + (octShift ? octShift.value : 0));

// One voice of a patch. On its own it is all there is. With several, PolyEngine
// makes the others with a `lead`, whose audio context, volume and inputs they
// share, and passes the keys on itself.
class AudioEngine {
  constructor({ lead = null, hearsKeys = !lead } = {}) {
    this._lead = lead;
    this.ctx = null;
    this.modules = new Map();
    this.connections = [];
    this.masterGain = null;
    this.analyser = null;
    this.scopeData = new Float32Array(256);
    this._keyboard = null; // a ConstantSource: the last note played, for KBT
    this._keyboardBend = null; // a ConstantSource: the pitch wheel, for KBT
    this._keyboardId = null; // the Keyboard it came from
    this._gates = new WeakMap(); // gate source -> { level, at }, its last change
    this.keys = lead ? lead.keys : createKeyTracker();
    if (hearsKeys) this.keys.listen((event) => this.onKey(event));
    this.midiClock = lead ? lead.midiClock : createMidiClock();
    this._leaveClock = this.midiClock.listen((event) => this.modules.forEach((mod) => mod.hearClock?.(event)));
    this._buses = lead ? lead._buses : {};
    this.mic = lead ? lead.mic : createAudioInput((stream) => {
      const source = this.ctx.createMediaStreamSource(stream);
      source.connect(this._bus("mic"));
      return source;
    });
    this.isRunning = false;
    if (lead) {
      const { ctx, masterGain, _workletReady } = lead;
      Object.assign(this, { ctx, masterGain, _workletReady });
    }
  }

  // Makes this voice what the lead is now.
  async copyLead() {
    const { modules, connections } = this._lead;
    for (const { id, type, params, _muted } of [...modules.values()]) {
      const mod = await this.createModule(id, type);
      Object.entries(params).forEach(([key, p]) => this.setParam(id, key, p.value));
      if (_muted) this.setMute(id, true);
      this.restoreInternalState(mod, this.extractInternalState(modules.get(id)));
    }
    connections.forEach((c) => this.connect(c.fromId, c.fromPort, c.toId, c.toPort));
  }

  dispose() {
    this.clear();
    this._leaveClock();
    [this._keyboard, this._keyboardBend].forEach((source) => {
      source?.stop();
      source?.disconnect();
    });
  }

  init() {
    if (this.ctx) return;
    const Ctor = window.AudioContext || window.webkitAudioContext;
    this.ctx = new Ctor({ latencyHint: "interactive" });
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    // Surface lifecycle transitions (suspended/running) so backgrounding,
    // screen lock, and recovery are visible in the console.
    this.ctx.onstatechange = () => {
      if (typeof console !== "undefined" && console.info) {
        console.info("[AudioEngine] state=%s", this.ctx.state);
      }
    };
    if (typeof console !== "undefined" && console.info) {
      console.info(
        "[AudioEngine] state=%s sampleRate=%d baseLatency=%s outputLatency=%s",
        this.ctx.state,
        this.ctx.sampleRate,
        this.ctx.baseLatency,
        this.ctx.outputLatency,
      );
    }
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 0.3;
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.masterGain.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);
    const base = process.env.PUBLIC_URL || '';
    this._workletReady = Promise.all([
      this.ctx.audioWorklet.addModule(`${base}/pulse-processor.js`),
      this.ctx.audioWorklet.addModule(`${base}/sync-osc-processor.js`),
      this.ctx.audioWorklet.addModule(`${base}/one-pole-processor.js`),
      this.ctx.audioWorklet.addModule(`${base}/ladder-processor.js`),
      this.ctx.audioWorklet.addModule(`${base}/pitch-processor.js`),
      this.ctx.audioWorklet.addModule(`${base}/envelope-processor.js`),
      this.ctx.audioWorklet.addModule(`${base}/follower-processor.js`),
      this.ctx.audioWorklet.addModule(`${base}/hit-processor.js`),
      this.ctx.audioWorklet.addModule(`${base}/clock-processor.js`),
      this.ctx.audioWorklet.addModule(`${base}/midi-clock-processor.js`),
      this.ctx.audioWorklet.addModule(`${base}/sequencer-processor.js`),
      this.ctx.audioWorklet.addModule(`${base}/logic-processor.js`),
      this.ctx.audioWorklet.addModule(`${base}/control-processor.js`),
      this.ctx.audioWorklet.addModule(`${base}/lfo-processor.js`),
      this.ctx.audioWorklet.addModule(`${base}/noise-processor.js`),
      this.ctx.audioWorklet.addModule(`${base}/digitizer-processor.js`),
      this.ctx.audioWorklet.addModule(`${base}/phaser-processor.js`),
      this.ctx.audioWorklet.addModule(`${base}/dynamics-processor.js`),
      this.ctx.audioWorklet.addModule(`${base}/split-processor.js`),
    ]).catch((err) => { console.error('worklet load failed', err); });
    this.isRunning = true;
  }

  // Recover audio after the context suspends (mobile/Safari backgrounding,
  // screen lock). Safe to call on every gesture/focus — no-op when running.
  resumeIfNeeded() {
    if (this.ctx && this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
  }

  async createModule(id, type) {
    if (!this.ctx) this.init();
    await this._workletReady;
    let mod;
    switch (type) {
      case "OscA": mod = this._createOscA(id); break;
      case "OscB": mod = this._createOscB(id); break;
      case "OscC": mod = this._createOscC(id); break;
      case "FilterA": mod = this._createOnePole(id, type, "lowpass"); break;
      case "FilterB": mod = this._createOnePole(id, type, "highpass"); break;
      case "FilterC": mod = this._createFilterC(id); break;
      case "FilterD": mod = this._createFilterD(id); break;
      case "FilterE": mod = this._createFilterE(id); break;
      case "FilterF": mod = this._createFilterF(id); break;
      case "VocalFilter": mod = this._createVocalFilter(id); break;
      case "FilterBank": mod = this._createFilterBank(id); break;
      case "EqMid": mod = this._createEqMid(id); break;
      case "EqShelving": mod = this._createEqShelving(id); break;
      case "ADSREnv": mod = this._createADSREnv(id); break;
      case "ADEnv": mod = this._createADEnv(id); break;
      case "ModEnv": mod = this._createModEnv(id); break;
      case "AHDEnv": mod = this._createAHDEnv(id); break;
      case "MultiEnv": mod = this._createMultiEnv(id); break;
      case "EnvFollower": mod = this._createEnvFollower(id); break;
      case "LFO":
      case "LFOA":
      case "LFOB": mod = this._createMasterLfo(id, type); break;
      case "LFOSlvA":
      case "LFOSlvB":
      case "LFOSlvC":
      case "LFOSlvD":
      case "LFOSlvE":
      case "RndStepGen":
      case "RandomGen": mod = this._createSlaveLfo(id, type); break;
      case "ClkGen": mod = this._createClkGen(id); break;
      case "ClkRndGen": mod = this._createClkRndGen(id); break;
      case "RndPulsGen": mod = this._createRndPulsGen(id); break;
      case "PatternGen": mod = this._createPatternGen(id); break;
      case "Constant": mod = this._createConstant(id); break;
      case "Smooth": mod = this._control(id, type, ["In"], { time: { value: 0.01, min: 0.00032, max: 0.318, taper: "log", label: "Time" } }); break;
      case "PortamentoA": mod = this._createPortamentoA(id); break;
      case "PortamentoB": mod = this._control(id, type, ["In", "Jmp"], { time: { value: 0.1, min: 0.0053, max: 1.355, taper: "log", label: "Time" } }); break;
      case "NoteScaler": mod = this._createNoteScaler(id); break;
      case "NoteQuant": mod = this._control(id, type, ["In"], { span: { value: 64, min: 0, max: 64, label: "Range" }, grid: { value: 0, min: 0, max: 127, label: "Notes" } }); break;
      case "KeyQuant": mod = this._createKeyQuant(id); break;
      case "PartialGen": mod = this._control(id, type, ["In"], { partialRange: { value: 64, min: 0, max: 64, label: "Range" } }); break;
      case "ControlMixer": mod = this._createControlMixer(id); break;
      case "NoteVelScal": mod = this._createNoteVelScal(id); break;
      case "Amplifier": mod = this._createAmplifier(id); break;
      case "GainControl": mod = this._createGainControl(id); break;
      case "Mixer2": // legacy alias — load patches saved before Mixer3 rename
      case "Mixer3": mod = this._createMixer3(id); break;
      case "Mixer8": mod = this._createMixer8(id); break;
      case "XFade": mod = this._createXFade(id); break;
      case "Fade1to2": mod = this._createFade1to2(id); break;
      case "Fade2to1": mod = this._createFade2to1(id); break;
      case "LevMult": mod = this._createLevMult(id); break;
      case "LevAdd": mod = this._createLevAdd(id); break;
      case "OnOff": mod = this._createOnOff(id); break;
      case "Switch4to1": mod = this._createSwitch4to1(id); break;
      case "Switch1to4": mod = this._createSwitch1to4(id); break;
      case "Noise": mod = this._createNoise(id); break;
      case "Output": mod = this._createOutput(id); break;
      case "Output1": mod = this._createOutput1(id); break;
      case "Output4": mod = this._createOutput4(id); break;
      case "PolyAreaIn": mod = this._createPolyAreaIn(id); break;
      case "AudioIn": mod = this._createAudioIn(id); break;
      case "Delay": mod = this._createDelay(id); break;
      case "ShortDelay": mod = this._createShortDelay(id); break;
      case "Panner": mod = this._createPanner(id); break;
      case "Chorus": mod = this._createChorus(id); break;
      case "Shaper": mod = this._createShaper(id); break;
      case "Clip": mod = this._createClip(id); break;
      case "Overdrive": mod = this._createOverdrive(id); break;
      case "WaveWrapper": mod = this._createWaveWrapper(id); break;
      case "Quantizer": mod = this._createQuantizer(id); break;
      case "Diode": mod = this._createDiode(id); break;
      case "InvLevShift": mod = this._createInvLevShift(id); break;
      case "RingMod": mod = this._createRingMod(id); break;
      case "SampleHold": mod = this._control(id, type, ["In", "Trig"]); break;
      case "Phaser": mod = this._createPhaser(id); break;
      case "Compressor": mod = this._createCompressor(id); break;
      case "Expander": mod = this._createExpander(id); break;
      case "Digitizer": mod = this._createDigitizer(id); break;
      case "PosEdgeDelay":
      case "NegEdgeDelay":
      case "Pulse":
      case "LogicDelay": mod = this._createLogicTimer(id, type); break;
      case "LogicInv": mod = this._logic(id, type, ["In"]); break;
      case "LogicProc": mod = this._createLogicProc(id); break;
      case "CompareLev": mod = this._createCompareLev(id); break;
      case "CompareAB": mod = this._logic(id, type, ["A", "B"]); break;
      case "ClkDiv": mod = this._createClkDiv(id); break;
      case "ClkDivFix": mod = this._logic(id, type, ["Clk", "Rst"], ["Out8", "OutT8", "Out16"]); break;
      case "Keyboard": mod = this._createKeyboard(id); break;
      case "MIDIGlobal": mod = this._createMIDIGlobal(id); break;
      case "KeyboardPatch": mod = this._createKeyboardPatch(id); break;
      case "NoteDetect": mod = this._createNoteDetect(id); break;
      case "KeybSplit": mod = this._createKeybSplit(id); break;
      case "DrumSynth": mod = this._createDrumSynth(id); break;
      case "FormantOsc": mod = this._createFormantOsc(id); break;
      case "MasterOsc": mod = this._createMasterOsc(id); break;
      case "OscSlvA": mod = this._createOscSlvA(id); break;
      case "OscSlvB": mod = this._createOscSlvB(id); break;
      case "OscSlvC": mod = this._createOscSlvC(id); break;
      case "OscSlvD": mod = this._createOscSlvD(id); break;
      case "OscSlvE": mod = this._createOscSlvE(id); break;
      case "OscSlvFM": mod = this._createOscSlvFM(id); break;
      case "OscSineBank": mod = this._createOscSineBank(id); break;
      case "SpectralOsc": mod = this._createSpectralOsc(id); break;
      case "PercOsc": mod = this._createPercOsc(id); break;
      case "EventSeq": mod = this._createEventSeq(id); break;
      case "CtrlSeq": mod = this._createCtrlSeq(id); break;
      case "NoteSeqA": mod = this._createNoteSeq(id, type); break;
      case "NoteSeqB": mod = this._createNoteSeq(id, type, { baseOctave: { value: 3, min: 1, max: 6, label: "Oct" } }); break;
      default: return null;
    }
    this._autoAddAttenuators(mod);
    this.modules.set(id, mod);
    if (type === "Keyboard") this._updateBend(); // the wheel may be held
    if (this._lead && mod._restarts) mod.node.port.postMessage("scatter");
    return mod;
  }

  // Wraps each modulation input listed in PORT_ATTENUATOR_TYPES with a GainNode
  // attenuator + a "<port>Atten" param. Skips ports whose impl already routes
  // through a GainNode (existing fmDepth/pwModDepth knobs) or virtual ports
  // (null). Nodes in _modTargets are inputs without a knob of their own.
  _autoAddAttenuators(mod) {
    if (!mod) return;
    const spec = PORT_ATTENUATOR_TYPES[mod.type];
    if (!spec) return;
    for (const portName of Object.keys(spec)) {
      const target = mod.inputs[portName];
      // Skip if virtual (null) or already wrapped in a GainNode (typeof connect === "function")
      if (!target || (typeof target.connect === "function" && !mod._modTargets?.has(target))) continue;
      const curve = spec[portName];
      const attenGain = this.ctx.createGain();
      const start = mod._attenStart ?? 1;
      attenGain.gain.value = start;
      attenGain.connect(target);
      mod.inputs[portName] = attenGain;
      mod._nodes.push(attenGain);
      const paramName = portName + "Atten";
      mod.params[paramName] = {
        value: start,
        min: 0,
        max: curve === "III" ? 2 : 1, // up to twice the signal
        audioParam: attenGain.gain,
        label: portName + " Atn",
        curve,
      };
    }
  }

  // Lazy per-port mute interposer. The first connect() from a given port
  // creates a GainNode wired outputNode → muteGain → (downstream inputs);
  // subsequent connects from the same port reuse it. setMute() flips every
  // mute gain on the module. Pushed onto _nodes for removeModule cleanup.
  _getOrCreateMuteGain(mod, port, outputNode) {
    // Null prototype: port names originate in patch files, and a plain {}
    // would let "toString" and friends resolve to Object.prototype members.
    if (!mod._muteGains) mod._muteGains = Object.create(null);
    const existing = mod._muteGains[port];
    if (existing) return existing;
    const g = this.ctx.createGain();
    g.gain.value = mod._muted ? 0 : 1;
    outputNode.connect(g);
    mod._muteGains[port] = g;
    if (mod._nodes) mod._nodes.push(g);
    return g;
  }

  setMute(moduleId, muted) {
    const mod = this.modules.get(moduleId);
    if (!mod) return;
    mod._muted = !!muted;
    const gainValue = mod._muted ? 0 : 1;
    if (mod._muteGains) {
      for (const port in mod._muteGains) {
        mod._muteGains[port].gain.value = gainValue;
      }
    }
    if (mod._outputMuteGain) {
      mod._outputMuteGain.gain.value = gainValue;
    }
    if (mod.type === "Keyboard") this._updateBend();
  }

  // ── Oscillators ──────────────────────────────────────────────────────────

  _createOscA(id) {
    const osc = new AudioWorkletNode(this.ctx, 'sync-osc-processor', { numberOfInputs: 1 });
    const freqParam = osc.parameters.get('frequency');
    const pwParam = osc.parameters.get('pulseWidth');
    const waveParam = osc.parameters.get('waveform');
    const pitch = this._pitch(E4_FREQ);
    const kbt = this._trackingInput(pitch.node);
    freqParam.value = 0;
    pitch.hz.connect(freqParam);
    waveParam.value = WAVE_INT.sawtooth;

    const gain = this.ctx.createGain();
    const fmGain = this.ctx.createGain();
    const pwModGain = this.ctx.createGain();
    gain.gain.value = 0.8;
    fmGain.gain.value = 0;
    pwModGain.gain.value = 0;
    osc.connect(gain);
    fmGain.connect(freqParam);
    pwModGain.connect(pwParam);

    return {
      id, type: "OscA", node: osc, outputNode: gain,
      outputs: { Out: gain, Slv: pitch.slv },
      inputs: { Pitch1: pitch.node, Pitch2: pitch.node, FmMod: fmGain, Sync: osc, PWMod: pwModGain },
      _nodes: [osc, ...pitch.nodes, kbt, gain, fmGain, pwModGain],
      ...this._tuning(pitch),
      _kbt: kbt,
      params: {
        frequency: { value: E4_FREQ, min: 20, max: 8000, label: "Freq" },
        coarse: { value: 0, min: -64, max: 64, label: "Coarse" },
        fine: { value: 0, min: -50, max: 50, label: "Fine" },
        kbt: { value: 1, min: 0, max: 2, audioParam: kbt.gain, label: "KBT" },
        waveform: { value: "sawtooth", options: ["sine", "sawtooth", "square", "triangle"], label: "Wave" },
        pulseWidth: { value: 0.5, min: 0.01, max: 0.99, audioParam: pwParam, label: "PW" },
        pwModDepth: { value: 0, min: 0, max: 1, audioParam: pwModGain.gain, label: "PW Mod", curve: "I" },
        fmDepth: { value: 0, min: 0, max: 1000, audioParam: fmGain.gain, label: "FM Depth", curve: "II" },
        level: { value: 0.8, min: 0, max: 1, audioParam: gain.gain, label: "Level" },
      },
    };
  }

  _createOscB(id) {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const fmGain = this.ctx.createGain();
    osc.type = "sawtooth";
    const pitch = this._pitch(E4_FREQ);
    const kbt = this._trackingInput(pitch.node);
    osc.frequency.value = 0;
    pitch.hz.connect(osc.frequency);
    gain.gain.value = 0.8;
    fmGain.gain.value = 0;
    osc.connect(gain);
    fmGain.connect(osc.frequency);
    osc.start();
    return {
      id, type: "OscB", node: osc, outputNode: gain,
      outputs: { Out: gain, Slv: pitch.slv },
      inputs: { Pitch1: pitch.node, Pitch2: pitch.node, FmMod: fmGain },
      _nodes: [osc, ...pitch.nodes, kbt, gain, fmGain],
      ...this._tuning(pitch),
      _kbt: kbt,
      params: {
        frequency: { value: E4_FREQ, min: 20, max: 8000, label: "Freq" },
        coarse: { value: 0, min: -60, max: 60, label: "Coarse" },
        fine: { value: 0, min: -50, max: 50, label: "Fine" },
        kbt: { value: 1, min: 0, max: 2, audioParam: kbt.gain, label: "KBT" },
        waveform: { value: "sawtooth", options: ["sine", "sawtooth", "square", "triangle"], label: "Wave" },
        fmDepth: { value: 0, min: 0, max: 1000, audioParam: fmGain.gain, label: "FM Depth", curve: "II" },
        level: { value: 0.8, min: 0, max: 1, audioParam: gain.gain, label: "Level" },
      },
    };
  }

  _createOscC(id) {
    // Spec §2.4 OscC: sine-only master oscillator with AM and FMA.
    const osc = this.ctx.createOscillator();
    osc.type = "sine";
    const pitch = this._pitch(E4_FREQ);
    const kbt = this._trackingInput(pitch.node);
    osc.frequency.value = 0;
    pitch.hz.connect(osc.frequency);
    osc.start();

    const gain = this.ctx.createGain();
    const fmGain = this.ctx.createGain();
    gain.gain.value = 0.6;
    fmGain.gain.value = 0;
    osc.connect(gain);
    fmGain.connect(osc.frequency);

    return {
      id, type: "OscC", node: osc, outputNode: gain,
      outputs: { Out: gain, Slv: pitch.slv },
      inputs: { PitchMod: pitch.node, FMA: fmGain, AM: gain.gain },
      _nodes: [osc, ...pitch.nodes, kbt, gain, fmGain],
      ...this._tuning(pitch),
      _kbt: kbt,
      params: {
        frequency: { value: E4_FREQ, min: 20, max: 8000, label: "Freq" },
        coarse: { value: 0, min: -64, max: 64, label: "Coarse" },
        fine: { value: 0, min: -50, max: 50, label: "Fine" },
        kbt: { value: "on", options: ["off", "on"], label: "KBT" },
        fmDepth: { value: 0, min: 0, max: 1000, audioParam: fmGain.gain, label: "FM Dep", curve: "II" },
        level: { value: 0.6, min: 0, max: 1, audioParam: gain.gain, label: "Level" },
      },
    };
  }

  _createSpectralOsc(id) {
    const ctx = this.ctx;
    const output = ctx.createGain();
    output.gain.value = 0.5;

    const pitch = this._pitch(E4_FREQ);
    const kbt = this._trackingInput(pitch.node);

    const fmGain = ctx.createGain();
    fmGain.gain.value = 0;

    // Knob and ShapeMod together set how much of the upper partials gets in (the
    // bus), and turn the sum down so that it always peaks at full level.
    const shape = this._amount(0.4);
    const sum = this._gain(0);
    sum.connect(output);
    const partialBus = this._gain(0);
    partialBus.connect(sum);
    const amount = this._amountTo(shape, (k) => k);
    amount.connect(partialBus.gain);
    const trims = ["all", "odd"].map((mode) => {
      const trim = this._amountTo(shape, (k) => 1 / spectralPeak(k, mode));
      const chosen = this._gain(0);
      trim.connect(chosen);
      chosen.connect(sum.gain);
      return { mode, trim, chosen };
    });

    const partials = [];
    for (let i = 0; i < PARTIALS; i++) {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = 0;
      const partialFreqSrc = ctx.createGain();
      partialFreqSrc.gain.value = i + 1;
      pitch.hz.connect(partialFreqSrc);
      partialFreqSrc.connect(osc.frequency);
      // FMA contributes to every partial, scaled by ratio (preserves harmonic stack under FM)
      const partialFmGain = ctx.createGain();
      partialFmGain.gain.value = i + 1;
      fmGain.connect(partialFmGain);
      partialFmGain.connect(osc.frequency);
      const g = ctx.createGain();
      // Per-partial rolloff stays constant; shapeBus gates them collectively
      g.gain.value = rolloff(i + 1);
      osc.connect(g);
      // Fundamental routes direct to the sum; upper partials route through shape bus
      g.connect(i === 0 ? sum : partialBus);
      osc.start();
      partials.push({ osc, gain: g, partialFreqSrc, partialFmGain });
    }

    const mod = {
      id, type: "SpectralOsc", node: partials[0].osc, outputNode: output,
      outputs: { Out: output, Slv: pitch.slv },
      inputs: { Pitch1: pitch.node, Pitch2: pitch.node, FMA: fmGain, ShapeMod: shape.offset },
      _nodes: [output, ...pitch.nodes, kbt, fmGain, shape, sum, partialBus, amount, ...trims.flatMap((t) => [t.trim, t.chosen]),
        ...partials.flatMap(p => [p.osc, p.gain, p.partialFreqSrc, p.partialFmGain])],
      ...this._tuning(pitch),
      _kbt: kbt,
      _partials: partials,
      params: {
        frequency: { value: E4_FREQ, min: 20, max: 8000, label: "Freq" },
        coarse: { value: 0, min: -24, max: 24, label: "Coarse" },
        fine: { value: 0, min: -100, max: 100, label: "Fine" },
        kbt: { value: "on", options: ["off", "on"], label: "KBT" },
        spectralShape: { value: 0.4, min: 0, max: 1, audioParam: shape.offset, label: "Shape" },
        partialsMode: { value: "all", options: ["all", "odd"], label: "Parts" },
        fmDepth: { value: 0, min: 0, max: 1000, audioParam: fmGain.gain, label: "FM Dep", curve: "II" },
        level: { value: 0.5, min: 0, max: 1, audioParam: output.gain, label: "Level" },
      },
    };
    mod._recalcSpectralGains = () => {
      const oddOnly = mod.params.partialsMode.value === "odd";
      const now = ctx.currentTime;
      for (let i = 0; i < partials.length; i++) {
        const harmonicNum = i + 1;
        const isEven = harmonicNum % 2 === 0;
        const target = (oddOnly && isEven) ? 0 : rolloff(harmonicNum);
        partials[i].gain.gain.setValueAtTime(target, now);
      }
      trims.forEach(({ mode, chosen }) => chosen.gain.setValueAtTime(mode === (oddOnly ? "odd" : "all") ? 1 : 0, now));
    };
    mod._recalcSpectralGains();
    return mod;
  }

  _createPercOsc(id) {
    const osc = this.ctx.createOscillator();
    osc.type = "sine";
    const pitch = this._pitch(110);
    const bend = this._gain(0); // how far above its pitch the hit is
    osc.frequency.value = 0;
    pitch.hz.connect(bend);
    bend.connect(osc.frequency);
    osc.start();

    // Body amp envelope
    const bodyGain = this.ctx.createGain();
    bodyGain.gain.value = 0;
    osc.connect(bodyGain);

    // Click: short noise burst
    const bufferSize = this.ctx.sampleRate * 0.5;
    const noiseBuf = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const nd = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) nd[i] = Math.random() * 2 - 1;
    const noiseSrc = this.ctx.createBufferSource();
    noiseSrc.buffer = noiseBuf;
    noiseSrc.loop = true;
    const clickFilter = this.ctx.createBiquadFilter();
    clickFilter.type = "highpass";
    clickFilter.frequency.value = 2000;
    const clickGain = this.ctx.createGain();
    clickGain.gain.value = 0;
    noiseSrc.connect(clickFilter);
    clickFilter.connect(clickGain);
    noiseSrc.start();

    // Output stage
    const output = this.ctx.createGain();
    output.gain.value = 0.8;
    bodyGain.connect(output);
    clickGain.connect(output);

    const hits = this._hits([bodyGain.gain, bend.gain, clickGain.gain], ({ decay, punch, click }) => [
      [1, SILENCE, decay.value],
      [punch.value === "on" ? 4 : 1, 1, Math.min(0.05, decay.value * 0.2)],
      [click.value, SILENCE, 0.005 + click.value * 0.015],
    ]);

    const perc = {
      id, type: "PercOsc", node: osc, outputNode: output,
      outputs: { Out: output },
      inputs: { Trig: hits.trig, Amp: output.gain, PitchMod: pitch.node },
      _nodes: [osc, ...pitch.nodes, bend, bodyGain, noiseSrc, clickFilter, clickGain, output, hits.trig, hits.node],
      _hits: hits,
      _held: hits.held,
      ...this._tuning(pitch, ({ frequency, fine }) => frequency.value * Math.pow(2, fine.value / 1200)),
      params: {
        frequency: { value: 110, min: 8, max: 12544, label: "Pitch" },
        fine: { value: 0, min: -50, max: 50, label: "Fine" },
        decay: { value: 0.3, min: 0.005, max: 4, label: "Dec" },
        click: { value: 0.3, min: 0, max: 1, label: "Click" },
        punch: { value: "off", options: ["off", "on"], label: "Punch" },
        level: { value: 0.8, min: 0, max: 1, audioParam: output.gain, label: "Level" },
      },
    };
    this._setHits(perc);
    return perc;
  }

  _createNoise(id) {
    const node = new AudioWorkletNode(this.ctx, "noise-processor", { numberOfInputs: 0, outputChannelCount: [1] });
    const gain = this._gain(0.3);
    node.connect(gain);
    return {
      id, type: "Noise", node, outputNode: gain,
      outputs: { Out: gain },
      inputs: {},
      _nodes: [node, gain],
      _settings: new Map([["color", [node.parameters.get("pink"), (v) => (v === "pink" ? 1 : 0)]]]),
      params: {
        level: { value: 0.3, min: 0, max: 1, audioParam: gain.gain, label: "Level" },
        color: { value: "white", options: ["white", "pink"], label: "Color" },
      },
    };
  }

  _createDrumSynth(id) {
    // Spec §2.16: dual-osc (master + slave with ratio), noise filter (HP/BP/LP)
    // with sweep, bend section, click. Presets deferred.
    const ctx = this.ctx;

    // Master oscillator (sine)
    const masterOsc = ctx.createOscillator();
    masterOsc.type = "sine";
    masterOsc.frequency.value = 0;
    const masterGain = ctx.createGain();
    masterGain.gain.value = 0;
    masterOsc.connect(masterGain);
    masterOsc.start();

    // Slave oscillator (sine, frequency = master * ratio at trigger time)
    const slaveOsc = ctx.createOscillator();
    slaveOsc.type = "sine";
    slaveOsc.frequency.value = 0;
    const slaveGain = ctx.createGain();
    slaveGain.gain.value = 0;
    slaveOsc.connect(slaveGain);
    slaveOsc.start();

    // Noise + multimode filter
    // Both oscillators bend together, the second at its own ratio.
    const pitch = this._pitch(60);
    const bend = this._gain(0);
    const ratio = this._gain(1);
    pitch.hz.connect(bend);
    bend.connect(masterOsc.frequency);
    bend.connect(ratio);
    ratio.connect(slaveOsc.frequency);

    const bufferSize = ctx.sampleRate * 2;
    const noiseBuf = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const noiseData = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) noiseData[i] = Math.random() * 2 - 1;
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseBuf;
    noiseSrc.loop = true;
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = "bandpass";
    noiseFilter.frequency.value = 0;
    const sweep = this._gain(3000); // the knob, times how far above it the hit is
    sweep.connect(noiseFilter.frequency);
    noiseFilter.Q.value = 1;
    const noiseGain = ctx.createGain();
    noiseGain.gain.value = 0;
    noiseSrc.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseSrc.start();

    // Click: short noise burst at attack
    const clickGain = ctx.createGain();
    clickGain.gain.value = 0;
    noiseSrc.connect(clickGain);

    // Mix
    const output = ctx.createGain();
    output.gain.value = 0.8;
    masterGain.connect(output);
    slaveGain.connect(output);
    noiseGain.connect(output);
    clickGain.connect(output);

    const hits = this._hits(
      [masterGain.gain, slaveGain.gain, bend.gain, sweep, noiseGain.gain, clickGain.gain],
      (p) => [
        [p.masterLevel.value, SILENCE, p.masterDecay.value],
        [p.slaveLevel.value, SILENCE, p.slaveDecay.value],
        [Math.pow(2, p.bendAmt.value), 1, p.bendDecay.value],
        [Math.pow(2, p.filterSweep.value), 1, p.filterDecay.value],
        [p.noiseLevel.value, SILENCE, p.filterDecay.value],
        [p.click.value, SILENCE, 0.005 + p.click.value * 0.015],
      ],
    );

    const drum = {
      id, type: "DrumSynth", node: masterOsc, outputNode: output,
      outputs: { Out: output },
      inputs: { Trig: hits.trig, VelMod: output.gain, PitchMod: pitch.node },
      _nodes: [masterOsc, ...pitch.nodes, bend, ratio, masterGain, slaveOsc, slaveGain, noiseSrc, noiseFilter, noiseGain, sweep, clickGain, output, hits.trig, hits.node],
      _hits: hits,
      _held: hits.held,
      _noiseFilter: noiseFilter,
      _slaveOsc: slaveOsc,
      ...this._tuning(pitch, ({ masterPitch }) => masterPitch.value),
      params: {
        masterPitch: { value: 60, min: 20, max: 784, label: "MstPitch" },
        masterDecay: { value: 0.15, min: 0.0005, max: 45, label: "MstDec" },
        masterLevel: { value: 1, min: 0, max: 1, label: "MstLvl" },
        slaveRatio: { value: 1, min: 1, max: 6.26, audioParam: ratio.gain, label: "SlvRatio" },
        slaveDecay: { value: 0.15, min: 0.0005, max: 45, label: "SlvDec" },
        slaveLevel: { value: 0.5, min: 0, max: 1, label: "SlvLvl" },
        filterMode: { value: "BP", options: ["LP", "BP", "HP"], label: "FltMode" },
        filterFreq: { value: 3000, min: 10, max: 15800, audioParam: sweep.gain, label: "FltFreq" },
        filterRes: { value: 1, min: 0.1, max: 30, audioParam: noiseFilter.Q, label: "FltRes" },
        filterSweep: { value: 0, min: 0, max: 5, label: "FltSweep" },
        filterDecay: { value: 0.05, min: 0.0005, max: 45, label: "FltDec" },
        bendAmt: { value: 0, min: 0, max: 5, label: "BendAmt" },
        bendDecay: { value: 0.04, min: 0.0005, max: 45, label: "BendDcy" },
        click: { value: 0.3, min: 0, max: 1, label: "Click" },
        noiseLevel: { value: 0.5, min: 0, max: 1, label: "NsLvl" },
        level: { value: 0.8, min: 0, max: 1, audioParam: output.gain, label: "Level" },
      },
    };
    this._setHits(drum);
    return drum;
  }

  _createFormantOsc(id) {
    const FORMANT_TABLE = {
      A: [800, 1200, 2500],
      E: [400, 1800, 2500],
      I: [300, 2300, 3000],
      O: [500, 1000, 2500],
      U: [350, 600, 2500],
    };

    const osc = this.ctx.createOscillator();
    osc.type = "sawtooth";
    const pitch = this._pitch(E4_FREQ);
    const kbt = this._trackingInput(pitch.node);
    osc.frequency.value = 0;
    pitch.hz.connect(osc.frequency);
    osc.start();

    // 3 formant bandpass filters
    const filters = [];
    const filterGains = [];
    const output = this.ctx.createGain();
    output.gain.value = 0.5;

    for (let i = 0; i < 3; i++) {
      const f = this.ctx.createBiquadFilter();
      f.type = "bandpass";
      f.frequency.value = FORMANT_TABLE.A[i];
      f.Q.value = 10;
      const g = this.ctx.createGain();
      g.gain.value = 1 / 3;
      osc.connect(f);
      f.connect(g);
      g.connect(output);
      filters.push(f);
      filterGains.push(g);
    }

    // Slv output: ConstantSource carrying the master pitch for slave oscillators
    const mod = {
      id, type: "FormantOsc", node: osc, outputNode: output,
      outputs: { Out: output, Slv: pitch.slv },
      inputs: { Pitch1: pitch.node, Pitch2: pitch.node },
      _nodes: [osc, ...pitch.nodes, kbt, ...filters, ...filterGains, output],
      ...this._tuning(pitch),
      _kbt: kbt,
      _filters: filters,
      _formantTable: FORMANT_TABLE,
      params: {
        frequency: { value: E4_FREQ, min: 20, max: 8000, label: "Freq" },
        coarse: { value: 0, min: -64, max: 64, label: "Coarse" },
        fine: { value: 0, min: -50, max: 50, label: "Fine" },
        kbt: { value: "on", options: ["off", "on"], label: "KBT" },
        vowel: { value: "A", options: ["A", "E", "I", "O", "U"], label: "Vowel" },
        timbre: { value: 0, min: 0, max: 1, label: "Timbre" },
        level: { value: 0.5, min: 0, max: 1, audioParam: output.gain, label: "Level" },
      },
    };
    return mod;
  }

  // FormantOsc: set the 3 formant filter frequencies from BOTH the current
  // vowel and the current timbre. Anchored at the selected vowel, timbre
  // interpolates towards the next vowel — the same model the timbre sweep uses
  // — so changing vowel while timbre>0 stays consistent and commutative.
  _applyFormants(mod) {
    const vowels = mod.params.vowel.options;
    const currentVowel = mod.params.vowel.value;
    const idx = vowels.indexOf(currentVowel);
    if (idx < 0) return;
    const nextIdx = (idx + 1) % vowels.length;
    const fromFreqs = mod._formantTable[vowels[idx]];
    const toFreqs = mod._formantTable[vowels[nextIdx]];
    const t = mod.params.timbre.value;
    mod._filters.forEach((f, i) => {
      const freq = fromFreqs[i] + (toFreqs[i] - fromFreqs[i]) * t;
      f.frequency.setValueAtTime(freq, this.ctx.currentTime);
    });
  }

  // ── Master / Slave Oscillators ──────────────────────────────────────────

  _createMasterOsc(id) {
    // Pitch-only controller, no audio output
    const pitch = this._pitch(E4_FREQ);
    const kbt = this._trackingInput(pitch.node);
    return {
      id, type: "MasterOsc", node: pitch.node, outputNode: pitch.slv,
      outputs: { Slv: pitch.slv },
      inputs: { Pitch1: pitch.node, Pitch2: pitch.node },
      _nodes: [...pitch.nodes, kbt],
      ...this._tuning(pitch),
      _kbt: kbt,
      params: {
        frequency: { value: E4_FREQ, min: 20, max: 8000, label: "Freq" },
        coarse: { value: 0, min: -64, max: 64, label: "Coarse" },
        fine: { value: 0, min: -50, max: 50, label: "Fine" },
        kbt: { value: "on", options: ["off", "on"], label: "KBT" },
      },
    };
  }

  _makeSlaveOsc(id, type, waveform, modInputDefs) {
    // Shared slave oscillator factory
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = waveform;
    const pitch = this._pitch(E4_FREQ, SLAVE_LIMIT);
    osc.frequency.value = 0;
    pitch.hz.connect(osc.frequency);
    gain.gain.value = 0.8;
    osc.connect(gain);
    osc.start();

    const inputs = { Mst: pitch.node };
    const modGains = {};
    if (modInputDefs.FMA) {
      const fmGain = this.ctx.createGain();
      fmGain.gain.value = 0;
      fmGain.connect(osc.frequency);
      inputs.FMA = fmGain;
      modGains._fmGain = fmGain;
    }
    if (modInputDefs.FMB) {
      const fmGain = this.ctx.createGain();
      fmGain.gain.value = 0;
      fmGain.connect(osc.frequency);
      inputs.FMB = fmGain;
      modGains._fmGain = fmGain;
    }
    if (modInputDefs.AM) {
      inputs.AM = gain.gain;
    }
    if (modInputDefs.PwMod) {
      const pwGain = this.ctx.createGain();
      pwGain.gain.value = 0;
      inputs.PwMod = pwGain;
      modGains._pwGain = pwGain;
    }

    const params = {
      partials: { value: 1, min: 0.03125, max: 32, label: "Partials" },
      detune: { value: 0, min: -64, max: 64, label: "Detune" },
      fine: { value: 0, min: -50, max: 50, label: "Fine" },
      level: { value: 0.8, min: 0, max: 1, audioParam: gain.gain, label: "Level" },
    };
    if (modInputDefs.FMA || modInputDefs.FMB) {
      params.fmDepth = { value: 0, min: 0, max: 1000, audioParam: modGains._fmGain?.gain, label: "FM Dep", curve: "II" };
    }
    if (type === "OscSlvFM") {
      params.octShift = { value: 0, min: -3, max: 3, label: "Oct" };
    }

    const allNodes = [osc, ...pitch.nodes, gain, ...Object.values(modGains)].filter(Boolean);
    const mod = {
      id, type, node: osc, outputNode: gain,
      outputs: { Out: gain },
      inputs,
      _nodes: allNodes,
      ...this._tuning(pitch, slaveFreq),
      params,
    };
    return mod;
  }

  _makeSyncSlaveOsc(id, type, waveform, modInputDefs) {
    // Slave factory using sync-osc-processor (Sync input + selectable waveform).
    const osc = new AudioWorkletNode(this.ctx, 'sync-osc-processor', { numberOfInputs: 1 });
    const freqParam = osc.parameters.get('frequency');
    const waveParam = osc.parameters.get('waveform');
    const pitch = this._pitch(E4_FREQ, SLAVE_LIMIT);
    freqParam.value = 0;
    pitch.hz.connect(freqParam);
    waveParam.value = WAVE_INT[waveform] ?? WAVE_INT.sawtooth;

    const gain = this.ctx.createGain();
    gain.gain.value = 0.8;
    osc.connect(gain);

    const inputs = { Mst: pitch.node, Sync: osc };
    const modGains = {};
    if (modInputDefs.FMA) {
      const fmGain = this.ctx.createGain();
      fmGain.gain.value = 0;
      fmGain.connect(freqParam);
      inputs.FMA = fmGain;
      modGains._fmGain = fmGain;
    }
    if (modInputDefs.FMB) {
      const fmGain = this.ctx.createGain();
      fmGain.gain.value = 0;
      fmGain.connect(freqParam);
      inputs.FMB = fmGain;
      modGains._fmGain = fmGain;
    }
    if (modInputDefs.AM) {
      inputs.AM = gain.gain;
    }

    const params = {
      partials: { value: 1, min: 0.03125, max: 32, label: "Partials" },
      detune: { value: 0, min: -64, max: 64, label: "Detune" },
      fine: { value: 0, min: -50, max: 50, label: "Fine" },
      level: { value: 0.8, min: 0, max: 1, audioParam: gain.gain, label: "Level" },
    };
    if (modInputDefs.FMA || modInputDefs.FMB) {
      params.fmDepth = { value: 0, min: 0, max: 1000, audioParam: modGains._fmGain.gain, label: "FM Dep", curve: "II" };
    }
    if (type === "OscSlvA") {
      params.waveform = { value: waveform, options: ["sine", "sawtooth", "square", "triangle"], label: "Wave" };
    }
    if (type === "OscSlvFM") {
      params.octShift = { value: 0, min: -3, max: 3, label: "Oct" };
    }

    const allNodes = [osc, ...pitch.nodes, gain, ...Object.values(modGains)];
    const mod = {
      id, type, node: osc, outputNode: gain,
      outputs: { Out: gain },
      inputs,
      _nodes: allNodes,
      ...this._tuning(pitch, slaveFreq),
      params,
    };
    return mod;
  }

  _createOscSlvA(id) {
    return this._makeSyncSlaveOsc(id, "OscSlvA", "sawtooth", { FMA: true, AM: true });
  }
  _createOscSlvB(id) {
    const pulse = new AudioWorkletNode(this.ctx, 'pulse-processor');
    const pitch = this._pitch(E4_FREQ, SLAVE_LIMIT);
    pulse.parameters.get('frequency').value = 0;
    pitch.hz.connect(pulse.parameters.get('frequency'));
    pulse.parameters.get('pulseWidth').value = 0.5;
    const gain = this.ctx.createGain();
    gain.gain.value = 0.8;
    pulse.connect(gain);
    const mod = {
      id, type: "OscSlvB", node: pulse, outputNode: gain,
      outputs: { Out: gain },
      inputs: { Mst: pitch.node, PwMod: pulse.parameters.get('pulseWidth') },
      _nodes: [pulse, ...pitch.nodes, gain],
      ...this._tuning(pitch, slaveFreq),
      params: {
        partials: { value: 1, min: 0.03125, max: 32, label: "Partials" },
        detune: { value: 0, min: -64, max: 64, label: "Detune" },
        fine: { value: 0, min: -50, max: 50, label: "Fine" },
        pulseWidth: { value: 0.5, min: 0.01, max: 0.99, audioParam: pulse.parameters.get('pulseWidth'), label: "PW" },
        level: { value: 0.8, min: 0, max: 1, audioParam: gain.gain, label: "Level" },
      },
    };
    return mod;
  }
  _createOscSlvC(id) {
    return this._makeSlaveOsc(id, "OscSlvC", "sawtooth", { FMA: true });
  }
  _createOscSlvD(id) {
    return this._makeSlaveOsc(id, "OscSlvD", "triangle", { FMA: true });
  }
  _createOscSlvE(id) {
    return this._makeSlaveOsc(id, "OscSlvE", "sine", { FMA: true, AM: true });
  }
  _createOscSlvFM(id) {
    return this._makeSyncSlaveOsc(id, "OscSlvFM", "sine", { FMB: true });
  }

  _createOscSineBank(id) {
    const output = this.ctx.createGain();
    output.gain.value = 0.6;
    // Sync fan-out: a single Sync input connects here; we route to all 6 worklets
    const syncFanOut = this.ctx.createGain();
    syncFanOut.gain.value = 1;
    // MixIn: external audio mixed straight into output bus
    const mixInGain = this.ctx.createGain();
    mixInGain.gain.value = 1;
    mixInGain.connect(output);

    const pitch = this._pitch(E4_FREQ, SLAVE_LIMIT);

    const oscs = [];
    const gains = [];
    const ratios = []; // each partial's place above the master
    const inputs = { Mst: pitch.node, Sync: syncFanOut, MixIn: mixInGain };
    const params = {};

    for (let i = 0; i < 6; i++) {
      const n = i + 1;
      const osc = new AudioWorkletNode(this.ctx, 'sync-osc-processor', { numberOfInputs: 1 });
      const fp = osc.parameters.get('frequency');
      const ratio = this._gain(n);
      fp.value = 0;
      pitch.hz.connect(ratio);
      ratio.connect(fp);
      osc.parameters.get('waveform').value = WAVE_INT.sine;
      const g = this.ctx.createGain();
      g.gain.value = i === 0 ? 1 : 0.5 / n;
      osc.connect(g);
      g.connect(output);
      syncFanOut.connect(osc);
      oscs.push(osc);
      gains.push(g);
      ratios.push(ratio);
      inputs[`AM${n}`] = g.gain;
      params[`tune${n}`] = { value: n, min: 0.03125, max: 32, label: `Tune${n}` };
      params[`fine${n}`] = { value: 0, min: -50, max: 50, label: `Fine${n}` };
      params[`level${n}`] = { value: i === 0 ? 1 : +(0.5 / n).toFixed(2), min: 0, max: 1, audioParam: g.gain, label: `Lvl${n}` };
    }

    const mod = {
      id, type: "OscSineBank", node: oscs[0], outputNode: output,
      outputs: { Out: output },
      inputs,
      _nodes: [...pitch.nodes, ...oscs, ...ratios, ...gains, output, syncFanOut, mixInGain],
      _oscs: oscs,
      _ratios: ratios,
      ...this._tuning(pitch, () => E4_FREQ),
      params: {
        ...params,
        masterLevel: { value: 0.6, min: 0, max: 1, audioParam: output.gain, label: "MstLvl" },
      },
    };
    return mod;
  }

  // A pitch in Hz that signals can move (see pitch-processor.js). Patch pitch
  // cables into `node`. `hz` drives an oscillator's or filter's frequency, whose
  // own value is then 0; `slv` is the same pitch as a signal, for a Slv output.
  _pitch(freq, limit = PITCH_LIMIT) {
    const node = new AudioWorkletNode(this.ctx, "pitch-processor", {
      numberOfInputs: 1, numberOfOutputs: 2, outputChannelCount: [1, 1], channelCount: 1, channelCountMode: "explicit",
    });
    const base = node.parameters.get("base");
    base.value = freq;
    node.parameters.get("limit").value = limit;
    const hz = this._gain(1);
    const slv = this._gain(1);
    node.connect(hz, 0);
    node.connect(slv, 1);
    return { node, base, hz, slv, nodes: [node, hz, slv] };
  }

  // The fields of a module tuned by `pitch`. `baseFreq` works out its own pitch
  // from its params; setParam calls it again after every change.
  _tuning(pitch, baseFreq = ({ frequency, coarse, fine }) => frequency.value * Math.pow(2, (coarse.value + fine.value / 100) / 12)) {
    return { _pitch: pitch, _modTargets: new Set([pitch.node]), _baseFreq: baseFreq };
  }

  _retune(mod) {
    mod._pitch.base.setValueAtTime(mod._baseFreq(mod.params), this.ctx.currentTime);
    if (mod._byHz) mod._byHz.ratio.gain.setValueAtTime(slaveRatio(mod.params.speed.value) * SIGNAL_TOP, this.ctx.currentTime);
  }

  // A modulation input for knobs without a pitch: a full signal moves them
  // through `travel`.
  _travel(params, travel) {
    const depth = this._gain(travel);
    params.forEach((p) => depth.connect(p));
    return depth;
  }

  // ── Filters ──────────────────────────────────────────────────────────────

  // FilterA and FilterB: 6 dB per octave, no resonance.
  _createOnePole(id, type, mode) {
    const node = new AudioWorkletNode(this.ctx, "one-pole-processor", { processorOptions: { mode } });
    const cutoff = node.parameters.get("frequency");
    cutoff.value = 504;
    return {
      id, type, node, outputNode: node,
      outputs: { Out: node },
      inputs: { In: node },
      _nodes: [node],
      params: {
        frequency: { value: 504, min: 12, max: 20000, taper: "log", audioParam: cutoff, label: "Freq" },
      },
    };
  }

  _createFilterC(id) {
    // 3 parallel filters sharing the same input
    const input = this.ctx.createGain();
    const lp = this.ctx.createBiquadFilter();
    const bp = this.ctx.createBiquadFilter();
    const hp = this.ctx.createBiquadFilter();
    lp.type = "lowpass"; bp.type = "bandpass"; hp.type = "highpass";
    [lp, bp, hp].forEach(f => { f.frequency.value = 0; });
    const pitch = this._pitch(1200, FILTER_LIMIT);
    [lp, bp, hp].forEach((f) => pitch.hz.connect(f.frequency));
    const resMod = this._gain(1);
    const travels = [lp, bp, hp].map((f) => {
      const travel = this._travel([f.Q], this._resonanceTravel(f, 1));
      resMod.connect(travel);
      return travel;
    });
    input.connect(lp); input.connect(bp); input.connect(hp);
    // What GC turns down (see gcGain).
    const lpG = this.ctx.createGain();
    const bpG = this.ctx.createGain();
    const hpG = this.ctx.createGain();
    lpG.gain.value = 1; bpG.gain.value = 1; hpG.gain.value = 1;
    lp.connect(lpG); bp.connect(bpG); hp.connect(hpG);
    const mod = {
      id, type: "FilterC", node: input, outputNode: lpG,
      outputs: { LP: lpG, BP: bpG, HP: hpG },
      inputs: { In: input, FreqMod: pitch.node, ResMod: resMod },
      _nodes: [input, ...pitch.nodes, resMod, ...travels, lp, bp, hp, lpG, bpG, hpG],
      _filters: [lp, bp, hp],
      ...this._tuning(pitch, ({ frequency }) => frequency.value),
      _modTargets: new Set([pitch.node, resMod]),
      params: {
        frequency: { value: 1200, min: 10, max: 15800, label: "Freq" },
        resonance: { value: RESONANCE, min: 0, max: 127, label: "Res" },
        gainComp: { value: "off", options: ["off", "on"], label: "GComp" },
      },
      _setTone: () => {
        const { resonance, gainComp } = mod.params;
        this._setResonance([lp, bp, hp], resonance.value);
        const gain = gainComp.value === "on" ? gcGain(resonance.value, 1) : 1;
        [lpG, hpG].forEach((g) => g.gain.setValueAtTime(gain, this.ctx.currentTime));
      },
    };
    mod._setTone();
    return mod;
  }

  _createFilterE(id) {
    const filter1 = this.ctx.createBiquadFilter();
    const filter2 = this.ctx.createBiquadFilter();
    filter1.type = "lowpass"; filter2.type = "lowpass";
    filter1.frequency.value = 0; filter2.frequency.value = 0;
    const pitch = this._pitch(1200, FILTER_LIMIT);
    const kbt = this._trackingInput(pitch.node);
    [filter1, filter2].forEach((f) => pitch.hz.connect(f.frequency));
    const resMod = this._travel([filter1.Q, filter2.Q], 0); // see _setTone
    // Default 12dB: only filter1 active, filter2 bypassed
    const input = this.ctx.createGain();
    const output = this.ctx.createGain();
    input.connect(filter1);
    filter1.connect(output);
    // For 24dB, will rewire: input -> filter1 -> filter2 -> output
    const mod = {
      id, type: "FilterE", node: input, outputNode: output,
      outputs: { Out: output },
      inputs: { In: input, FreqMod1: pitch.node, FreqMod2: pitch.node, ResMod: resMod },
      _nodes: [input, ...pitch.nodes, kbt, resMod, filter1, filter2, output],
      _filter1: filter1, _filter2: filter2, _output: output,
      _slope: "12dB",
      _kbt: kbt,
      ...this._tuning(pitch, ({ frequency }) => frequency.value),
      _modTargets: new Set([pitch.node, resMod]),
      params: {
        frequency: { value: 1200, min: 10, max: 15800, label: "Freq" },
        kbt: { value: 1, min: 0, max: 2, audioParam: kbt.gain, label: "KBT" },
        resonance: { value: RESONANCE, min: 0, max: 127, label: "Res" },
        filterType: { value: "lowpass", options: ["lowpass", "highpass", "bandpass", "notch"], label: "Type" },
        slope: { value: "12dB", options: ["12dB", "24dB"], label: "Slope" },
        gainComp: { value: "off", options: ["off", "on"], label: "GComp" },
      },
      _setTone: () => {
        const { resonance, gainComp, slope } = mod.params;
        const stages = slope.value === "24dB" ? 2 : 1;
        this._setResonance([filter1, filter2], resonance.value, stages);
        resMod.gain.setValueAtTime(this._resonanceTravel(filter1, stages), this.ctx.currentTime);
        const gain = gainComp.value === "on" && isPass(filter1) ? gcGain(resonance.value, stages) : 1;
        output.gain.setValueAtTime(gain, this.ctx.currentTime);
      },
    };
    mod._setTone();
    return mod;
  }

  _setResonance(filters, resonance, stages = 1) {
    filters.forEach((f) => f.Q.setValueAtTime(biquadQ(f, resonanceDb(resonance, stages)), this.ctx.currentTime));
  }

  // How far the resonance knob can move a filter's Q.
  _resonanceTravel(filter, stages) {
    return biquadQ(filter, resonanceDb(127, stages)) - biquadQ(filter, resonanceDb(0, stages));
  }

  // Three filters on one input, all at the same frequency.
  _createFilterD(id) {
    const input = this._gain(1);
    const pitch = this._pitch(330, FILTER_LIMIT);
    const kbt = this._trackingInput(pitch.node);
    const [hp, bp, lp] = ["highpass", "bandpass", "lowpass"].map((type) => {
      const filter = this.ctx.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = 0;
      pitch.hz.connect(filter.frequency);
      input.connect(filter);
      return filter;
    });
    const mod = {
      id, type: "FilterD", node: input, outputNode: lp,
      outputs: { HP: hp, BP: bp, LP: lp },
      inputs: { In: input, FreqMod: pitch.node },
      _nodes: [input, ...pitch.nodes, kbt, hp, bp, lp],
      _filters: [hp, bp, lp],
      params: {
        frequency: { value: 330, min: 10, max: 15800, taper: "log", label: "Freq" },
        kbt: { value: 1, min: 0, max: 2, audioParam: kbt.gain, label: "KBT" },
        resonance: { value: 0, min: 0, max: 127, label: "Res" },
      },
      _kbt: kbt,
      ...this._tuning(pitch, ({ frequency }) => frequency.value),
      _setTone: () => this._setResonance([hp, bp, lp], mod.params.resonance.value),
    };
    mod._setTone();
    return mod;
  }

  // A lowpass that saturates and oscillates (see ladder-processor.js).
  _createFilterF(id) {
    const input = this._gain(1);
    const pitch = this._pitch(330, FILTER_LIMIT);
    const kbt = this._trackingInput(pitch.node);
    const ladder = new AudioWorkletNode(this.ctx, "ladder-processor");
    const [frequency, feedback, poles] = ["frequency", "feedback", "poles"].map((name) => ladder.parameters.get(name));
    frequency.value = 0;
    feedback.value = 0;
    poles.value = 4;
    pitch.hz.connect(frequency);
    input.connect(ladder);
    const bypass = this._bypass(input, ladder);
    const mod = {
      id, type: "FilterF", node: input, outputNode: bypass.output,
      outputs: { Out: bypass.output },
      inputs: { In: input, FreqMod1: pitch.node, FreqMod2: pitch.node },
      _nodes: [input, ...pitch.nodes, kbt, ladder, bypass.output, bypass.wet, bypass.dry],
      _bypass: bypass,
      _kbt: kbt,
      ...this._tuning(pitch, ({ frequency }) => frequency.value),
      _setResonance: (units) => feedback.setValueAtTime(ladderFeedback(units), this.ctx.currentTime),
      _setSlope: (slope) => poles.setValueAtTime(LADDER_POLES[slope] || 4, this.ctx.currentTime),
      params: {
        frequency: { value: 330, min: 10, max: 15800, taper: "log", label: "Freq" },
        kbt: { value: 1, min: 0, max: 2, audioParam: kbt.gain, label: "KBT" },
        resonance: { value: 0, min: 0, max: 127, label: "Res" },
        slope: { value: "24dB", options: ["12dB", "18dB", "24dB"], label: "Slope" },
        bypass: bypass.param,
      },
    };
    return mod;
  }

  // Four bandpasses, one per formant. The navigator's position sets the pitch and
  // level of each, so the vowels turn into one another instead of mixing.
  _createVocalFilter(id) {
    const input = this._gain(100 / 127); // as the manual pictures the knob
    const output = this._gain(1);
    const navigator = this._amount(0.5);
    const shift = this._amount(0); // in cents
    const freqMod = this._gain(1);
    const semitones = this._gain(6400); // a full signal is 64, in cents
    freqMod.connect(semitones);
    const levels = [];
    const formants = [0, 1, 2, 3].map((i) => {
      const filter = this.ctx.createBiquadFilter();
      const level = this._gain(0);
      filter.type = "bandpass";
      filter.frequency.value = 0;
      filter.Q.value = 8;
      semitones.connect(filter.detune);
      shift.connect(filter.detune);
      // Every other one upside down, so neighbours do not cancel between them.
      const sign = this._gain(i % 2 ? -1 : 1);
      input.connect(filter);
      filter.connect(level);
      level.connect(sign);
      sign.connect(output);
      levels.push(level, sign);
      return filter;
    });
    const vowel = (value, label) => ({ value, min: 0, max: VOWELS.length - 1, label });
    const mod = {
      id, type: "VocalFilter", node: input, outputNode: output,
      outputs: { Out: output },
      inputs: { In: input, FreqMod: freqMod, VowelMod: navigator.offset },
      _nodes: [input, output, navigator, shift, freqMod, ...formants, ...levels],
      _formants: formants,
      _levels: [0, 2, 4, 6].map((i) => levels[i]),
      _navigator: navigator,
      _shift: shift.offset,
      params: {
        resonance: { value: 8, min: 2, max: 32, taper: "log", label: "Res" },
        shift: { value: 0, min: -12, max: 12, label: "Freq" },
        FreqModAtten: { value: 1, min: 0, max: 1, audioParam: freqMod.gain, label: "FreqMod Atn", curve: "II" },
        vowel1: vowel(0, "Vowel 1"),
        vowel2: vowel(1, "Vowel 2"),
        vowel3: vowel(2, "Vowel 3"),
        navigator: { value: 0.5, min: 0, max: 1, audioParam: navigator.offset, label: "Vowel" },
        InAtten: { value: 100 / 127, min: 0, max: 1, audioParam: input.gain, label: "In Atn", curve: "I" },
      },
    };
    this._setVowels(mod);
    return mod;
  }

  // Draw each formant's way from vowel to vowel. A waveshaper's curve can only be
  // set once, so new vowels need new ones.
  _setVowels(mod) {
    const chosen = ["vowel1", "vowel2", "vowel3"].map((key) => Math.round(mod.params[key].value));
    const old = mod._paths || [];
    old.forEach(({ path, target }) => {
      mod._navigator.disconnect(path);
      path.disconnect(target);
    });
    mod._paths = [["formants", mod._formants.map((f) => f.frequency)], ["levels", mod._levels.map((l) => l.gain)]]
      .flatMap(([key, targets]) => targets.map((target, i) => {
        const path = this._amountTo(mod._navigator, (at) => vowelValue(chosen, key, i, at));
        path.connect(target);
        return { path, target };
      }));
    const gone = new Set(old.map((o) => o.path));
    mod._nodes = [...mod._nodes.filter((n) => !gone.has(n)), ...mod._paths.map((p) => p.path)];
  }

  // KBT is wired to the keys without a cable. With the knob at 1 ("Key"), or the
  // button on, a frequency moves a semitone per key, counted from E4.
  _trackingInput(pitchInput) {
    const kbt = this._gain(1);
    this._keyboardSignal().connect(kbt);
    kbt.connect(pitchInput);
    return kbt;
  }

  _keyboardSignal() {
    if (!this._keyboard) {
      this._keyboard = this.ctx.createConstantSource();
      this._keyboard.offset.value = 0;
      this._keyboard.start();
      this._keyboardBend = this.ctx.createConstantSource();
      this._keyboardBend.offset.value = 0;
      this._keyboardBend.start();
      this._keyboardBend.connect(this._keyboard.offset);
      this._updateBend();
    }
    return this._keyboard;
  }

  _trackKeyboard(id, signal) {
    this._keyboardId = id;
    this._keyboardSignal().offset.setValueAtTime(signal, this.ctx.currentTime);
    this._updateBend();
  }

  // The note a patch was saved on. Everything that follows the keys starts there,
  // with no gate, until a key is played.
  restOn(midi, velocity = 0) {
    const signal = noteSignal(midi);
    this.modules.forEach((mod) => {
      if (mod.type !== "Keyboard") return;
      mod.outputs.Note.offset.setValueAtTime(signal, this.ctx.currentTime);
      mod.outputs.Vel.offset.setValueAtTime(velocity, this.ctx.currentTime);
    });
    this._trackKeyboard(null, signal);
  }

  // What the key tracker reports (keyTracker.js). `plays` is false when another
  // voice plays the key: then only modules that listen to all keys hear it.
  onKey(event, plays = true) {
    if (event.type === "bend") {
      this._updateBend();
      return;
    }
    if (event.type === "wheel") return; // moves knobs, see PolyEngine
    const heard = event.type === "on" ? { ...event, note: this.heardNote(event) } : event;
    // A Keyboard passes on what KBT hears (playNote). A patch does not need one.
    if (plays && this.ctx && event.type === "on" && ![...this.modules.values()].some((mod) => mod.type === "Keyboard")) {
      this._trackKeyboard(null, noteSignal(heard.note));
    }
    this.modules.forEach((mod) => {
      mod.hearKey?.(heard, `${event.source} ${event.note}`);
      if (!plays || mod.type !== "Keyboard" || (event.target && event.target !== mod.id)) return;
      if (event.type === "on") mod.playNote(event.note, event);
      else if (event.type === "up") mod.keyUp(event.note, event);
      else mod.releaseNote(event.note, event.source);
    });
  }

  // The note a key plays, for modules without an Oct of their own. A computer key
  // counts as the first Keyboard's, and a piano's key as that Keyboard's.
  heardNote({ note, exact, target }) {
    if (exact) return note;
    const kbd = this.modules.get(target) || [...this.modules.values()].find((mod) => mod.type === "Keyboard");
    return note + (kbd ? kbd.params.octave.value * 12 : 0);
  }

  // Envelopes start when a gate rises. So a gate that is still high drops first,
  // and every change waits until the one before it has lasted GATE_DROP: messages
  // from a sequencer can come at the same moment. Hands are slower than that.
  _strikeGate(gate) {
    this._dropGate(gate);
    this._turnGate(gate, 1);
  }

  _dropGate(gate) {
    if (this._gates.get(gate)?.level) this._turnGate(gate, 0);
  }

  _turnGate(gate, level) {
    const last = this._gates.get(gate);
    const now = this.ctx.currentTime;
    const at = last ? Math.max(now, last.at + GATE_DROP) : now;
    gate.offset.setValueAtTime(level, at);
    this._gates.set(gate, { level, at });
  }

  // The pitch wheel moves Note on every Keyboard, each by its own Bend, and KBT
  // by that of the Keyboard played last. Before any key it is the first one's
  // that is not muted, so that the wheel works over a sequencer. Without a
  // Keyboard it is what a new one would have.
  _updateBend() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const keyboards = [...this.modules.values()].filter((mod) => mod.type === "Keyboard");
    const reach = (mod) => (this.keys.bendValue * (mod ? mod.params.bend.value : BEND_SEMITONES)) / 64;
    keyboards.forEach((mod) => mod._bend.offset.setValueAtTime(reach(mod), now));
    if (!this._keyboardBend) return;
    const played = this.modules.get(this._keyboardId) || keyboards.find((mod) => !mod._muted);
    const heard = keyboards.length ? played && !played._muted : true;
    this._keyboardBend.offset.setValueAtTime(heard ? reach(played) : 0, now);
  }

  // The B button: `input` goes on to the module's own processing, which ends in
  // `processed`, or straight to the output.
  _bypass(input, processed) {
    const output = this._gain(1);
    const wet = this._gain(1);
    const dry = this._gain(0);
    processed.connect(wet);
    input.connect(dry);
    [wet, dry].forEach((g) => g.connect(output));
    return { output, wet, dry, param: { value: "off", options: ["off", "on"], label: "Bypass" } };
  }

  // Fourteen bands side by side, each with its own level (see filterCurves.js).
  _createFilterBank(id) {
    const input = this._gain(1);
    const sum = this._gain(1);
    const nodes = [];
    const bands = BANK_FREQS.map((freq, i) => {
      const [first, second] = [0, 1].map(() => {
        const filter = this.ctx.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.value = freq;
        filter.Q.value = BANK_Q;
        return filter;
      });
      const level = this._gain(i % 2 ? -1 : 1);
      input.connect(first);
      first.connect(second);
      second.connect(level);
      level.connect(sum);
      nodes.push(first, second, level);
      return level;
    });
    const bypass = this._bypass(input, sum);
    return {
      id, type: "FilterBank", node: input, outputNode: bypass.output,
      outputs: { Out: bypass.output },
      inputs: { In: input },
      _nodes: [input, sum, ...nodes, bypass.output, bypass.wet, bypass.dry],
      _bands: bands,
      _bypass: bypass,
      params: {
        ...Object.fromEntries(BANK_FREQS.map((freq, i) => [`band${i + 1}`, { value: 1, min: 0, max: 1, label: `${freq} Hz` }])),
        bypass: bypass.param,
      },
    };
  }

  // What the light over an output reads.
  _levelMeter(node) {
    const meter = this.ctx.createAnalyser();
    meter.fftSize = 4096; // longer than the light takes to look again
    node.connect(meter);
    const samples = new Float32Array(4096);
    const peakLevel = () => {
      meter.getFloatTimeDomainData(samples);
      return samples.reduce((peak, v) => Math.max(peak, Math.abs(v)), 0);
    };
    return { meter, peakLevel };
  }

  // What the two equalizers share: a level knob on the input, one filter, the B
  // button and a light that shows the level going out.
  _createEq(id, type, filterType, params) {
    const input = this._gain(1);
    const filter = this.ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.value = 471;
    filter.gain.value = 0;
    input.connect(filter);
    const bypass = this._bypass(input, filter);
    const { meter, peakLevel } = this._levelMeter(bypass.output);
    return {
      id, type, node: input, outputNode: bypass.output,
      outputs: { Out: bypass.output },
      inputs: { In: input },
      _nodes: [input, filter, bypass.output, bypass.wet, bypass.dry, meter],
      _filter: filter,
      _bypass: bypass,
      _meter: meter,
      peakLevel,
      params: {
        frequency: { value: 471, min: 20, max: 16000, taper: "log", audioParam: filter.frequency, label: "Freq" },
        eqGain: { value: 0, min: -18, max: 18, audioParam: filter.gain, label: "Gain" },
        ...params,
        InAtten: { value: 1, min: 0, max: 1, audioParam: input.gain, label: "In Atn", curve: "I" },
        bypass: bypass.param,
      },
    };
  }

  _createEqMid(id) {
    const mod = this._createEq(id, "EqMid", "peaking", { bandwidth: { value: 1, min: 0.02, max: 2, label: "BW" } });
    mod._filter.Q.value = bandwidthToQ(1);
    return mod;
  }

  _createEqShelving(id) {
    return this._createEq(id, "EqShelving", "lowshelf", { band: { value: "lo", options: ["hi", "lo"], label: "Band" } });
  }

  // ── Modulators ───────────────────────────────────────────────────────────

  // A module that starts on a rising edge at its own inputs. Each input is a
  // jack; `held` is the gate the page sends beside them, for the space bar.
  _triggered(name, jackCount, outputCount, processorOptions = {}) {
    const node = new AudioWorkletNode(this.ctx, name, {
      numberOfInputs: jackCount, numberOfOutputs: outputCount, outputChannelCount: new Array(outputCount).fill(1),
      channelCount: 1, channelCountMode: "explicit", processorOptions,
    });
    const jacks = Array.from({ length: jackCount }, (_, k) => {
      const jack = this._gain(1);
      jack.connect(node, 0, k);
      return jack;
    });
    return { node, jacks, held: node.parameters.get("held") };
  }

  // The falling levels of a drum, one for each target. `shape` works out
  // [from, to, seconds] for each from the module's params.
  _hits(targets, shape) {
    const { node, jacks: [trig], held } = this._triggered("hit-processor", 1, targets.length);
    targets.forEach((target, k) => node.connect(target, k));
    return { node, trig, held, shape };
  }

  _setHits(mod) {
    mod._hits.shape(mod.params).forEach((values, k) => {
      ["from", "to", "time"].forEach((name, i) => {
        // A damaged patch can hold text here.
        if (Number.isFinite(values[i])) mod._hits.node.parameters.get(name + k).setValueAtTime(values[i], this.ctx.currentTime);
      });
    });
  }

  // A processor's outputs, each as a node that a cable can start from.
  _split(node, count) {
    return Array.from({ length: count }, (_, k) => {
      const out = this._gain(1);
      node.connect(out, k);
      return out;
    });
  }

  // The Envelope group: a gain that the processor opens, and its level at Env.
  // `mods` are the inputs that move a knob, in envelope-processor.js's order;
  // the first input of all is `trig`. `settings` are as in _lfo.
  _envelope(id, type, { trig = "Gate", retrig = false, mods = [], params, settings = {} }) {
    const names = [trig, retrig ? "Retrig" : null, "Amp", ...mods];
    const { node, jacks, held } = this._triggered("envelope-processor", names.length, 1, { kind: type });
    const gain = this._gain(0);
    const env = this._gain(1);
    node.connect(gain.gain);
    node.connect(env);
    const meter = this.ctx.createAnalyser();
    meter.fftSize = 32;
    jacks[0].connect(meter);
    const samples = new Float32Array(32);
    const at = (name) => node.parameters.get(name);
    Object.entries(params).forEach(([key, p]) => {
      if (settings[key]) return;
      p.audioParam = at(key);
      p.audioParam.value = p.value;
    });
    const mod = {
      id, type, node: gain, outputNode: gain,
      outputs: { Out: gain, Env: env },
      inputs: { In: gain, ...Object.fromEntries(names.map((name, k) => [name, jacks[k]]).filter(([name]) => name)) },
      _nodes: [gain, env, node, meter, ...jacks],
      _held: held,
      _amped: at("amped"),
      _modTargets: new Set(jacks.slice(3)),
      _attenStart: 0, // the original's; a new cable does nothing until its knob is turned
      _settings: new Map(Object.entries(settings).map(([key, [name, number]]) => [key, [at(name), number]])),
      // The light by the Gate or Trig jack.
      isHigh: () => {
        meter.getFloatTimeDomainData(samples);
        return samples[31] > 0;
      },
      params,
    };
    mod._settings.forEach((_, key) => this._applySetting(mod, key));
    return mod;
  }

  _createADSREnv(id) {
    const curve = (value, label) => ({ value, options: ["lin", "log", "exp"], label });
    const { sustain, release, ...times } = ADSR_PARAMS();
    return this._envelope(id, "ADSREnv", {
      retrig: true,
      params: {
        ...times, sustain, release,
        attackCurve: curve("log", "AtkC"),
        decayCurve: curve("exp", "DecC"),
        releaseCurve: curve("exp", "RelC"),
        invert: { value: "off", options: ["off", "on"], label: "Inv" },
      },
      settings: {
        attackCurve: ["attackCurve", curveNumber], decayCurve: ["decayCurve", curveNumber], releaseCurve: ["releaseCurve", curveNumber],
        invert: ["invert", isOn],
      },
    });
  }

  _createModEnv(id) {
    return this._envelope(id, "ModEnv", {
      retrig: true,
      mods: ["AttackMod", "DecayMod", "SustainMod", "ReleaseMod"],
      params: { ...ADSR_PARAMS(), invert: { value: "off", options: ["off", "on"], label: "Inv" } },
      settings: { invert: ["invert", isOn] },
    });
  }

  _createADEnv(id) {
    const { attack, decay } = ADSR_PARAMS();
    return this._envelope(id, "ADEnv", {
      trig: "Trig",
      params: { attack, decay, trigger: { value: "trig", options: ["trig", "gate"], label: "Trig" } },
      settings: { trigger: ["gated", (v) => (v === "gate" ? 1 : 0)] },
    });
  }

  _createAHDEnv(id) {
    const { attack, decay } = ADSR_PARAMS();
    return this._envelope(id, "AHDEnv", {
      trig: "Trig",
      mods: ["AttackMod", "HoldMod", "DecayMod"],
      params: { attack, hold: envelopeTime(0.015, "Hold"), decay },
    });
  }

  _createMultiEnv(id) {
    const knob = (value, label) => ({ value, min: 0, max: 1, label });
    return this._envelope(id, "MultiEnv", {
      params: {
        l1: knob(1, "L1"), l2: knob(45 / 128, "L2"), l3: knob(0.5, "L3"), l4: knob(0, "L4"),
        t1: envelopeTime(0.0005, "T1"), t2: envelopeTime(MULTI_TIME, "T2"), t3: envelopeTime(MULTI_TIME, "T3"),
        t4: envelopeTime(MULTI_TIME, "T4"), t5: envelopeTime(0.0005, "T5"),
        sustainAt: { value: 3, min: 0, max: 4, label: "Sustain" },
        segments: { value: "unilin", options: SEGMENTS, label: "Curve" },
      },
      settings: { segments: ["segments", (v) => Math.max(0, SEGMENTS.indexOf(v))] },
    });
  }

  _createEnvFollower(id) {
    const node = new AudioWorkletNode(this.ctx, "follower-processor", { channelCount: 1, channelCountMode: "explicit" });
    const input = this._gain(1);
    const out = this._gain(1);
    input.connect(node);
    node.connect(out);
    const time = (name, value, max, label) => {
      const audioParam = node.parameters.get(name);
      audioParam.value = value;
      return { value, min: value, max, taper: "log", audioParam, label };
    };
    const params = { attack: time("attack", 0.0005, 0.7676, "Atk"), release: time("release", 0.04, 3.26, "Rel") };
    params.release.value = 0.08;
    params.release.audioParam.value = 0.08;
    return { id, type: "EnvFollower", node, outputNode: out, outputs: { Out: out }, inputs: { In: input }, _nodes: [input, node, out], params };
  }

  // One processor serves the whole group (see lfo-processor.js). `settings` are
  // params that need a number made of them before they reach it.
  _lfo(id, type, kind, inputs, params, settings = {}) {
    const { node, jacks } = this._triggered("lfo-processor", inputs.length, 1, { kind });
    const out = this._gain(1);
    node.connect(out);
    const meter = this.ctx.createAnalyser();
    meter.fftSize = 32;
    out.connect(meter);
    const samples = new Float32Array(32);
    const at = (name) => node.parameters.get(name);
    if (params.amount) params.amount.audioParam = out.gain;
    const mod = {
      id, type, node, outputNode: out,
      outputs: { Out: out },
      inputs: Object.fromEntries(inputs.map((name, k) => [name, jacks[k]]).filter(([name]) => name)),
      _nodes: [node, ...jacks, out, meter],
      _restarts: true,
      _settings: new Map(Object.entries(settings).map(([key, [name, number]]) => [key, [at(name), number]])),
      // What the light over the output shows.
      isHigh: () => {
        meter.getFloatTimeDomainData(samples);
        return samples[31] > 0;
      },
      params,
    };
    mod._settings.forEach((_, key) => this._applySetting(mod, key));
    return mod;
  }

  // Mono makes the LFOs of all voices one: the lead's plays in each of them, and
  // hears the resets and clocks of them all.
  _updateMono(mod) {
    const leads = this._lead?.modules.get(mod.id);
    const on = mod.params.mono.value === "on";
    if (!leads || on === !!mod._sharing) return;
    const [from, to] = on ? [mod.node, leads.node] : [leads.node, mod.node];
    from.disconnect(mod.outputNode);
    to.connect(mod.outputNode);
    ["Rst", "Clk"].filter((jack) => mod.inputs[jack]).forEach((jack) => {
      if (on) mod.inputs[jack].connect(leads.inputs[jack]);
      else mod.inputs[jack].disconnect(leads.inputs[jack]);
    });
    mod._sharing = on;
  }

  _applySetting(mod, key) {
    const [target, number] = mod._settings.get(key);
    target.setValueAtTime(number(mod.params[key].value), this.ctx.currentTime);
  }

  // The rate of an LFO comes from a pitch processor, as an oscillator's does.
  _tuneLfo(mod, pitch, baseFreq, hz = pitch.hz) {
    hz.connect(mod.node.parameters.get("frequency"));
    mod._nodes.push(...pitch.nodes);
    Object.assign(mod, this._tuning(pitch, baseFreq));
    this._retune(mod);
    return mod;
  }

  _phaseParam() {
    return { value: 0, min: -180, max: 177.1875, label: "Phase" };
  }

  // LFOA, LFOB and LFO, which is the manual's LFOC.
  _createMasterLfo(id, type) {
    const wave = type === "LFOB" ? {
      phase: this._phaseParam(),
      pulseWidth: { value: 0.5, min: 0.01, max: 0.99, label: "PW" },
    } : {
      waveform: { value: "sine", options: LFO_WAVES, label: "Wave" },
      ...(type === "LFOA" ? { phase: this._phaseParam() } : {}),
      amount: { value: 1, min: 0, max: 1, label: "Amt" },
    };
    const mod = this._lfo(id, type, "wave", [type === "LFO" ? null : "Rst", type === "LFOB" ? "PwMod" : null], {
      speed: { value: 64, min: 0, max: 127, label: "Rate" },
      range: { value: "lo", options: ["hi", "lo", "sub"], label: "Range" },
      mono: monoParam(),
      ...wave,
    }, LFO_SETTINGS(wave));
    const pitch = this._pitch(1);
    this._tuneLfo(mod, pitch, ({ speed, range }) => masterRate(speed.value, range.value));
    mod.inputs.RateMod = pitch.node;
    if (type === "LFOB") {
      mod.node.parameters.get("wave").value = LFO_WAVES.indexOf("square");
      mod.inputs.PwMod.gain.value = PULSE_TRAVEL;
      mod._modTargets.add(mod.inputs.PwMod);
    }
    if (type !== "LFO") {
      mod._kbt = this._trackingInput(pitch.node);
      mod._kbt.gain.value = 0;
      mod.params.kbt = { value: 0, min: 0, max: 2, audioParam: mod._kbt.gain, label: "KBT" };
      mod._nodes.push(mod._kbt);
    }
    // Five octaves up, where a slave oscillator follows and a slave LFO expects it.
    const up = this.ctx.createConstantSource();
    up.offset.value = 60 / 64;
    up.start();
    up.connect(pitch.slv);
    mod._nodes.push(up);
    mod.outputs.Slv = pitch.slv;
    return mod;
  }

  // The five slave LFOs and the two random generators that take a master.
  _createSlaveLfo(id, type) {
    const wave = type === "LFOSlvA" ? { waveform: { value: "sine", options: LFO_WAVES, label: "Wave" }, phase: this._phaseParam(), mono: monoParam() } : {};
    const fixed = SLAVE_WAVES[type];
    const mod = this._lfo(id, type, fixed || type === "LFOSlvA" ? "wave" : type, [type === "LFOSlvA" ? "Rst" : null], {
      speed: { value: 64, min: 0, max: 127, label: "Rate" },
      unit: { value: "ratio", options: ["ratio", "rate"], label: "Unit" },
      ...wave,
      ...(type === "RandomGen" ? { amount: { value: 1, min: 0, max: 1, label: "Amt" } } : {}),
    }, LFO_SETTINGS(wave));
    if (fixed) mod.node.parameters.get("wave").value = LFO_WAVES.indexOf(fixed);
    const pitch = this._pitch(1, SLAVE_LIMIT);
    mod.inputs.Mst = pitch.node;
    mod._mastered = false;
    // A grey cable brings a pitch. Any other signal is a rate in Hz, held to 128
    // units, and the pitch then has to keep out of it.
    const grey = this._gain(1);
    pitch.hz.connect(grey);
    const input = this._gain(0.5);
    const held = this._waveShaper(new Float32Array([-1, 1]));
    const ratio = this._gain(SIGNAL_TOP);
    input.connect(held);
    held.connect(ratio);
    ratio.connect(mod.node.parameters.get("frequency"));
    mod._nodes.push(grey, input, held, ratio);
    mod._byHz = { input, grey, ratio };
    return this._tuneLfo(mod, pitch, ({ speed }) => (
      mod._mastered ? (slaveRatio(speed.value) * E4_FREQ) / 32 : masterRate(speed.value, "lo")
    ), grey);
  }

  // No signal at Mst would mean E4, so a slave LFO has to know there is no cable.
  _updateMastered(mod) {
    if (mod._mastered === undefined) return;
    const cables = this.connections.filter((c) => c.toId === mod.id && c.toPort === "Mst");
    mod._mastered = cables.length > 0;
    mod._byHz.grey.gain.setValueAtTime(cables.some((c) => c.fromPort !== "Slv") ? 0 : 1, this.ctx.currentTime);
    this._retune(mod);
  }

  _createRndPulsGen(id) {
    return this._lfo(id, "RndPulsGen", "RndPulsGen", [null], {
      density: { value: 64, min: 0, max: 127, label: "Density" },
    }, { density: ["frequency", pulseRate] });
  }

  _createClkRndGen(id) {
    return this._lfo(id, "ClkRndGen", "ClkRndGen", ["Clk"], {
      mono: monoParam(),
      colored: { value: "off", options: ["off", "on"], label: "Col" },
    }, { colored: ["colored", (v) => (v === "on" ? 1 : 0)] });
  }

  _createPatternGen(id) {
    const whole = (v) => v;
    return this._lfo(id, "PatternGen", "PatternGen", ["Clk", "Rst", "PatMod"], {
      pattern: { value: 0, min: 0, max: 127, label: "Pattern" },
      bank: { value: 0, min: 0, max: 127, label: "Bank" },
      steps: { value: 16, min: 1, max: 128, label: "Steps" },
      delta: { value: "high", options: ["high", "low"], label: "Delta" },
      mono: monoParam(),
    }, { pattern: ["pattern", whole], bank: ["bank", whole], steps: ["steps", whole], delta: ["low", (v) => (v === "low" ? 1 : 0)] });
  }

  _createClkGen(id) {
    const { node, jacks: [reset] } = this._triggered("clock-processor", 1, 3);
    const [clk24, clk4, sync] = this._split(node, 3);
    const slv = this.ctx.createConstantSource();
    slv.offset.value = clockPitch(120);
    slv.start();
    return {
      id, type: "ClkGen", node, outputNode: clk24,
      outputs: { Clk24: clk24, Clk4: clk4, Sync: sync, Slv: slv },
      inputs: { Reset: reset },
      _nodes: [node, reset, clk24, clk4, sync, slv],
      _slv: slv,
      _on: node.parameters.get("active"),
      params: {
        bpm: { value: 120, min: 24, max: 214, audioParam: node.parameters.get("bpm"), label: "BPM" },
        active: { value: "on", options: ["on", "off"], label: "Active" },
      },
    };
  }

  // The clock of the whole patch: its own, or that of a MIDI device, which
  // midiClock.js follows. Active is only ever the device's.
  _createMIDIGlobal(id) {
    const { node } = this._triggered("midi-clock-processor", 0, 2);
    const [clock, sync] = this._split(node, 2);
    const active = this.ctx.createConstantSource();
    active.offset.value = this.midiClock.playing ? 1 : 0;
    active.start();
    const at = (name) => node.parameters.get(name);
    const mod = {
      id, type: "MIDIGlobal", node, outputNode: clock,
      outputs: { Clock: clock, Sync: sync, Active: active },
      inputs: {},
      _nodes: [node, clock, sync, active],
      _on: at("active"),
      _settings: new Map([["source", [at("external"), (v) => (v === "Ext" ? 1 : 0)]]]),
      params: {
        source: { value: "Int", options: ["Int", "Ext"], label: "Source" },
        bpm: { value: 120, min: 24, max: 214, audioParam: at("bpm"), label: "BPM" },
        syncEvery: { value: 4, min: 1, max: 32, audioParam: at("sync"), label: "Sync" },
      },
    };
    mod.hearClock = (event) => {
      if (event.type === "active") {
        this._turnGate(active, event.on ? 1 : 0);
        return;
      }
      // A sleeping processor would send them all at once when it wakes.
      if (mod.params.source.value !== "Ext" || this.ctx.state === "suspended") return;
      const every = Math.round(mod.params.syncEvery.value) * 24;
      node.port.postMessage(event.position !== null && event.position % every === 0);
    };
    return mod;
  }

  // A patch being loaded holds its clocks until every cable is in place, and
  // then starts them on one beat, with every sequence at step 1.
  holdClocks() {
    this.modules.forEach((mod) => {
      if (mod._on) this._setClock(mod, 0);
    });
  }

  _setClock(clock, on) {
    const now = this.ctx.currentTime;
    clock._on.cancelScheduledValues(now); // startClocks may still have a start to come
    clock._on.setValueAtTime(on, now);
  }

  startClocks() {
    const at = this.ctx.currentTime + CLOCK_START;
    this.modules.forEach((mod) => {
      if (mod._on && (mod.params.active?.value ?? "on") === "on") mod._on.setValueAtTime(1, at);
      if (mod._rows) {
        mod.node.port.postMessage("reset");
        mod._currentStep = 0;
      }
      // Each voice has LFOs of its own, which do not run together (manual, page 44).
      if (mod._restarts) mod.node.port.postMessage(this._lead ? "scatter" : "reset");
    });
  }

  // ── Control Modifiers ────────────────────────────────────────────────────

  // One processor does what plain gains cannot (see control-processor.js);
  // `type` picks which. `knobs` are params that drive its own ones by name.
  _control(id, type, inputs, knobs = {}) {
    const { node, jacks } = this._triggered("control-processor", inputs.length, 1, { kind: type });
    const out = this._gain(1);
    node.connect(out);
    Object.entries(knobs).forEach(([name, p]) => {
      p.audioParam = node.parameters.get(name === "partialRange" ? "span" : name);
      p.audioParam.setValueAtTime(p.value, this.ctx.currentTime);
    });
    return {
      id, type, node, outputNode: out,
      outputs: { Out: out },
      inputs: Object.fromEntries(inputs.map((name, k) => [name, jacks[k]])),
      _nodes: [node, ...jacks, out],
      params: knobs,
    };
  }

  _createPortamentoA(id) {
    const mod = this._control(id, "PortamentoA", ["In", "On"], { time: { value: 0.1, min: 0.0053, max: 1.355, taper: "log", label: "Time" } });
    mod.params.level = { value: 1, min: 0, max: 1, audioParam: mod.outputNode.gain, label: "Level" };
    mod._gated = mod.node.parameters.get("gated");
    return mod;
  }

  // PortamentoA's On counts only while a cable is in it (manual p. 169).
  // Without a cable at Amp an envelope is at its full level.
  _updateAmped(mod) {
    if (!mod._amped) return;
    const patched = this.connections.some((c) => c.toId === mod.id && c.toPort === "Amp");
    mod._amped.setValueAtTime(patched ? 1 : 0, this.ctx.currentTime);
  }

  _updateGated(mod) {
    if (!mod._gated) return;
    const patched = this.connections.some((c) => c.toId === mod.id && c.toPort === "On");
    mod._gated.setValueAtTime(patched ? 1 : 0, this.ctx.currentTime);
  }

  _createKeyQuant(id) {
    const mod = this._control(id, "KeyQuant", ["In"], { span: { value: 64, min: 0, max: 64, label: "Range" } });
    KEY_PARAMS.forEach((key) => { mod.params[key] = { value: "off", options: ["off", "on"], label: key.slice(3) }; });
    mod.params.cont = { value: "off", options: ["off", "on"], label: "Cont" };
    mod._keys = mod.node.parameters.get("keys");
    mod._even = mod.node.parameters.get("even");
    return mod;
  }

  _createNoteVelScal(id) {
    return this._control(id, "NoteVelScal", ["Vel", "Note"], {
      velSens: { value: 0, min: 0, max: 1, label: "Vel Sens" },
      lGain: { value: 0, min: -24, max: 24, label: "L Gain" },
      brkPnt: { value: 64, min: 0, max: 127, label: "Brk Pnt" },
      rGain: { value: 0, min: -24, max: 24, label: "R Gain" },
    });
  }

  _createConstant(id) {
    const source = this.ctx.createConstantSource();
    source.offset.value = 0;
    source.start();
    return {
      id, type: "Constant", node: source, outputNode: source,
      outputs: { Out: source },
      inputs: {},
      _nodes: [source],
      _bias: source,
      params: {
        offset: { value: 0, min: -64, max: 64, label: "Value" },
        unipolar: { value: "off", options: ["off", "on"], label: "Uni" },
      },
    };
  }

  _createNoteScaler(id) {
    const amp = this._gain(0);
    return {
      id, type: "NoteScaler", node: amp, outputNode: amp,
      outputs: { Out: amp },
      inputs: { In: amp },
      _nodes: [amp],
      params: { span: { value: 0, min: 0, max: 64, label: "Range" } },
    };
  }

  _createControlMixer(id) {
    const sum = this._gain(1);
    const levels = [1, 2].map(() => this._gain(1));
    levels.forEach((level) => level.connect(sum));
    const onOff = (label) => ({ value: "off", options: ["off", "on"], label });
    return {
      id, type: "ControlMixer", node: sum, outputNode: sum,
      outputs: { Out: sum },
      inputs: { In1: levels[0], In2: levels[1] },
      _nodes: [sum, ...levels],
      _levels: levels,
      params: {
        lin: onOff("Lin"),
        inv1: onOff("Inv 1"),
        level1: { value: 1, min: 0, max: 1, label: "Level 1" },
        inv2: onOff("Inv 2"),
        level2: { value: 1, min: 0, max: 1, label: "Level 2" },
      },
    };
  }

  // ── Sequencers ───────────────────────────────────────────────────────────

  // `lengths` has an entry for each output: how long its gate stays up, or null
  // if it holds a value. `rows` reads the pattern for them from the module,
  // where the panel edits it.
  _sequencer(id, type, lengths, pattern, rows, params = {}) {
    const names = Object.keys(lengths);
    const { node, jacks: [clk, rst] } = this._triggered("sequencer-processor", 2, names.length, { lengths: Object.values(lengths) });
    const outs = this._split(node, names.length);
    const seq = {
      id, type, node, outputNode: outs[0],
      outputs: Object.fromEntries(names.map((name, k) => [name, outs[k]])),
      inputs: { Clk: clk, Rst: rst },
      _nodes: [node, clk, rst, ...outs],
      ...pattern,
      _rows: () => rows(seq),
      _currentStep: 0, // for the lights
      params: {
        steps: { value: 16, min: 1, max: 16, audioParam: node.parameters.get("steps"), label: "Steps" },
        ...params,
      },
    };
    node.port.onmessage = ({ data }) => { seq._currentStep = data; };
    this._sendPattern(seq);
    return seq;
  }

  _sendPattern(seq) {
    seq.node.port.postMessage(seq._rows());
  }

  _createEventSeq(id) {
    const pattern = { _triggers1: new Array(16).fill(false), _triggers2: new Array(16).fill(false) };
    return this._sequencer(id, "EventSeq", { Out1: EVENT_LENGTH, Out2: EVENT_LENGTH }, pattern,
      (seq) => [[...seq._triggers1], [...seq._triggers2]]);
  }

  _createCtrlSeq(id) {
    return this._sequencer(id, "CtrlSeq", { Out: null }, { _values: new Array(16).fill(0) },
      (seq) => [seq._values.map((v) => v / 64)]);
  }

  _createNoteSeq(id, type, params) {
    const pattern = {
      _pitchValues: [60,62,64,65,67,69,71,72,60,62,64,65,67,69,71,72],
      _gatePattern: new Array(16).fill(true),
    };
    return this._sequencer(id, type, { Note: null, Gate: NOTE_LENGTH }, pattern,
      (seq) => [seq._pitchValues.map(noteSignal), [...seq._gatePattern]], params);
  }

  // ── Level ────────────────────────────────────────────────────────────────

  // ── Logic ────────────────────────────────────────────────────────────────

  // One processor does all ten (see logic-processor.js); `type` picks which.
  _logic(id, type, inputs, outputs = ["Out"]) {
    const { node, jacks } = this._triggered("logic-processor", inputs.length, outputs.length, { kind: type });
    const outs = this._split(node, outputs.length);
    return {
      id, type, node, outputNode: outs[0],
      outputs: Object.fromEntries(outputs.map((name, k) => [name, outs[k]])),
      inputs: Object.fromEntries(inputs.map((name, k) => [name, jacks[k]])),
      _nodes: [node, ...jacks, ...outs],
      params: {},
    };
  }

  // The knob is at 12 o'clock at 138 ms (manual p. 175), so it turns by ratio.
  _createLogicTimer(id, type) {
    const mod = this._logic(id, type, ["In"]);
    mod.params.time = { value: 0.138, min: 0.001, max: 18, taper: "log", audioParam: mod.node.parameters.get("time"), label: "Time" };
    return mod;
  }

  _createLogicProc(id) {
    const mod = this._logic(id, "LogicProc", ["In1", "In2"]);
    mod._logicMode = mod.node.parameters.get("mode");
    mod.params.mode = { value: "and", options: LOGIC_MODES, label: "Mode" };
    return mod;
  }

  _createCompareLev(id) {
    const mod = this._logic(id, "CompareLev", ["A"]);
    mod.params.limit = { value: 0, min: -64, max: 64, audioParam: mod.node.parameters.get("limit"), label: "Level" };
    return mod;
  }

  _createClkDiv(id) {
    const mod = this._logic(id, "ClkDiv", ["Clk", "Rst"]);
    mod.params.divider = { value: 1, min: 1, max: 128, audioParam: mod.node.parameters.get("divider"), label: "Divider" };
    return mod;
  }

  _createAmplifier(id) {
    const gain = this.ctx.createGain();
    gain.gain.value = 0.8;
    return {
      id, type: "Amplifier", node: gain, outputNode: gain,
      outputs: { Out: gain },
      inputs: { In: gain },
      _nodes: [gain],
      params: {
        level: { value: 0.8, min: 0.25, max: 4, audioParam: gain.gain, label: "Amplification" },
      },
    };
  }

  _createGainControl(id) {
    // Spec §6.3 GainControl (VCA). Ctrl modulates gainNode.gain around a baseline level.
    // Unipolar toggle switches between ring-mod (bipolar Ctrl) and AM (unipolar Ctrl).
    const gainNode = this.ctx.createGain();
    gainNode.gain.value = 0.8;

    const ctrlIn = this.ctx.createGain();
    ctrlIn.gain.value = 1;

    // Bipolar path: ctrlIn → bipolarGate → gainNode.gain
    const bipolarGate = this.ctx.createGain();
    bipolarGate.gain.value = 1;
    ctrlIn.connect(bipolarGate);
    bipolarGate.connect(gainNode.gain);

    // Unipolar half path: ctrlIn → unipolarHalf (×0.5) → uniGate → gainNode.gain
    const unipolarHalf = this.ctx.createGain();
    unipolarHalf.gain.value = 0.5;
    const uniGate = this.ctx.createGain();
    uniGate.gain.value = 0;
    ctrlIn.connect(unipolarHalf);
    unipolarHalf.connect(uniGate);
    uniGate.connect(gainNode.gain);

    // Unipolar +0.5 bias: constant source through biasGate to gainNode.gain
    const biasSrc = this.ctx.createConstantSource();
    biasSrc.offset.value = 0.5;
    const biasGate = this.ctx.createGain();
    biasGate.gain.value = 0;
    biasSrc.connect(biasGate);
    biasGate.connect(gainNode.gain);
    biasSrc.start();

    return {
      id, type: "GainControl", node: gainNode, outputNode: gainNode,
      outputs: { Out: gainNode },
      inputs: { In: gainNode, Ctrl: ctrlIn },
      _nodes: [gainNode, ctrlIn, bipolarGate, unipolarHalf, uniGate, biasSrc, biasGate],
      _bipolarGate: bipolarGate,
      _uniGate: uniGate,
      _biasGate: biasGate,
      params: {
        level: { value: 0.8, min: 0, max: 4, audioParam: gainNode.gain, label: "Level" },
        unipolar: { value: "off", options: ["off", "on"], label: "Uni" },
      },
    };
  }

  _createMixer3(id) {
    const gain1 = this.ctx.createGain();
    const gain2 = this.ctx.createGain();
    const gain3 = this.ctx.createGain();
    const merger = this.ctx.createGain();
    gain1.gain.value = 0.5;
    gain2.gain.value = 0.5;
    gain3.gain.value = 0.5;
    gain1.connect(merger);
    gain2.connect(merger);
    gain3.connect(merger);
    return {
      id, type: "Mixer3", node: merger, outputNode: merger,
      outputs: { Out: merger },
      inputs: { In1: gain1, In2: gain2, In3: gain3 },
      _nodes: [gain1, gain2, gain3, merger],
      params: {
        level1: { value: 0.5, min: 0, max: 1, audioParam: gain1.gain, label: "Lvl 1" },
        level2: { value: 0.5, min: 0, max: 1, audioParam: gain2.gain, label: "Lvl 2" },
        level3: { value: 0.5, min: 0, max: 1, audioParam: gain3.gain, label: "Lvl 3" },
      },
    };
  }

  _createMixer8(id) {
    const gains = [];
    const merger = this.ctx.createGain();
    const inputs = {};
    const params = {};
    for (let i = 1; i <= 8; i++) {
      const g = this.ctx.createGain();
      g.gain.value = 0.5;
      g.connect(merger);
      gains.push(g);
      inputs[`In${i}`] = g;
      params[`level${i}`] = { value: 0.5, min: 0, max: 1, audioParam: g.gain, label: `Lvl ${i}` };
    }
    return {
      id, type: "Mixer8", node: merger, outputNode: merger,
      outputs: { Out: merger },
      inputs,
      _nodes: [...gains, merger],
      params,
    };
  }

  _createXFade(id) {
    const gainA = this.ctx.createGain();
    const gainB = this.ctx.createGain();
    const output = this.ctx.createGain();
    // Default: 50/50
    gainA.gain.value = 0.5;
    gainB.gain.value = 0.5;
    gainA.connect(output);
    gainB.connect(output);

    // FadeMod modulates the crossfade position. The fade knob sets the
    // intrinsic gains inversely (setParam: gainA = 1 - fade, gainB = fade), so
    // a CV at FadeMod must push them the same way: +CV adds to gainB and (via a
    // -1 inverter) subtracts from gainA, sweeping the balance bipolarly around
    // the knob centre. Unity pass-through here; the Type I input attenuator is
    // tracked separately as systemic finding S2.
    const fadeMod = this.ctx.createGain();
    fadeMod.gain.value = 1;
    const fadeModInv = this.ctx.createGain();
    fadeModInv.gain.value = -1;
    fadeMod.connect(gainB.gain);
    fadeMod.connect(fadeModInv);
    fadeModInv.connect(gainA.gain);

    return {
      id, type: "XFade", node: output, outputNode: output,
      outputs: { Out: output },
      inputs: { InA: gainA, InB: gainB, FadeMod: fadeMod },
      _nodes: [gainA, gainB, output, fadeMod, fadeModInv],
      _gainA: gainA, _gainB: gainB,
      params: {
        fade: { value: 0.5, min: 0, max: 1, label: "Fade" },
      },
    };
  }

  _createPanner(id) {
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = 0;
    const panMod = this._travel([panner.pan], 2);
    return {
      id, type: "Panner", node: panner, outputNode: panner,
      outputs: { Out: panner },
      inputs: { In: panner, PanMod: panMod },
      _nodes: [panner, panMod],
      _modTargets: new Set([panMod]),
      params: {
        pan: { value: 0, min: -1, max: 1, audioParam: panner.pan, label: "Pan" },
      },
    };
  }

  _gain(value) {
    const g = this.ctx.createGain();
    g.gain.value = value;
    return g;
  }

  // Fade runs from -1 (all to output 1) to 1 (all to output 2). Both are
  // silent at 12 o'clock, as in the manual.
  _createFade1to2(id) {
    const input = this._gain(1);
    const sides = [this._gain(0), this._gain(0)];
    sides.forEach((g) => input.connect(g));
    return {
      id, type: "Fade1to2", node: input, outputNode: sides[0],
      outputs: { Out1: sides[0], Out2: sides[1] },
      inputs: { In: input },
      _nodes: [input, ...sides],
      _sides: sides,
      params: { fade: { value: 0, min: -1, max: 1, label: "Fade" } },
    };
  }

  _createFade2to1(id) {
    const sides = [this._gain(0), this._gain(0)];
    const output = this._gain(1);
    sides.forEach((g) => g.connect(output));
    return {
      id, type: "Fade2to1", node: output, outputNode: output,
      outputs: { Out: output },
      inputs: { In1: sides[0], In2: sides[1] },
      _nodes: [...sides, output],
      _sides: sides,
      params: { fade: { value: 0, min: -1, max: 1, label: "Fade" } },
    };
  }

  // LevMult and LevAdd store the knob's position on its bipolar scale. Uni
  // changes only the scale it is read on (see unipolarValue), so pressing it
  // does not move the knob. Both start as the manual pictures them.
  _createLevMult(id) {
    const amp = this._gain(unipolarValue(1, 127) / 127);
    return {
      id, type: "LevMult", node: amp, outputNode: amp,
      outputs: { Out: amp },
      inputs: { In: amp },
      _nodes: [amp],
      params: {
        gain: { value: 1, min: -127, max: 127, label: "Gain" },
        unipolar: { value: "on", options: ["off", "on"], label: "Uni" },
      },
    };
  }

  _createLevAdd(id) {
    const sum = this._gain(1);
    const bias = this.ctx.createConstantSource();
    bias.offset.value = unipolarValue(0, 64) / 64;
    bias.connect(sum);
    bias.start();
    return {
      id, type: "LevAdd", node: sum, outputNode: sum,
      outputs: { Out: sum },
      inputs: { In: sum },
      _nodes: [sum, bias],
      _bias: bias,
      params: {
        offset: { value: 0, min: -64, max: 64, label: "Offset" },
        unipolar: { value: "on", options: ["off", "on"], label: "Uni" },
      },
    };
  }

  // With nothing patched in, On sends a steady +64 units. _idle feeds that
  // level in and is shut while the input has a cable (_updateIdle).
  _createOnOff(id) {
    const gate = this._gain(1);
    const idle = this._gain(1);
    const high = this.ctx.createConstantSource();
    high.offset.value = 1;
    high.connect(idle);
    idle.connect(gate);
    high.start();
    return {
      id, type: "OnOff", node: gate, outputNode: gate,
      outputs: { Out: gate },
      inputs: { In: gate },
      _nodes: [gate, idle, high],
      _idle: idle,
      params: { on: { value: "on", options: ["off", "on"], label: "On" } },
    };
  }

  _updateIdle(mod) {
    if (!mod._idle) return;
    const patched = this.connections.some((c) => c.toId === mod.id);
    mod._idle.gain.setValueAtTime(patched ? 0 : 1, this.ctx.currentTime);
  }

  _createSwitch4to1(id) {
    const output = this._gain(1);
    const levels = [1, 2, 3, 4].map(() => this._gain(1));
    const gates = levels.map((level, i) => {
      const gate = this._gain(i === 0 ? 1 : 0);
      level.connect(gate);
      gate.connect(output);
      return gate;
    });
    return {
      id, type: "Switch4to1", node: output, outputNode: output,
      outputs: { Out: output },
      inputs: Object.fromEntries(levels.map((g, i) => [`In${i + 1}`, g])),
      _nodes: [...levels, ...gates, output],
      _gates: gates,
      params: {
        select: { value: "1", options: ["1", "2", "3", "4"], label: "Input" },
        ...Object.fromEntries(levels.map((g, i) => [
          `level${i + 1}`, { value: 1, min: 0, max: 1, audioParam: g.gain, label: `Lvl ${i + 1}` },
        ])),
      },
    };
  }

  _createSwitch1to4(id) {
    const level = this._gain(1);
    const gates = [1, 0, 0, 0].map((open) => this._gain(open));
    gates.forEach((g) => level.connect(g));
    return {
      id, type: "Switch1to4", node: level, outputNode: gates[0],
      outputs: Object.fromEntries(gates.map((g, i) => [`Out${i + 1}`, g])),
      inputs: { In: level },
      _nodes: [level, ...gates],
      _gates: gates,
      params: {
        select: { value: "1", options: ["1", "2", "3", "4"], label: "Output" },
        level: { value: 1, min: 0, max: 1, audioParam: level.gain, label: "Level" },
      },
    };
  }

  // ── Effects ──────────────────────────────────────────────────────────────

  // InL plays on the left and InR on the right, but a cable in only one of them
  // plays on both sides (_updateSides). Each jack is two channels wide: with both
  // in use, InL gives its left channel and InR its right one. That is the whole
  // signal when it is mono, and keeps the place of one a Pan module has moved.
  _createOutput(id) {
    const gain = this._gain(1);
    const whole = this._gain(1);
    const sides = this._gain(0);
    const merger = this.ctx.createChannelMerger(2);
    const jacks = [0, 1].map((side) => {
      const jack = this._gain(1);
      jack.channelCount = 2;
      jack.channelCountMode = "explicit";
      const splitter = this.ctx.createChannelSplitter(2);
      jack.connect(whole);
      jack.connect(splitter);
      splitter.connect(merger, side, side);
      return { jack, splitter };
    });
    merger.connect(sides);
    whole.connect(gain);
    sides.connect(gain);
    return this._sending(id, "Output", { InL: jacks[0].jack, InR: jacks[1].jack }, gain, {
      _nodes: [...jacks.flatMap((j) => [j.jack, j.splitter]), whole, sides, merger],
      _outputWhole: whole,
      _outputSides: sides,
    }, { dest: { value: "1/2", options: ["1/2", "3/4", "CVA"], label: "Destination" } });
  }

  // What the output modules share: a level, and a stereo signal that leaves for
  // the speakers. They have no output jack, so the mute in connect() never
  // reaches them, and M needs a gain of its own.
  _sending(id, type, inputs, gain, parts, params = {}) {
    gain.gain.value = 0.5;
    const outputMuteGain = this._gain(1);
    gain.connect(outputMuteGain);
    outputMuteGain.connect(this.masterGain);
    return {
      id, type, node: gain, outputNode: null,
      outputs: {},
      inputs,
      ...parts,
      _nodes: [...parts._nodes, gain, outputMuteGain],
      _outputMuteGain: outputMuteGain,
      params: {
        ...params,
        level: { value: 0.5, min: 0, max: 1, audioParam: gain.gain, label: "Level" },
      },
    };
  }

  // A jack that is one channel wide, whatever goes in.
  _monoJack() {
    const jack = this._gain(1);
    jack.channelCount = 1;
    jack.channelCountMode = "explicit";
    return jack;
  }

  // Buses 1 and 3 are the left speaker, 2 and 4 the right one.
  _createOutput1(id) {
    const jack = this._monoJack();
    const merger = this.ctx.createChannelMerger(2);
    const gain = this._gain(1);
    jack.connect(merger, 0, 0);
    merger.connect(gain);
    return this._sending(id, "Output1", { In: jack }, gain, { _nodes: [jack, merger], _side: 0, _merger: merger }, {
      dest: { value: "1", options: ["1", "2", "3", "4", "CVA L", "CVA R"], label: "Dest" },
    });
  }

  _createOutput4(id) {
    const jacks = [0, 1, 2, 3].map(() => this._monoJack());
    const merger = this.ctx.createChannelMerger(2);
    const gain = this._gain(1);
    jacks.forEach((jack, k) => jack.connect(merger, 0, k % 2));
    merger.connect(gain);
    return this._sending(id, "Output4", Object.fromEntries(jacks.map((jack, k) => [`In${k + 1}`, jack])), gain, { _nodes: [...jacks, merger] });
  }

  // A stereo signal that modules share without a cable: "cva", from the output
  // modules to PolyAreaIn, and "mic", to AudioIn.
  _bus(name) {
    if (!this._buses[name]) {
      const bus = this._gain(name === "mic" ? HEADROOM : 1); // the loudest input reads 0 dB
      bus.channelCount = 2;
      bus.channelCountMode = "explicit"; // so a mono microphone is on both sides
      this._buses[name] = bus;
    }
    return this._buses[name];
  }

  // PolyAreaIn and AudioIn: the two sides of a bus, with a meter on each.
  _fromBus(id, type, name, finish) {
    const input = this._gain(1);
    this._bus(name).connect(input);
    const splitter = this.ctx.createChannelSplitter(2);
    input.connect(splitter);
    const sides = this._split(splitter, 2);
    const meters = sides.map((side) => this._levelMeter(side));
    const ends = sides.map(finish);
    const outs = ends.map((nodes) => nodes[nodes.length - 1]);
    return {
      id, type, node: input, outputNode: outs[0],
      outputs: { L: outs[0], R: outs[1] },
      inputs: {},
      _nodes: [input, splitter, ...sides, ...ends.flat(), ...meters.map((m) => m.meter)],
      _fromBus: name,
      peakLevels: () => meters.map((m) => m.peakLevel()),
      params: {},
    };
  }

  _createPolyAreaIn(id) {
    const mod = this._fromBus(id, "PolyAreaIn", "cva", (side) => {
      const down = this._gain(1 / HEADROOM);
      const clip = this.ctx.createWaveShaper();
      clip.curve = new Float32Array([-1, 1]); // straight up to 0 dB, and flat from there
      const up = this._gain(HEADROOM);
      side.connect(down);
      down.connect(clip);
      clip.connect(up);
      return [down, clip, up];
    });
    mod.params.boost = { value: "off", options: ["off", "on"], label: "+6dB" };
    return mod;
  }

  _createAudioIn(id) {
    return this._fromBus(id, "AudioIn", "mic", (side) => [side]);
  }

  // Send an output module's sound where its button says: the speakers, or the
  // bus to PolyAreaIn. The send to that bus is part of any loop it closes.
  _updateDest(mod) {
    const { value, options } = mod.params.dest;
    const dest = options.includes(value) ? value : options[0];
    if (mod.type === "Output1") {
      const side = options.indexOf(dest) % 2;
      if (side !== mod._side) {
        mod.inputs.In.disconnect(mod._merger, 0, mod._side);
        mod.inputs.In.connect(mod._merger, 0, side);
        mod._side = side;
      }
    }
    this._updateSides(mod);
    if (dest.startsWith("CVA") === !!mod._send) return;
    const out = mod._outputMuteGain;
    if (mod._send) {
      const { delay } = mod._send;
      if (delay) this._dropDelay(delay, out, this._bus("cva"));
      else out.disconnect(this._bus("cva"));
      mod._send = null;
      out.connect(this.masterGain);
      this._openLoops();
    } else {
      out.disconnect(this.masterGain);
      mod._send = { fromId: mod.id, fromPort: "", toId: CVA, toPort: "" };
      if (this._loops(mod._send)) mod._send.delay = this._loopDelay();
      this._join(mod._send);
    }
  }

  _updateSides(mod) {
    if (mod.type !== "Output") return;
    const used = (port) => this.connections.some((c) => c.toId === mod.id && c.toPort === port);
    const both = mod.params.dest.value === "CVA" || (used("InL") && used("InR"));
    mod._outputWhole.gain.setValueAtTime(both ? 0 : 1, this.ctx.currentTime);
    mod._outputSides.gain.setValueAtTime(both ? 1 : 0, this.ctx.currentTime);
  }

  _createDelay(id) {
    const input = this.ctx.createGain();
    const delay = this.ctx.createDelay(2.0);
    const feedback = this.ctx.createGain();
    const output = this.ctx.createGain();
    delay.delayTime.value = 0.35;
    feedback.gain.value = 0.4;
    output.gain.value = 0.6;
    input.connect(delay);
    delay.connect(feedback);
    feedback.connect(delay);
    input.connect(output);
    delay.connect(output);
    return {
      id, type: "Delay", node: input, outputNode: output,
      outputs: { Out: output },
      inputs: { In: input },
      _nodes: [input, delay, feedback, output],
      params: {
        time: { value: 0.35, min: 0.01, max: 2, audioParam: delay.delayTime, label: "Time" },
        feedback: { value: 0.4, min: 0, max: 0.95, audioParam: feedback.gain, label: "Fdbk" },
        mix: { value: 0.6, min: 0, max: 1, audioParam: output.gain, label: "Mix" },
      },
    };
  }

  _createShortDelay(id) {
    const input = this.ctx.createGain();
    const delay = this.ctx.createDelay(0.003);
    const feedback = this.ctx.createGain();
    const output = this.ctx.createGain();
    delay.delayTime.value = 0.001;
    feedback.gain.value = 0.3;
    output.gain.value = 0.7;
    const timeMod = this._travel([delay.delayTime], 0.00265);
    input.connect(delay);
    delay.connect(feedback);
    feedback.connect(delay);
    input.connect(output);
    delay.connect(output);
    return {
      id, type: "ShortDelay", node: input, outputNode: output,
      outputs: { Out: output },
      inputs: { In: input, TimeMod: timeMod },
      _nodes: [input, timeMod, delay, feedback, output],
      _delay: delay,
      _modTargets: new Set([timeMod]),
      params: {
        time: { value: 0.001, min: 0, max: 0.00265, audioParam: delay.delayTime, label: "Time" },
        feedback: { value: 0.3, min: 0, max: 0.95, audioParam: feedback.gain, label: "Fdbk" },
        mix: { value: 0.7, min: 0, max: 1, audioParam: output.gain, label: "Mix" },
      },
    };
  }

  // The dry signal on both sides, with a different detuned voice on each.
  _createChorus(id) {
    const input = this.ctx.createGain();
    const left = this._gain(1);
    const right = this._gain(1);
    const dry = this._gain(0.7);
    const wet = this._gain(0.5);
    const wet2 = this._gain(0.5);
    const delay1 = this.ctx.createDelay(0.05);
    delay1.delayTime.value = 0.015;
    const lfo1 = this.ctx.createOscillator();
    lfo1.type = "sine"; lfo1.frequency.value = 0.8;
    const lfoGain1 = this.ctx.createGain();
    lfoGain1.gain.value = 0.003;
    lfo1.connect(lfoGain1);
    lfoGain1.connect(delay1.delayTime);
    lfo1.start();
    const delay2 = this.ctx.createDelay(0.05);
    delay2.delayTime.value = 0.02;
    const lfo2 = this.ctx.createOscillator();
    lfo2.type = "sine"; lfo2.frequency.value = 1.1;
    const lfoGain2 = this.ctx.createGain();
    lfoGain2.gain.value = 0.003;
    lfo2.connect(lfoGain2);
    lfoGain2.connect(delay2.delayTime);
    lfo2.start();
    input.connect(dry); dry.connect(left); dry.connect(right);
    input.connect(delay1); delay1.connect(wet); wet.connect(left);
    input.connect(delay2); delay2.connect(wet2); wet2.connect(right);
    return {
      id, type: "Chorus", node: input, outputNode: left,
      outputs: { L: left, R: right },
      inputs: { In: input },
      _nodes: [input, left, right, dry, wet, wet2, delay1, delay2, lfo1, lfo2, lfoGain1, lfoGain2],
      _lfo2: lfo2, _lfoGain2: lfoGain2, _wet2: wet2,
      params: {
        rate: { value: 0.8, min: 0.1, max: 5, audioParam: lfo1.frequency, label: "Rate" },
        depth: { value: 0.003, min: 0, max: 0.01, audioParam: lfoGain1.gain, label: "Depth" },
        mix: { value: 0.5, min: 0, max: 1, audioParam: wet.gain, label: "Mix" },
      },
    };
  }

  _createShaper(id) {
    const input = this.ctx.createGain();
    const shaper = this.ctx.createWaveShaper();
    const output = this.ctx.createGain();
    output.gain.value = 0.8;

    // Generate initial curve (linear)
    const makeLinearCurve = () => {
      const n = 256;
      const curve = new Float32Array(n);
      for (let i = 0; i < n; i++) curve[i] = (2 * i) / (n - 1) - 1;
      return curve;
    };
    shaper.curve = makeLinearCurve();
    shaper.oversample = "2x";

    input.connect(shaper);
    shaper.connect(output);

    return {
      id, type: "Shaper", node: input, outputNode: output,
      outputs: { Out: output },
      inputs: { In: input },
      _nodes: [input, shaper, output],
      _shaper: shaper,
      params: {
        shape: { value: "linear", options: ["linear", "log1", "log2", "exp1", "exp2"], label: "Shape" },
        drive: { value: 1, min: 0.1, max: 10, label: "Drive" },
        level: { value: 0.8, min: 0, max: 1, audioParam: output.gain, label: "Level" },
      },
    };
  }

  // ── Audio modifiers ──────────────────────────────────────────────────────

  _waveShaper(curve, oversample = "none") {
    const shaper = this.ctx.createWaveShaper();
    shaper.curve = curve;
    shaper.oversample = oversample;
    return shaper;
  }

  // The amount a knob sets. A modulation input adds to it at `offset`.
  _amount(value) {
    const amount = this.ctx.createConstantSource();
    amount.offset.value = value;
    amount.start();
    return amount;
  }

  // fn of the amount, as a signal. Knob and modulation together stay inside
  // the knob's travel: a waveshaper holds its end values, and the half of the
  // table below 0 repeats fn(0).
  _amountTo(amount, fn) {
    const half = 512;
    const curve = Float32Array.from({ length: 2 * half + 1 }, (_, i) => fn(Math.max(0, i / half - 1)));
    const shaper = this._waveShaper(curve);
    amount.connect(shaper);
    return shaper;
  }

  // A line through (-1, a), (0, b) and (1, c), carried on past both ends. A
  // waveshaper reads only -1..1, so scale down on the way in: signals up to
  // BEND_RANGE times full level keep their shape.
  _bend(a, b, c) {
    const input = this._gain(1 / BEND_RANGE);
    const output = this._waveShaper(Float32Array.from([a, b, c], (v) => v * BEND_RANGE));
    input.connect(output);
    return { input, output };
  }

  // min(x, limit) is limit + min(0, x - limit); Sym then does the same upside
  // down. Built this way so the limit can be modulated at audio rate.
  _createClip(id) {
    const input = this._gain(1);
    const amount = this._amount(0.5);
    const limit = this._amountTo(amount, (k) => k);
    const minusLimit = this._gain(-1);
    limit.connect(minusLimit);

    const below = this._bend(-1, 0, 0);
    const top = this._gain(1);
    input.connect(below.input);
    minusLimit.connect(below.input);
    below.output.connect(top);
    limit.connect(top);

    const above = this._bend(0, 0, 1);
    const both = this._gain(1);
    top.connect(above.input);
    limit.connect(above.input);
    above.output.connect(both);
    minusLimit.connect(both);

    const output = this._gain(1);
    const gates = { off: this._gain(1), on: this._gain(0) };
    top.connect(gates.off);
    both.connect(gates.on);
    gates.off.connect(output);
    gates.on.connect(output);
    return {
      id, type: "Clip", node: input, outputNode: output,
      outputs: { Out: output },
      inputs: { In: input, ClipMod: amount.offset },
      _nodes: [input, amount, limit, minusLimit, below.input, below.output, top, above.input, above.output, both, gates.off, gates.on, output],
      _symGates: gates,
      params: {
        clip: { value: 0.5, min: 0, max: 1, audioParam: amount.offset, label: "Clip" },
        sym: { value: "off", options: ["off", "on"], label: "Sym" },
      },
    };
  }

  // Both shapers oversample, so the bend stays in step with the line it bends.
  _createOverdrive(id) {
    const amount = this._amount(0.5);
    const gain = this._amountTo(amount, driveGain);
    const blend = this._amountTo(amount, driveBlend);
    const drive = this._gain(0);
    const half = 1024;
    const line = this._waveShaper(Float32Array.from([-1, 0, 1]), "2x");
    const bend = this._waveShaper(Float32Array.from({ length: 2 * half + 1 }, (_, i) => driveBend(i / half - 1)), "2x");
    const bendLevel = this._gain(0);
    const output = this._gain(1);
    gain.connect(drive.gain);
    blend.connect(bendLevel.gain);
    drive.connect(line);
    drive.connect(bend);
    line.connect(output);
    bend.connect(bendLevel);
    bendLevel.connect(output);
    return {
      id, type: "Overdrive", node: drive, outputNode: output,
      outputs: { Out: output },
      inputs: { In: drive, DriveMod: amount.offset },
      _nodes: [amount, gain, blend, drive, line, bend, bendLevel, output],
      params: { overdrive: { value: 0.5, min: 0, max: 1, audioParam: amount.offset, label: "Overdrive" } },
    };
  }

  _createWaveWrapper(id) {
    // The table reaches FOLDS times full level after the gain. Every fold is a
    // corner at a whole number, so one point per whole number is exact.
    const FOLDS = 64;
    const amount = this._amount(0.5);
    const gain = this._amountTo(amount, (k) => wrapGain(k) / FOLDS);
    const drive = this._gain(0);
    const folder = this._waveShaper(Float32Array.from({ length: 2 * FOLDS + 1 }, (_, i) => fold(i - FOLDS)), "4x");
    gain.connect(drive.gain);
    drive.connect(folder);
    return {
      id, type: "WaveWrapper", node: drive, outputNode: folder,
      outputs: { Out: folder },
      inputs: { In: drive, WrapMod: amount.offset },
      _nodes: [amount, gain, drive, folder],
      params: { wrap: { value: 0.5, min: 0, max: 1, audioParam: amount.offset, label: "Wrap" } },
    };
  }

  _createQuantizer(id) {
    const input = this._gain(1);
    const output = this._gain(1);
    const mod = {
      id, type: "Quantizer", node: input, outputNode: output,
      outputs: { Out: output },
      inputs: { In: input },
      _nodes: [input, output],
      params: { bits: { value: QUANTIZER_OFF, min: 1, max: QUANTIZER_OFF, label: "Bits" } },
    };
    this._setBits(mod, QUANTIZER_OFF);
    return mod;
  }

  // A waveshaper's curve can only be set once, so a new resolution is a new one.
  _setBits(mod, bits) {
    if (mod._bits === bits) return;
    mod._bits = bits;
    const half = 32768;
    const off = !(bits < QUANTIZER_OFF);
    const next = this._waveShaper(off ? null : Float32Array.from({ length: 2 * half + 1 }, (_, i) => quantize(i / half - 1, bits)));
    if (mod._steps) {
      mod.node.disconnect(mod._steps);
      mod._steps.disconnect(mod.outputNode);
    }
    mod.node.connect(next);
    next.connect(mod.outputNode);
    mod._nodes = [...mod._nodes.filter((n) => n !== mod._steps), next];
    mod._steps = next;
  }

  // Every mode is a mix of the signal and its absolute value (DIODE_MIX).
  _createDiode(id) {
    const input = this._gain(1);
    const size = this._bend(1, 0, 1);
    const levels = DIODE_MIX.bypass.map((v) => this._gain(v));
    const output = this._gain(1);
    input.connect(levels[0]);
    input.connect(size.input);
    size.output.connect(levels[1]);
    levels.forEach((g) => g.connect(output));
    return {
      id, type: "Diode", node: input, outputNode: output,
      outputs: { Out: output },
      inputs: { In: input },
      _nodes: [input, size.input, size.output, ...levels, output],
      _levels: levels,
      params: { mode: { value: "bypass", options: ["bypass", "half", "full"], label: "Mode" } },
    };
  }

  // Starts on positive, as the manual pictures it.
  _createInvLevShift(id) {
    const amp = this._gain(0.5);
    const bias = this._amount(LEVEL_SHIFT.positive);
    const output = this._gain(1);
    amp.connect(output);
    bias.connect(output);
    return {
      id, type: "InvLevShift", node: amp, outputNode: output,
      outputs: { Out: output },
      inputs: { In: amp },
      _nodes: [amp, bias, output],
      _bias: bias,
      params: {
        inv: { value: "off", options: ["off", "on"], label: "Inv" },
        range: { value: "positive", options: ["bipolar", "negative", "positive"], label: "Range" },
      },
    };
  }

  // A module that is one processor. Inputs and outputs are in its order, params
  // carry its names, and `settings` are as in _lfo.
  _effect(id, type, processor, inputs, outputs, params, settings = {}) {
    const { node, jacks } = this._triggered(processor, inputs.length, outputs.length, { kind: type });
    const outs = outputs.map((_, k) => {
      const out = this._gain(1);
      node.connect(out, k);
      return out;
    });
    const at = (name) => node.parameters.get(name);
    Object.entries(params).forEach(([key, p]) => {
      if (settings[key]) return;
      p.audioParam = at(key);
      p.audioParam.value = p.value;
    });
    const mod = {
      id, type, node, outputNode: outs[0],
      outputs: Object.fromEntries(outputs.map((name, k) => [name, outs[k]])),
      inputs: Object.fromEntries(inputs.map((name, k) => [name, jacks[k]])),
      _nodes: [node, ...jacks, ...outs],
      _modTargets: new Set(jacks),
      _attenStart: 0, // the original's
      _settings: new Map(Object.entries(settings).map(([key, [name, number]]) => [key, [at(name), number]])),
      params,
    };
    mod._settings.forEach((_, key) => this._applySetting(mod, key));
    return mod;
  }

  _createDigitizer(id) {
    return this._effect(id, "Digitizer", "digitizer-processor", ["In", "RateMod"], ["Out"], {
      bits: { value: 12, min: 1, max: 12, label: "Bits" },
      sampleRate: { value: 1318.5, min: 32.703, max: 50180, taper: "log", label: "Rate" },
      quantOff: { value: "off", options: ["off", "on"], label: "Quant Off" },
      sampleOff: { value: "off", options: ["off", "on"], label: "Sample Off" },
    }, { quantOff: ["quantOff", isOn], sampleOff: ["sampleOff", isOn] });
  }

  _createPhaser(id) {
    const mod = this._effect(id, "Phaser", "phaser-processor", ["In", "FreqMod", "SpreadMod"], ["Out"], {
      speed: { value: 60, min: 0, max: 127, label: "Rate" },
      depth: { value: 0.5, min: 0, max: 1, label: "Depth" },
      lfo: { value: "on", options: ["off", "on"], label: "LFO" },
      frequency: { value: 1290, min: 100, max: 16000, taper: "log", label: "Freq" },
      feedback: { value: 0, min: -1, max: 1, label: "FeedBk" },
      peaks: { value: 6, min: 1, max: 6, label: "Peaks" },
      spread: { value: 0.5, min: 0, max: 1, label: "Spread" },
    }, { speed: ["rate", (v) => masterRate(v, "lo")], lfo: ["lfoOn", isOn] });
    const input = mod.inputs.In;
    const bypass = this._bypass(input, mod.outputs.Out);
    const { meter, peakLevel } = this._levelMeter(bypass.output);
    mod.outputNode = bypass.output;
    mod.outputs.Out = bypass.output;
    mod._nodes.push(bypass.output, bypass.wet, bypass.dry, meter);
    Object.assign(mod, { _bypass: bypass, peakLevel });
    mod.params.InAtten = { value: 1, min: 0, max: 1, audioParam: input.gain, label: "In Atn", curve: "I" };
    mod.params.bypass = bypass.param;
    return mod;
  }

  // Compressor and Expander, which differ in what they do to the gain. The
  // processor reports for the meter: how many dB down, and the light's state.
  _dynamics(id, type, params) {
    const button = (label) => ({ value: "off", options: ["off", "on"], label });
    const mod = this._effect(id, type, "dynamics-processor", ["InL", "InR", "Side"], ["L", "R"], {
      attack: { value: 0.0005, min: 0.0005, max: 0.7674, taper: "log", label: "Atk" },
      release: { value: 0.25, min: 0.125, max: 10.2, taper: "log", label: "Rel" },
      ...params,
      sideOn: button("Act"),
      monitor: button("Mon"),
      bypass: button("Bypass"),
    }, { sideOn: ["sideOn", isOn], monitor: ["monitor", isOn], bypass: ["bypass", isOn] });
    let last = { dB: 0, active: false };
    mod.node.port.onmessage = ({ data }) => { last = data; };
    mod.reduction = () => last;
    return mod;
  }

  _createCompressor(id) {
    return this._dynamics(id, "Compressor", {
      threshold: { value: -12, min: -30, max: THRESHOLD_OFF, label: "Thresh" },
      ratio: { value: 4, min: 1, max: 80, taper: "ratio", label: "Ratio" },
      reference: { value: 0, min: -30, max: 12, label: "Ref Lvl" },
      limiter: { value: 0, min: -12, max: THRESHOLD_OFF, label: "Limiter" },
    });
  }

  _createExpander(id) {
    return this._dynamics(id, "Expander", {
      threshold: { value: -60, min: EXPANDER_OFF, max: 0, label: "Thresh" },
      ratio: { value: 4, min: 1, max: 80, taper: "ratio", label: "Ratio" },
      gateLevel: { value: EXPANDER_OFF, min: EXPANDER_OFF, max: -12, label: "Gate" },
      gateHold: { value: 0, min: 0, max: 508, label: "Hold" },
    });
  }

  // The knob turns the carrier down as it turns the product up. Equal parts,
  // at 12 o'clock, are full AM; the product alone is RM.
  _createRingMod(id) {
    const input = this._gain(1);
    const amount = this._amount(0.5);
    const depth = this._amountTo(amount, (k) => k);
    const minusDepth = this._gain(-1);
    const carrier = this._gain(1);
    const product = this._gain(0);
    const wet = this._gain(0);
    const output = this._gain(1);
    depth.connect(minusDepth);
    minusDepth.connect(carrier.gain);
    depth.connect(wet.gain);
    input.connect(carrier);
    input.connect(product);
    product.connect(wet);
    carrier.connect(output);
    wet.connect(output);
    return {
      id, type: "RingMod", node: input, outputNode: output,
      outputs: { Out: output },
      inputs: { In: input, Mod: product.gain, DepthMod: amount.offset },
      _nodes: [input, amount, depth, minusDepth, carrier, product, wet, output],
      params: { depth: { value: 0.5, min: 0, max: 1, audioParam: amount.offset, label: "0/AM/RM" } },
    };
  }

  // ── I/O ──────────────────────────────────────────────────────────────────

  _createKeyboard(id) {
    // Note output: semitones from E4 on the signal scale (see units.js)
    const noteOut = this.ctx.createConstantSource();
    noteOut.offset.value = 0;
    noteOut.start();

    const bend = this.ctx.createConstantSource();
    bend.offset.value = 0;
    bend.start();
    bend.connect(noteOut.offset);

    // Gate output: ConstantSourceNode, 1 when key held, 0 when released
    const gateOut = this.ctx.createConstantSource();
    gateOut.offset.value = 0;
    gateOut.start();

    // Velocity output
    const velOut = this.ctx.createConstantSource();
    velOut.offset.value = 0;
    velOut.start();

    // Release velocity output
    const relVelOut = this.ctx.createConstantSource();
    relVelOut.offset.value = 0;
    relVelOut.start();

    const sounds = (note, source) => kbd._current?.note === note && kbd._current.source === source;
    const kbd = {
      id, type: "Keyboard", node: noteOut, outputNode: noteOut,
      outputs: { Note: noteOut, Gate: gateOut, Vel: velOut, RelVel: relVelOut },
      inputs: {},
      _nodes: [noteOut, bend, gateOut, velOut, relVelOut],
      _bend: bend,
      _current: null, // { note, source } of the key that sounds
      params: {
        octave: { value: 0, min: -2, max: 4, label: "Oct" },
        bend: { value: BEND_SEMITONES, min: 0, max: 24, label: "Bend" },
      },
      // Mute silences the outputs where they are patched. KBT has no cable, so
      // it has to look for itself.
      // An `exact` note, from MIDI, is not moved by Oct.
      playNote: (midiNote, { source = "keys", velocity = 0.8, exact = false } = {}) => {
        const signal = noteSignal(midiNote + (exact ? 0 : kbd.params.octave.value * 12));
        const now = this.ctx.currentTime;
        noteOut.offset.setValueAtTime(signal, now);
        velOut.offset.setValueAtTime(velocity, now);
        this._strikeGate(gateOut); // every key starts the envelopes
        kbd._current = { note: midiNote, source };
        if (!kbd._muted) this._trackKeyboard(id, signal);
      },
      // The key goes up. The note may last longer, while the pedal is down.
      keyUp: (midiNote, { source, release }) => {
        if (sounds(midiNote, source)) relVelOut.offset.setValueAtTime(release, this.ctx.currentTime);
      },
      releaseNote: (midiNote, source = "keys") => {
        if (!sounds(midiNote, source)) return;
        this._dropGate(gateOut);
        kbd._current = null;
      },
    };

    return kbd;
  }

  // Sources at 0 that a module sets as keys come in.
  _keyOutputs(id, type, names) {
    const outputs = Object.fromEntries(names.map((name) => {
      const source = this.ctx.createConstantSource();
      source.offset.value = 0;
      source.start();
      return [name, source];
    }));
    const nodes = Object.values(outputs);
    return { id, type, node: nodes[0], outputNode: nodes[0], outputs, inputs: {}, _nodes: nodes, params: {} };
  }

  // The latest key, with one gate from the first key down to the last one up.
  // `hearKey` gets what the tracker reports (see onKey) and the key's own name.
  _createKeyboardPatch(id) {
    const mod = this._keyOutputs(id, "KeyboardPatch", ["Note", "Gate", "Vel", "RelVel"]);
    const { Note, Gate, Vel, RelVel } = mod.outputs;
    const held = new Set();
    let latest = null;
    mod.hearKey = (event, key) => {
      const now = this.ctx.currentTime;
      if (event.type === "on") {
        Note.offset.setValueAtTime(noteSignal(event.note), now);
        Vel.offset.setValueAtTime(event.velocity, now);
        if (!held.size) this._strikeGate(Gate);
        held.add(key);
        latest = key;
      } else if (event.type === "up") {
        if (key === latest) RelVel.offset.setValueAtTime(event.release, now);
      } else if (held.delete(key) && !held.size) this._dropGate(Gate);
    };
    return mod;
  }

  // One note, whichever keys play it. Every strike starts the gate again.
  _createNoteDetect(id) {
    const mod = this._keyOutputs(id, "NoteDetect", ["Gate", "Vel", "RelVel"]);
    const { Gate, Vel, RelVel } = mod.outputs;
    const held = new Set();
    mod.params.note = { value: 60, min: 0, max: 127, label: "Note" };
    mod.hearKey = (event, key) => {
      const now = this.ctx.currentTime;
      if (event.type === "on") {
        if (event.note !== Math.round(mod.params.note.value)) return;
        Vel.offset.setValueAtTime(event.velocity, now);
        this._strikeGate(Gate);
        held.add(key);
      } else if (event.type === "up") {
        if (held.has(key)) RelVel.offset.setValueAtTime(event.release, now);
      } else if (held.delete(key) && !held.size) this._dropGate(Gate);
    };
    mod._letGo = () => {
      this._dropGate(Gate);
      held.clear();
    };
    return mod;
  }

  _createKeybSplit(id) {
    const { node, jacks } = this._triggered("split-processor", 3, 3);
    const outs = this._split(node, 3);
    const limit = (name, value, label) => ({ value, min: 0, max: 127, audioParam: node.parameters.get(name), label });
    return {
      id, type: "KeybSplit", node, outputNode: outs[0],
      outputs: { Note: outs[0], Gate: outs[1], Vel: outs[2] },
      inputs: { NoteIn: jacks[0], GateIn: jacks[1], VelIn: jacks[2] },
      _nodes: [node, ...jacks, ...outs],
      params: { lower: limit("lower", 0, "Lower"), upper: limit("upper", 127, "Upper") },
    };
  }

  // ── Connection Management ────────────────────────────────────────────────

  connect(fromId, fromPort, toId, toPort) {
    const fromMod = this.modules.get(fromId);
    const toMod = this.modules.get(toId);
    if (!fromMod || !toMod) return false;
    // Duplicate-tuple guard: Web Audio collapses a second connect() between
    // the same node pair into one edge, so a second identical cable would be
    // pure UI — and removing either one would silently sever audio for both
    // (disconnect() drops the single edge and filters every matching tuple).
    // Reject up front so the UI and the graph can't diverge.
    if (this.connections.some(
      (c) => c.fromId === fromId && c.fromPort === fromPort && c.toId === toId && c.toPort === toPort
    )) return false;
    // Own-property port resolution: patch files are untrusted, and a hostile
    // port name like "toString" resolves truthy through the prototype chain
    // on a bare lookup — sailing past the !outputNode/!inputNode guard whose
    // job is rejecting unknown ports.
    const outputNode = Object.prototype.hasOwnProperty.call(fromMod.outputs, fromPort)
      ? fromMod.outputs[fromPort] : undefined;
    const inputNode = this._jackFor(toMod, toPort, fromPort);

    // Grey cables carry a pitch that only another module's Mst input can read.
    if (fromPort === "Slv" && toPort !== "Mst") return false;

    if (!outputNode || !inputNode) return false;

    try {
      // Mute stops a module's sound, not the pitch its slaves follow.
      if (fromPort !== "Slv") this._getOrCreateMuteGain(fromMod, fromPort, outputNode);
      const cable = { fromId, fromPort, toId, toPort };
      if (this._loops(cable)) cable.delay = this._loopDelay();
      this._join(cable);
      this.connections.push(cable);
      this._updateIdle(toMod);
      this._updateSides(toMod);
      this._updateGated(toMod);
      this._updateAmped(toMod);
      this._updateMastered(toMod);

      return true;
    } catch (e) {
      console.error("Connection error:", e);
      return false;
    }
  }

  disconnect(fromId, fromPort, toId, toPort) {
    const fromMod = this.modules.get(fromId);
    const toMod = this.modules.get(toId);
    if (!fromMod || !toMod) return;

    // Own-property port resolution — mirror connect()'s guard so hostile
    // port names from a patch file can't resolve through the prototype chain.
    const outputNode = Object.prototype.hasOwnProperty.call(fromMod.outputs, fromPort)
      ? fromMod.outputs[fromPort] : undefined;
    const inputNode = this._jackFor(toMod, toPort, fromPort);
    if (!outputNode || !inputNode) return;

    // The per-port mute gain owns the downstream edges, so disconnect against it
    // (not the raw outputNode) when one exists.
    const sourceNode = fromMod._muteGains?.[fromPort] || outputNode;
    const delay = this.connections.find(
      (c) => c.fromId === fromId && c.fromPort === fromPort && c.toId === toId && c.toPort === toPort
    )?.delay;
    try {
      if (delay) this._dropDelay(delay, sourceNode, inputNode);
      else sourceNode.disconnect(inputNode);
    } catch (e) {
      if (e.name !== "InvalidAccessError") {
        console.error("AudioEngine.disconnect: unexpected error", e);
      }
    }

    this.connections = this.connections.filter(
      (c) => !(c.fromId === fromId && c.fromPort === fromPort && c.toId === toId && c.toPort === toPort)
    );

    this._openLoops();

    this._updateIdle(toMod);
    this._updateSides(toMod);
    this._updateGated(toMod);
    this._updateAmped(toMod);
    this._updateMastered(toMod);
  }

  // The node behind an input. At Mst a slave LFO has one for a grey cable and one
  // for any other, and a slave oscillator only takes the grey one.
  _jackFor(mod, port, fromPort) {
    if (port === "Mst" && fromPort !== "Slv") return mod._byHz?.input;
    return Object.prototype.hasOwnProperty.call(mod.inputs, port) ? mod.inputs[port] : undefined;
  }

  // Whether what a cable carries can come back to it along the other cables. A
  // Slv output only depends on its module's pitch inputs, any other on them all.
  // A loop that already has a delay in it does not count.
  _loops(cable) {
    const bus = [...this.modules.values()].filter((m) => m._fromBus === "cva").map((m) => ({ fromId: CVA, fromPort: "", toId: m.id, toPort: "" }));
    const cables = [...[...this.connections, ...this._sends(), ...bus].filter((c) => c !== cable && !c.delay), cable];
    const reached = new Set([cable]);
    for (const { toId, toPort } of reached) { // grows while it runs
      const onward = cables.filter((c) => c.fromId === toId && (c.fromPort !== "Slv" || /^(Pitch|Mst|RateMod)/.test(toPort)));
      if (onward.includes(cable)) return true;
      onward.forEach((c) => reached.add(c));
    }
    return false;
  }

  // The output modules that send to PolyAreaIn, each as a cable to the bus.
  _sends() {
    return [...this.modules.values()].flatMap((m) => m._send || []);
  }

  // Where a cable, or a send to the bus, starts and ends.
  _endsOf({ fromId, fromPort, toId, toPort }) {
    const from = this.modules.get(fromId);
    if (toId === CVA) return [from._outputMuteGain, this._bus("cva")];
    return [from._muteGains?.[fromPort] || from.outputs[fromPort], this._jackFor(this.modules.get(toId), toPort, fromPort)];
  }

  _join(cable) {
    const [source, input] = this._endsOf(cable);
    if (cable.delay) {
      source.connect(cable.delay.input);
      cable.delay.output.connect(input);
    }
    else source.connect(input);
  }

  // Web Audio silences a loop that has no delay in it, so the cable that closes
  // one goes through a short delay. It also clips at the headroom there, as the
  // original does, or feedback that gains level each time round would never stop.
  _loopDelay() {
    const input = this._gain(1 / HEADROOM);
    const clip = this.ctx.createWaveShaper(); // holds what comes in to -1..1
    clip.curve = new Float32Array([-1, 1]);
    const up = this._gain(HEADROOM);
    const output = this.ctx.createDelay(1);
    output.delayTime.value = LOOP_DELAY / this.ctx.sampleRate;
    input.connect(clip).connect(up).connect(output);
    return { input, up, output };
  }

  _dropDelay({ input, up, output }, source, target) {
    source.disconnect(input);
    up.disconnect(output);
    output.disconnect(target);
  }

  // Give cables that are no longer part of a loop their direct connection back.
  _openLoops() {
    [...this.connections, ...this._sends()].forEach((c) => {
      if (!c.delay || this._loops(c)) return;
      const [source, input] = this._endsOf(c);
      this._dropDelay(c.delay, source, input);
      delete c.delay;
      this._join(c);
    });
  }

  removeModule(id) {
    const mod = this.modules.get(id);
    if (!mod) return;
    if (!this._lead) this.keys.forget(`piano:${id}:`); // the piano goes, and cannot let go of its keys itself
    // Disconnect everything
    const toRemove = this.connections.filter((c) => c.fromId === id || c.toId === id);
    toRemove.forEach((c) => this.disconnect(c.fromId, c.fromPort, c.toId, c.toPort));
    if (mod._sharing) {
      mod.params.mono.value = "off";
      this._updateMono(mod); // the lead's plays on in the other voices
    }
    // Stop and disconnect all internal nodes
    const nodes = mod._nodes || [mod.node, mod.outputNode].filter(Boolean);
    nodes.forEach((n) => {
      try { if (n.stop) n.stop(); } catch (e) {}
      try { n.disconnect(); } catch (e) {}
      // Processors with something to stop run until they are told to.
      if (n.port) n.port.postMessage("stop");
    });
    this.modules.delete(id);
    if (mod._fromBus) this._bus(mod._fromBus).disconnect(mod.node);
    if (!this._lead && mod.type === "AudioIn" && ![...this.modules.values()].some((m) => m.type === "AudioIn")) this.mic.stop();
    if (mod._kbt) this._keyboard.disconnect(mod._kbt);
    if (this._keyboardId === id) this._trackKeyboard(null, 0);
    else if (mod.type === "Keyboard") this._updateBend();
  }

  // Before another patch opens. A load that failed can leave modules behind that
  // the canvas does not show, so this goes by the engine's own list.
  clear() {
    [...this.modules.keys()].forEach((id) => this.removeModule(id));
    if (this._keyboard) this._trackKeyboard(null, 0);
    if (!this._lead) this.mic.stop();
  }

  getScopeData() {
    if (!this.analyser) return new Float32Array(256);
    this.analyser.getFloatTimeDomainData(this.scopeData);
    return this.scopeData;
  }

  setParam(moduleId, paramName, value) {
    const mod = this.modules.get(moduleId);
    // Own-property guard: a name like "__proto__" or "toString" passes a bare
    // truthiness check by resolving through the prototype chain, and `p.value`
    // below would then write onto Object.prototype or a shared built-in.
    // Patch files are the untrusted caller here.
    if (!mod || !Object.prototype.hasOwnProperty.call(mod.params, paramName)) return;
    const p = mod.params[paramName];
    // Finiteness guard: for numeric params, coerce with Number() and fall back
    // to the current value when non-finite, then clamp into [min,max] when both
    // are defined. Hardens every downstream branch against a setValueAtTime(NaN)
    // throw from a garbage value. Enum/string params (non-numeric) pass through.
    if (typeof value !== "string" || typeof p.value === "number") {
      const num = Number(value);
      if (!Number.isFinite(num)) {
        value = p.value;
      } else {
        let clamped = num;
        if (typeof p.min === "number" && typeof p.max === "number") {
          clamped = Math.max(p.min, Math.min(p.max, clamped));
        }
        value = clamped;
      }
    }
    const before = p.value;
    p.value = value;
    if (p.audioParam) {
      const audioValue = p.curve ? applyAttenuatorCurve(value, p.min, p.max, p.curve) : value;
      p.audioParam.setValueAtTime(audioValue, this.ctx.currentTime);
    }
    if (mod.type === "Keyboard" && paramName === "bend") this._updateBend();
    // On most oscillators KBT is a button. A knob drives the gain itself.
    if (mod._kbt && paramName === "kbt" && !p.audioParam) mod._kbt.gain.setValueAtTime(value === "on" ? 1 : 0, this.ctx.currentTime);
    // Another key from here on. A drag also reports values that round to the same.
    if (mod.type === "NoteDetect" && paramName === "note" && Math.round(before) !== Math.round(value)) mod._letGo();
    if (paramName === "dest") this._updateDest(mod);
    if (paramName === "mono") this._updateMono(mod);
    if (mod.type === "PolyAreaIn" && paramName === "boost") mod.node.gain.setValueAtTime(value === "on" ? 2 : 1, this.ctx.currentTime);
    // Handle Chorus cross-updates
    if (mod.type === "Chorus" && paramName === "rate") {
      mod._lfo2.frequency.setValueAtTime(value * 1.375, this.ctx.currentTime);
    }
    if (mod.type === "Chorus" && paramName === "depth") {
      mod._lfoGain2.gain.setValueAtTime(value, this.ctx.currentTime);
    }
    if (mod.type === "Chorus" && paramName === "mix") {
      mod._wet2.gain.setValueAtTime(value, this.ctx.currentTime);
    }
    // Handle waveform changes
    if (paramName === "waveform" || paramName === "filterType") {
      if (mod.node && mod.node.type !== undefined) {
        mod.node.type = value;
      }
    }
    if (mod.type === "FilterE" && paramName === "filterType") {
      mod._filter1.type = value;
      mod._filter2.type = value;
    }
    if (mod.type === "FilterE" && paramName === "slope") {
      // Rewire: 12dB = filter1 -> output, 24dB = filter1 -> filter2 -> output
      try { mod._filter1.disconnect(); } catch (e) {}
      try { mod._filter2.disconnect(); } catch (e) {}
      if (value === "24dB") {
        mod._filter1.connect(mod._filter2);
        mod._filter2.connect(mod._output);
      } else {
        mod._filter1.connect(mod._output);
      }
      mod._slope = value;
    }
    if (mod._setTone && ["resonance", "gainComp", "filterType", "slope"].includes(paramName)) mod._setTone();
    if (mod._setResonance && paramName === "resonance") mod._setResonance(value);
    if (mod._setSlope && paramName === "slope") mod._setSlope(value);
    if (mod.type === "VocalFilter") {
      if (paramName === "resonance") mod._formants.forEach((f) => f.Q.setValueAtTime(value, this.ctx.currentTime));
      if (paramName === "shift") mod._shift.setValueAtTime(value * 100, this.ctx.currentTime);
      if (/^vowel\d$/.test(paramName)) this._setVowels(mod);
    }
    if (mod._bands && paramName.startsWith("band")) {
      const i = Number(paramName.slice(4)) - 1;
      mod._bands[i].gain.setValueAtTime(i % 2 ? -value : value, this.ctx.currentTime);
    }
    if (mod.type === "EqMid" && paramName === "bandwidth") {
      mod._filter.Q.setValueAtTime(bandwidthToQ(value), this.ctx.currentTime);
    }
    if (mod.type === "EqShelving" && paramName === "band") {
      mod._filter.type = value === "hi" ? "highshelf" : "lowshelf";
    }
    if (mod._bypass && paramName === "bypass") {
      mod._bypass.wet.gain.setValueAtTime(value === "on" ? 0 : 1, this.ctx.currentTime);
      mod._bypass.dry.gain.setValueAtTime(value === "on" ? 1 : 0, this.ctx.currentTime);
    }
    // XFade: update both gains inversely
    if (mod.type === "XFade" && paramName === "fade") {
      mod._gainA.gain.setValueAtTime(1 - value, this.ctx.currentTime);
      mod._gainB.gain.setValueAtTime(value, this.ctx.currentTime);
    }
    if (mod.type === "Fade1to2" || mod.type === "Fade2to1") {
      mod._sides[0].gain.setValueAtTime(Math.max(0, -value), this.ctx.currentTime);
      mod._sides[1].gain.setValueAtTime(Math.max(0, value), this.ctx.currentTime);
    }
    if (mod.type === "LevMult" || mod.type === "LevAdd" || mod.type === "Constant") {
      const { unipolar, gain, offset } = mod.params;
      const { value: position, max } = gain || offset;
      const level = (unipolar.value === "on" ? unipolarValue(position, max) : position) / max;
      (mod._bias ? mod._bias.offset : mod.node.gain).setValueAtTime(level, this.ctx.currentTime);
    }
    if (mod.type === "OnOff") {
      mod.node.gain.setValueAtTime(value === "on" ? 1 : 0, this.ctx.currentTime);
    }
    if (mod._gates && paramName === "select") {
      mod._gates.forEach((g, i) => g.gain.setValueAtTime(String(i + 1) === value ? 1 : 0, this.ctx.currentTime));
    }
    // GainControl: unipolar toggle flips bipolar/unipolar routing gates.
    // Bias source is a ConstantSource(0.5); biasGate passes it through unchanged
    // when on (gain=1) for the spec "+32 bias" (normalized to +0.5).
    if (mod.type === "GainControl" && paramName === "unipolar") {
      const now = this.ctx.currentTime;
      if (value === "on") {
        mod._bipolarGate.gain.setValueAtTime(0, now);
        mod._uniGate.gain.setValueAtTime(1, now);
        mod._biasGate.gain.setValueAtTime(1, now);
      } else {
        mod._bipolarGate.gain.setValueAtTime(1, now);
        mod._uniGate.gain.setValueAtTime(0, now);
        mod._biasGate.gain.setValueAtTime(0, now);
      }
    }
    // Shaper: regenerate curve
    if (mod.type === "Shaper" && (paramName === "shape" || paramName === "drive")) {
      const shape = mod.params.shape.value;
      const drive = mod.params.drive.value;
      const n = 256;
      const curve = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let x = ((2 * i) / (n - 1) - 1) * drive;
        switch (shape) {
          case "log2": curve[i] = Math.sign(x) * Math.pow(Math.abs(x), 0.25); break;
          case "log1": curve[i] = Math.sign(x) * Math.pow(Math.abs(x), 0.5); break;
          case "linear": curve[i] = Math.max(-1, Math.min(1, x)); break;
          case "exp1": curve[i] = Math.sign(x) * Math.pow(Math.abs(x), 2); break;
          case "exp2": curve[i] = Math.sign(x) * Math.pow(Math.abs(x), 4); break;
          default: curve[i] = x;
        }
        curve[i] = Math.max(-1, Math.min(1, curve[i]));
      }
      mod._shaper.curve = curve;
    }
    if (mod.type === "Clip" && paramName === "sym") {
      const sym = value === "on" ? 1 : 0;
      mod._symGates.on.gain.setValueAtTime(sym, this.ctx.currentTime);
      mod._symGates.off.gain.setValueAtTime(1 - sym, this.ctx.currentTime);
    }
    if (mod.type === "Quantizer") this._setBits(mod, Math.round(value));
    if (mod.type === "Diode") {
      const mix = DIODE_MIX[mod.params.mode.options.includes(value) ? value : "bypass"];
      mix.forEach((v, i) => mod._levels[i].gain.setValueAtTime(v, this.ctx.currentTime));
    }
    // InvLevShift: Inv flips the signal only, so a negative range stays negative
    if (mod.type === "InvLevShift") {
      const { inv, range } = mod.params;
      const shift = range.options.includes(range.value) ? LEVEL_SHIFT[range.value] : 0;
      mod.node.gain.setValueAtTime((inv.value === "on" ? -1 : 1) * (shift ? 0.5 : 1), this.ctx.currentTime);
      mod._bias.offset.setValueAtTime(shift, this.ctx.currentTime);
    }
    // DrumSynth: filterMode -> noise filter type
    if (mod.type === "DrumSynth" && paramName === "filterMode") {
      const map = { LP: "lowpass", BP: "bandpass", HP: "highpass" };
      mod._noiseFilter.type = map[value] || "bandpass";
    }
    if (mod._keys) {
      const { params } = mod;
      const keys = KEY_PARAMS.reduce((sum, key, n) => sum + (params[key].value === "on" ? 2 ** n : 0), 0);
      mod._keys.setValueAtTime(keys, this.ctx.currentTime);
      mod._even.setValueAtTime(params.cont.value === "on" ? 1 : 0, this.ctx.currentTime);
    }
    if (mod.type === "NoteScaler") mod.node.gain.setValueAtTime(value / 64, this.ctx.currentTime);
    if (mod.type === "ControlMixer") {
      const { params } = mod;
      mod._levels.forEach((level, i) => {
        const { value: at, min, max } = params[`level${i + 1}`];
        const amount = applyAttenuatorCurve(at, min, max, params.lin.value === "on" ? "I" : "II");
        level.gain.setValueAtTime(params[`inv${i + 1}`].value === "on" ? -amount : amount, this.ctx.currentTime);
      });
    }
    // FormantOsc: vowel/timbre both feed one interpolation model so that
    // changing vowel honours the live timbre and the two stay commutative.
    if (mod.type === "FormantOsc" && (paramName === "vowel" || paramName === "timbre")) {
      this._applyFormants(mod);
    }
    if (mod._settings?.has(paramName)) this._applySetting(mod, paramName);
    if (mod._baseFreq) this._retune(mod);
    if (mod._hits) this._setHits(mod);
    if (mod._rows) this._sendPattern(mod); // the panel sets `steps` again after an edit
    if (mod.type === "ClkGen" && paramName === "bpm") mod._slv.offset.setValueAtTime(clockPitch(value), this.ctx.currentTime);
    if (mod.type === "ClkGen" && paramName === "active") {
      this._setClock(mod, value === "on" ? 1 : 0);
    }
    if (mod._logicMode && paramName === "mode") {
      mod._logicMode.setValueAtTime(Math.max(0, LOGIC_MODES.indexOf(value)), this.ctx.currentTime);
    }
    // OscA: waveform string -> integer for sync-osc-processor
    if (mod.type === "OscA" && paramName === "waveform") {
      const w = WAVE_INT[value];
      if (w !== undefined) {
        mod.node.parameters.get("waveform").setValueAtTime(w, this.ctx.currentTime);
      }
    }
    // OscSineBank: where each partial sits above the master
    const partial = mod.type === "OscSineBank" && /^(?:tune|fine)(\d)$/.exec(paramName);
    if (partial) {
      const [tune, fine] = ["tune", "fine"].map((k) => mod.params[k + partial[1]].value);
      mod._ratios[partial[1] - 1].gain.setValueAtTime(tune * Math.pow(2, fine / 1200), this.ctx.currentTime);
    }
    // OscSlvA waveform string -> integer for sync-osc-processor
    if (mod.type === "OscSlvA" && paramName === "waveform") {
      const w = WAVE_INT[value];
      if (w !== undefined) {
        mod.node.parameters.get("waveform").setValueAtTime(w, this.ctx.currentTime);
      }
    }
    // SpectralOsc: which partials sound -> recalc gains
    if (mod.type === "SpectralOsc" && paramName === "partialsMode") mod._recalcSpectralGains();
  }

  // Returns a serialisable snapshot of a module's user-mutated runtime state
  // (the state that lives on the engine object, not in React params). Returns
  // null when the module has no such state. Arrays are shallow-cloned so the
  // caller can't mutate the live module.
  extractInternalState(mod) {
    if (!mod) return null;
    switch (mod.type) {
      case "EventSeq":
        return { triggers1: [...mod._triggers1], triggers2: [...mod._triggers2] };
      case "CtrlSeq":
        return { values: [...mod._values] };
      case "NoteSeqA":
      case "NoteSeqB":
        return { pitchValues: [...mod._pitchValues], gatePattern: [...mod._gatePattern] };
      default:
        return null;
    }
  }

  // Applies a saved internal-state snapshot to a live module. In-place writes
  // preserve the live array length so future step-count changes load cleanly
  // in either direction. Defensive against null / malformed input.
  restoreInternalState(mod, state) {
    if (!mod || !state || typeof state !== "object") return;
    const writeBoolArray = (target, source) => {
      if (!Array.isArray(target) || !Array.isArray(source)) return;
      const n = Math.min(target.length, source.length);
      for (let i = 0; i < n; i++) target[i] = Boolean(source[i]);
    };
    const writeMidiArray = (target, source) => {
      if (!Array.isArray(target) || !Array.isArray(source)) return;
      const n = Math.min(target.length, source.length);
      for (let i = 0; i < n; i++) {
        const raw = Number(source[i]);
        const v = Number.isFinite(raw) ? Math.round(raw) : 60;
        target[i] = Math.max(0, Math.min(127, v));
      }
    };
    const writeNumberArray = (target, source) => {
      if (!Array.isArray(target) || !Array.isArray(source)) return;
      const n = Math.min(target.length, source.length);
      for (let i = 0; i < n; i++) {
        const raw = Number(source[i]);
        target[i] = Number.isFinite(raw) ? Math.max(-64, Math.min(64, raw)) : 0;
      }
    };
    switch (mod.type) {
      case "EventSeq":
        writeBoolArray(mod._triggers1, state.triggers1);
        writeBoolArray(mod._triggers2, state.triggers2);
        break;
      case "CtrlSeq":
        writeNumberArray(mod._values, state.values);
        break;
      case "NoteSeqA":
      case "NoteSeqB":
        writeMidiArray(mod._pitchValues, state.pitchValues);
        writeBoolArray(mod._gatePattern, state.gatePattern);
        break;
      default:
        break;
    }
    if (mod._rows) this._sendPattern(mod);
  }

  // The space bar opens every envelope and drum, beside their own gates.
  triggerEnvelopes() {
    this._holdGates(1);
  }

  releaseEnvelopes() {
    this._holdGates(0);
  }

  _holdGates(held) {
    this.modules.forEach((mod) => {
      if (mod._held) mod._held.setValueAtTime(held, this.ctx.currentTime);
    });
  }
}

export default AudioEngine;
