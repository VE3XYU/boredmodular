import PolyEngine from "./PolyEngine";
import { fakeContext } from "./testAudio";

// Morph groups move several knobs at once (v3.0 manual, pages 40 and 84), and the
// mod wheel moves the groups and knobs that a patch links to it.
let engine, shown, marks;
beforeEach(() => {
  engine = new PolyEngine();
  engine.lead.ctx = fakeContext();
  engine.lead.masterGain = engine.lead.ctx.createGain();
  engine.onMorphs = (list) => { shown = list; };
  engine.onMorphed = (map) => { marks = map; };
  shown = marks = null;
});
const add = async (id, type, params = {}) => {
  const mod = await engine.createModule(id, type);
  Object.entries(params).forEach(([k, v]) => engine.setParam(id, k, v));
  return mod;
};
const values = (id, key) => engine.voices.map((v) => v.modules.get(id).params[key].value);
const value = (id, key) => values(id, key)[0];
const wheel = (at) => engine.keys.wheel("midi:a:0:", at);
const move = (group, id, param, from, to) => ({ group, id, param, from, to });
const busy = () => shown.filter((g) => g.moves);
const byWheel = (moves, at = 0) => engine.setMorphs({ groups: [{ at, wheel: true }], moves });

describe("a morph group", () => {
  beforeEach(() => add("o", "SpectralOsc", { fmDepth: 0 }));

  test("goes from the knob to the end of its range with the wheel, in the sound too", () => {
    byWheel([move(0, "o", "fmDepth", 0, 1000)]);
    expect(value("o", "fmDepth")).toBe(0);
    wheel(0.5);
    expect(value("o", "fmDepth")).toBeCloseTo(500);
    wheel(1);
    expect(value("o", "fmDepth")).toBeCloseTo(1000);
    expect(engine.lead.modules.get("o").params.fmDepth.audioParam.value).toBeGreaterThan(0);
    wheel(0);
    expect(value("o", "fmDepth")).toBe(0);
  });

  test("opens where the patch has it", () => {
    byWheel([move(0, "o", "fmDepth", 0, 1000)], 5);
    expect(value("o", "fmDepth")).toBeCloseTo((1000 * 5) / 127);
    expect(busy()).toEqual([{ group: 0, at: 5, wheel: true, moves: 1 }]);
  });

  test("keeps its range when the knob is turned, and stops at the knob's end", () => {
    byWheel([move(0, "o", "fmDepth", 0, 500)]);
    wheel(1);
    engine.setParam("o", "fmDepth", 200);
    expect(value("o", "fmDepth")).toBeCloseTo(700);
    engine.setParam("o", "fmDepth", 900);
    expect(value("o", "fmDepth")).toBe(1000);
    wheel(0);
    expect(value("o", "fmDepth")).toBe(900);
  });

  test("follows the knob's own travel, so a filter moves by equal ratios", async () => {
    await add("f", "FilterE", { frequency: 100 });
    byWheel([move(0, "f", "frequency", 100, 6400)]);
    wheel(0.5);
    expect(value("f", "frequency")).toBeCloseTo(800, 0);
  });

  test("moves a selector through its options", async () => {
    await add("e", "FilterE", { slope: "12dB" });
    byWheel([move(0, "e", "slope", "12dB", "24dB")]);
    wheel(0.4);
    expect(value("e", "slope")).toBe("12dB");
    wheel(0.6);
    expect(value("e", "slope")).toBe("24dB");
  });

  test("moves every voice, and those that come later", async () => {
    byWheel([move(0, "o", "fmDepth", 0, 1000)]);
    await engine.setVoices(2);
    wheel(1);
    await engine.setVoices(4);
    values("o", "fmDepth").forEach((v) => expect(v).toBeCloseTo(1000));
    expect(values("o", "fmDepth")).toHaveLength(4);
  });

  test("the wheel leaves the groups that are not linked to it; their knob moves them", () => {
    engine.setMorphs({ groups: [{ at: 0, wheel: true }, { at: 0 }], moves: [move(1, "o", "fmDepth", 0, 1000)] });
    wheel(1);
    expect(value("o", "fmDepth")).toBe(0);
    engine.moveMorph(1, 127);
    expect(value("o", "fmDepth")).toBeCloseTo(1000);
    expect(busy()).toEqual([{ group: 1, at: 127, wheel: false, moves: 1 }]);
  });

  test("goes with the last module it moves, and with the patch", async () => {
    await add("p", "SpectralOsc");
    byWheel([move(0, "o", "fmDepth", 0, 1000), move(0, "p", "fmDepth", 0, 1000)]);
    engine.removeModule("p");
    expect(shown[0].moves).toBe(1);
    engine.removeModule("o");
    expect(busy()).toEqual([]);
    expect(engine.savedMorphs()).toEqual({});
    await add("o", "SpectralOsc");
    byWheel([move(0, "o", "fmDepth", 0, 1000)]);
    engine.clear();
    expect(busy()).toEqual([]);
    expect(engine.savedMorphs()).toEqual({});
  });
});

