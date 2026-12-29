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

export const SIGNAL_VERSION = 2;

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
  if (patch.signalVersion >= SIGNAL_VERSION) return patch;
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
    return sound ? { ...cable, fromPort: "Out" } : cable;
  });
  const input = ({ toId, toPort }) => OLD_INPUTS.get(modules.get(toId)?.type)?.get(toPort);
  const isNote = ({ fromPort }) => fromPort === "Note";

  // The highest level a cable carries: an LFO's Amt, passed on by the modules
  // after it. A note has no such level, so it gives null.
  const amounts = new Map([...modules.values()].filter((m) => LFO_TYPES.has(m.type)).map((m) => [m.id, readParam(m, "amount", OLD_AMOUNT)]));
  const peak = (cable, lfos, sequencer, seen = new Set()) => {
    if (isNote(cable)) return null;
    const { fromId } = cable;
    if (lfos.has(fromId)) return lfos.get(fromId);
    if (modules.get(fromId)?.type === "CtrlSeq") return sequencer;
    if (seen.has(fromId)) return 0;
    seen.add(fromId);
    const into = connections.filter((c) => c.toId === fromId && /^In/.test(c.toPort));
    const peaks = into.map((c) => peak(c, lfos, sequencer, seen));
    if (peaks.includes(null)) return null;
    return Math.max(0, ...peaks) || 1;
  };

  // The filter follows the note when its own knob is at E4.
  const notesIntoFilters = connections.filter((c) => isNote(c) && input(c)?.[2] === "III");
  notesIntoFilters.forEach((c) => {
    const module = modules.get(c.toId);
    set(module, "frequency", E4_FREQ);
    set(module, input(c)[1], 1);
    if (module.type === "FilterD" || module.type === "FilterF") set(module, "kbt", 0);
  });

  // How much gain a cable needs now to move its target as far as it did.
  const wanted = (cable, top) => {
    const module = modules.get(cable.toId);
    const [kind, knob, curve, travel] = input(cable);
    const [gainAt] = CURVES[curve];
    const reach = top * gainAt(readParam(module, knob, curve === "FM" || knob === "pwModDepth" ? 0 : 1));
    let gain = reach;
    if (kind === "travel") gain = reach / travel;
    if (kind === "hz") {
      const [lowest, own] = PITCHED_AT.get(module.type) || OSCILLATOR;
      const at = own((key, fallback) => readParam(module, key, fallback));
      const distance = Math.abs(reach);
      const [top, bottom] = [Math.min(at + distance, 20000), at - distance].map((hz) => Math.max(lowest, hz));
      // As many semitones up as down. A sweep that ran into the bottom would
      // rise far too high that way, so it goes up at most twice as far as it did.
      const octaves = Math.max(0, Math.min(Math.log2(top / bottom) / 2, 2 * Math.log2(top / at)));
      gain = (Math.sign(reach) * octaves * 12) / FULL_SEMITONES;
    }
    // FilterE is two filters in a row at 24 dB, and each input moved one of them.
    if (module.type === "FilterE" && (kind === "hz" || kind === "travel")) {
      if (saved(module.params?.slope) === "24dB") return gain / 2;
      if (cable.toPort === "FreqMod2") return 0;
    }
    return gain;
  };

  const needs = connections
    .filter((c) => input(c) && !isNote(c))
    .map((cable) => ({ cable, top: peak(cable, amounts, FULL_SEMITONES) }))
    .filter(({ top }) => top !== null)
    .map(({ cable, top }) => ({ cable, gain: wanted(cable, top) }));

  const now = new Map([...amounts].map(([id, amount]) => {
    const tooSmall = needs.some(({ cable, gain }) => cable.fromId === id && Math.abs(gain) > amount);
    const hasPlainTarget = connections.some((c) => c.fromId === id && !input(c));
    return [id, amount > 1 || (amount > 0 && tooSmall && !hasPlainTarget) ? 1 : Math.max(0, amount)];
  }));
  now.forEach((amount, id) => set(modules.get(id), "amount", amount));

  needs.forEach(({ cable, gain }) => {
    const top = peak(cable, now, 1);
    const [, knob, curve] = input(cable);
    if (top > 0) set(modules.get(cable.toId), knob, CURVES[curve][1](gain / top));
  });

  return { ...patch, modules: patch.modules.map((m) => modules.get(m.id)), connections };
}
