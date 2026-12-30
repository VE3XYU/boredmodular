// ─── The modules of a .pch file ─────────────────────────────────────────────
// For each module type number: which of ours it is, and what each of its jacks
// and controls is here. The file lists both by position, so order matters.
//
// A control holds 0 to 127, or fewer. The scales are the manual's; where it only
// gives the ends, the positions between them were checked against the values the
// original's editor shows.
//
//   jack     { port }          ours
//            { port, near }    ours, but not quite the same: say how
//            { gap }           we have none: its cables are left out
//   control  { put }           sets our params, given (value, module, all values)
//            { gap, lost }     no match: say so if `lost` is true, given (value, all
//                              values, a test for a cable at one of our jacks)
//            { reading }       only what a display shows
//            { cuts }          names a jack whose cable does nothing at this value
//   Both `near` and `gap` are words for the message. `near` can have a `lost` too.
//
// `note` is something to say about every module of the kind.

import { RATIOS } from "./dynamics";
import { ENVELOPE_TIMES } from "./envelopeTimes";
import { E4_FREQ } from "./units";

const TOP = 127;
const hold = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ─── Scales ─────────────────────────────────────────────────────────────────

const part = (v) => v / TOP; // 0 to 1
const centred = (v) => (v <= 64 ? (v - 64) / 64 : (v - 64) / 63); // -1 to 1, 0 at 12 o'clock
const between = (lo, hi) => (v) => lo * Math.pow(hi / lo, v / TOP); // by equal ratios
const semitones = (v, from = 64) => Math.pow(2, (v - from) / 12);
const cents = (v) => ((v - 64) * 100) / 128;
const units = (v) => (v === TOP ? 64 : v - 64); // -64 to 64
const halves = (v) => (v === TOP ? 64 : v / 2); // 0 to 64
const time = (v) => ENVELOPE_TIMES[v];
const filterHz = (v) => hold(330 * semitones(v, 60), 10, 15800);
const eqHz = between(20, 16000);
const pulseWidth = (v) => (v === 64 ? 0.5 : hold((v + 1) / 129.6, 0.01, 0.99));
const tracking = (v) => (v === 64 ? 1 : (2 * v) / TOP);
const bpm = (v) => (v <= 32 ? 24 + 2 * v : v <= 96 ? 56 + v : 2 * v - 40);
const resonance = (v) => 0.1 + 29.9 * part(v); // of a Web Audio filter, in dB
// The manual calls mixer knobs linear (type I).
const mixLevel = part;

// ─── Building blocks ────────────────────────────────────────────────────────

const to = (key, scale = part) => ({ put: (v, m) => { m.params[key] = scale(v); } });
const pick = (key, options) => ({ put: (v, m) => { m.params[key] = options[Math.min(v, options.length - 1)]; } });
const button = (key) => pick(key, ["off", "on"]);
const near = (words, control, lost = () => true) => ({ ...control, near: words, lost });
const gap = (words, lost = (v) => v !== 0) => ({ gap: words, lost });
const mute = { put: (v, m) => { if (v) m.mute = true; } };
// Mono makes all voices of an LFO run together. With one voice there is nothing to hear.
const mono = { put: () => {} };
// Which way a display counts. It changes nothing but the reading, so all of them
// together get one line.
const reading = { reading: true };

const coarse = (reach) => ({
  put: (v, m) => {
    m.params.coarse = hold(v - 64, -reach, reach);
    m.params.frequency = E4_FREQ * Math.pow(2, (v - 64 - m.params.coarse) / 12);
  },
});
const fine = to("fine", cents);
const TUNING = [coarse(64), fine];
// A slave's Detune: whole octaves go to our Partials, which reach further.
const detune = {
  put: (v, m) => {
    const octaves = hold(Math.round((v - 64) / 12), -5, 5);
    m.params.partials = Math.pow(2, octaves);
    m.params.detune = v - 64 - 12 * octaves;
  },
};
const kbt = to("kbt", tracking);
const fm = to("fmDepth", (v) => 1000 * part(v));
// The knob beside a filter's Freq input goes up to twice the signal.
const freqMod = (port) => near("the Freq modulation knob stops at x1 here, and the patch has it higher", to(`${port}Atten`, (v) => Math.min(1, v / 64)), (v) => v > 64);
const WAVES = ["sine", "triangle", "sawtooth", "square"];
const LFO_WAVES = ["sine", "triangle", "sawtooth", "sawDown", "square"];
const speed = to("speed", (v) => v);
const range = pick("range", ["sub", "lo", "hi"]);
const phase = to("phase", (v) => v * 2.8125 - 180);
const unit = pick("unit", ["ratio", "rate"]);

