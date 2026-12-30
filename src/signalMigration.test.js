import { SIGNAL_VERSION, migrateSignals, migrateTracking } from "./patchMigration";
import AudioEngine from "./AudioEngine";
import { fakeContext } from "./testAudio";
import { E4_FREQ, noteFreq } from "./units";

// Patches saved before every cable used one scale: an LFO's Amt went to 2000,
// and pitch and filter inputs counted in Hz.
const module = ([id, type, params]) => ({ id, type, ...(params ? { params } : {}) });
const patch = (modules, cables) => ({
  modules: modules.map(module),
  connections: cables.map(([fromId, fromPort, toId, toPort]) => ({ fromId, fromPort, toId, toPort })),
});
const raw = (v) => (v && typeof v === "object" ? v.value : v);
const converted = (modules, cables) => {
  const out = migrateSignals(patch(modules, cables));
  return {
    get: (id, key) => raw(out.modules.find((m) => m.id === id).params?.[key]),
    cables: out.connections.map((c) => [c.fromId, c.fromPort, c.toId, c.toPort]),
    out,
  };
};
// The gain, on the new scale, that swings from bottom to top.
const swing = (top, bottom) => (6 * Math.log2(top / bottom)) / 64;

test("a patch already on the new scale is left alone", () => {
  const now = { ...patch([["l", "LFO", { amount: 0.5 }]], []), signalVersion: SIGNAL_VERSION };
  expect(migrateSignals(now)).toBe(now);
});

test("an LFO on a filter sweeps as far as it did", () => {
  const { get } = converted(
    [["l", "LFO", { amount: { value: 400, min: 0, max: 2000 } }], ["f", "FilterE", { frequency: 600 }]],
    [["l", "Out", "f", "FreqMod1"]],
  );
  expect(get("l", "amount")).toBe(1);
  expect(get("f", "FreqMod1Atten")).toBeCloseTo(swing(1000, 200), 6);
  expect(get("f", "frequency")).toBe(600);
});

test("a knob turned to the negative side stays there", () => {
  const { get } = converted([["l", "LFO", { amount: 400 }], ["f", "FilterD", { frequency: 600, FreqModAtten: -0.5 }]], [["l", "Out", "f", "FreqMod"]]);
  expect(get("f", "FreqModAtten")).toBeCloseTo(-swing(800, 400), 6);
});

test("vibrato keeps its width, counted from the oscillator's coarse and fine", () => {
  const { get } = converted(
    [["l", "LFO", { amount: 20 }], ["o", "OscB", { frequency: 440, coarse: -12, PitchMod1Atten: 0.5 }]],
    [["l", "Out", "o", "PitchMod1"]],
  );
  expect(get("o", "Pitch1Atten") ** 2).toBeCloseTo(swing(225, 215), 6); // type II: half way is a quarter
});

test("a sweep that ran into the lowest pitch rises at most twice as far as it did", () => {
  const { get } = converted([["l", "LFO", { amount: 700 }], ["f", "FilterC", { frequency: 700 }]], [["l", "Out", "f", "FreqMod"]]);
  expect(get("f", "FreqModAtten")).toBeCloseTo(24 / 64, 6); // it rose an octave, to 1400 Hz
});

test("an LFO that already fits is unchanged", () => {
  const { out } = converted([["l", "LFO", { amount: 0.5 }], ["x", "XFade", { fade: 0.5 }]], [["l", "Out", "x", "FadeMod"]]);
  expect(out.modules).toEqual(patch([["l", "LFO", { amount: 0.5 }], ["x", "XFade", { fade: 0.5 }]], []).modules);
});

test.each(["LFO", "LFOA", "RandomGen"])("an unsaved Amt on %s counts as 100", (type) => {
  const { get } = converted([["l", type], ["f", "FilterF", { frequency: 500 }]], [["l", "Out", "f", "FreqMod1"]]);
  expect(get("l", "amount")).toBe(1);
  expect(get("f", "FreqMod1Atten")).toBeCloseTo(swing(600, 400), 6);
});

test("a small LFO is turned up when a knob alone cannot reach far enough", () => {
  const { get } = converted([["l", "LFO", { amount: 0.9 }], ["d", "ShortDelay"]], [["l", "Out", "d", "TimeMod"]]);
  expect([get("l", "amount"), get("d", "TimeModAtten")]).toEqual([1, 1]);
});

test("one LFO on a pitch input and on LevAdd keeps both", () => {
  const { get } = converted(
    [["l", "LFO", { amount: 0.5 }], ["o", "OscA", { frequency: 220 }], ["a", "LevAdd"]],
    [["l", "Out", "o", "Pitch1"], ["l", "Out", "a", "In"]],
  );
  expect(get("l", "amount")).toBe(0.5);
  expect(0.5 * get("o", "Pitch1Atten") ** 2).toBeCloseTo(swing(220.5, 219.5), 6);
});

