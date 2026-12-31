import { resonanceAt, resonanceDb } from "./filterCurves";
import { masterRate, positionOf } from "./lfoRates";
import { attenuatorPosition } from "./moduleDefs";
import { E4_FREQ } from "./units";

// Patches saved without a pitchVersion come from when a note replaced an
// oscillator's pitch instead of adding to it, and when new oscillators started
// lower than E4. A played oscillator moves to E4, where notes sound as written;
// its coarse and fine settings are kept and now count.

export const PITCH_VERSION = 2;

const OLD_DEFAULTS = new Map([
  ["OscA", 220], ["OscB", 220], ["OscC", 220], ["SpectralOsc", 220], ["MasterOsc", 220], ["FormantOsc", 150],
]);
const NOTE_SOURCES = new Set(["Keyboard", "NoteSeqA", "NoteSeqB"]);

// OscC has one pitch input. The others have two, once called PitchMod1 and 2.
const isPitchInput = (type, port) => (type === "OscC" ? port === "PitchMod" : /^Pitch(Mod)?[12]$/.test(port));

// The Chorus had one output, Out, before it had the manual's L and R.
export function migrateStereo(patch) {
  const choruses = new Set(patch.modules.filter((m) => m.type === "Chorus").map((m) => m.id));
  return {
    ...patch,
    connections: (patch.connections || []).map((c) => (
      choruses.has(c.fromId) && c.fromPort === "Out" ? { ...c, fromPort: c.toPort === "InR" ? "R" : "L" } : c
    )),
  };
}

// We had a Filter of our own until FilterE could do all it did.
const FILTER_NAMES = { FreqMod: "FreqMod1", FreqModAtten: "FreqMod1Atten" };
export function migrateFilter(patch) {
  const filters = new Set(patch.modules.filter((m) => m.type === "Filter").map((m) => m.id));
  if (!filters.size) return patch;
  const rename = (name) => (Object.prototype.hasOwnProperty.call(FILTER_NAMES, name) ? FILTER_NAMES[name] : name);
  return {
    ...patch,
    modules: patch.modules.map((m) => (m.type !== "Filter" ? m : {
      ...m,
      type: "FilterE",
      params: Object.fromEntries(Object.entries(m.params || {}).map(([key, v]) => [rename(key), v])),
    })),
    connections: (patch.connections || []).map((c) => (filters.has(c.toId) ? { ...c, toPort: rename(c.toPort) } : c)),
  };
}

export function migratePitch(patch) {
  if (patch.pitchVersion >= PITCH_VERSION) return patch;
  const types = new Map(patch.modules.map((m) => [m.id, m.type]));
  const played = new Set((patch.connections || [])
    .filter((c) => NOTE_SOURCES.has(types.get(c.fromId)) && c.fromPort === "Note" && isPitchInput(types.get(c.toId), c.toPort))
    .map((c) => c.toId));
  return {
    ...patch,
    modules: patch.modules.map((m) => (!OLD_DEFAULTS.has(m.type) ? m : {
      ...m,
      params: { frequency: OLD_DEFAULTS.get(m.type), ...m.params, ...(played.has(m.id) ? { frequency: E4_FREQ } : {}) },
    })),
  };
}

// ─── One scale for every signal ─────────────────────────────────────────────
// Patches saved without a signalVersion come from when a cable's level meant
// something else at every input: Hz at pitch and filter inputs, seconds at a
// delay time, and an LFO's Amt went to 2000 to suit. Now 1 is 64 units
// everywhere (docs/SIGNALS.md). Each LFO's Amt and the knob on the input it
// feeds are set so that together they move the target as far as before.

// 2 is the scale, 3 is triggers (see migrateTriggers), 4 is clocks (migrateClocks),
// 5 is LFO rates (migrateLfos), 6 is where envelopes start (migrateEnvelopes),
// 7 is keyboard tracking (migrateTracking), 8 is resonance (migrateResonance),
// 9 is the knobs beside the filters' Freq inputs (migrateFreqMod), 10 is the
// curve of the knobs beside pitch and FM inputs (migrateTypeTwo).
export const SIGNAL_VERSION = 10;