const AM = { port: "AM", near: "a signal at AM adds to the level here, instead of setting it" };
const toJack = (jack) => (typeof jack === "string" ? { port: jack } : jack);
const none = (words) => ({ gap: words });

// `fixed` is for controls the original lacks: what makes ours behave as it did.
function define(type, inputs, outputs, controls = [], { fixed = {}, custom = [], note } = {}) {
  return { type, inputs: inputs.map(toJack), outputs: outputs.map(toJack), controls, custom, fixed, note };
}
const FULL = { level: 1 };
const slave = (type, inputs, controls) => define(type, ["Mst", ...inputs], ["Out"], [detune, fine, ...controls, mute], { fixed: FULL, custom: [reading] });
const lfoSlave = (type) => define(type, ["Mst"], ["Out"], [speed], { custom: [unit] });
const oneToSixteen = (make) => Array.from({ length: 16 }, (_, i) => make(i));

// ─── Sequencers ─────────────────────────────────────────────────────────────

const step = (key, i, scale) => ({
  put: (v, m, all) => {
    m.internalState = m.internalState || {};
    m.internalState[key] = m.internalState[key] || new Array(16).fill(0);
    m.internalState[key][i] = scale(v, all);
  },
});
const stepCount = near("it has 16 steps at most here, and the patch uses more", to("steps", (v) => Math.min(16, v + 1)), (v) => v > 15);
const loop = gap("Loop is off in the patch, and here it always goes round", (v) => v === 0);
const LINK = none("no Link output");
const SYNC = none("no Snc output");
const sequencer = [stepCount, gap("no edit position", () => false), gap("no Record"), gap("no Stop: it runs whenever its clock does"), loop];

// ─── Dynamics ───────────────────────────────────────────────────────────────

const SIDES = [["InL", "InR", "Side"], ["L", "R"]];
const quick = between(0.0005, 0.7674);
const letGo = to("release", between(0.125, 10.2));
const ratio = to("ratio", (v) => RATIOS[Math.min(v, RATIOS.length - 1)]);
const from = (lowest, highest) => (v) => Math.min(highest, v + lowest);
const dynamicsButtons = [button("sideOn"), button("monitor"), button("bypass")];