test("an LFO through a mixer into a filter still sweeps it", () => {
  const { get } = converted(
    [["l", "LFO", { amount: 300 }], ["m", "Mixer3"], ["f", "FilterF", { frequency: 700 }]],
    [["l", "Out", "m", "In1"], ["m", "Out", "f", "FreqMod1"]],
  );
  expect(get("l", "amount")).toBe(1);
  expect(get("f", "FreqMod1Atten")).toBeCloseTo(swing(1000, 400), 6);
});

test.each([["Keyboard", "Vel"], ["OscB", "Out"]])("%s %s at a Pitch input stays inaudible", (type, port) => {
  const { get } = converted([["s", type], ["o", "OscA", { frequency: 220 }]], [["s", port, "o", "Pitch1"]]);
  expect(get("o", "Pitch1Atten") ** 2 * 64).toBeLessThan(0.1); // semitones
});

test("a CtrlSeq's 64 counts as 64", () => {
  const { get } = converted([["s", "CtrlSeq"], ["f", "FilterD", { frequency: 200 }]], [["s", "Out", "f", "FreqMod"]]);
  expect(get("f", "FreqModAtten")).toBeCloseTo(swing(264, 136), 6);
});

test("FilterE: each input moved one of the two filters at 24 dB, and FreqMod2 did nothing at 12", () => {
  const at = (slope) => converted(
    [["l", "LFO", { amount: 400 }], ["f", "FilterE", { frequency: 600, slope, ResModAtten: 0.02 }]],
    ["FreqMod1", "FreqMod2", "ResMod"].map((port) => ["l", "Out", "f", port]),
  );
  const knobs = (slope) => ["FreqMod1Atten", "FreqMod2Atten", "ResModAtten"].map((k) => at(slope).get("f", k));
  const full = swing(1000, 200);
  knobs("24dB").forEach((v, i) => expect(v).toBeCloseTo([full / 2, full / 2, 8 / 29.9 / 2][i], 6));
  knobs("12dB").forEach((v, i) => expect(v).toBeCloseTo([full, 0, 8 / 29.9][i], 6));
});

test("FM depth takes over what an LFO's Amt did", () => {
  const { get } = converted([["l", "LFOA", { amount: 4 }], ["o", "OscSlvA", { fmDepth: 250 }]], [["l", "Out", "o", "FMA"]]);
  expect([get("l", "amount"), get("o", "fmDepth")]).toEqual([1, 500]); // type II: twice the knob is four times the depth
});

test("a note keeps its knob at a Pitch input, and still lands on the note at a filter", () => {
  const { get } = converted(
    [["k", "Keyboard"], ["o", "OscB", { Pitch1Atten: 0.7 }], ["f", "FilterD", { frequency: 900, FreqModAtten: 0.2 }]],
    [["k", "Note", "o", "Pitch1"], ["k", "Note", "f", "FreqMod"]],
  );
  expect(get("o", "Pitch1Atten")).toBe(0.7);
  expect([get("f", "frequency"), get("f", "FreqModAtten"), get("f", "kbt")]).toEqual([E4_FREQ, 1, 0]);
});

test("a note through another module keeps the knob it arrives at", () => {
  const { get } = converted([["k", "NoteSeqA"], ["p", "PortamentoA"], ["o", "OscB", { Pitch1Atten: 0.9 }]], [["k", "Note", "p", "In"], ["p", "Out", "o", "Pitch1"]]);
  expect(get("o", "Pitch1Atten")).toBe(0.9);
});

test("sound taken from an old Slv moves to Out", () => {
  const { cables } = converted([["a", "OscA"], ["s", "OscSlvC"], ["f", "FilterC"]], [["a", "Slv", "s", "Mst"], ["a", "Slv", "f", "In"]]);
  expect(cables).toEqual([["a", "Slv", "s", "Mst"], ["a", "Out", "f", "In"]]);
});

test("bad values, unknown modules and loops of cables pass through without NaN", () => {
  const { out, get } = converted(
    [["l", "LFO", { amount: "x" }], ["f", "FilterE", { frequency: null, FreqMod1Atten: {} }], ["n", "Nope"], ["t", "toString"], ["m", "Mixer3"], ["z", "LFO", { amount: 0 }]],
    [["l", "Out", "f", "FreqMod1"], ["gone", "Out", "f", "FreqMod2"], ["n", "Out", "t", "constructor"], ["m", "Out", "m", "In1"], ["m", "Out", "f", "ResMod"], ["z", "Out", "f", "FreqMod1"]],
  );
  expect(get("l", "amount")).toBe(1);
  expect(JSON.stringify(out)).not.toMatch(/NaN|null,"FreqMod1Atten":null/);
  out.modules.forEach((m) => Object.values(m.params || {}).map(raw).filter((v) => typeof v === "number").forEach((v) => expect(Number.isFinite(v)).toBe(true)));
  expect(migrateSignals({ modules: [] }).modules).toEqual([]);
});

// ─── Several cables that share a knob ───────────────────────────────────────