const LFO_TYPES = new Set(["LFO", "LFOA", "RandomGen"]);
const OLD_AMOUNT = 100;
const FULL_SEMITONES = 64;

// What a signal of 1 used to do at an input, and the input's knob:
// [kind, knob, curve, what the kind needs]. Written out, because the modules
// may change again and old patches will not.
const atten = (port, kind, curve, more) => [port, [kind, `${port}Atten`, curve, more]];
const pitch = (...ports) => ports.map((port) => atten(port, "hz", "II"));
const filter = (...ports) => ports.map((port) => atten(port, "hz", "III"));
const fm = (port) => [port, ["level", "fmDepth", "FM"]];
const level = (port) => atten(port, "level", "I");
const RESONANCE = atten("ResMod", "travel", "I", 29.9);
const OLD_INPUTS = new Map(Object.entries({
  OscA: [...pitch("Pitch1", "Pitch2"), fm("FmMod"), ["PWMod", ["level", "pwModDepth", "I"]]],
  OscB: [...pitch("Pitch1", "Pitch2"), fm("FmMod")],
  OscC: [...pitch("PitchMod"), fm("FMA")],
  MasterOsc: pitch("Pitch1", "Pitch2"),
  SpectralOsc: [...pitch("Pitch1", "Pitch2"), fm("FMA"), level("ShapeMod")],
  FormantOsc: pitch("Pitch1", "Pitch2"),
  OscSlvA: [fm("FMA")],
  OscSlvB: [level("PwMod")],
  OscSlvC: [fm("FMA")],
  OscSlvD: [fm("FMA")],
  OscSlvE: [fm("FMA")],
  OscSlvFM: [fm("FMB")],
  PercOsc: pitch("PitchMod"),
  DrumSynth: [...pitch("PitchMod"), level("VelMod")],
  FilterC: [...filter("FreqMod"), RESONANCE],
  FilterD: filter("FreqMod"),
  FilterE: [...filter("FreqMod1", "FreqMod2"), RESONANCE],
  FilterF: filter("FreqMod1", "FreqMod2"),
  VocalFilter: [...pitch("FreqMod"), level("VowelMod")],
  LFOA: pitch("RateMod"),
  Panner: [atten("PanMod", "travel", "I", 2)],
  ShortDelay: [atten("TimeMod", "travel", "I", 0.00265)],
  Clip: [level("ClipMod")],
  Overdrive: [level("DriveMod")],
  WaveWrapper: [level("WrapMod")],
  RingMod: [level("DepthMod")],
}).map(([type, inputs]) => [type, new Map(inputs)]));

// Where a module sat in Hz, from its own knobs, and the lowest it could go.
const PITCHED_AT = new Map(Object.entries({
  PercOsc: [20, (p) => p("frequency", 110) * Math.pow(2, p("fine", 0) / 1200)],
  DrumSynth: [20, (p) => p("masterPitch", 60)],
  FilterC: [10, (p) => p("frequency", 1200)],
  FilterE: [10, (p) => p("frequency", 1200)],
  FilterD: [10, (p) => p("frequency", 330)],
  FilterF: [10, (p) => p("frequency", 330)],
  VocalFilter: [10, () => 1000], // four peaks, around here
  LFOA: [0.01, (p) => p("rate", 2)],
}));
const OSCILLATOR = [20, (p) => p("frequency", E4_FREQ) * Math.pow(2, (p("coarse", 0) + p("fine", 0) / 100) / 12)];