export const PCH_MODULES = {
  // ── In/Out ──
  1: define("Keyboard", [], ["Note", "Gate", "Vel", "RelVel"]),
  63: define("KeyboardPatch", [], ["Note", "Gate", "Vel", "RelVel"]),
  65: define("MIDIGlobal", [], ["Clock", "Sync", "Active"]),
  2: define("AudioIn", [], ["L", "R"], [], { note: "it stays silent until you press On" }),
  127: define("PolyAreaIn", [], ["L", "R"], [button("boost")]),
  5: define("Output1", ["In"], [], [to("level"), pick("dest", ["1", "2", "3", "4", "CVA L", "CVA R"]), mute]),
  4: define("Output", ["InL", "InR"], [], [to("level"), pick("dest", ["1/2", "3/4", "CVA"]), mute]),
  3: define("Output4", ["In1", "In2", "In3", "In4"], [], [to("level")]),
  67: define("NoteDetect", [], ["Gate", "Vel", "RelVel"], [to("note", (v) => v)]),
  100: define("KeybSplit", ["NoteIn", "GateIn", "VelIn"], ["Note", "Gate", "Vel"], [to("lower", (v) => v), to("upper", (v) => v)]),

  // ── Oscillators ──
  97: define("MasterOsc", ["Pitch1", "Pitch2"], ["Slv"], [...TUNING, button("kbt"), to("Pitch1Atten"), to("Pitch2Atten")], { custom: [reading] }),
  7: define("OscA", ["Sync", "FmMod", "Pitch1", "Pitch2", "PWMod"], ["Out", "Slv"], [
    ...TUNING, kbt, to("pulseWidth", pulseWidth), pick("waveform", WAVES), to("Pitch1Atten"), to("Pitch2Atten"), fm, to("pwModDepth"), mute,
  ], { fixed: FULL, custom: [reading] }),
  8: define("OscB", ["FmMod", "Pitch1", "Pitch2", none("no input for pulse width")], ["Out", "Slv"], [
    coarse(60), fine, kbt, pick("waveform", WAVES), to("Pitch1Atten"), to("Pitch2Atten"), fm,
    gap("no pulse width: its pulse is always square", (v, all) => all[3] === 3 && v > 0), mute,
  ], { fixed: FULL, custom: [reading] }),
  9: define("OscC", ["FMA", "PitchMod", AM], ["Out", "Slv"], [...TUNING, button("kbt"), to("PitchModAtten"), fm, mute], { fixed: FULL, custom: [reading] }),
  107: define("SpectralOsc", ["FMA", "Pitch1", "Pitch2", "ShapeMod"], ["Out", "Slv"], [
    coarse(24), fine, to("spectralShape"), pick("partialsMode", ["odd", "all"]), to("Pitch1Atten"), to("Pitch2Atten"), fm, to("ShapeModAtten"), button("kbt"), mute,
  ], { fixed: FULL, custom: [reading] }),
  96: define("FormantOsc", ["Pitch1", "Pitch2", none("no input for timbre")], ["Out", "Slv"], [
    ...TUNING, button("kbt"), mute,
    near("it has 5 vowels here instead of 127 timbres", {
      put: (v, m) => {
        const at = 4 * part(v);
        const vowel = Math.min(3, Math.floor(at));
        m.params.vowel = ["A", "E", "I", "O"][vowel];
        m.params.timbre = at - vowel;
      },
    }),
    to("Pitch1Atten"), to("Pitch2Atten"),
  ], { fixed: FULL, custom: [reading] }),
  14: slave("OscSlvA", ["FMA", "Sync", AM], [pick("waveform", WAVES), fm]),
  10: slave("OscSlvB", ["PwMod"], [to("pulseWidth", pulseWidth), to("PwModAtten")]),
  11: slave("OscSlvC", ["FMA"], [fm]),
  12: slave("OscSlvD", ["FMA"], [fm]),
  13: slave("OscSlvE", ["FMA", AM], [fm]),
  85: slave("OscSlvFM", ["FMB", "Sync"], [to("octShift", (v) => (v ? -3 : 0)), fm]),
  106: define("OscSineBank", ["Mst", "MixIn", "Sync", ...[1, 2, 3, 4, 5, 6].map((n) => ({ ...AM, port: `AM${n}` }))], ["Out"], [
    ...[1, 2, 3, 4, 5, 6].flatMap((n) => [
      near("its partials reach 5 octaves here, and the patch goes further", to(`tune${n}`, (v) => hold(semitones(v), 1 / 32, 32)), (v) => Math.abs(v - 64) > 60),
      to(`fine${n}`, cents),
      to(`level${n}`, mixLevel),
    ]),
    // A partial has no mute button here. Its level does the same.
    ...[1, 2, 3, 4, 5, 6].map((n) => ({ put: (v, m) => { if (v) m.params[`level${n}`] = 0; } })),
  ], { fixed: { masterLevel: 1 } }),
  31: define("Noise", [], ["Out"], [
    near("its noise is white or pink here, with nothing between", pick("color", ["white", ...new Array(TOP).fill("pink")]), (v) => v > 0),
  ], { fixed: FULL }),
  95: define("PercOsc", ["Trig", { port: "Amp", near: AM.near.replace("AM", "Amp") }, "PitchMod"], ["Out"], [
    to("frequency", (v) => 440 * semitones(v, 69)), to("click"), near("how long its decay lasts is our estimate", to("decay", between(0.005, 4))),
    button("punch"), to("PitchModAtten"), fine, mute,
  ], { fixed: FULL, custom: [reading] }),
  58: define("DrumSynth", ["Trig", "VelMod", "PitchMod"], ["Out"], [
    to("masterPitch", (v) => Math.min(784, 20 * Math.pow(2, v / 24))), to("slaveRatio", (v) => Math.min(6.26, Math.pow(2, v / 48))),
    to("masterDecay", time), to("slaveDecay", time), to("masterLevel"), to("slaveLevel"),
    to("filterFreq", filterHz), to("filterRes", resonance), to("filterSweep", (v) => 5 * part(v)), to("filterDecay", time), pick("filterMode", ["LP", "BP", "HP"]),
    to("bendAmt", (v) => 5 * part(v)), to("bendDecay", time), to("click"), to("noiseLevel"), mute,
  ], { fixed: { level: 1, PitchModAtten: 1, VelModAtten: 1 } }),

  // ── LFOs ──
  24: define("LFOA", ["RateMod", "Rst"], ["Slv", "Out"], [speed, range, pick("waveform", LFO_WAVES), to("RateModAtten"), mono, kbt, phase, mute], { fixed: { amount: 1 } }),
  25: define("LFOB", ["RateMod", "Rst", "PwMod"], ["Out", "Slv"], [speed, range, phase, to("RateModAtten"), mono, kbt, to("PwModAtten"), to("pulseWidth", pulseWidth)]),
  26: define("LFO", ["RateMod"], ["Out", "Slv"], [speed, range, pick("waveform", LFO_WAVES), to("RateModAtten"), mono, mute], { fixed: { amount: 1 } }),
  80: define("LFOSlvA", ["Mst", "Rst"], ["Out"], [speed, phase, pick("waveform", LFO_WAVES), mono, mute], { custom: [unit] }),
  27: lfoSlave("LFOSlvB"),
  28: lfoSlave("LFOSlvC"),
  29: lfoSlave("LFOSlvD"),
  30: lfoSlave("LFOSlvE"),
  68: define("ClkGen", ["Reset"], ["Clk24", "Clk4", "Slv", "Sync"], [to("bpm", bpm), pick("active", ["off", "on"])]),
  33: define("ClkRndGen", ["Clk"], ["Out"], [mono, button("colored")]),
  34: lfoSlave("RndStepGen"),
  110: define("RandomGen", ["Mst"], ["Out"], [speed], { fixed: { amount: 1 }, custom: [unit] }),
  35: define("RndPulsGen", [], ["Out"], [to("density", (v) => v)]),
  99: define("PatternGen", ["Clk", "Rst", "PatMod"], ["Out"], [
    near("its patterns are our own, so it plays another one here", to("pattern", (v) => v)), to("bank", (v) => v),
    pick("delta", ["high", "low"]), to("steps", (v) => v + 1), mono,
  ]),

  // ── Envelopes ──
  20: define("ADSREnv", ["In", "Gate", "Retrig", "Amp"], ["Env", "Out"], [
    pick("attackCurve", ["log", "lin", "exp"]), to("attack", time), to("decay", time), to("sustain"), to("release", time), button("invert"),
  ], { fixed: { decayCurve: "exp", releaseCurve: "exp" } }),
  84: define("ADEnv", ["Trig", "In", "Amp"], ["Env", "Out"], [to("attack", time), to("decay", time), pick("trigger", ["trig", "gate"])]),
  23: define("ModEnv", ["Gate", "Retrig", "AttackMod", "DecayMod", "SustainMod", "ReleaseMod", "In", "Amp"], ["Env", "Out"], [
    to("attack", time), to("decay", time), to("sustain"), to("release", time),
    to("AttackModAtten"), to("DecayModAtten"), to("SustainModAtten"), to("ReleaseModAtten"), button("invert"),
  ]),
  46: define("AHDEnv", ["Trig", "AttackMod", "HoldMod", "DecayMod", "In", "Amp"], ["Env", "Out"], [
    to("attack", time), to("hold", time), to("decay", time), to("AttackModAtten"), to("HoldModAtten"), to("DecayModAtten"),
  ]),
  52: define("MultiEnv", ["Gate", "In", "Amp"], ["Env", "Out"], [
    ...[1, 2, 3, 4].map((n) => to(`l${n}`, (v) => (v === TOP ? 1 : v / 128))), ...[1, 2, 3, 4, 5].map((n) => to(`t${n}`, time)),
    to("sustainAt", (v) => Math.min(4, v)), pick("segments", ["bipolar", "uniexp", "unilin"]),
  ]),
  71: define("EnvFollower", ["In"], ["Out"], [to("attack", quick), to("release", between(0.04, 3.26))]),

  // ── Filters ──
  86: define("FilterA", ["In"], ["Out"], [to("frequency", (v) => 504 * semitones(v))]),
  87: define("FilterB", ["In"], ["Out"], [to("frequency", (v) => 504 * semitones(v))]),
  50: define("FilterC", ["In"], ["LP", "BP", "HP"], [to("frequency", filterHz), to("resonance", resonance), button("gainComp")], { custom: [reading] }),
  49: define("FilterD", ["FreqMod", "In"], ["HP", "BP", "LP"], [to("frequency", filterHz), kbt, to("resonance", (v) => 30 * part(v)), freqMod("FreqMod")], { custom: [reading] }),
  51: define("FilterE", ["FreqMod1", "ResMod", "In", "FreqMod2"], ["Out"], [
    pick("filterType", ["lowpass", "bandpass", "highpass", "notch"]), button("gainComp"), freqMod("FreqMod1"), to("frequency", filterHz), kbt,
    to("ResModAtten"), to("resonance", resonance), pick("slope", ["12dB", "24dB"]), freqMod("FreqMod2"), gap("no Bypass, and it is on in the patch"),
  ], { custom: [reading] }),
  92: define("FilterF", ["FreqMod1", "FreqMod2", "In"], ["Out"], [
    to("frequency", filterHz), kbt, to("resonance", (v) => v), freqMod("FreqMod1"), freqMod("FreqMod2"), pick("slope", ["12dB", "18dB", "24dB"]), button("bypass"),
  ], { custom: [reading] }),
  45: define("VocalFilter", ["In", "VowelMod", "FreqMod"], ["Out"], [
    ...[1, 2, 3].map((n) => to(`vowel${n}`, (v) => Math.min(8, v))), to("InAtten"), to("navigator", (v) => 0.5 + centred(v) / 2),
    to("VowelModAtten"), to("shift", (v) => 12 * centred(v)), to("FreqModAtten"), to("resonance", between(2, 32)),
  ]),
  32: define("FilterBank", ["In"], ["Out"], [...Array.from({ length: 14 }, (_, i) => to(`band${i + 1}`)), button("bypass")]),
  103: define("EqMid", ["In"], ["Out"], [to("frequency", eqHz), to("eqGain", (v) => 18 * centred(v)), to("bandwidth", (v) => 2 - 1.98 * part(v)), button("bypass"), to("InAtten")]),
  104: define("EqShelving", ["In"], ["Out"], [to("frequency", eqHz), to("eqGain", (v) => 18 * centred(v)), pick("band", ["lo", "hi"]), button("bypass"), to("InAtten")]),

  // ── Mixers ──
  19: define("Mixer3", ["In1", "In2", "In3"], ["Out"], [1, 2, 3].map((n) => to(`level${n}`, mixLevel))),
  40: define("Mixer8", [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `In${n}`), ["Out"], [
    // The -6 dB button is not here yet, so its levels come down instead.
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ put: (v, m, all) => { m.params[`level${n}`] = mixLevel(v) * (all[8] ? 0.5 : 1); } })), { put: () => {} },
  ]),
  44: define("GainControl", ["Ctrl", "In"], ["Out"], [button("unipolar")], { fixed: { level: 0 } }),
  18: define("XFade", ["InA", "InB", "FadeMod"], ["Out"], [
    {
      ...gap("its modulation has no knob here and works at full strength, and the patch has it lower", (v, all, used) => v > 0 && v < TOP && used("FadeMod")),
      cuts: (v) => (v ? null : "FadeMod"), // turned all the way down
    },
    to("fade", (v) => 0.5 + centred(v) / 2),
  ]),
  47: define("Panner", ["In", "PanMod"], [{ port: "Out", side: "InL" }, { port: "Out", side: "InR" }], [to("PanModAtten"), to("pan", centred)]),
  113: define("Fade1to2", ["In"], ["Out1", "Out2"], [to("fade", centred)]),
  114: define("Fade2to1", ["In1", "In2"], ["Out"], [to("fade", centred)]),
  111: define("LevMult", ["In"], ["Out"], [to("gain", (v) => (v === TOP ? TOP : Math.max(-TOP, 2 * (v - 64)))), {
    // On the unipolar scale the same knob counts from the other end.
    put: (v, m, all) => { m.params.unipolar = v ? "on" : "off"; if (v) m.params.gain = 2 * all[0] - TOP; },
  }]),
  112: define("LevAdd", ["In"], ["Out"], [to("offset", units), button("unipolar")]),
  76: define("OnOff", ["In"], ["Out"], [button("on")]),
  79: define("Switch4to1", ["In1", "In2", "In3", "In4"], ["Out"], [pick("select", ["1", "2", "3", "4"]), ...[1, 2, 3, 4].map((n) => to(`level${n}`, mixLevel)), mute]),
  88: define("Switch1to4", ["In"], ["Out1", "Out2", "Out3", "Out4"], [pick("select", ["1", "2", "3", "4"]), to("level", mixLevel), mute]),
  81: define("Amplifier", ["In"], ["Out"], [to("level", (v) => (v === 64 ? 1 : 0.25 * Math.pow(16, part(v))))]),

  // ── Audio modifiers ──
  61: define("Clip", ["In", "ClipMod"], ["Out"], [to("ClipModAtten"), to("clip"), button("sym")]),
  62: define("Overdrive", ["In", "DriveMod"], ["Out"], [to("DriveModAtten"), to("overdrive")]),
  74: define("WaveWrapper", ["In", "WrapMod"], ["Out"], [to("WrapModAtten"), to("wrap")]),
  54: define("Quantizer", ["In"], ["Out"], [to("bits", (v) => Math.min(13, v + 1))]),
  78: define("ShortDelay", ["In", "TimeMod"], [
    { port: "Out", near: "its fixed 2.65 ms output is not here, so the other one stands in" },
    { port: "Out", near: "the dry sound is always mixed in here" },
  ], [to("TimeModAtten"), to("time", (v) => 0.00265 * part(v))], { fixed: { feedback: 0, mix: 1 } }),
  53: define("SampleHold", ["Trig", "In"], ["Out"]),
  82: define("Diode", ["In"], ["Out"], [pick("mode", ["bypass", "half", "full"])]),
  94: define("Chorus", ["In"], ["L", "R"], [
    near("its Detune and Amount are only roughly the same here", to("depth", (v) => 0.01 * part(v))), to("mix"), gap("no Bypass, and it is on in the patch"),
  ], { fixed: { rate: 0.8 } }),
  102: define("Phaser", ["In", "FreqMod", "SpreadMod"], ["Out"], [
    speed, button("lfo"), to("FreqModAtten"), to("frequency", between(100, 16000)), to("SpreadModAtten"), to("feedback", centred),
    to("peaks", (v) => Math.min(6, v + 1)), to("spread"), button("bypass"), to("depth"), to("InAtten"),
  ]),
  57: define("InvLevShift", ["In"], ["Out"], [pick("range", ["bipolar", "negative", "positive"]), button("inv")]),
  83: define("Shaper", ["In"], ["Out"], [pick("shape", ["log2", "log1", "linear", "exp1", "exp2"])], { fixed: { drive: 1, level: 1 } }),
  21: define("Compressor", ...SIDES, [to("attack", quick), letGo, to("threshold", from(-30, 12)), ratio, to("reference", from(-30, 12)), to("limiter", from(-12, 12)), ...dynamicsButtons]),
  105: define("Expander", ...SIDES, [to("attack", quick), letGo, to("threshold", from(-84, 0)), ratio, to("gateLevel", from(-84, -12)), to("gateHold", (v) => 4 * v), ...dynamicsButtons]),
  118: define("Digitizer", ["In", "RateMod"], ["Out"], [
    to("bits", (v) => Math.min(12, v + 1)), to("sampleRate", (v) => hold(32.703 * Math.pow(2, v / 12), 32.703, 50180)), to("RateModAtten"), button("quantOff"), button("sampleOff"),
  ]),
  117: define("RingMod", ["In", "Mod", "DepthMod"], ["Out"], [to("DepthModAtten"), to("depth", (v) => 0.5 + centred(v) / 2)]),

  // ── Control modifiers ──
  43: define("Constant", [], ["Out"], [to("offset", units), button("unipolar")]),
  39: define("Smooth", ["In"], ["Out"], [to("time", between(0.00032, 0.318))]),
  48: define("PortamentoA", ["In", "On"], ["Out"], [to("time", between(0.0053, 1.355))], { fixed: FULL }),
  16: define("PortamentoB", ["In", "Jmp"], ["Out"], [to("time", between(0.0053, 1.355))]),
  72: define("NoteScaler", ["In"], ["Out"], [to("span", halves)]),
  75: define("NoteQuant", ["In"], ["Out"], [to("span", halves), to("grid", (v) => v)]),
  98: define("KeyQuant", ["In"], ["Out"], [to("span", halves), button("cont"), ...["E", "F", "Fs", "G", "Gs", "A", "Bb", "B", "C", "Cs", "D", "Ds"].map((key) => button(`key${key}`))]),
  22: define("PartialGen", ["In"], ["Out"], [to("partialRange", halves)]),
  66: define("ControlMixer", ["In1", "In2"], ["Out"], [button("inv1"), to("level1"), button("inv2"), to("level2"), button("lin")]),
  115: define("NoteVelScal", ["Vel", "Note"], ["Out"], [to("velSens"), to("lGain", from(-24, 24)), to("brkPnt", (v) => v), to("rGain", from(-24, 24))]),

  // ── Logic ──
  36: define("PosEdgeDelay", ["In"], ["Out"], [to("time", (v) => 0.001 * Math.pow(2, v / 9))]),
  64: define("NegEdgeDelay", ["In"], ["Out"], [to("time", (v) => 0.001 * Math.pow(2, v / 9))]),
  38: define("Pulse", ["In"], ["Out"], [to("time", (v) => 0.001 * Math.pow(2, v / 9))]),
  37: define("LogicDelay", ["In"], ["Out"], [to("time", (v) => 0.001 * Math.pow(2, v / 9))]),
  70: define("LogicInv", ["In"], ["Out"]),
  73: define("LogicProc", ["In1", "In2"], ["Out"], [pick("mode", ["and", "or", "xor"])]),
  59: define("CompareLev", ["A"], ["Out"], [to("limit", (v) => v - 64)]),
  89: define("CompareAB", ["A", "B"], ["Out"]),
  69: define("ClkDiv", ["Clk", "Rst"], ["Out"], [to("divider", (v) => v + 1)]),
  77: define("ClkDivFix", ["Clk", "Rst"], ["Out16", "OutT8", "Out8"]),

  // ── Sequencers ──
  17: define("EventSeq", ["Clk", "Rst"], ["Out1", "Out2", SYNC, LINK], [
    stepCount, loop, ...[1, 2].map((n) => gap(`row ${n} is set to Gate in the patch, and here every step is a trigger`)),
    ...oneToSixteen((i) => step("triggers1", i, Boolean)), ...oneToSixteen((i) => step("triggers2", i, Boolean)),
  ]),
  91: define("CtrlSeq", ["Clk", "Rst"], ["Out", SYNC, LINK], [
    ...oneToSixteen((i) => step("values", i, (v, all) => (all[17] ? halves(v) : units(v)))), stepCount, { put: () => {} }, loop,
  ]),
  15: define("NoteSeqA", ["Clk", "Rst"], ["Note", SYNC, LINK, "Gate"], [...oneToSixteen((i) => step("pitchValues", i, (v) => v)), ...sequencer]),
  90: define("NoteSeqB", ["Clk", "Rst"], ["Note", SYNC, LINK, "Gate"], [...oneToSixteen((i) => step("pitchValues", i, (v) => v)), ...sequencer.slice(0, -1), {
    ...loop,
    // Scroll to the octave of the lowest note.
    put: (v, m, all) => { m.params.baseOctave = hold(Math.floor(Math.min(...all.slice(0, 16)) / 12) - 1, 1, 6); },
  }], { custom: [reading, reading] }),
};

export const PCH_MISSING = { 108: "Vocoder" };
