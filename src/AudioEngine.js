// ─── Audio Engine ───────────────────────────────────────────────────────────
// Web Audio API based modular synthesis engine

import { applyAttenuatorCurve, PORT_ATTENUATOR_TYPES, unipolarValue } from "./moduleDefs";
import { BANK_FREQS, BANK_Q, VOWELS, bandwidthToQ, ladderFeedback, vowelValue } from "./filterCurves";
import { QUANTIZER_OFF, driveBend, driveBlend, driveGain, fold, quantize, wrapGain } from "./shaping";

// Note-to-frequency conversion
const NOTE_FREQ = (note) => 440 * Math.pow(2, (note - 69) / 12);

// E4 is 0 units in the manual, so it is the note that leaves an oscillator at
// its own pitch. New oscillators start there, which makes them play in tune.
const E4_NOTE = 64;
const E4_FREQ = NOTE_FREQ(E4_NOTE);
const MAX_PITCH_MOD = 64; // semitones, all pitch inputs together
const NOTE_SOURCES = new Set(["Keyboard", "NoteSeqA", "NoteSeqB"]);

// sync-osc-processor waveform encoding
const WAVE_INT = { sine: 0, sawtooth: 1, square: 2, triangle: 3 };

const BEND_RANGE = 8; // times full level (see _bend)
const DIODE_MIX = { bypass: [1, 0], half: [0.5, 0.5], full: [0, 1] }; // [signal, absolute value]
const LADDER_POLES = { "12dB": 2, "18dB": 3, "24dB": 4 };
const LEVEL_SHIFT = { bipolar: 0, negative: -0.5, positive: 0.5 }; // 32 units either way

// Gain-compensation (GComp) makeup for a resonant lowpass/highpass biquad.
// Web Audio parameterises LP/HP resonance (the Q AudioParam) in dB, so the
// effective linear Q is 10^(q/20); a 2nd-order resonant LP/HP then has peak
// magnitude Qlin / sqrt(1 - 1/(4 Qlin^2)). Returning its reciprocal cancels
// that peak, so engaging GC holds the output level constant as resonance rises
// — the behaviour the manual documents. Validated to a 0.00 dB residual against
// the Chromium biquad coefficient math across q = 0.1..30. Bandpass/notch are
// 0 dB-normalised in Web Audio and take no makeup (caller passes 1).
function filterGcMakeup(q) {
  const qlin = Math.pow(10, q / 20);
  if (qlin <= Math.SQRT1_2) return 1; // below the resonant threshold there is no peak
  return Math.sqrt(Math.max(0, 1 - 1 / (4 * qlin * qlin))) / qlin;
}

// Pink noise filter (Paul Kellet refined coefficients) — fills a Float32Array in place
function _fillPinkBuffer(data) {
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < data.length; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.96900 * b2 + w * 0.1538520;
    b3 = 0.86650 * b3 + w * 0.3104856;
    b4 = 0.55000 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.0168980;
    data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
    b6 = w * 0.115926;
  }
}