// A knob's gain at a position, and back.
const CURVES = {
  I: [(v) => v, (gain) => Math.max(0, Math.min(1, gain))],
  II: [(v) => v * v, (gain) => Math.sqrt(Math.max(0, Math.min(1, gain)))],
  III: [(v) => v, (gain) => Math.max(-1, Math.min(1, gain))],
  FM: [(v) => Math.pow(v / 1000, 2), (gain) => 1000 * Math.sqrt(Math.max(0, Math.min(1, gain)))],
};

const saved = (v) => (v && typeof v === "object" ? v.value : v);
function readParam(module, key, fallback) {
  const v = saved(module.params?.[key]);
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

const RENAMED = { PitchMod1: "Pitch1", PitchMod2: "Pitch2", PitchMod1Atten: "Pitch1Atten", PitchMod2Atten: "Pitch2Atten" };
const rename = (name) => (Object.prototype.hasOwnProperty.call(RENAMED, name) ? RENAMED[name] : name);

export function migrateSignals(patch) {
  if (patch.signalVersion >= 2) return patch;
  const modules = new Map(patch.modules.map((m) => [
    m.id,
    m.params ? { ...m, params: Object.fromEntries(Object.entries(m.params).map(([k, v]) => [rename(k), v])) } : { ...m },
  ]));
  const set = (module, key, value) => {
    const old = module.params?.[key];
    if (saved(old) === value) return;
    module.params = { ...module.params, [key]: old && typeof old === "object" ? { ...old, value } : value };
  };

  // Slv used to carry the sound of these three as well.
  const connections = (patch.connections || []).map((c) => {
    const cable = { ...c, toPort: rename(c.toPort) };
    const sound = c.fromPort === "Slv" && c.toPort !== "Mst" && ["OscA", "OscB", "OscC"].includes(modules.get(c.fromId)?.type);
    if (!sound) return cable;
    const { color, ...rest } = cable; // it was grey; loading gives it a new one
    return { ...rest, fromPort: "Out" };
  });
  const input = ({ toId, toPort }) => OLD_INPUTS.get(modules.get(toId)?.type)?.get(toPort);
  const isNote = ({ fromPort }) => fromPort === "Note";

  // Where the signal in a cable comes from: LFOs, notes or anything else,
  // followed back through the modules in between.
  const sources = (cable, seen = new Set()) => {
    const { fromId } = cable;
    const into = connections.filter((c) => c.toId === fromId && /^In/.test(c.toPort));
    if (isNote(cable) || LFO_TYPES.has(modules.get(fromId)?.type) || !into.length) return [{ id: fromId, note: isNote(cable) }];
    if (seen.has(fromId)) return [];
    seen.add(fromId);
    return into.flatMap((c) => sources(c, seen));
  };
  const amounts = new Map([...modules.values()].filter((m) => LFO_TYPES.has(m.type))
    .map((m) => [m.id, Math.max(0, readParam(m, "amount", OLD_AMOUNT))]));
  const oldLevel = (id) => amounts.get(id) ?? (modules.get(id)?.type === "CtrlSeq" ? FULL_SEMITONES : 1);

  // FilterE's second input did nothing at 12 dB.
  const isDead = ({ toId, toPort }) => {
    const { type, params } = modules.get(toId);
    return type === "FilterE" && toPort === "FreqMod2" && saved(params?.slope) !== "24dB";
  };

  // The filter follows the note when its own knob is at E4.
  const notesIntoFilters = connections.filter((c) => isNote(c) && input(c)?.[2] === "III");
  notesIntoFilters.forEach((c) => {
    const module = modules.get(c.toId);
    if (isDead(c)) return;
    set(module, "frequency", E4_FREQ);
    set(module, input(c)[1], 1);
    if (module.type === "FilterD" || module.type === "FilterF") set(module, "kbt", 0);
  });

  // How much gain a source needs now to move its target as far as it did.
  const wanted = (cable, top) => {
    const module = modules.get(cable.toId);
    const [kind, knob, curve, travel] = input(cable);
    const [gainAt] = CURVES[curve];
    const reach = top * gainAt(readParam(module, knob, curve === "FM" || knob === "pwModDepth" ? 0 : 1));
    let gain = reach;
    if (kind === "travel") gain = reach / travel;
    if (kind === "hz") {
      const [lowest, own] = PITCHED_AT.get(module.type) || OSCILLATOR;
      const at = Math.max(lowest, own((key, fallback) => readParam(module, key, fallback)));
      const distance = Math.abs(reach);
      const [top, bottom] = [Math.min(at + distance, 20000), at - distance].map((hz) => Math.max(lowest, hz));
      // As many semitones up as down. A sweep that ran into the bottom would
      // rise far too high that way, so it goes up at most twice as far as it did.
      const octaves = Math.max(0, Math.min(Math.log2(top / bottom) / 2, 2 * Math.log2(top / at)));
      gain = (Math.sign(reach) * octaves * 12) / FULL_SEMITONES;
    }
    // FilterE is two filters in a row at 24 dB, and each input moved one of them.
    if (module.type === "FilterE" && (kind === "hz" || kind === "travel")) {
      if (isDead(cable)) return 0;
      if (saved(module.params?.slope) === "24dB") return gain / 2;
    }
    return gain;
  };

  // Every knob, with all that arrives at it. Several cables can share one, and
  // one LFO can feed several.
  const knobs = new Map();
  const feedsKnob = new Set(); // cables whose signal ends at a knob
  const follow = (cable) => {
    if (feedsKnob.has(cable)) return;
    feedsKnob.add(cable);
    if (LFO_TYPES.has(modules.get(cable.fromId)?.type)) return;
    connections.filter((c) => c.toId === cable.fromId && /^In/.test(c.toPort)).forEach(follow);
  };
  connections.filter(input).forEach((cable) => {
    follow(cable);
    const key = JSON.stringify([cable.toId, cable.toPort]);
    if (!knobs.has(key)) {
      const [, name, curve] = input(cable);
      const module = modules.get(cable.toId);
      const start = CURVES[curve][0](readParam(module, name, curve === "FM" || name === "pwModDepth" ? 0 : 1));
      knobs.set(key, { module, name, curve, start, dead: isDead(cable), needs: new Map() });
    }
    const knob = knobs.get(key);
    const found = sources(cable);
    (found.length ? found : [{ id: cable.fromId }]).forEach(({ id, note }) => {
      if (note) knob.note = true; // the knob stays where the note needs it
      else knob.needs.set(id, wanted(cable, oldLevel(id)));
    });
  });
  const all = [...knobs.values()];
  const needsOf = (id) => all.filter((k) => k.needs.get(id)).map((k) => ({ knob: k, gain: Math.abs(k.needs.get(id)) }));

  // Start each LFO at its old Amt if that still fits, and otherwise at 1. Where
  // it shares a knob with a note it has to fit under that knob instead.
  const plain = new Set(connections.filter((c) => amounts.has(c.fromId) && !feedsKnob.has(c)).map((c) => c.fromId));
  const now = new Map([...amounts].map(([id, amount]) => {
    const needs = needsOf(id);
    const underNotes = needs.filter(({ knob }) => knob.note && knob.start).map(({ knob, gain }) => gain / Math.abs(knob.start));
    if (underNotes.length) return [id, Math.min(1, ...underNotes)];
    const tooSmall = amount > 0 && !plain.has(id) && needs.some(({ gain }) => gain > amount);
    return [id, tooSmall ? 1 : Math.min(1, amount)];
  }));
  const setBy = (pick, some) => some.filter((k) => !k.note).forEach((k) => {
    const gains = [...k.needs].map(([id, gain]) => Math.abs(gain) / (now.get(id) ?? 1)).filter((g) => g > 0 && g < Infinity);
    if (gains.length) k.gain = Math.sign(k.start) * Math.min(1, pick(...gains));
  });

  // The strongest source sets a knob. The other LFOs there are turned down to
  // match, and then the other knobs they feed are turned up again.
  setBy(Math.max, all);
  now.forEach((amount, id) => {
    const shares = needsOf(id).filter(({ knob }) => !knob.note && knob.gain);
    if (!plain.has(id)) now.set(id, Math.min(amount, ...shares.map(({ knob, gain }) => gain / Math.abs(knob.gain))));
  });
  setBy(Math.min, all.filter((k) => [...k.needs.keys()].every((id) => now.has(id))));

  now.forEach((amount, id) => set(modules.get(id), "amount", amount));
  all.forEach((k) => {
    if (k.dead) set(k.module, k.name, 0);
    else if (!k.note && k.gain !== undefined) set(k.module, k.name, CURVES[k.curve][1](k.gain));
  });

  return { ...patch, modules: patch.modules.map((m) => modules.get(m.id)), connections };
}

// ─── Modules that watch their own gates ─────────────────────────────────────
// A gate used to start an envelope or a drum from any jack, because the engine
// made the call. Now only Gate and Trig do, so such a gate gets a cable there.
// Our own Envelope had no Gate jack; ADSREnv does all it did.

const GATE_JACKS = new Map([["ADSREnv", "Gate"], ["PercOsc", "Trig"], ["DrumSynth", "Trig"]]);
const GATES = new Set(["Keyboard.Gate", "NoteSeqA.Gate", "NoteSeqB.Gate", "EventSeq.Out1", "EventSeq.Out2"]);

export function migrateTriggers(patch) {
  if (patch.signalVersion >= 3) return patch;
  const modules = patch.modules.map((m) => (m.type === "Envelope" ? { ...m, type: "ADSREnv" } : m));
  const types = new Map(modules.map((m) => [m.id, m.type]));
  const old = patch.connections || [];
  const isGate = (c) => GATES.has(`${types.get(c.fromId)}.${c.fromPort}`);
  const connections = old.flatMap((c) => {
    const jack = GATE_JACKS.get(types.get(c.toId));
    if (!jack || !isGate(c) || c.toPort === jack) return [c];
    const same = (o) => o.fromId === c.fromId && o.fromPort === c.fromPort && o.toId === c.toId;
    if (old.some((o) => same(o) && o.toPort === jack)) return [c];
    if (old.find((o) => same(o) && o.toPort !== jack) !== c) return [c]; // an earlier cable gets it
    // Beside a sound, the gate was only at In to start the envelope.
    const beside = c.toPort === "In" && old.some((o) => o.toId === c.toId && o.toPort === "In" && !isGate(o));
    return [...(beside ? [] : [c]), { ...c, toPort: jack }];
  });
  return { ...patch, modules, connections };
}

// ─── Sequencers that watch their own clock ──────────────────────────────────
// The engine used to step them itself: whichever output of a ClkGen was patched
// in, Clk stepped 4 times a beat and Rst reset once a beat. Now the cable
// decides, and Sync only comes when the clock starts. So the steps that were
// never reached are cut off instead. Cables from anything else did nothing at
// these jacks; beside a clock they would now get in its way, so they go.

const SEQUENCERS = new Set(["EventSeq", "CtrlSeq", "NoteSeqA", "NoteSeqB"]);

export function migrateClocks(patch) {
  if (patch.signalVersion >= 4) return patch;
  const modules = new Map(patch.modules.map((m) => [m.id, m]));
  const outputFor = { Clk: "Clk4", Rst: "Sync" };
  const seen = new Set();
  const old = patch.connections || [];
  const fromClock = (c) => modules.get(c.fromId)?.type === "ClkGen";
  const connections = old.flatMap((c) => {
    if (!SEQUENCERS.has(modules.get(c.toId)?.type) || !["Clk", "Rst"].includes(c.toPort)) return [c];
    if (!fromClock(c)) return old.some((o) => o.toId === c.toId && o.toPort === c.toPort && fromClock(o)) ? [] : [c];
    const key = JSON.stringify([c.fromId, c.toId, c.toPort]);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ ...c, fromPort: outputFor[c.toPort] }];
  });
  const clockInto = (id, port) => modules.get(connections.find((c) => (
    c.toId === id && c.toPort === port && fromClock(c)
  ))?.fromId);
  const silent = (clock) => clock.mute || saved(clock.params?.active) === "off";
  const bpm = (clock) => Math.max(24, Math.min(214, readParam(clock, "bpm", 120)));
  return {
    ...patch,
    connections,
    modules: patch.modules.map((m) => {
      const [clk, rst] = SEQUENCERS.has(m.type) ? [clockInto(m.id, "Clk"), clockInto(m.id, "Rst")] : [];
      if (!clk || !rst || (rst !== clk && silent(rst))) return m;
      const reached = Math.max(1, Math.round((4 * bpm(clk)) / bpm(rst)));
      return { ...m, params: { ...m.params, steps: Math.min(readParam(m, "steps", 16), reached) } };
    }),
  };
}

