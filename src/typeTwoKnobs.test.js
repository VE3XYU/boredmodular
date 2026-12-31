import AudioEngine from "./AudioEngine";
import { MODULE_DEFS, applyAttenuatorCurve, attenuatorPosition } from "./moduleDefs";
import { SIGNAL_VERSION, migrateTypeTwo } from "./patchMigration";
import { fakeContext } from "./testAudio";

// The knobs beside pitch and FM inputs (type II in the manual). These points are
// read from the lines of its graph on page 33: [setting, how much gets through].
const GRAPH = [[0, 0], [10, 0.0014], [20, 0.0045], [32, 0.0118], [40, 0.0218], [50, 0.043], [64, 0.0941], [80, 0.1894], [100, 0.3873], [120, 0.7606], [127, 1]];
const curve = (at) => applyAttenuatorCurve(at, 0, 1, "II");
let engine;
beforeEach(() => {
  engine = new AudioEngine();
  engine.ctx = fakeContext();
  engine.masterGain = engine.ctx.createGain();
});

test.each(GRAPH)("a setting of %i lets through what the manual's graph shows", (setting, gain) => {
  expect(Math.abs(curve(setting / 127) - gain)).toBeLessThanOrEqual(0.1 * gain);
});

test("the way back from an amount to a setting", () => {
  [0, 0.001, 0.05, 0.25, 0.7, 1].forEach((gain) => expect(curve(attenuatorPosition(gain))).toBeCloseTo(gain, 6));
});

test("a full signal at a setting of 32 moves the pitch less than a semitone", async () => {
  const osc = await engine.createModule("osc", "SpectralOsc");
  await engine.createModule("ctl", "Constant");
  engine.setParam("ctl", "offset", 64);
  engine.setParam("osc", "Pitch1Atten", 32 / 127);
  engine.connect("ctl", "Out", "osc", "Pitch1");
  const moved = 12 * Math.log2(osc._pitch.hz.level() / osc.params.frequency.value);
  expect(moved).toBeGreaterThan(0.7);
  expect(moved).toBeLessThan(0.95);
});

describe("older patches, whose knobs were squared", () => {
  const patch = (type, params, more = {}) => ({ signalVersion: 9, modules: [{ id: "mod_1", type, x: 0, y: 0, params }], connections: [], ...more });

  test("every such knob of every module lets through as much as before", async () => {
    let found = 0;
    for (const type of Object.keys(MODULE_DEFS)) {
      const mod = await engine.createModule(type, type);
      for (const [key, param] of Object.entries(mod.params).filter(([, p]) => p.curve === "II")) {
        found += 1;
        const { params } = migrateTypeTwo(patch(type, { [key]: 0.3 * param.max })).modules[0];
        expect([type, key, applyAttenuatorCurve(params[key], 0, param.max, "II") / param.max]).toEqual([type, key, expect.closeTo(0.09, 6)]);
      }
    }
    expect(found).toBeGreaterThan(20);
  });

  test("a value in the longer form keeps its form, and other knobs stay", () => {
    const { params } = migrateTypeTwo(patch("OscA", { Pitch1Atten: { value: 0.3, min: 0 }, Pitch2Atten: 1, fmDepth: 0, pwModDepth: 0.3 })).modules[0];
    expect(params).toMatchObject({ Pitch1Atten: { value: attenuatorPosition(0.09), min: 0 }, pwModDepth: 0.3, fmDepth: 0 });
    expect(params.Pitch2Atten).toBeCloseTo(1, 9);
  });

  test("ControlMixer's levels move too, but not with Lin on", () => {
    const level = (lin) => migrateTypeTwo(patch("ControlMixer", { level1: 0.3, lin })).modules[0].params.level1;
    expect(level("off")).toBe(attenuatorPosition(0.09));
    expect(level("on")).toBe(0.3);
  });

  test("the range of a morph moves along, and so does a knob on the wheel", () => {
    const range = { id: "mod_1", param: "fmDepth", from: 0, to: 300 };
    const other = { id: "mod_1", param: "level", from: 0, to: 0.3 };
    const { morphs } = migrateTypeTwo(patch("OscA", {}, { morphs: { groups: [], moves: [{ group: 0, ...range }, other], links: [range] } }));
    expect(morphs.moves[0]).toEqual({ group: 0, ...range, to: 1000 * attenuatorPosition(0.09) });
    expect(morphs.links[0].to).toBe(morphs.moves[0].to);
    expect(morphs.moves[1]).toEqual(other);
  });

  test("newer patches, and files with nonsense in them, are left alone", () => {
    const now = { ...patch("OscA", { Pitch1Atten: 0.3 }), signalVersion: SIGNAL_VERSION };
    expect(migrateTypeTwo(now)).toBe(now);
    const odd = patch("constructor", { Pitch1Atten: "x" }, { morphs: { moves: "no", links: [null, { id: "nobody", param: "fmDepth", from: 1, to: 2 }] } });
    expect(migrateTypeTwo(odd)).toEqual(odd);
  });
});