test("the top bar hears of all four groups, also of those that move nothing", async () => {
  await add("o", "SpectralOsc");
  byWheel([move(0, "o", "fmDepth", 0, 1000)], 5);
  expect(shown.map(({ group, at, moves }) => [group, at, moves])).toEqual([[0, 5, 1], [1, 0, 0], [2, 0, 0], [3, 0, 0]]);
  engine.moveMorph(3, 50);
  expect(shown[3].at).toBe(50);
  engine.clear();
  expect(shown.map((g) => g.at)).toEqual([0, 0, 0, 0]);
});

// What the canvas draws on a control: how far its morph can take it, and where it is.
describe("the marks on the controls", () => {
  beforeEach(() => add("o", "SpectralOsc", { fmDepth: 100 }));

  test("give where the control is now, and the end of its range", () => {
    byWheel([move(0, "o", "fmDepth", 100, 600)]);
    expect(marks.get("o")).toEqual({ fmDepth: { value: 100, ends: [{ group: 0, to: 600 }] } });
    wheel(1);
    expect(marks.get("o").fmDepth).toEqual({ value: 600, ends: [{ group: 0, to: 600 }] });
  });

  test("go along when the knob is turned, and end where its travel does", () => {
    byWheel([move(0, "o", "fmDepth", 100, 600)]);
    engine.setParam("o", "fmDepth", 300);
    expect(marks.get("o").fmDepth).toEqual({ value: 300, ends: [{ group: 0, to: 800 }] });
    engine.setParam("o", "fmDepth", 900);
    expect(marks.get("o").fmDepth.ends[0].to).toBe(1000);
  });

  test("end at the last option of a selector", async () => {
    await add("e", "FilterE", { slope: "12dB" });
    byWheel([move(2, "e", "slope", "12dB", "24dB")]);
    engine.moveMorph(2, 127);
    expect(marks.get("e")).toEqual({ slope: { value: "24dB", ends: [{ group: 2, to: "24dB" }] } });
  });

  // ModuleNode is memoized on them.
  test("stay the same object for a module that did not change", async () => {
    await add("p", "SpectralOsc", { fmDepth: 0 });
    byWheel([move(0, "o", "fmDepth", 100, 600), move(1, "p", "fmDepth", 0, 500)]);
    const before = marks;
    wheel(0.5);
    expect(marks.get("o")).not.toBe(before.get("o"));
    expect(marks.get("p")).toBe(before.get("p"));
    const now = marks;
    engine.setParam("o", "spectralShape", 0.3);
    expect(marks).toBe(now);
  });

  test("go with their module, and with the patch", async () => {
    byWheel([move(0, "o", "fmDepth", 100, 600)]);
    engine.removeModule("o");
    expect(marks.size).toBe(0);
    await add("o", "SpectralOsc");
    byWheel([move(0, "o", "fmDepth", 100, 600)]);
    engine.clear();
    expect(marks.size).toBe(0);
  });
});

describe("a knob linked straight to the wheel", () => {
  test("is turned by it, and the canvas is told", async () => {
    await add("s", "Smooth", { time: 0.318 });
    const turned = [];
    engine.onTurn = (...knob) => turned.push(knob);
    engine.setMorphs({ links: [{ id: "s", param: "time", from: 0.001, to: 0.1 }] });
    expect(value("s", "time")).toBeCloseTo(0.318); // until the wheel moves
    wheel(0.5);
    expect(value("s", "time")).toBeCloseTo(0.01, 4);
    expect(turned).toEqual([["s", "time", value("s", "time")]]);
    expect(busy()).toEqual([]); // no group, so no knob in the top bar
  });
});

test("what is saved opens the same", async () => {
  await add("o", "SpectralOsc", { fmDepth: 100 });
  byWheel([move(0, "o", "fmDepth", 100, 600)]);
  wheel(1);
  const saved = JSON.parse(JSON.stringify(engine.savedMorphs()));
  engine.clear();
  await add("o", "SpectralOsc", { fmDepth: 100 });
  engine.setMorphs(saved.morphs);
  expect(value("o", "fmDepth")).toBeCloseTo(600);
  wheel(0);
  expect(value("o", "fmDepth")).toBe(100);
});

test("nonsense in a file is left out", async () => {
  await add("o", "SpectralOsc", { fmDepth: 100 });
  const good = move(0, "o", "fmDepth", 0, 1000);
  [null, 5, "x", { groups: 3, moves: {}, links: "no" }].forEach((bad) => {
    expect(() => engine.setMorphs(bad)).not.toThrow();
    expect(engine.savedMorphs()).toEqual({});
  });
  engine.setMorphs({
    groups: [{ at: 1e9 }, null, { at: "a" }],
    moves: [good, null, { ...good, group: 7 }, { ...good, id: "gone" }, { ...good, param: "__proto__" }, { ...good, param: "toString" }, { ...good, to: "x" }, { ...good, from: null }],
    links: [{ id: "o", param: "waveform" }],
  });
  expect(busy()).toEqual([{ group: 0, at: 127, wheel: false, moves: 1 }]);
  expect(value("o", "fmDepth")).toBe(1000);
});