// ─── LFOs with the manual's rates ───────────────────────────────────────────
// `rate` was in Hz, times 0.1 or 0.01 in LFOA's Lo and Sub. Now `speed` is a
// knob position in one of the manual's ranges, and the LFO keeps its speed.

const OLD_RANGES = { hi: 1, lo: 0.1, sub: 0.01 };
const OLD_WAVES = ["sine", "sawtooth", "square", "triangle"];

// RandomGen was white noise through a lowpass at `smoothing` Hz, which set its
// pace and left little of its level. Now it fills the scale, so its Amt comes
// down by the ratio of the two loudnesses (rms), at a sample rate of 48 kHz.
const oldRandomLevel = (cutoff) => 1.225 * Math.sqrt((1.66 * cutoff) / 24000);

export function migrateLfos(patch) {
  if (patch.signalVersion >= 5) return patch;
  const convert = (m) => {
    if (!LFO_TYPES.has(m.type)) return m;
    const { rate, smoothing, phase, range, waveform, ...params } = m.params || {};
    if (m.type === "RandomGen") {
      const cutoff = Math.max(0.5, readParam(m, "smoothing", 5));
      const speed = Math.max(0, Math.min(127, positionOf(cutoff, "lo")));
      return { ...m, params: { ...params, speed, amount: Math.min(1, readParam(m, "amount", 1) * oldRandomLevel(cutoff)) } };
    }
    const own = m.type === "LFOA" ? saved(range) || "hi" : "lo";
    const hz = Math.max(0.05, Math.min(40, readParam(m, "rate", 2))) * (m.type === "LFOA" ? OLD_RANGES[own] || 1 : 1);
    const fits = (r) => hz >= masterRate(0, r) * 0.999 && hz <= masterRate(127, r);
    const now = [own, "lo", "hi", "sub"].find((r) => OLD_RANGES[r] && fits(r)) || "sub";
    const wave = OLD_WAVES.includes(saved(waveform)) ? saved(waveform) : "sine";
    const turned = readParam(m, "phase", 0);
    return {
      ...m,
      params: {
        ...params,
        speed: Math.max(0, Math.min(127, positionOf(hz, now))),
        range: now,
        waveform: wave,
        ...(m.type === "LFOA" ? { phase: turned >= 180 ? turned - 360 : turned } : {}),
      },
    };
  };
  const lfoa = new Set(patch.modules.filter((m) => m.type === "LFOA").map((m) => m.id));
  const seen = new Set();
  const connections = (patch.connections || []).flatMap((c) => {
    const { color, ...rest } = c;
    const cable = lfoa.has(c.fromId) && c.fromPort === "SlvOut" ? { ...rest, fromPort: "Out" } : c; // it was grey
    const key = JSON.stringify([cable.fromId, cable.fromPort, cable.toId, cable.toPort]);
    if (seen.has(key)) return [];
    seen.add(key);
    return [cable];
  });
  return { ...patch, modules: patch.modules.map(convert), connections };
}