// The converted patch in the engine, with a key held down.
const loaded = async (modules, cables) => {
  const out = migrateTracking(converted(modules, cables).out);
  const engine = new AudioEngine();
  engine.ctx = fakeContext();
  for (const m of out.modules) {
    await engine.createModule(m.id, m.type);
    Object.entries(m.params || {}).forEach(([k, v]) => engine.setParam(m.id, k, raw(v)));
  }
  engine.modules.get("l").node.processor = null; // the LFO at rest, at 0
  out.connections.forEach((c) => expect(engine.connect(c.fromId, c.fromPort, c.toId, c.toPort)).toBe(true));
  return (id, note) => {
    engine.modules.get("k").playNote(note);
    return engine.modules.get(id)._pitch.hz.level();
  };
};

test.each([["k first", 0], ["LFO first", 1]])("a keyboard and an LFO on one Pitch input, %s: the keys still play in tune and the vibrato keeps its width", async (_, turn) => {
  const modules = [["k", "Keyboard"], ["l", "LFO", { amount: 5 }], ["o", "OscB", { frequency: E4_FREQ }]];
  const cables = [["k", "Note", "o", "Pitch1"], ["l", "Out", "o", "Pitch1"]];
  if (turn) cables.reverse();
  const hz = await loaded(modules, cables);
  expect(hz("o", 64)).toBeCloseTo(noteFreq(64), 1);
  expect(hz("o", 76)).toBeCloseTo(noteFreq(76), 1);
  expect(converted(modules, cables).get("l", "amount")).toBeCloseTo(swing(E4_FREQ + 5, E4_FREQ - 5), 6);
});

test("a keyboard and an LFO through a mixer do not become a siren", () => {
  const { get } = converted(
    [["k", "Keyboard"], ["l", "LFO", { amount: 5 }], ["m", "Mixer3"], ["o", "OscB", { frequency: 220 }]],
    [["k", "Note", "m", "In1"], ["l", "Out", "m", "In2"], ["m", "Out", "o", "Pitch1"]],
  );
  expect(get("o", "Pitch1Atten")).toBe(undefined); // still where it was
  expect(get("l", "amount")).toBeCloseTo(swing(225, 215), 6);
});

test("a filter follows the note as before when an LFO shares the input", async () => {
  const modules = [["k", "Keyboard"], ["l", "LFO", { amount: 40 }], ["f", "FilterE", { frequency: 900 }]];
  const cables = [["k", "Note", "f", "FreqMod1"], ["l", "Out", "f", "FreqMod1"]];
  const hz = await loaded(modules, cables);
  expect(hz("f", 76)).toBeCloseTo(noteFreq(76), 1);
  expect(converted(modules, cables).get("l", "amount")).toBeCloseTo(swing(E4_FREQ + 40, E4_FREQ - 40), 6);
});

test.each([["through a mixer", true], ["on one input", false]])("two LFOs %s keep their sizes", (_, mixed) => {
  const { get } = converted(
    [["a", "LFO", { amount: 400 }], ["b", "LFO", { amount: 20 }], ["m", "Mixer3"], ["f", "FilterE", { frequency: 600 }]],
    mixed
      ? [["a", "Out", "m", "In1"], ["b", "Out", "m", "In2"], ["m", "Out", "f", "FreqMod1"]]
      : [["a", "Out", "f", "FreqMod1"], ["b", "Out", "f", "FreqMod1"]],
  );
  const depth = (id) => get(id, "amount") * get("f", "FreqMod1Atten");
  expect(depth("a")).toBeCloseTo(swing(1000, 200), 6);
  expect(depth("b")).toBeCloseTo(swing(620, 580), 6);
});

test("an LFO turned down to share one knob gets its other knob turned up", () => {
  const { get } = converted(
    [["a", "LFO", { amount: 400 }], ["b", "LFO", { amount: 100 }], ["f", "FilterE", { frequency: 600 }], ["g", "FilterD", { frequency: 2000 }]],
    [["a", "Out", "f", "FreqMod1"], ["b", "Out", "f", "FreqMod1"], ["b", "Out", "g", "FreqMod"]],
  );
  expect(get("b", "amount") * get("f", "FreqMod1Atten")).toBeCloseTo(swing(700, 500), 6);
  expect(get("b", "amount") * get("g", "FreqModAtten")).toBeCloseTo(swing(2100, 1900), 6);
});

test("a note into FilterE's FreqMod2 at 12 dB still does nothing", () => {
  const { get } = converted([["k", "Keyboard"], ["f", "FilterE", { frequency: 900 }]], [["k", "Note", "f", "FreqMod2"]]);
  expect([get("f", "frequency"), get("f", "FreqMod2Atten")]).toEqual([900, 0]);
});

test("a negative frequency from a damaged file gives no NaN", () => {
  const { get } = converted([["l", "LFO", { amount: 20 }], ["o", "OscB", { frequency: -5 }]], [["l", "Out", "o", "Pitch1"]]);
  expect(Number.isFinite(get("o", "Pitch1Atten"))).toBe(true);
});

test("a cable moved from Slv to Out loses its grey colour", () => {
  const old = patch([["a", "OscA"], ["f", "FilterC"]], [["a", "Slv", "f", "In"]]);
  old.connections[0].color = "#9aa";
  expect(migrateSignals(old).connections[0]).toEqual({ fromId: "a", fromPort: "Out", toId: "f", toPort: "In" });
});
