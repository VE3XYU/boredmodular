import PolyEngine from "./PolyEngine";
import { fakeContext } from "./testAudio";

// Morph groups move several knobs at once (v3.0 manual, pages 40 and 84), and the
// mod wheel moves the groups and knobs that a patch links to it.
let engine, shown;
beforeEach(() => {
  engine = new PolyEngine();
  engine.lead.ctx = fakeContext();
  engine.lead.masterGain = engine.lead.ctx.createGain();
  engine.onMorphs = (list) => { shown = list; };
  shown = null;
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
    expect(shown).toEqual([{ group: 0, at: 5, wheel: true, moves: 1 }]);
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
    expect(shown).toEqual([{ group: 1, at: 127, wheel: false, moves: 1 }]);
  });

  test("goes with the last module it moves, and with the patch", async () => {
    await add("p", "SpectralOsc");
    byWheel([move(0, "o", "fmDepth", 0, 1000), move(0, "p", "fmDepth", 0, 1000)]);
    engine.removeModule("p");
    expect(shown[0].moves).toBe(1);
    engine.removeModule("o");
    expect(shown).toEqual([]);
    expect(engine.savedMorphs()).toEqual({});
    await add("o", "SpectralOsc");
    byWheel([move(0, "o", "fmDepth", 0, 1000)]);
    engine.clear();
    expect(shown).toEqual([]);
    expect(engine.savedMorphs()).toEqual({});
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
    expect(shown).toEqual([]); // no group, so no knob in the top bar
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
  expect(shown).toEqual([{ group: 0, at: 127, wheel: false, moves: 1 }]);
  expect(value("o", "fmDepth")).toBe(1000);
});