// ─── Envelopes that start as the original's do ──────────────────────────────
// A new ADSREnv has other settings than it used to. Patches that leave some out
// meant the old ones.

const OLD_ADSR = { attack: 0.01, decay: 0.2, sustain: 0.6, release: 0.5, attackCurve: "lin", decayCurve: "lin", releaseCurve: "lin" };

export function migrateEnvelopes(patch) {
  if (patch.signalVersion >= 6) return patch;
  return { ...patch, modules: patch.modules.map((m) => (m.type === "ADSREnv" ? { ...m, params: { ...OLD_ADSR, ...m.params } } : m)) };
}

// ─── Keyboard tracking ──────────────────────────────────────────────────────
// KBT did nothing on these modules, and OscA and FilterE had none. Patches got
// their notes through a cable, so with KBT on they would now move twice as far.

const UNTRACKED = new Map([
  ["OscA", 0], ["OscB", 0], ["FilterE", 0],
  ["MasterOsc", "off"], ["OscC", "off"], ["SpectralOsc", "off"], ["FormantOsc", "off"],
]);

export function migrateTracking(patch) {
  if (patch.signalVersion >= 7) return patch;
  return {
    ...patch,
    modules: patch.modules.map((m) => (UNTRACKED.has(m.type) ? { ...m, params: { ...m.params, kbt: UNTRACKED.get(m.type) } } : m)),
  };
}

