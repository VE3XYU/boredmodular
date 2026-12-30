import AudioEngine from "./AudioEngine";
import { PANELS, formatParam } from "./modulePanels";
import { SIGNAL_VERSION, migrateTracking } from "./patchMigration";
import { fakeContext } from "./testAudio";
import { E4_FREQ as E4 } from "./units";

// KBT ties a module to the keyboard without a cable (v3.0 manual, page 45).
let engine;
beforeEach(() => {
  engine = new AudioEngine();
  engine.ctx = fakeContext();
});

const native = (m) => m.node.frequency.level();
const sounding = {
  OscA: (m) => m.node.parameters.get("frequency").level(),
  OscB: native,
  OscC: native,
  SpectralOsc: native,
  FormantOsc: native,
  MasterOsc: (m) => m._pitch.hz.level(),
  FilterE: (m) => m._filter1.frequency.level(),
};
const KNOBS = ["OscA", "OscB", "FilterE"];
const BUTTONS = ["MasterOsc", "OscC", "SpectralOsc", "FormantOsc"];

describe.each([...KNOBS, ...BUTTONS])("KBT on %s", (type) => {
  let mod;
  const freq = () => sounding[type](mod);
  beforeEach(async () => {
    await engine.createModule("k", "Keyboard");
    mod = await engine.createModule("m", type);
    engine.setParam("m", "frequency", E4);
  });

  test("starts on, so an octave up doubles the frequency without a cable", () => {
    expect(freq()).toBeCloseTo(E4);
    engine.modules.get("k").playNote(76);
    expect(freq()).toBeCloseTo(2 * E4);
  });

  test("turned off, leaves the frequency alone", () => {
    engine.setParam("m", "kbt", KNOBS.includes(type) ? 0 : "off");
    engine.modules.get("k").playNote(76);
    expect(freq()).toBeCloseTo(E4);
  });

  test("is on the panel where the manual has it, not in the strip", () => {
    const { knobs, buttons = [], resets = {} } = PANELS[type];
    if (KNOBS.includes(type)) {
      expect(knobs.kbt).toBeDefined();
      expect(resets.kbt).toBe(1);
    } else {
      expect(knobs.kbt).toBeUndefined();
      expect(buttons.find((b) => b.key === "kbt")?.toggle).toEqual(["off", "on"]);
    }
  });
});

test.each(KNOBS)("the knob on %s goes from Off through Key to twice the keyboard", async (type) => {
  await engine.createModule("k", "Keyboard");
  const mod = await engine.createModule("m", type);
  engine.setParam("m", "frequency", E4);
  engine.modules.get("k").playNote(76);
  engine.setParam("m", "kbt", 0.5);
  expect(sounding[type](mod)).toBeCloseTo(E4 * Math.SQRT2);
  engine.setParam("m", "kbt", 2);
  expect(sounding[type](mod)).toBeCloseTo(4 * E4);
  expect([0, 1, 2].map((v) => formatParam(type, "kbt", v))).toEqual(["Off", "Key", "x2.00"]);
});

test("a master's tracking reaches its slaves", async () => {
  await engine.createModule("k", "Keyboard");
  await engine.createModule("m", "MasterOsc");
  const slave = await engine.createModule("s", "OscSlvD");
  engine.connect("m", "Slv", "s", "Mst");
  engine.modules.get("k").playNote(52);
  expect(native(slave)).toBeCloseTo(E4 / 2);
});

// "There is no need to patch this output" (page 95): nor to have the module.
describe("without a Keyboard module", () => {
  let osc;
  beforeEach(async () => { osc = await engine.createModule("m", "OscB"); });

  test("keys still move what tracks them", () => {
    engine.keys.down("midi:a:1:", 76, { exact: true });
    expect(native(osc)).toBeCloseTo(2 * E4);
    engine.keys.up("midi:a:1:", 76);
    expect(native(osc)).toBeCloseTo(2 * E4);
  });

  test("and so does the pitch wheel, by 2 semitones", () => {
    engine.keys.bend("midi:a:1:", 1);
    expect(native(osc)).toBeCloseTo(E4 * Math.pow(2, 2 / 12));
  });

  test("clearing the patch lets go of the note", async () => {
    engine.keys.down("keys", 76);
    engine.clear();
    expect(native(await engine.createModule("n", "OscB"))).toBeCloseTo(E4);
  });

  test("a muted Keyboard still silences it", async () => {
    await engine.createModule("k", "Keyboard");
    engine.setMute("k", true);
    engine.keys.down("keys", 76);
    expect(native(osc)).toBeCloseTo(E4);
  });
});

describe("old patches", () => {
  const load = (modules, signalVersion) => migrateTracking({ modules, signalVersion }).modules;

  test("KBT did nothing on these modules, so it is turned off", () => {
    const old = [...KNOBS, ...BUTTONS].map((type) => ({ id: type, type, params: { kbt: BUTTONS.includes(type) ? "on" : 1, fine: 3 } }));
    load(old, 6).forEach(({ type, params }) => {
      expect(params).toEqual({ kbt: KNOBS.includes(type) ? 0 : "off", fine: 3 });
    });
    expect(load([{ id: "a", type: "OscA" }]).map((m) => m.params)).toEqual([{ kbt: 0 }]);
  });

  test("modules where it worked keep it, and so do patches saved since", () => {
    const filter = [{ id: "f", type: "FilterD", params: { kbt: 1 } }];
    expect(load(filter, 6)).toEqual(filter);
    const now = { modules: [{ id: "a", type: "OscA", params: { kbt: 1 } }], signalVersion: SIGNAL_VERSION };
    expect(migrateTracking(now)).toBe(now);
  });
});
