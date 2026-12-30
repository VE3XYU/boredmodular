import AudioEngine from "./AudioEngine";
import { gcGain, resonanceDb } from "./filterCurves";
import { formatParam } from "./modulePanels";
import { SIGNAL_VERSION, migrateResonance } from "./patchMigration";
import { fakeContext } from "./testAudio";

let engine;
beforeEach(() => {
  engine = new AudioEngine();
  engine.ctx = fakeContext();
});
const make = async (type, params = {}) => {
  const mod = await engine.createModule("m", type);
  Object.entries(params).forEach(([key, v]) => engine.setParam("m", key, v));
  return mod;
};
const db = (ratio) => 20 * Math.log10(ratio);
// Biquads take Q in dB as a lowpass or highpass, and as a ratio otherwise.
const peak = (f) => (/pass$/.test(f.type) && f.type !== "bandpass" ? f.Q.value : db(f.Q.value));
const stages = (mod) => (mod.params.slope.value === "24dB" ? [mod._filter1, mod._filter2] : [mod._filter1]);
const total = (mod) => stages(mod).reduce((sum, f) => sum + peak(f), 0);

test("resonance counts from 0 to 127, as in the manual", async () => {
  for (const type of ["FilterC", "FilterD", "FilterE"]) {
    const mod = await engine.createModule(type, type);
    expect(mod.params.resonance).toMatchObject({ min: 0, max: 127 });
    expect(formatParam(type, "resonance", 78)).toBe("78");
  }
});

test.each(["12dB", "24dB"])("FilterE at %s: the knob's top is a peak of 18 dB in all, not in each stage", async (slope) => {
  for (const filterType of ["lowpass", "highpass", "bandpass", "notch"]) {
    const mod = await make("FilterE", { slope, filterType, resonance: 127 });
    expect(stages(mod).map((f) => f.type)).toEqual(stages(mod).map(() => filterType));
    expect(total(mod)).toBeCloseTo(18, 5);
    engine.setParam("m", "resonance", 0); // flat: no peak at all
    stages(mod).forEach((f) => expect(peak(f)).toBeCloseTo(db(Math.SQRT1_2), 5));
  }
});

test("FilterE follows, whichever of its settings comes last", async () => {
  const last = [["resonance", 78], ["slope", "24dB"], ["filterType", "bandpass"], ["gainComp", "on"]];
  for (let i = 0; i < last.length; i++) {
    const mod = await make("FilterE", Object.fromEntries([...last.slice(i), ...last.slice(0, i)]));
    stages(mod).forEach((f) => expect(peak(f)).toBeCloseTo(resonanceDb(78, 2), 5));
  }
});

test("FilterC and FilterD: one stage, on all three outputs", async () => {
  for (const type of ["FilterC", "FilterD"]) {
    const mod = await make(type, { resonance: 127 });
    mod._filters.forEach((f) => expect(peak(f)).toBeCloseTo(18, 5));
  }
});

test("GC takes off half of the peak, so a resonant filter is still heard", async () => {
  const mod = await make("FilterE", { slope: "24dB", resonance: 78, gainComp: "on" });
  expect(db(mod._output.gain.value)).toBeCloseTo(-total(mod) / 2, 5);
  expect(db(mod._output.gain.value)).toBeGreaterThan(-5);
  engine.setParam("m", "gainComp", "off");
  expect(mod._output.gain.value).toBe(1);
  expect(gcGain(0, 1)).toBe(1); // never louder
});

test.each(["12dB", "24dB"])("a full signal at ResMod is the knob's whole travel at %s", async (slope) => {
  const mod = await make("FilterE", { slope, resonance: 0 });
  await engine.createModule("c", "Constant");
  engine.setParam("c", "offset", 64);
  engine.connect("c", "Out", "m", "ResMod");
  engine.setParam("m", "ResModAtten", 1);
  stages(mod).forEach((f) => expect(f.Q.level()).toBeCloseTo(resonanceDb(127, stages(mod).length), 4));
});

describe("older patches", () => {
  const convert = (type, params) => migrateResonance({ modules: [{ id: "m", type, params }], signalVersion: 7 }).modules[0].params;
  test.each([
    ["FilterE", { resonance: 6, slope: "12dB" }], ["FilterE", { resonance: 6, slope: "24dB" }], ["FilterE", { slope: "24dB" }],
    ["FilterE", { resonance: 3, filterType: "bandpass" }], ["FilterC", { resonance: 5 }], ["FilterD", { resonance: 14 }], ["FilterD", {}],
  ])("%s %o rings as it did", async (type, params) => {
    const before = params.resonance ?? (type === "FilterD" ? 0 : 4);
    const mod = await make(type, convert(type, params));
    const f = mod._filter1 || mod._filters.find((x) => x.type === "lowpass");
    expect(f.Q.value).toBeCloseTo(before, 5);
  });
  test("a peak past the knob's end stops there", () => {
    expect(convert("FilterE", { resonance: 30 }).resonance).toBe(127);
  });
  test("a cable at ResMod sweeps as far as it did", () => {
    const params = convert("FilterE", { resonance: 0, ResModAtten: 0.2 });
    expect(params.ResModAtten * (resonanceDb(127, 1) - resonanceDb(0, 1))).toBeCloseTo(0.2 * 29.9, 5);
  });
  test("newer ones and other modules stay as they are", () => {
    const now = { modules: [{ id: "m", type: "FilterE", params: { resonance: 6 } }], signalVersion: SIGNAL_VERSION };
    expect(migrateResonance(now)).toBe(now);
    expect(convert("VocalFilter", { resonance: 8 })).toEqual({ resonance: 8 });
  });
});