// ─── Resonance in units ─────────────────────────────────────────────────────
// These knobs used to hold the Q of each biquad itself, up to 30. A lowpass and
// a highpass take that in dB, FilterE's bandpass and notch as a ratio.

const OLD_RESONANCE = { FilterC: 4, FilterD: 0, FilterE: 4 };
const OLD_TRAVEL = 29.9;

export function migrateResonance(patch) {
  if (patch.signalVersion >= 8) return patch;
  return {
    ...patch,
    modules: patch.modules.map((m) => {
      if (!Object.prototype.hasOwnProperty.call(OLD_RESONANCE, m.type)) return m;
      const stages = m.type === "FilterE" && saved(m.params?.slope) === "24dB" ? 2 : 1;
      const old = readParam(m, "resonance", OLD_RESONANCE[m.type]);
      const isRatio = m.type === "FilterE" && ["bandpass", "notch"].includes(saved(m.params?.filterType));
      const params = { ...m.params, resonance: resonanceAt(isRatio ? 20 * Math.log10(Math.max(0.1, old)) : old, stages) };
      const amount = readParam(m, "ResModAtten", null);
      if (amount !== null) params.ResModAtten = Math.min(1, (amount * OLD_TRAVEL) / (resonanceDb(127, stages) - resonanceDb(0, stages)));
      return { ...m, params };
    }),
  };
}