class AudioEngine {
  constructor() {
    this.ctx = null;
    this.modules = new Map();
    this.connections = [];
    this.masterGain = null;
    this.analyser = null;
    this.scopeData = new Float32Array(256);
    this._keyboardNote = null; // { id, note }: the last note played, for KBT
    this.isRunning = false;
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
    if (type === 'OscSlvB' || type === 'OscA' || type === 'OscSlvA' || type === 'OscSlvFM' || type === 'OscSineBank' || type === 'FilterA' || type === 'FilterB' || type === 'FilterF') {
      await this._workletReady;
    }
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
      case "Envelope": mod = this._createEnvelope(id); break;
      case "ADSREnv": mod = this._createADSREnv(id); break;
      case "LFO": mod = this._createLFO(id); break;
      case "LFOA": mod = this._createLFOA(id); break;
      case "ClkGen": mod = this._createClkGen(id); break;
      case "RandomGen": mod = this._createRandomGen(id); break;
      case "PortamentoA": mod = this._createPortamentoA(id); break;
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
      case "Keyboard": mod = this._createKeyboard(id); break;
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
      case "NoteSeqA": mod = this._createNoteSeqA(id); break;
      case "NoteSeqB": mod = this._createNoteSeqB(id); break;
      default: return null;
    }
    this._autoAddAttenuators(mod);
    this.modules.set(id, mod);
    return mod;
  }

  // Wraps each modulation input listed in PORT_ATTENUATOR_TYPES with a GainNode
  // attenuator + a "<port>Atten" param. Skips ports whose impl already routes
  // through a GainNode (existing fmDepth/pwModDepth knobs) or virtual ports
  // (null). Note-source connections bypass these via `mod._originalInputs`
  // because the Note source replaces the target's value rather than modulating it.
  _autoAddAttenuators(mod) {
    if (!mod) return;
    const spec = PORT_ATTENUATOR_TYPES[mod.type];
    if (!spec) return;
    mod._originalInputs = mod._originalInputs || {};
    for (const portName of Object.keys(spec)) {
      const target = mod.inputs[portName];
      // Skip if virtual (null) or already wrapped in a GainNode (typeof connect === "function")
      if (!target || typeof target.connect === "function") continue;
      const curve = spec[portName];
      const attenGain = this.ctx.createGain();
      attenGain.gain.value = 1;
      attenGain.connect(target);
      mod._originalInputs[portName] = target;
      mod.inputs[portName] = attenGain;
      mod._nodes.push(attenGain);
      const paramName = portName + "Atten";
      const isBipolar = curve === "III";
      mod.params[paramName] = {
        value: 1,
        min: isBipolar ? -1 : 0,
        max: 1,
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
  // Slave/clock/note-source paths return early in connect() and never reach
  // here, so virtual signals propagate even when muted (documented limitation).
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
  }

  // ── Oscillators ──────────────────────────────────────────────────────────

  _createOscA(id) {
    const osc = new AudioWorkletNode(this.ctx, 'sync-osc-processor', { numberOfInputs: 1 });
    const freqParam = osc.parameters.get('frequency');
    const pwParam = osc.parameters.get('pulseWidth');
    const waveParam = osc.parameters.get('waveform');
    freqParam.value = E4_FREQ;
    waveParam.value = WAVE_INT.sawtooth;

    const gain = this.ctx.createGain();
    const slaveGain = this.ctx.createGain();
    const fmGain = this.ctx.createGain();
    const pwModGain = this.ctx.createGain();
    gain.gain.value = 0.8;
    slaveGain.gain.value = 0.8;
    fmGain.gain.value = 0;
    pwModGain.gain.value = 0;
    osc.connect(gain);
    osc.connect(slaveGain);
    fmGain.connect(freqParam);
    pwModGain.connect(pwParam);

    return {
      id, type: "OscA", node: osc, outputNode: gain,
      outputs: { Out: gain, Slv: slaveGain },
      inputs: { Pitch1: freqParam, Pitch2: freqParam, FmMod: fmGain, Sync: osc, PWMod: pwModGain },
      _nodes: [osc, gain, slaveGain, fmGain, pwModGain],
      _slaveTargets: [],
      _frequency: E4_FREQ,
      _pitchParams: [freqParam],
      params: {
        frequency: { value: E4_FREQ, min: 20, max: 8000, audioParam: freqParam, label: "Freq" },
        coarse: { value: 0, min: -64, max: 64, label: "Coarse" },
        fine: { value: 0, min: -50, max: 50, label: "Fine" },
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
    const slaveGain = this.ctx.createGain();
    const fmGain = this.ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.value = E4_FREQ;
    gain.gain.value = 0.8;
    slaveGain.gain.value = 0.8;
    fmGain.gain.value = 0;
    osc.connect(gain);
    osc.connect(slaveGain);
    fmGain.connect(osc.frequency);
    osc.start();
    return {
      id, type: "OscB", node: osc, outputNode: gain,
      outputs: { Out: gain, Slv: slaveGain },
      inputs: { Pitch1: osc.frequency, Pitch2: osc.frequency, FmMod: fmGain },
      _nodes: [osc, gain, slaveGain, fmGain],
      _slaveTargets: [],
      _frequency: E4_FREQ,
      _pitchParams: [osc.frequency],
      params: {
        frequency: { value: E4_FREQ, min: 20, max: 8000, audioParam: osc.frequency, label: "Freq" },
        coarse: { value: 0, min: -60, max: 60, label: "Coarse" },
        fine: { value: 0, min: -50, max: 50, label: "Fine" },
        kbt: { value: 1, min: 0, max: 2, label: "KBT" },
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
    osc.frequency.value = E4_FREQ;
    osc.start();

    const gain = this.ctx.createGain();
    const slaveGain = this.ctx.createGain();
    const fmGain = this.ctx.createGain();
    gain.gain.value = 0.6;
    slaveGain.gain.value = 0.6;
    fmGain.gain.value = 0;
    osc.connect(gain);
    osc.connect(slaveGain);
    fmGain.connect(osc.frequency);

    return {
      id, type: "OscC", node: osc, outputNode: gain,
      outputs: { Out: gain, Slv: slaveGain },
      inputs: { PitchMod: osc.frequency, FMA: fmGain, AM: gain.gain },
      _nodes: [osc, gain, slaveGain, fmGain],
      _slaveTargets: [],
      _frequency: E4_FREQ,
      _pitchParams: [osc.frequency],
      params: {
        frequency: { value: E4_FREQ, min: 20, max: 8000, audioParam: osc.frequency, label: "Freq" },
        coarse: { value: 0, min: -64, max: 64, label: "Coarse" },
        fine: { value: 0, min: -50, max: 50, label: "Fine" },
        kbt: { value: 1, min: 0, max: 2, label: "KBT" },
        fmDepth: { value: 0, min: 0, max: 1000, audioParam: fmGain.gain, label: "FM Dep", curve: "II" },
        level: { value: 0.6, min: 0, max: 1, audioParam: gain.gain, label: "Level" },
      },
    };
  }

  _createSpectralOsc(id) {
    const ctx = this.ctx;
    const PARTIAL_COUNT = 8;
    const output = ctx.createGain();
    const slvOut = ctx.createConstantSource();
    output.gain.value = 0.5;
    slvOut.offset.value = E4_FREQ;
    slvOut.start();

    const freqSrc = ctx.createConstantSource();
    freqSrc.offset.value = E4_FREQ;
    freqSrc.start();

    const fmGain = ctx.createGain();
    fmGain.gain.value = 0;

    // Upper-partials bus: partials 2..N feed here, gain set by spectralShape and modulated by ShapeMod
    const partialBus = ctx.createGain();
    partialBus.gain.value = 0.4;
    partialBus.connect(output);

    const partials = [];
    for (let i = 0; i < PARTIAL_COUNT; i++) {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = 220 * (i + 1);
      const partialFreqSrc = ctx.createGain();
      partialFreqSrc.gain.value = i + 1;
      freqSrc.connect(partialFreqSrc);
      partialFreqSrc.connect(osc.frequency);
      // FMA contributes to every partial, scaled by ratio (preserves harmonic stack under FM)
      const partialFmGain = ctx.createGain();
      partialFmGain.gain.value = i + 1;
      fmGain.connect(partialFmGain);
      partialFmGain.connect(osc.frequency);
      const g = ctx.createGain();
      // Per-partial rolloff stays constant; shapeBus gates them collectively
      const rolloff = i === 0 ? 1 : 1 / Math.sqrt(i + 1);
      g.gain.value = rolloff;
      osc.connect(g);
      // Fundamental routes direct to output; upper partials route through shape bus
      g.connect(i === 0 ? output : partialBus);
      osc.start();
      partials.push({ osc, gain: g, partialFreqSrc, partialFmGain, rolloff });
    }

    const mod = {
      id, type: "SpectralOsc", node: partials[0].osc, outputNode: output,
      outputs: { Out: output, Slv: slvOut },
      inputs: { Pitch1: freqSrc.offset, Pitch2: freqSrc.offset, FMA: fmGain, ShapeMod: partialBus.gain },
      _nodes: [output, slvOut, freqSrc, fmGain, partialBus,
        ...partials.flatMap(p => [p.osc, p.gain, p.partialFreqSrc, p.partialFmGain])],
      _slaveTargets: [],
      _frequency: E4_FREQ,
      _pitchParams: [freqSrc.offset, slvOut.offset],
      _partials: partials,
      _freqSrc: freqSrc,
      _slvOut: slvOut,
      _partialBus: partialBus,
      params: {
        frequency: { value: E4_FREQ, min: 20, max: 8000, label: "Freq" },
        coarse: { value: 0, min: -24, max: 24, label: "Coarse" },
        fine: { value: 0, min: -100, max: 100, label: "Fine" },
        kbt: { value: "on", options: ["on", "off"], label: "KBT" },
        spectralShape: { value: 0.4, min: 0, max: 1, audioParam: partialBus.gain, label: "Shape" },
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
        const target = (oddOnly && isEven) ? 0 : partials[i].rolloff;
        partials[i].gain.gain.setValueAtTime(target, now);
      }
    };
    mod._recalcSpectralGains();
    return mod;
  }

  _createPercOsc(id) {
    const osc = this.ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = 110;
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

    // Trig input: dummy gain receiver (gate-target tracking calls trigger())
    const trigIn = this.ctx.createGain();
    trigIn.gain.value = 0;

    const perc = {
      id, type: "PercOsc", node: osc, outputNode: output,
      outputs: { Out: output },
      inputs: { Trig: trigIn, Amp: output.gain, PitchMod: osc.frequency },
      _nodes: [osc, bodyGain, noiseSrc, clickFilter, clickGain, output, trigIn],
      params: {
        frequency: { value: 110, min: 8, max: 12544, audioParam: osc.frequency, label: "Pitch" },
        fine: { value: 0, min: -50, max: 50, label: "Fine" },
        decay: { value: 0.3, min: 0.005, max: 4, label: "Dec" },
        click: { value: 0.3, min: 0, max: 1, label: "Click" },
        punch: { value: "off", options: ["off", "on"], label: "Punch" },
        level: { value: 0.8, min: 0, max: 1, audioParam: output.gain, label: "Level" },
      },
      trigger: () => {
        const now = this.ctx.currentTime;
        const p = perc.params;
        const baseFreq = p.frequency.value * Math.pow(2, p.fine.value / 1200) * this._noteRatio(perc);
        const punchOn = p.punch.value === "on";

        // Body envelope: instant attack, exponential decay
        bodyGain.gain.cancelScheduledValues(now);
        bodyGain.gain.setValueAtTime(1, now);
        bodyGain.gain.exponentialRampToValueAtTime(0.0001, now + p.decay.value);

        // Pitch: punch adds high-to-low sweep; otherwise straight
        osc.frequency.cancelScheduledValues(now);
        if (punchOn) {
          osc.frequency.setValueAtTime(baseFreq * 4, now);
          osc.frequency.exponentialRampToValueAtTime(Math.max(baseFreq, 1), now + Math.min(0.05, p.decay.value * 0.2));
        } else {
          osc.frequency.setValueAtTime(baseFreq, now);
        }

        // Click: noise burst, ~5-15ms duration scaled by Click knob, tiny exponential decay
        const clickAmt = p.click.value;
        clickGain.gain.cancelScheduledValues(now);
        clickGain.gain.setValueAtTime(clickAmt, now);
        clickGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.005 + clickAmt * 0.015);
      },
      releaseEnv: () => {
        // Percussive: release is implicit in decay envelope; no-op so gate-target tracking accepts us
      },
    };
    return perc;
  }

  _createNoise(id) {
    const bufferSize = this.ctx.sampleRate * 2;
    const whiteBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const whiteData = whiteBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      whiteData[i] = Math.random() * 2 - 1;
    }
    const pinkBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    _fillPinkBuffer(pinkBuffer.getChannelData(0));
    const source = this.ctx.createBufferSource();
    source.buffer = whiteBuffer;
    source.loop = true;
    const gain = this.ctx.createGain();
    gain.gain.value = 0.3;
    source.connect(gain);
    source.start();
    return {
      id, type: "Noise", node: source, outputNode: gain,
      outputs: { Out: gain },
      inputs: {},
      _nodes: [source, gain],
      _whiteBuffer: whiteBuffer,
      _pinkBuffer: pinkBuffer,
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
    masterOsc.frequency.value = 60;
    const masterGain = ctx.createGain();
    masterGain.gain.value = 0;
    masterOsc.connect(masterGain);
    masterOsc.start();

    // Slave oscillator (sine, frequency = master * ratio at trigger time)
    const slaveOsc = ctx.createOscillator();
    slaveOsc.type = "sine";
    slaveOsc.frequency.value = 60;
    const slaveGain = ctx.createGain();
    slaveGain.gain.value = 0;
    slaveOsc.connect(slaveGain);
    slaveOsc.start();

    // Noise + multimode filter
    const bufferSize = ctx.sampleRate * 2;
    const noiseBuf = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const noiseData = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) noiseData[i] = Math.random() * 2 - 1;
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseBuf;
    noiseSrc.loop = true;
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = "bandpass";
    noiseFilter.frequency.value = 3000;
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

    const trigIn = ctx.createGain();
    trigIn.gain.value = 0;

    const drum = {
      id, type: "DrumSynth", node: masterOsc, outputNode: output,
      outputs: { Out: output },
      inputs: { Trig: trigIn, VelMod: output.gain, PitchMod: masterOsc.frequency },
      _nodes: [masterOsc, masterGain, slaveOsc, slaveGain, noiseSrc, noiseFilter, noiseGain, clickGain, output, trigIn],
      _noiseFilter: noiseFilter,
      params: {
        masterPitch: { value: 60, min: 20, max: 784, audioParam: masterOsc.frequency, label: "MstPitch" },
        masterDecay: { value: 0.15, min: 0.0005, max: 45, label: "MstDec" },
        masterLevel: { value: 1, min: 0, max: 1, label: "MstLvl" },
        slaveRatio: { value: 1, min: 1, max: 6.26, label: "SlvRatio" },
        slaveDecay: { value: 0.15, min: 0.0005, max: 45, label: "SlvDec" },
        slaveLevel: { value: 0.5, min: 0, max: 1, label: "SlvLvl" },
        filterMode: { value: "BP", options: ["LP", "BP", "HP"], label: "FltMode" },
        filterFreq: { value: 3000, min: 10, max: 15800, audioParam: noiseFilter.frequency, label: "FltFreq" },
        filterRes: { value: 1, min: 0.1, max: 30, audioParam: noiseFilter.Q, label: "FltRes" },
        filterSweep: { value: 0, min: 0, max: 5, label: "FltSweep" },
        filterDecay: { value: 0.05, min: 0.0005, max: 45, label: "FltDec" },
        bendAmt: { value: 0, min: 0, max: 5, label: "BendAmt" },
        bendDecay: { value: 0.04, min: 0.0005, max: 45, label: "BendDcy" },
        click: { value: 0.3, min: 0, max: 1, label: "Click" },
        noiseLevel: { value: 0.5, min: 0, max: 1, label: "NsLvl" },
        level: { value: 0.8, min: 0, max: 1, audioParam: output.gain, label: "Level" },
      },
      trigger: () => {
        const now = ctx.currentTime;
        const p = drum.params;
        const masterFreq = p.masterPitch.value * this._noteRatio(drum);
        const slaveFreq = masterFreq * p.slaveRatio.value;
        const bendMul = Math.pow(2, p.bendAmt.value);

        // Master osc: pitch bend down + amplitude decay
        masterOsc.frequency.cancelScheduledValues(now);
        masterOsc.frequency.setValueAtTime(masterFreq * bendMul, now);
        masterOsc.frequency.exponentialRampToValueAtTime(Math.max(masterFreq, 1), now + p.bendDecay.value);
        masterGain.gain.cancelScheduledValues(now);
        masterGain.gain.setValueAtTime(p.masterLevel.value, now);
        masterGain.gain.exponentialRampToValueAtTime(0.0001, now + p.masterDecay.value);

        // Slave osc: same bend ratio applied; ratio of master pitch
        slaveOsc.frequency.cancelScheduledValues(now);
        slaveOsc.frequency.setValueAtTime(slaveFreq * bendMul, now);
        slaveOsc.frequency.exponentialRampToValueAtTime(Math.max(slaveFreq, 1), now + p.bendDecay.value);
        slaveGain.gain.cancelScheduledValues(now);
        slaveGain.gain.setValueAtTime(p.slaveLevel.value, now);
        slaveGain.gain.exponentialRampToValueAtTime(0.0001, now + p.slaveDecay.value);

        // Noise filter: cutoff sweep from (set freq * 2^sweep) down to set freq, gain decays
        const sweepMul = Math.pow(2, p.filterSweep.value);
        noiseFilter.frequency.cancelScheduledValues(now);
        noiseFilter.frequency.setValueAtTime(p.filterFreq.value * sweepMul, now);
        noiseFilter.frequency.exponentialRampToValueAtTime(Math.max(p.filterFreq.value, 10), now + p.filterDecay.value);
        noiseGain.gain.cancelScheduledValues(now);
        noiseGain.gain.setValueAtTime(p.noiseLevel.value, now);
        noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + p.filterDecay.value);

        // Click: short unfiltered noise burst, scaled by Click knob
        clickGain.gain.cancelScheduledValues(now);
        clickGain.gain.setValueAtTime(p.click.value, now);
        clickGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.005 + p.click.value * 0.015);
      },
      releaseEnv: () => {},
    };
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
    osc.frequency.value = E4_FREQ;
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
    const slvOut = this.ctx.createConstantSource();
    slvOut.offset.value = E4_FREQ;
    slvOut.start();

    const mod = {
      id, type: "FormantOsc", node: osc, outputNode: output,
      outputs: { Out: output, Slv: slvOut },
      inputs: { Pitch1: osc.frequency, Pitch2: osc.frequency },
      _nodes: [osc, ...filters, ...filterGains, output, slvOut],
      _slaveTargets: [],
      _frequency: E4_FREQ,
      _pitchParams: [osc.frequency, slvOut.offset],
      _slvOut: slvOut,
      _filters: filters,
      _formantTable: FORMANT_TABLE,
      params: {
        frequency: { value: E4_FREQ, min: 20, max: 8000, audioParam: osc.frequency, label: "Freq" },
        coarse: { value: 0, min: -64, max: 64, label: "Coarse" },
        fine: { value: 0, min: -50, max: 50, label: "Fine" },
        kbt: { value: 1, min: 0, max: 2, label: "KBT" },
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
    const slvOut = this.ctx.createConstantSource();
    slvOut.offset.value = E4_FREQ;
    slvOut.start();
    return {
      id, type: "MasterOsc", node: slvOut, outputNode: slvOut,
      outputs: { Slv: slvOut },
      inputs: { Pitch1: slvOut.offset, Pitch2: slvOut.offset },
      _nodes: [slvOut],
      _slaveTargets: [], // { moduleId, mod } — slaves connected to Slv output
      _frequency: E4_FREQ,
      _pitchParams: [slvOut.offset],
      params: {
        frequency: { value: E4_FREQ, min: 20, max: 8000, label: "Freq" },
        coarse: { value: 0, min: -64, max: 64, label: "Coarse" },
        fine: { value: 0, min: -50, max: 50, label: "Fine" },
        kbt: { value: "on", options: ["on", "off"], label: "KBT" },
      },
    };
  }

  _makeSlaveOsc(id, type, waveform, modInputDefs) {
    // Shared slave oscillator factory
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = waveform;
    osc.frequency.value = 220;
    gain.gain.value = 0.8;
    osc.connect(gain);
    osc.start();

    const inputs = { Mst: null }; // Virtual input — handled in connect()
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
      detune: { value: 0, min: -24, max: 24, label: "Detune" },
      fine: { value: 0, min: -50, max: 50, label: "Fine" },
      level: { value: 0.8, min: 0, max: 1, audioParam: gain.gain, label: "Level" },
    };
    if (modInputDefs.FMA || modInputDefs.FMB) {
      params.fmDepth = { value: 0, min: 0, max: 1000, audioParam: modGains._fmGain?.gain, label: "FM Dep", curve: "II" };
    }
    if (type === "OscSlvFM") {
      params.octShift = { value: 0, min: -3, max: 3, label: "Oct" };
    }

    const allNodes = [osc, gain, ...Object.values(modGains)].filter(Boolean);
    const mod = {
      id, type, node: osc, outputNode: gain,
      outputs: { Out: gain },
      inputs,
      _nodes: allNodes,
      _masterFreq: 0,
      _masterModId: null,
      _recalcFreq() {
        // Free-run base of E4 (329.6 Hz) when no master is patched; tuning knobs still apply.
        const base = this._masterFreq || 329.6;
        const p = this.params;
        const partial = p.partials.value;
        const det = p.detune.value;
        const fn = p.fine.value;
        const octShift = p.octShift ? p.octShift.value : 0;
        const freq = base * partial * Math.pow(2, det / 12) * Math.pow(2, fn / 1200) * Math.pow(2, octShift);
        osc.frequency.setValueAtTime(freq, osc.context.currentTime);
      },
      params,
    };
    mod._recalcFreq();
    return mod;
  }

  _makeSyncSlaveOsc(id, type, waveform, modInputDefs) {
    // Slave factory using sync-osc-processor (Sync input + selectable waveform).
    const osc = new AudioWorkletNode(this.ctx, 'sync-osc-processor', { numberOfInputs: 1 });
    const freqParam = osc.parameters.get('frequency');
    const waveParam = osc.parameters.get('waveform');
    freqParam.value = 220;
    waveParam.value = WAVE_INT[waveform] ?? WAVE_INT.sawtooth;

    const gain = this.ctx.createGain();
    gain.gain.value = 0.8;
    osc.connect(gain);

    const inputs = { Mst: null, Sync: osc };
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
      detune: { value: 0, min: -24, max: 24, label: "Detune" },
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

    const allNodes = [osc, gain, ...Object.values(modGains)];
    const mod = {
      id, type, node: osc, outputNode: gain,
      outputs: { Out: gain },
      inputs,
      _nodes: allNodes,
      _masterFreq: 0,
      _masterModId: null,
      _freqParam: freqParam,
      _recalcFreq() {
        // Free-run base of E4 (329.6 Hz) when no master is patched; tuning knobs still apply.
        const base = this._masterFreq || 329.6;
        const p = this.params;
        const partial = p.partials.value;
        const det = p.detune.value;
        const fn = p.fine.value;
        const octShift = p.octShift ? p.octShift.value : 0;
        const freq = base * partial * Math.pow(2, det / 12) * Math.pow(2, fn / 1200) * Math.pow(2, octShift);
        this._freqParam.setValueAtTime(freq, osc.context.currentTime);
      },
      params,
    };
    mod._recalcFreq();
    return mod;
  }

  _createOscSlvA(id) {
    return this._makeSyncSlaveOsc(id, "OscSlvA", "sawtooth", { FMA: true, AM: true });
  }
  _createOscSlvB(id) {
    const pulse = new AudioWorkletNode(this.ctx, 'pulse-processor');
    pulse.parameters.get('frequency').value = 220;
    pulse.parameters.get('pulseWidth').value = 0.5;
    const gain = this.ctx.createGain();
    gain.gain.value = 0.8;
    pulse.connect(gain);
    const mod = {
      id, type: "OscSlvB", node: pulse, outputNode: gain,
      outputs: { Out: gain },
      inputs: { Mst: null, PwMod: pulse.parameters.get('pulseWidth') },
      _nodes: [pulse, gain],
      _masterFreq: 0,
      _masterModId: null,
      _recalcFreq() {
        // Free-run base of E4 (329.6 Hz) when no master is patched; tuning knobs still apply.
        const base = this._masterFreq || 329.6;
        const p = this.params;
        const freq = base * p.partials.value
          * Math.pow(2, p.detune.value / 12)
          * Math.pow(2, p.fine.value / 1200);
        pulse.parameters.get('frequency').setValueAtTime(freq, pulse.context.currentTime);
      },
      params: {
        partials: { value: 1, min: 0.03125, max: 32, label: "Partials" },
        detune: { value: 0, min: -24, max: 24, label: "Detune" },
        fine: { value: 0, min: -50, max: 50, label: "Fine" },
        pulseWidth: { value: 0.5, min: 0.01, max: 0.99, audioParam: pulse.parameters.get('pulseWidth'), label: "PW" },
        level: { value: 0.8, min: 0, max: 1, audioParam: gain.gain, label: "Level" },
      },
    };
    mod._recalcFreq();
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

    const oscs = [];
    const gains = [];
    const freqParams = [];
    const inputs = { Mst: null, Sync: syncFanOut, MixIn: mixInGain };
    const params = {};

    for (let i = 0; i < 6; i++) {
      const n = i + 1;
      const osc = new AudioWorkletNode(this.ctx, 'sync-osc-processor', { numberOfInputs: 1 });
      const fp = osc.parameters.get('frequency');
      fp.value = 220 * n;
      osc.parameters.get('waveform').value = WAVE_INT.sine;
      const g = this.ctx.createGain();
      g.gain.value = i === 0 ? 1 : 0.5 / n;
      osc.connect(g);
      g.connect(output);
      syncFanOut.connect(osc);
      oscs.push(osc);
      gains.push(g);
      freqParams.push(fp);
      inputs[`AM${n}`] = g.gain;
      params[`tune${n}`] = { value: n, min: 0.03125, max: 32, label: `Tune${n}` };
      params[`fine${n}`] = { value: 0, min: -50, max: 50, label: `Fine${n}` };
      params[`level${n}`] = { value: i === 0 ? 1 : +(0.5 / n).toFixed(2), min: 0, max: 1, audioParam: g.gain, label: `Lvl${n}` };
    }

    const mod = {
      id, type: "OscSineBank", node: oscs[0], outputNode: output,
      outputs: { Out: output },
      inputs,
      _nodes: [...oscs, ...gains, output, syncFanOut, mixInGain],
      _oscs: oscs,
      _freqParams: freqParams,
      _masterFreq: 0,
      _masterModId: null,
      _recalcFreq() {
        // Free-run base of E4 (329.6 Hz) when no master is patched; per-partial tuning still applies.
        const base = this._masterFreq || 329.6;
        const p = this.params;
        const now = oscs[0].context.currentTime;
        for (let i = 0; i < 6; i++) {
          const n = i + 1;
          const tune = p[`tune${n}`].value;
          const fine = p[`fine${n}`].value;
          const freq = base * tune * Math.pow(2, fine / 1200);
          freqParams[i].setValueAtTime(freq, now);
        }
      },
      params: {
        ...params,
        masterLevel: { value: 0.6, min: 0, max: 1, audioParam: output.gain, label: "MstLvl" },
      },
    };
    mod._recalcFreq();
    return mod;
  }

  // Pitch inputs modulate an oscillator's own tuning in semitones (v3.0 manual,
  // pages 34 and 36): each note counts up or down from E4, scaled by the knob on
  // its input, and the inputs add up.
  _isNotePitchCable(fromMod, fromPort, toMod, toPort) {
    return NOTE_SOURCES.has(fromMod.type) && fromPort === "Note"
      && toPort.startsWith("Pitch") && !!toMod._originalInputs?.[toPort];
  }

  _noteRatio(mod) {
    let semitones = 0;
    this.connections.forEach(({ fromId, fromPort, toId, toPort }) => {
      if (toId !== mod.id) return;
      const from = this.modules.get(fromId);
      if (!from || from._note === undefined || !this._isNotePitchCable(from, fromPort, mod, toPort)) return;
      const { value, min, max, curve } = mod.params[toPort + "Atten"];
      semitones += (from._note - E4_NOTE) * applyAttenuatorCurve(value, min, max, curve);
    });
    return Math.pow(2, Math.max(-MAX_PITCH_MOD, Math.min(MAX_PITCH_MOD, semitones)) / 12);
  }

  // Set a master oscillator's pitch from its own controls and the notes at its
  // pitch inputs, and pass it on to its slaves.
  _retune(mod) {
    if (!mod._pitchParams) return;
    const { frequency, coarse, fine } = mod.params;
    const freq = frequency.value * Math.pow(2, (coarse.value + fine.value / 100) / 12) * this._noteRatio(mod);
    mod._pitchParams.forEach((p) => p.setValueAtTime(freq, this.ctx.currentTime));
    mod._frequency = freq;
    this._propagateToSlaves(mod);
  }

  // Pass a note from a Keyboard or sequencer to everything its Note output feeds.
  // Inputs other than Pitch (a filter's FreqMod) are set to the note's frequency.
  _sendNote(source, note) {
    source._note = note;
    source._pitchTargets.forEach(({ audioParam, moduleId, port }) => {
      const target = this.modules.get(moduleId);
      if (!target) return;
      if (this._isNotePitchCable(source, "Note", target, port)) this._retune(target);
      else audioParam.setValueAtTime(NOTE_FREQ(note), this.ctx.currentTime);
    });
  }

  _propagateToSlaves(masterMod) {
    if (!masterMod._slaveTargets) return;
    masterMod._slaveTargets.forEach(({ moduleId }) => {
      const slaveMod = this.modules.get(moduleId);
      if (slaveMod) {
        slaveMod._masterFreq = masterMod._frequency;
        if (slaveMod._recalcFreq) slaveMod._recalcFreq();
      }
    });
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
    [lp, bp, hp].forEach(f => { f.frequency.value = 1200; f.Q.value = 4; });
    input.connect(lp); input.connect(bp); input.connect(hp);
    // Per-output makeup gains for gain compensation (GComp). Default 1 =
    // passthrough, so default audio is unchanged when gainComp is "off".
    const lpG = this.ctx.createGain();
    const bpG = this.ctx.createGain();
    const hpG = this.ctx.createGain();
    lpG.gain.value = 1; bpG.gain.value = 1; hpG.gain.value = 1;
    lp.connect(lpG); bp.connect(bpG); hp.connect(hpG);
    return {
      id, type: "FilterC", node: input, outputNode: lpG,
      outputs: { LP: lpG, BP: bpG, HP: hpG },
      inputs: { In: input, FreqMod: lp.frequency, ResMod: lp.Q },
      _nodes: [input, lp, bp, hp, lpG, bpG, hpG],
      _filters: [lp, bp, hp],
      _makeupGains: [lpG, bpG, hpG],
      params: {
        frequency: { value: 1200, min: 10, max: 15800, audioParam: lp.frequency, label: "Freq" },
        resonance: { value: 4, min: 0.1, max: 30, audioParam: lp.Q, label: "Res" },
        gainComp: { value: "off", options: ["off", "on"], label: "GComp" },
      },
    };
  }

  _createFilterE(id) {
    const filter1 = this.ctx.createBiquadFilter();
    const filter2 = this.ctx.createBiquadFilter();
    filter1.type = "lowpass"; filter2.type = "lowpass";
    filter1.frequency.value = 1200; filter2.frequency.value = 1200;
    filter1.Q.value = 4; filter2.Q.value = 4;
    // Default 12dB: only filter1 active, filter2 bypassed
    const input = this.ctx.createGain();
    const output = this.ctx.createGain();
    input.connect(filter1);
    filter1.connect(output);
    // For 24dB, will rewire: input -> filter1 -> filter2 -> output
    return {
      id, type: "FilterE", node: input, outputNode: output,
      outputs: { Out: output },
      inputs: { In: input, FreqMod1: filter1.frequency, FreqMod2: filter2.frequency, ResMod: filter1.Q },
      _nodes: [input, filter1, filter2, output],
      _filter1: filter1, _filter2: filter2, _output: output,
      _slope: "12dB",
      params: {
        frequency: { value: 1200, min: 10, max: 15800, audioParam: filter1.frequency, label: "Freq" },
        resonance: { value: 4, min: 0.1, max: 30, audioParam: filter1.Q, label: "Res" },
        filterType: { value: "lowpass", options: ["lowpass", "highpass", "bandpass", "notch"], label: "Type" },
        slope: { value: "12dB", options: ["12dB", "24dB"], label: "Slope" },
        gainComp: { value: "off", options: ["off", "on"], label: "GComp" },
      },
    };
  }

  // Three filters on one input. `cutoff` is the frequency of all three, so the
  // modulation input moves every output.
  _createFilterD(id) {
    const input = this._gain(1);
    const cutoff = this._amount(330);
    const [hp, bp, lp] = ["highpass", "bandpass", "lowpass"].map((type) => {
      const filter = this.ctx.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = 0;
      cutoff.connect(filter.frequency);
      input.connect(filter);
      return filter;
    });
    const mod = {
      id, type: "FilterD", node: input, outputNode: lp,
      outputs: { HP: hp, BP: bp, LP: lp },
      inputs: { In: input, FreqMod: cutoff.offset },
      _nodes: [input, cutoff, hp, bp, lp],
      _filters: [hp, bp, lp],
      params: {
        frequency: { value: 330, min: 10, max: 15800, taper: "log", label: "Freq" },
        kbt: { value: 1, min: 0, max: 2, label: "KBT" },
        resonance: { value: 0, min: 0, max: 30, label: "Res" },
      },
      _cutoff: cutoff.offset,
      // The lowpass and highpass take their Q in dB, the bandpass as a ratio.
      _setResonance: (dB) => {
        [hp, lp].forEach((f) => f.Q.setValueAtTime(dB, this.ctx.currentTime));
        bp.Q.setValueAtTime(Math.pow(10, dB / 20), this.ctx.currentTime);
      },
    };
    this._recalcCutoff(mod);
    mod._setResonance(0);
    return mod;
  }

  // A lowpass that saturates and oscillates (see ladder-processor.js).
  _createFilterF(id) {
    const input = this._gain(1);
    const cutoff = this._amount(330);
    const ladder = new AudioWorkletNode(this.ctx, "ladder-processor");
    const [frequency, feedback, poles] = ["frequency", "feedback", "poles"].map((name) => ladder.parameters.get(name));
    frequency.value = 0;
    feedback.value = 0;
    poles.value = 4;
    cutoff.connect(frequency);
    input.connect(ladder);
    const bypass = this._bypass(input, ladder);
    const mod = {
      id, type: "FilterF", node: input, outputNode: bypass.output,
      outputs: { Out: bypass.output },
      inputs: { In: input, FreqMod1: cutoff.offset, FreqMod2: cutoff.offset },
      _nodes: [input, cutoff, ladder, bypass.output, bypass.wet, bypass.dry],
      _bypass: bypass,
      _cutoff: cutoff.offset,
      _setResonance: (units) => feedback.setValueAtTime(ladderFeedback(units), this.ctx.currentTime),
      _setSlope: (slope) => poles.setValueAtTime(LADDER_POLES[slope] || 4, this.ctx.currentTime),
      params: {
        frequency: { value: 330, min: 10, max: 15800, taper: "log", label: "Freq" },
        kbt: { value: 1, min: 0, max: 2, label: "KBT" },
        resonance: { value: 0, min: 0, max: 127, label: "Res" },
        slope: { value: "24dB", options: ["12dB", "18dB", "24dB"], label: "Slope" },
        bypass: bypass.param,
      },
    };
    this._recalcCutoff(mod);
    return mod;
  }

  // The knob and the keyboard; modulation inputs add to it.
  _recalcCutoff(mod) {
    const { frequency, kbt } = mod.params;
    mod._cutoff.setValueAtTime(frequency.value * this._keyboardRatio(kbt.value), this.ctx.currentTime);
  }

  // Four bandpasses, one per formant. The navigator's position sets the pitch and
  // level of each, so the vowels turn into one another instead of mixing.
  _createVocalFilter(id) {
    const input = this._gain(100 / 127); // as the manual pictures the knob
    const output = this._gain(1);
    const navigator = this._amount(0.5);
    const shift = this._amount(0); // in cents
    const freqMod = this._gain(1); // in Hz
    const levels = [];
    const formants = [0, 1, 2, 3].map((i) => {
      const filter = this.ctx.createBiquadFilter();
      const level = this._gain(0);
      filter.type = "bandpass";
      filter.frequency.value = 0;
      filter.Q.value = 8;
      freqMod.connect(filter.frequency);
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

  // KBT is wired to the Keyboard without a cable. At 1 ("Key") a frequency moves
  // a semitone per key, counted from E4.
  _keyboardRatio(amount) {
    if (!this._keyboardNote) return 1;
    return Math.pow(2, (amount * (this._keyboardNote.note - E4_NOTE)) / 12);
  }

  _trackKeyboard(keyboardNote) {
    this._keyboardNote = keyboardNote;
    this.modules.forEach((mod) => {
      if (mod._cutoff) this._recalcCutoff(mod);
    });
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
    const meter = this.ctx.createAnalyser();
    meter.fftSize = 4096; // longer than the light takes to look again
    bypass.output.connect(meter);
    const samples = new Float32Array(4096);
    return {
      id, type, node: input, outputNode: bypass.output,
      outputs: { Out: bypass.output },
      inputs: { In: input },
      _nodes: [input, filter, bypass.output, bypass.wet, bypass.dry, meter],
      _filter: filter,
      _bypass: bypass,
      _meter: meter,
      peakLevel: () => {
        meter.getFloatTimeDomainData(samples);
        return samples.reduce((peak, v) => Math.max(peak, Math.abs(v)), 0);
      },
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

  _createEnvelope(id) {
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    const env = {
      id, type: "Envelope", node: gain, outputNode: gain,
      outputs: { Out: gain },
      inputs: { In: gain },
      _nodes: [gain],
      params: {
        attack: { value: 0.01, min: 0.001, max: 4, label: "Atk" },
        decay: { value: 0.2, min: 0.001, max: 4, label: "Dec" },
        sustain: { value: 0.6, min: 0, max: 1, label: "Sus" },
        release: { value: 0.5, min: 0.001, max: 8, label: "Rel" },
      },
      trigger: () => {
        const now = this.ctx.currentTime;
        const a = env.params.attack.value;
        const d = env.params.decay.value;
        const s = env.params.sustain.value;
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(0, now);
        gain.gain.linearRampToValueAtTime(1, now + a);
        gain.gain.linearRampToValueAtTime(s, now + a + d);
      },
      releaseEnv: () => {
        const now = this.ctx.currentTime;
        const r = env.params.release.value;
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(gain.gain.value, now);
        gain.gain.linearRampToValueAtTime(0, now + r);
      },
    };
    return env;
  }

  _createADSREnv(id) {
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    // Gate input: a GainNode that acts as a trigger receiver
    const gateIn = this.ctx.createGain();
    gateIn.gain.value = 0;
    const retrigIn = this.ctx.createGain();
    retrigIn.gain.value = 0;

    const env = {
      id, type: "ADSREnv", node: gain, outputNode: gain,
      outputs: { Out: gain },
      inputs: { In: gain, Gate: gateIn, Retrig: retrigIn },
      _nodes: [gain, gateIn, retrigIn],
      params: {
        attack: { value: 0.01, min: 0.001, max: 4, label: "Atk" },
        decay: { value: 0.2, min: 0.001, max: 4, label: "Dec" },
        sustain: { value: 0.6, min: 0, max: 1, label: "Sus" },
        release: { value: 0.5, min: 0.001, max: 8, label: "Rel" },
        attackCurve: { value: "lin", options: ["lin", "log", "exp"], label: "AtkC" },
        decayCurve: { value: "lin", options: ["lin", "log", "exp"], label: "DecC" },
        releaseCurve: { value: "lin", options: ["lin", "log", "exp"], label: "RelC" },
      },
      trigger: () => {
        const now = this.ctx.currentTime;
        const p = env.params;
        const a = p.attack.value;
        const d = p.decay.value;
        const s = p.sustain.value;
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(0, now);
        // Attack
        if (p.attackCurve.value === "exp") {
          gain.gain.exponentialRampToValueAtTime(1, now + a);
        } else {
          gain.gain.linearRampToValueAtTime(1, now + a);
        }
        // Decay
        if (p.decayCurve.value === "exp") {
          gain.gain.exponentialRampToValueAtTime(Math.max(s, 0.001), now + a + d);
        } else {
          gain.gain.linearRampToValueAtTime(s, now + a + d);
        }
      },
      releaseEnv: () => {
        const now = this.ctx.currentTime;
        const p = env.params;
        const r = p.release.value;
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(gain.gain.value, now);
        if (p.releaseCurve.value === "exp") {
          gain.gain.exponentialRampToValueAtTime(0.001, now + r);
          gain.gain.setValueAtTime(0, now + r + 0.001);
        } else {
          gain.gain.linearRampToValueAtTime(0, now + r);
        }
      },
    };
    return env;
  }

  _createLFO(id) {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 2;
    gain.gain.value = 100;
    osc.connect(gain);
    osc.start();
    return {
      id, type: "LFO", node: osc, outputNode: gain,
      outputs: { Out: gain },
      inputs: {},
      _nodes: [osc, gain],
      params: {
        rate: { value: 2, min: 0.05, max: 40, audioParam: osc.frequency, label: "Rate" },
        amount: { value: 100, min: 0, max: 2000, audioParam: gain.gain, label: "Amt" },
        waveform: { value: "sine", options: ["sine", "sawtooth", "square", "triangle"], label: "Wave" },
      },
    };
  }

  _createLFOA(id) {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const slaveGain = this.ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 2;
    gain.gain.value = 100;
    slaveGain.gain.value = 100;
    osc.connect(gain);
    osc.connect(slaveGain);
    osc.start();

    // Reset input: a GainNode used as a signal receiver
    const rstIn = this.ctx.createGain();
    rstIn.gain.value = 0;

    return {
      id, type: "LFOA", node: osc, outputNode: gain,
      outputs: { Out: gain, SlvOut: slaveGain },
      inputs: { Rst: rstIn, RateMod: osc.frequency },
      _nodes: [osc, gain, slaveGain, rstIn],
      _rangeMultiplier: 1,
      params: {
        rate: { value: 2, min: 0.05, max: 40, audioParam: osc.frequency, label: "Rate" },
        amount: { value: 100, min: 0, max: 2000, audioParam: gain.gain, label: "Amt" },
        waveform: { value: "sine", options: ["sine", "sawtooth", "square", "triangle", "random"], label: "Wave" },
        range: { value: "hi", options: ["hi", "lo", "sub"], label: "Range" },
        phase: { value: 0, min: 0, max: 360, label: "Phase" },
      },
    };
  }

  _createClkGen(id) {
    // Clock outputs as ConstantSourceNodes that pulse
    const clk24 = this.ctx.createConstantSource();
    const clk4 = this.ctx.createConstantSource();
    const sync = this.ctx.createConstantSource();
    clk24.offset.value = 0;
    clk4.offset.value = 0;
    sync.offset.value = 0;
    clk24.start(); clk4.start(); sync.start();

    const clk = {
      id, type: "ClkGen", node: clk24, outputNode: clk24,
      outputs: { Clk24: clk24, Clk4: clk4, Sync: sync },
      inputs: {},
      _nodes: [clk24, clk4, sync],
      _timerId: null,
      _tickCount: 0,
      _active: true,
      _clockSubscribers: [],
      _resetSubscribers: [],
      params: {
        bpm: { value: 120, min: 24, max: 214, label: "BPM" },
        active: { value: "on", options: ["on", "off"], label: "Active" },
      },
    };

    // Start clock scheduler
    const schedule = () => {
      if (!clk._active || clk.params.active.value === "off") {
        clk._timerId = setTimeout(schedule, 100);
        return;
      }
      const bpm = clk.params.bpm.value;
      const interval = 60 / (bpm * 24); // 24 PPQN
      const now = this.ctx.currentTime;
      const pulseLen = 0.005;

      // Clk24 pulse
      clk24.offset.setValueAtTime(1, now);
      clk24.offset.setValueAtTime(0, now + pulseLen);

      clk._tickCount++;
      // Audio-rate Clk pulses are silenced by the per-port mute gain when
      // patched; subscriber dispatch (clockTick / resetSeq) bypasses the
      // mute interposer, so skip those when muted. _tickCount keeps
      // advancing so the clock stays in phase when unmuted.
      const dispatchSubs = !clk._muted;
      // Clk4 = every 6 ticks (quarter note at 24 PPQN)
      if (clk._tickCount % 6 === 0) {
        clk4.offset.setValueAtTime(1, now);
        clk4.offset.setValueAtTime(0, now + pulseLen);
        // Notify clock subscribers on quarter note
        if (dispatchSubs && clk._clockSubscribers) {
          clk._clockSubscribers.forEach(({ moduleId }) => {
            const sub = this.modules.get(moduleId);
            if (sub && sub.clockTick) sub.clockTick();
          });
        }
      }
      // Sync = every 24 ticks (one bar at 24 PPQN, assuming 4/4)
      if (clk._tickCount % 24 === 0) {
        sync.offset.setValueAtTime(1, now);
        sync.offset.setValueAtTime(0, now + pulseLen);
        // Notify reset subscribers on bar
        if (dispatchSubs && clk._resetSubscribers) {
          clk._resetSubscribers.forEach(({ moduleId }) => {
            const sub = this.modules.get(moduleId);
            if (sub && sub.resetSeq) sub.resetSeq();
          });
        }
        clk._tickCount = 0;
      }

      clk._timerId = setTimeout(schedule, interval * 1000);
    };
    schedule();

    return clk;
  }

  _createRandomGen(id) {
    // Looping random buffer
    const bufferSize = this.ctx.sampleRate; // 1 second
    const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.playbackRate.value = 1;

    // Smoothing filter
    const smooth = this.ctx.createBiquadFilter();
    smooth.type = "lowpass";
    smooth.frequency.value = 5;
    smooth.Q.value = 0.5;

    const gain = this.ctx.createGain();
    gain.gain.value = 100;
    source.connect(smooth);
    smooth.connect(gain);
    source.start();

    return {
      id, type: "RandomGen", node: source, outputNode: gain,
      outputs: { Out: gain },
      inputs: {},
      _nodes: [source, smooth, gain],
      params: {
        rate: { value: 1, min: 0.1, max: 20, audioParam: source.playbackRate, label: "Rate" },
        smoothing: { value: 5, min: 0.5, max: 100, audioParam: smooth.frequency, label: "Smooth" },
        amount: { value: 100, min: 0, max: 2000, audioParam: gain.gain, label: "Amt" },
      },
    };
  }

  _createPortamentoA(id) {
    // Slew limiter using lowpass filter
    // Signal passes through: input → filter → output
    const input = this.ctx.createGain();
    const filter = this.ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 20; // Low cutoff = slow glide
    filter.Q.value = 0.5;
    const output = this.ctx.createGain();
    input.connect(filter);
    filter.connect(output);

    return {
      id, type: "PortamentoA", node: input, outputNode: output,
      outputs: { Out: output },
      inputs: { In: input },
      _nodes: [input, filter, output],
      params: {
        time: { value: 0.1, min: 0.0053, max: 1.355, label: "Time" },
        level: { value: 1, min: 0, max: 1, audioParam: output.gain, label: "Level" },
      },
    };
  }

  // ── Sequencers ───────────────────────────────────────────────────────────

  _createEventSeq(id) {
    const out1 = this.ctx.createConstantSource();
    const out2 = this.ctx.createConstantSource();
    out1.offset.value = 0; out2.offset.value = 0;
    out1.start(); out2.start();

    const seq = {
      id, type: "EventSeq", node: out1, outputNode: out1,
      outputs: { Out1: out1, Out2: out2 },
      inputs: { Clk: null, Rst: null }, // Virtual — handled by clock subscriber
      _nodes: [out1, out2],
      _triggers1: new Array(16).fill(false),
      _triggers2: new Array(16).fill(false),
      _currentStep: 0,
      _stepCount: 16,
      _gateTargetEnvelopes1: [],
      _gateTargetEnvelopes2: [],
      params: {
        steps: { value: 16, min: 1, max: 16, label: "Steps" },
      },
      clockTick: () => {
        const step = seq._currentStep;
        const now = this.ctx.currentTime;
        const pulseLen = 0.01;
        // Audio-rate pulses are silenced by the per-port mute gain; the JS
        // envelope-trigger dispatch bypasses it, so skip those when muted.
        // Step advance stays unguarded so timing remains coherent when unmuted.
        const dispatchEnvelopes = !seq._muted;
        if (seq._triggers1[step]) {
          out1.offset.setValueAtTime(1, now);
          out1.offset.setValueAtTime(0, now + pulseLen);
          if (dispatchEnvelopes) seq._gateTargetEnvelopes1.forEach(envId => {
            const envMod = this.modules.get(envId);
            if (envMod && envMod.trigger) envMod.trigger();
            if (envMod && envMod.releaseEnv) setTimeout(() => envMod.releaseEnv(), pulseLen * 1000 + 10);
          });
        }
        if (seq._triggers2[step]) {
          out2.offset.setValueAtTime(1, now);
          out2.offset.setValueAtTime(0, now + pulseLen);
          if (dispatchEnvelopes) seq._gateTargetEnvelopes2.forEach(envId => {
            const envMod = this.modules.get(envId);
            if (envMod && envMod.trigger) envMod.trigger();
            if (envMod && envMod.releaseEnv) setTimeout(() => envMod.releaseEnv(), pulseLen * 1000 + 10);
          });
        }
        // Clamp the step count to [1,16] before the modulo so a steps:0 from a
        // hand-edited patch can't produce (step+1)%0 = NaN → setValueAtTime(NaN).
        const count = Math.max(1, Math.min(16, Math.floor(Number(seq.params.steps.value)) || 1));
        seq._currentStep = (step + 1) % count;
      },
      resetSeq: () => { seq._currentStep = 0; },
    };
    return seq;
  }

  _createCtrlSeq(id) {
    const out = this.ctx.createConstantSource();
    out.offset.value = 0;
    out.start();

    const seq = {
      id, type: "CtrlSeq", node: out, outputNode: out,
      outputs: { Out: out },
      inputs: { Clk: null, Rst: null },
      _nodes: [out],
      _values: new Array(16).fill(0),
      _currentStep: 0,
      _stepCount: 16,
      params: {
        steps: { value: 16, min: 1, max: 16, label: "Steps" },
      },
      clockTick: () => {
        const step = seq._currentStep;
        const val = seq._values[step];
        out.offset.setValueAtTime(val, this.ctx.currentTime);
        // Clamp the step count to [1,16] before the modulo so a steps:0 from a
        // hand-edited patch can't produce (step+1)%0 = NaN → setValueAtTime(NaN).
        const count = Math.max(1, Math.min(16, Math.floor(Number(seq.params.steps.value)) || 1));
        seq._currentStep = (step + 1) % count;
      },
      resetSeq: () => { seq._currentStep = 0; },
    };
    return seq;
  }

  _createNoteSeqA(id) {
    const noteOut = this.ctx.createConstantSource();
    const gateOut = this.ctx.createConstantSource();
    noteOut.offset.value = 0; gateOut.offset.value = 0;
    noteOut.start(); gateOut.start();

    const seq = {
      id, type: "NoteSeqA", node: noteOut, outputNode: noteOut,
      outputs: { Note: noteOut, Gate: gateOut },
      inputs: { Clk: null, Rst: null },
      _nodes: [noteOut, gateOut],
      _pitchValues: [60,62,64,65,67,69,71,72,60,62,64,65,67,69,71,72],
      _gatePattern: new Array(16).fill(true),
      _currentStep: 0,
      _stepCount: 16,
      _gateTargetEnvelopes: [],
      _pitchTargets: [],
      params: {
        steps: { value: 16, min: 1, max: 16, label: "Steps" },
      },
      clockTick: () => {
        const step = seq._currentStep;
        const midi = seq._pitchValues[step];
        const freq = NOTE_FREQ(midi);
        const now = this.ctx.currentTime;
        const gateOn = seq._gatePattern[step];
        // Audio-rate Note/Gate writes are silenced by the per-port mute gain
        // when patched; the virtual _pitchTargets / _gateTargetEnvelopes
        // dispatches bypass it, so skip those when muted. Step advance and
        // ConstantSource writes stay unguarded for timing coherence.
        const dispatch = !seq._muted;
        noteOut.offset.setValueAtTime(freq, now);
        if (dispatch) this._sendNote(seq, midi);
        if (gateOn) {
          gateOut.offset.setValueAtTime(1, now);
          gateOut.offset.setValueAtTime(0, now + 0.05);
          if (dispatch) seq._gateTargetEnvelopes.forEach(envId => {
            const envMod = this.modules.get(envId);
            if (envMod && envMod.trigger) envMod.trigger();
            if (envMod && envMod.releaseEnv) setTimeout(() => envMod.releaseEnv(), 60);
          });
        } else {
          gateOut.offset.setValueAtTime(0, now);
        }
        // Clamp the step count to [1,16] before the modulo so a steps:0 from a
        // hand-edited patch can't produce (step+1)%0 = NaN → setValueAtTime(NaN).
        const count = Math.max(1, Math.min(16, Math.floor(Number(seq.params.steps.value)) || 1));
        seq._currentStep = (step + 1) % count;
      },
      resetSeq: () => { seq._currentStep = 0; },
    };
    return seq;
  }

  _createNoteSeqB(id) {
    // Same audio engine as NoteSeqA, different type for UI
    const noteOut = this.ctx.createConstantSource();
    const gateOut = this.ctx.createConstantSource();
    noteOut.offset.value = 0; gateOut.offset.value = 0;
    noteOut.start(); gateOut.start();

    const seq = {
      id, type: "NoteSeqB", node: noteOut, outputNode: noteOut,
      outputs: { Note: noteOut, Gate: gateOut },
      inputs: { Clk: null, Rst: null },
      _nodes: [noteOut, gateOut],
      _pitchValues: [60,62,64,65,67,69,71,72,60,62,64,65,67,69,71,72],
      _gatePattern: new Array(16).fill(true),
      _currentStep: 0,
      _stepCount: 16,
      _gateTargetEnvelopes: [],
      _pitchTargets: [],
      params: {
        steps: { value: 16, min: 1, max: 16, label: "Steps" },
        baseOctave: { value: 3, min: 1, max: 6, label: "Oct" },
      },
      clockTick: () => {
        const step = seq._currentStep;
        const midi = seq._pitchValues[step];
        const freq = NOTE_FREQ(midi);
        const now = this.ctx.currentTime;
        const gateOn = seq._gatePattern[step];
        // See NoteSeqA above — mute skips JS dispatch only.
        const dispatch = !seq._muted;
        noteOut.offset.setValueAtTime(freq, now);
        if (dispatch) this._sendNote(seq, midi);
        if (gateOn) {
          gateOut.offset.setValueAtTime(1, now);
          gateOut.offset.setValueAtTime(0, now + 0.05);
          if (dispatch) seq._gateTargetEnvelopes.forEach(envId => {
            const envMod = this.modules.get(envId);
            if (envMod && envMod.trigger) envMod.trigger();
            if (envMod && envMod.releaseEnv) setTimeout(() => envMod.releaseEnv(), 60);
          });
        } else {
          gateOut.offset.setValueAtTime(0, now);
        }
        // Clamp the step count to [1,16] before the modulo so a steps:0 from a
        // hand-edited patch can't produce (step+1)%0 = NaN → setValueAtTime(NaN).
        const count = Math.max(1, Math.min(16, Math.floor(Number(seq.params.steps.value)) || 1));
        seq._currentStep = (step + 1) % count;
      },
      resetSeq: () => { seq._currentStep = 0; },
    };
    return seq;
  }

  // ── Level ────────────────────────────────────────────────────────────────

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
    return {
      id, type: "Panner", node: panner, outputNode: panner,
      outputs: { Out: panner },
      inputs: { In: panner, PanMod: panner.pan },
      _nodes: [panner],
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
    const gain = this.ctx.createGain();
    gain.gain.value = 0.5;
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
    // Output has no audio output port, so the lazy per-port mute pattern in
    // connect()/disconnect() never reaches it. Interpose a dedicated mute gain
    // between Output's level gain and the master bus so the M button still
    // does something meaningful on Output (silences the final mix).
    const outputMuteGain = this.ctx.createGain();
    outputMuteGain.gain.value = 1;
    gain.connect(outputMuteGain);
    outputMuteGain.connect(this.masterGain);
    return {
      id, type: "Output", node: gain, outputNode: null,
      outputs: {},
      inputs: { InL: jacks[0].jack, InR: jacks[1].jack },
      _nodes: [...jacks.flatMap((j) => [j.jack, j.splitter]), whole, sides, merger, gain, outputMuteGain],
      _outputWhole: whole,
      _outputSides: sides,
      _outputMuteGain: outputMuteGain,
      params: {
        level: { value: 0.5, min: 0, max: 1, audioParam: gain.gain, label: "Level" },
      },
    };
  }

  _updateSides(mod) {
    if (mod.type !== "Output") return;
    const used = (port) => this.connections.some((c) => c.toId === mod.id && c.toPort === port);
    const both = used("InL") && used("InR");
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
    input.connect(delay);
    delay.connect(feedback);
    feedback.connect(delay);
    input.connect(output);
    delay.connect(output);
    return {
      id, type: "ShortDelay", node: input, outputNode: output,
      outputs: { Out: output },
      inputs: { In: input, TimeMod: delay.delayTime },
      _nodes: [input, delay, feedback, output],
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
    // Note output: ConstantSourceNode whose value = frequency in Hz
    const noteOut = this.ctx.createConstantSource();
    noteOut.offset.value = 0;
    noteOut.start();

    // Gate output: ConstantSourceNode, 1 when key held, 0 when released
    const gateOut = this.ctx.createConstantSource();
    gateOut.offset.value = 0;
    gateOut.start();

    // Velocity output
    const velOut = this.ctx.createConstantSource();
    velOut.offset.value = 0;
    velOut.start();

    const kbd = {
      id, type: "Keyboard", node: noteOut, outputNode: noteOut,
      outputs: { Note: noteOut, Gate: gateOut, Vel: velOut },
      inputs: {},
      _nodes: [noteOut, gateOut, velOut],
      _gateTargetEnvelopes: [], // filled by connect/disconnect
      _pitchTargets: [], // { audioParam, moduleId, port } — see _sendNote
      _currentNote: -1,
      params: {
        octave: { value: 0, min: -2, max: 4, label: "Oct" },
      },
      // Play a note: set frequency, trigger connected envelopes.
      // Skip everything when muted — Note/Gate/Vel are virtual CV outputs
      // that bypass the per-port mute gain (they're written via direct
      // _pitchTargets / _gateTargetEnvelopes dispatch in connect()), so
      // the audio-rate mute interposer can't silence them. releaseNote
      // intentionally stays unguarded so envelopes triggered before the
      // mute can still release cleanly.
      playNote: (midiNote) => {
        if (kbd._muted) return;
        const octShift = kbd.params.octave.value * 12;
        const freq = NOTE_FREQ(midiNote + octShift);
        const now = this.ctx.currentTime;
        noteOut.offset.setValueAtTime(freq, now);
        gateOut.offset.setValueAtTime(1, now);
        velOut.offset.setValueAtTime(0.8, now);
        kbd._currentNote = midiNote;
        this._trackKeyboard({ id, note: midiNote + octShift });
        this._sendNote(kbd, midiNote + octShift);
        // Trigger connected envelopes
        kbd._gateTargetEnvelopes.forEach(envId => {
          const envMod = this.modules.get(envId);
          if (envMod && envMod.trigger) envMod.trigger();
        });
      },
      releaseNote: (midiNote) => {
        if (kbd._currentNote !== midiNote) return;
        gateOut.offset.setValueAtTime(0, this.ctx.currentTime);
        kbd._currentNote = -1;
        // Release connected envelopes
        kbd._gateTargetEnvelopes.forEach(envId => {
          const envMod = this.modules.get(envId);
          if (envMod && envMod.releaseEnv) envMod.releaseEnv();
        });
      },
    };

    return kbd;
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
    // job is rejecting unknown ports. (Virtual ports are own keys mapped to
    // null, so they still fall through to their branches below unchanged.)
    const outputNode = Object.prototype.hasOwnProperty.call(fromMod.outputs, fromPort)
      ? fromMod.outputs[fromPort] : undefined;
    const inputNode = Object.prototype.hasOwnProperty.call(toMod.inputs, toPort)
      ? toMod.inputs[toPort] : undefined;

    // Master/Slave connection: Slv output -> Mst input (virtual, no audio)
    if (fromPort === "Slv" && toPort === "Mst" && toMod._recalcFreq) {
      if (!fromMod._slaveTargets) fromMod._slaveTargets = [];
      fromMod._slaveTargets.push({ moduleId: toId });
      toMod._masterModId = fromId;
      toMod._masterFreq = fromMod._frequency || fromMod.params.frequency?.value || 220;
      toMod._recalcFreq();
      this.connections.push({ fromId, fromPort, toId, toPort });
      return true;
    }

    // Clock subscriber: clock output -> sequencer Clk input
    if (toPort === "Clk" && toMod.clockTick) {
      if (!fromMod._clockSubscribers) fromMod._clockSubscribers = [];
      fromMod._clockSubscribers.push({ moduleId: toId });
      this.connections.push({ fromId, fromPort, toId, toPort });
      return true;
    }

    // Reset subscriber: Sync/Rst output -> sequencer Rst input
    if (toPort === "Rst" && toMod.resetSeq) {
      if (!fromMod._resetSubscribers) fromMod._resetSubscribers = [];
      fromMod._resetSubscribers.push({ moduleId: toId });
      this.connections.push({ fromId, fromPort, toId, toPort });
      return true;
    }

    if (!outputNode || !inputNode) return false;

    // Note -> PitchMod: direct pitch tracking (Keyboard, NoteSeqA, NoteSeqB).
    // No audio flows: _sendNote works out the pitch, so the attenuator's gain node
    // is bypassed here and its setting applied in _noteRatio.
    const isNoteSource = NOTE_SOURCES.has(fromMod.type) && fromPort === "Note";
    if (isNoteSource) {
      const pitchTarget = toMod._originalInputs?.[toPort] || inputNode;
      if (pitchTarget instanceof AudioParam) {
        fromMod._pitchTargets.push({ audioParam: pitchTarget, moduleId: toId, port: toPort });
        this.connections.push({ fromId, fromPort, toId, toPort });
        this._retune(toMod);
        return true;
      }
    }

    try {
      const muteGain = this._getOrCreateMuteGain(fromMod, fromPort, outputNode);
      muteGain.connect(inputNode);
      this.connections.push({ fromId, fromPort, toId, toPort });
      this._updateIdle(toMod);
      this._updateSides(toMod);

      // Gate target tracking: Keyboard/NoteSeq Gate -> envelope
      const isGateSource = (fromMod.type === "Keyboard" || fromMod.type === "NoteSeqA" || fromMod.type === "NoteSeqB") && fromPort === "Gate";
      if (isGateSource && toMod.trigger && toMod.releaseEnv) {
        fromMod._gateTargetEnvelopes.push(toId);
      }

      // EventSeq Out1/Out2 gate tracking
      if (fromMod.type === "EventSeq" && toMod.trigger && toMod.releaseEnv) {
        if (fromPort === "Out1") fromMod._gateTargetEnvelopes1.push(toId);
        if (fromPort === "Out2") fromMod._gateTargetEnvelopes2.push(toId);
      }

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

    // Master/Slave disconnect
    if (fromPort === "Slv" && toPort === "Mst" && fromMod._slaveTargets) {
      fromMod._slaveTargets = fromMod._slaveTargets.filter(s => s.moduleId !== toId);
      if (toMod._masterModId === fromId) {
        toMod._masterModId = null;
        toMod._masterFreq = 0;
        toMod._recalcFreq();
      }
      this.connections = this.connections.filter(
        (c) => !(c.fromId === fromId && c.fromPort === fromPort && c.toId === toId && c.toPort === toPort)
      );
      return;
    }

    // Clock subscriber disconnect
    if (toPort === "Clk" && fromMod._clockSubscribers) {
      fromMod._clockSubscribers = fromMod._clockSubscribers.filter(s => s.moduleId !== toId);
      this.connections = this.connections.filter(
        (c) => !(c.fromId === fromId && c.fromPort === fromPort && c.toId === toId && c.toPort === toPort)
      );
      return;
    }

    // Reset subscriber disconnect
    if (toPort === "Rst" && fromMod._resetSubscribers) {
      fromMod._resetSubscribers = fromMod._resetSubscribers.filter(s => s.moduleId !== toId);
      this.connections = this.connections.filter(
        (c) => !(c.fromId === fromId && c.fromPort === fromPort && c.toId === toId && c.toPort === toPort)
      );
      return;
    }

    // Own-property port resolution — mirror connect()'s guard so hostile
    // port names from a patch file can't resolve through the prototype chain.
    const outputNode = Object.prototype.hasOwnProperty.call(fromMod.outputs, fromPort)
      ? fromMod.outputs[fromPort] : undefined;
    const inputNode = Object.prototype.hasOwnProperty.call(toMod.inputs, toPort)
      ? toMod.inputs[toPort] : undefined;
    if (!outputNode || !inputNode) return;

    // Note pitch targets (Keyboard, NoteSeqA, NoteSeqB) — mirror connect()'s
    // _originalInputs lookup so we cleanly remove the tracked AudioParam.
    const isNoteSource = NOTE_SOURCES.has(fromMod.type) && fromPort === "Note";
    const pitchTarget = isNoteSource ? (toMod._originalInputs?.[toPort] || inputNode) : null;
    if (isNoteSource && pitchTarget instanceof AudioParam) {
      fromMod._pitchTargets = fromMod._pitchTargets.filter(
        pt => !(pt.moduleId === toId && pt.port === toPort)
      );
    } else {
      // Mirror connect(): the per-port mute gain owns the downstream edges,
      // so disconnect against it (not the raw outputNode) when one exists.
      const sourceNode = fromMod._muteGains?.[fromPort] || outputNode;
      try {
        sourceNode.disconnect(inputNode);
      } catch (e) {
        if (e.name !== "InvalidAccessError") {
          console.error("AudioEngine.disconnect: unexpected error", e);
        }
      }
    }

    this.connections = this.connections.filter(
      (c) => !(c.fromId === fromId && c.fromPort === fromPort && c.toId === toId && c.toPort === toPort)
    );

    this._updateIdle(toMod);
    this._updateSides(toMod);
    if (isNoteSource) this._retune(toMod);

    // Gate target tracking: remove (Keyboard, NoteSeqA, NoteSeqB)
    const isGateSource = (fromMod.type === "Keyboard" || fromMod.type === "NoteSeqA" || fromMod.type === "NoteSeqB") && fromPort === "Gate";
    if (isGateSource) {
      fromMod._gateTargetEnvelopes = fromMod._gateTargetEnvelopes.filter(eid => eid !== toId);
    }

    // EventSeq gate tracking
    if (fromMod.type === "EventSeq") {
      if (fromPort === "Out1") fromMod._gateTargetEnvelopes1 = fromMod._gateTargetEnvelopes1.filter(eid => eid !== toId);
      if (fromPort === "Out2") fromMod._gateTargetEnvelopes2 = fromMod._gateTargetEnvelopes2.filter(eid => eid !== toId);
    }
  }

  removeModule(id) {
    const mod = this.modules.get(id);
    if (!mod) return;
    // Disconnect everything
    const toRemove = this.connections.filter((c) => c.fromId === id || c.toId === id);
    toRemove.forEach((c) => this.disconnect(c.fromId, c.fromPort, c.toId, c.toPort));
    // Stop clock timer if ClkGen
    if (mod.type === "ClkGen" && mod._timerId) {
      clearTimeout(mod._timerId);
      mod._active = false;
    }
    // Clean up master->slave references
    if (mod._slaveTargets) {
      mod._slaveTargets.forEach(({ moduleId }) => {
        const slave = this.modules.get(moduleId);
        if (slave) { slave._masterModId = null; slave._masterFreq = 0; slave._recalcFreq(); }
      });
    }
    // Clean up slave->master references
    if (mod._masterModId) {
      const master = this.modules.get(mod._masterModId);
      if (master && master._slaveTargets) {
        master._slaveTargets = master._slaveTargets.filter(s => s.moduleId !== id);
      }
    }
    // Stop and disconnect all internal nodes
    const nodes = mod._nodes || [mod.node, mod.outputNode].filter(Boolean);
    nodes.forEach((n) => {
      try { if (n.stop) n.stop(); } catch (e) {}
      try { n.disconnect(); } catch (e) {}
    });
    this.modules.delete(id);
    if (this._keyboardNote?.id === id) this._trackKeyboard(null);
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
    if (typeof value !== "string") {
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
    p.value = value;
    if (p.audioParam) {
      const audioValue = p.curve ? applyAttenuatorCurve(value, p.min, p.max, p.curve) : value;
      p.audioParam.setValueAtTime(audioValue, this.ctx.currentTime);
    }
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
    // FilterC: sync freq/res across all 3 filters
    if (mod.type === "FilterC") {
      if (paramName === "frequency") {
        mod._filters.forEach(f => f.frequency.setValueAtTime(value, this.ctx.currentTime));
      } else if (paramName === "resonance") {
        mod._filters.forEach(f => f.Q.setValueAtTime(value, this.ctx.currentTime));
      }
      // GComp (Gain Compensation) — FilterC "GC" button (manual p138): "lower
      // the gain ... if the resonance is increased ... to reduce the risk of any
      // unwanted clipping." We cancel the biquad's actual resonance peak boost
      // so the level stays constant as resonance rises — the documented Nord
      // behaviour. The exact hardware curve is proprietary/unpublished, so this
      // is a DSP-grounded reconstruction (playbook §2) pinned to the biquad's
      // true peak-gain physics. Per type: LP/HP peak grows with Q → get the
      // makeup; BP is 0 dB-normalised in Web Audio → none. _makeupGains = [lpG, bpG, hpG].
      if (paramName === "resonance" || paramName === "gainComp") {
        const on = mod.params.gainComp.value === "on";
        const lphp = on ? filterGcMakeup(mod.params.resonance.value) : 1;
        const [lpG, bpG, hpG] = mod._makeupGains;
        lpG.gain.setValueAtTime(lphp, this.ctx.currentTime);
        hpG.gain.setValueAtTime(lphp, this.ctx.currentTime);
        bpG.gain.setValueAtTime(1, this.ctx.currentTime);
      }
    }
    // FilterE: sync freq/res/type across both filters, handle slope change
    if (mod.type === "FilterE") {
      if (paramName === "frequency") {
        mod._filter1.frequency.setValueAtTime(value, this.ctx.currentTime);
        mod._filter2.frequency.setValueAtTime(value, this.ctx.currentTime);
      } else if (paramName === "resonance") {
        mod._filter1.Q.setValueAtTime(value, this.ctx.currentTime);
        mod._filter2.Q.setValueAtTime(value, this.ctx.currentTime);
      } else if (paramName === "filterType") {
        mod._filter1.type = value;
        mod._filter2.type = value;
      } else if (paramName === "slope") {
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
      // GComp (Gain Compensation) — FilterE "GC" button (manual p140): cancel
      // the resonance peak boost so the level holds constant as resonance rises
      // (documented Nord behaviour; proprietary curve, so a DSP-grounded
      // reconstruction — playbook §2). Applied at the downstream _output gain,
      // which composes with the slope rewire. Only LP/HP boost; BP/notch are
      // 0 dB-normalised → makeup 1. The 24 dB slope cascades two identical
      // biquads, doubling the dB boost, so square the makeup. Recompute on
      // filterType/slope as well as resonance/gainComp.
      if (paramName === "resonance" || paramName === "gainComp" || paramName === "filterType" || paramName === "slope") {
        const on = mod.params.gainComp.value === "on";
        const type = mod.params.filterType.value;
        let comp = 1;
        if (on && (type === "lowpass" || type === "highpass")) {
          comp = filterGcMakeup(mod.params.resonance.value);
          if (mod.params.slope.value === "24dB") comp *= comp;
        }
        mod._output.gain.setValueAtTime(comp, this.ctx.currentTime);
      }
    }
    if (mod._cutoff && (paramName === "frequency" || paramName === "kbt")) this._recalcCutoff(mod);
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
    if (mod.type === "LevMult" || mod.type === "LevAdd") {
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
    // Noise: swap source buffer when color changes (buffer can't change after start())
    if (mod.type === "Noise" && paramName === "color") {
      const oldSrc = mod.node;
      try { oldSrc.stop(); } catch (e) {}
      try { oldSrc.disconnect(); } catch (e) {}
      mod._nodes = mod._nodes.filter((n) => n !== oldSrc);
      const newSrc = this.ctx.createBufferSource();
      newSrc.buffer = value === "pink" ? mod._pinkBuffer : mod._whiteBuffer;
      newSrc.loop = true;
      newSrc.connect(mod.outputNode);
      newSrc.start();
      mod.node = newSrc;
      mod._nodes.push(newSrc);
    }
    // PortamentoA: time -> filter frequency
    if (mod.type === "PortamentoA" && paramName === "time") {
      // Higher time = lower cutoff = slower glide
      const cutoff = Math.max(0.5, 1 / (value * 2));
      mod._nodes[1].frequency.setValueAtTime(cutoff, this.ctx.currentTime);
    }
    // LFOA: range multiplier
    if (mod.type === "LFOA" && paramName === "range") {
      const baseRate = mod.params.rate.value;
      const mult = value === "lo" ? 0.1 : value === "sub" ? 0.01 : 1;
      mod._rangeMultiplier = mult;
      mod.node.frequency.setValueAtTime(baseRate * mult, this.ctx.currentTime);
    }
    if (mod.type === "LFOA" && paramName === "rate") {
      const mult = mod._rangeMultiplier || 1;
      mod.node.frequency.setValueAtTime(value * mult, this.ctx.currentTime);
    }
    // FormantOsc: vowel/timbre both feed one interpolation model so that
    // changing vowel honours the live timbre and the two stay commutative.
    if (mod.type === "FormantOsc" && (paramName === "vowel" || paramName === "timbre")) {
      this._applyFormants(mod);
    }
    // Master oscillators: own tuning, or how far a pitch input moves it
    if (mod._pitchParams && (paramName === "coarse" || paramName === "fine" || paramName === "frequency" || /^Pitch.*Atten$/.test(paramName))) {
      this._retune(mod);
    }
    // OscA: waveform string -> integer for sync-osc-processor
    if (mod.type === "OscA" && paramName === "waveform") {
      const w = WAVE_INT[value];
      if (w !== undefined) {
        mod.node.parameters.get("waveform").setValueAtTime(w, this.ctx.currentTime);
      }
    }
    // Slave oscillators: recalc on partial/detune/fine/octShift change
    const isSlaveType = mod.type?.startsWith("OscSlv") || mod.type === "OscSineBank";
    if (isSlaveType && (paramName === "partials" || paramName === "detune" || paramName === "fine" || paramName === "octShift")) {
      if (mod._recalcFreq) mod._recalcFreq();
    }
    // OscSineBank: recalc on tune/fine changes
    if (mod.type === "OscSineBank" && (paramName.startsWith("tune") || paramName.startsWith("fine"))) {
      if (mod._recalcFreq) mod._recalcFreq();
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
        target[i] = Number.isFinite(raw) ? raw : 0;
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
  }

  triggerEnvelopes() {
    this.modules.forEach((mod) => {
      if (mod.trigger) mod.trigger();
    });
  }

  releaseEnvelopes() {
    this.modules.forEach((mod) => {
      if (mod.releaseEnv) mod.releaseEnv();
    });
  }
}

export default AudioEngine;