// ─── Freq modulation knobs from 0 to 2 ──────────────────────────────────────
// They used to go from -1 to 1. Below 0 they turned the signal upside down,
// which an InvLevShift in the cable now does.

const FREQ_INPUTS = { FilterC: ["FreqMod"], FilterD: ["FreqMod"], FilterE: ["FreqMod1", "FreqMod2"], FilterF: ["FreqMod1", "FreqMod2"] };
const BELOW = 300; // more than the tallest module

export function migrateFreqMod(patch) {
  if (patch.signalVersion >= 9) return patch;
  let connections = patch.connections || [];
  let last = Math.max(0, ...patch.modules.map((m) => parseInt(String(m.id).split("_")[1], 10) || 0));
  const bottom = Math.max(0, ...patch.modules.map((m) => m.y || 0)) + BELOW;
  const inverters = [];
  const modules = patch.modules.map((m) => {
    const ports = Object.prototype.hasOwnProperty.call(FREQ_INPUTS, m.type) ? FREQ_INPUTS[m.type] : [];
    const turned = ports.filter((port) => readParam(m, `${port}Atten`, 1) < 0);
    if (!turned.length) return m;
    turned.forEach((port) => {
      const isInto = (c) => c.toId === m.id && c.toPort === port;
      if (!connections.some(isInto)) return;
      const id = `mod_${(last += 1)}`;
      const at = { x: m.x || 0, y: bottom + 60 * inverters.length };
      inverters.push({ id, type: "InvLevShift", ...at, params: { inv: "on", range: "bipolar" }, ...(m.common ? { common: true } : {}) });
      connections = [
        ...connections.map((c) => (isInto(c) ? { ...c, toId: id, toPort: "In" } : c)),
        { fromId: id, fromPort: "Out", toId: m.id, toPort: port },
      ];
    });
    return { ...m, params: { ...m.params, ...Object.fromEntries(turned.map((port) => [`${port}Atten`, -readParam(m, `${port}Atten`, 1)])) } };
  });
  return { ...patch, modules: [...modules, ...inverters], connections };
}

// ─── The curve of pitch and FM knobs ────────────────────────────────────────
// Type II knobs let through the square of their position. The manual's graph is
// far lower, so in older patches they move to where the same amount gets through.

const TYPE_TWO = {
  MasterOsc: ["Pitch1Atten", "Pitch2Atten"],
  OscA: ["Pitch1Atten", "Pitch2Atten", "fmDepth"],
  OscB: ["Pitch1Atten", "Pitch2Atten", "fmDepth"],
  OscC: ["PitchModAtten", "fmDepth"],
  SpectralOsc: ["Pitch1Atten", "Pitch2Atten", "fmDepth"],
  FormantOsc: ["Pitch1Atten", "Pitch2Atten"],
  OscSlvA: ["fmDepth"], OscSlvC: ["fmDepth"], OscSlvD: ["fmDepth"], OscSlvE: ["fmDepth"], OscSlvFM: ["fmDepth"],
  PercOsc: ["PitchModAtten"], DrumSynth: ["PitchModAtten"],
  VocalFilter: ["FreqModAtten"],
  LFO: ["RateModAtten"], LFOA: ["RateModAtten"], LFOB: ["RateModAtten"],
  ControlMixer: ["level1", "level2"], // unless Lin is on
};

export function migrateTypeTwo(patch) {
  if (patch.signalVersion >= 10) return patch;
  const knobsOf = (m) => {
    if (!m || !Object.prototype.hasOwnProperty.call(TYPE_TWO, m.type)) return [];
    return m.type === "ControlMixer" && saved(m.params?.lin) === "on" ? [] : TYPE_TWO[m.type];
  };
  const moved = (key, value) => {
    const top = key === "fmDepth" ? 1000 : 1;
    return top * attenuatorPosition(Math.pow(Math.max(0, value) / top, 2));
  };
  const modules = patch.modules.map((m) => {
    const keys = knobsOf(m).filter((key) => readParam(m, key, null) !== null);
    if (!keys.length) return m;
    const params = { ...m.params };
    keys.forEach((key) => {
      const value = moved(key, readParam(m, key));
      params[key] = typeof params[key] === "object" ? { ...params[key], value } : value;
    });
    return { ...m, params };
  });
  if (!patch.morphs) return { ...patch, modules };

  // A morph's range is two values of its knob, and so is that of one on the wheel.
  const byId = new Map(patch.modules.map((m) => [m.id, m]));
  const ranges = (list) => (Array.isArray(list) ? list.map((range) => {
    const fits = range && knobsOf(byId.get(range.id)).includes(range.param) && [range.from, range.to].every(Number.isFinite);
    return fits ? { ...range, from: moved(range.param, range.from), to: moved(range.param, range.to) } : range;
  }) : list);
  const { moves, links } = patch.morphs;
  return { ...patch, modules, morphs: { ...patch.morphs, moves: ranges(moves), links: ranges(links) } };
}
