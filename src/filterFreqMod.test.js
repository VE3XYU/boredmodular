import AudioEngine from "./AudioEngine";
import { knobPosition } from "./modulePanels";
import { SIGNAL_VERSION, migrateFreqMod } from "./patchMigration";
import { PCH_MODULES } from "./pchModules";
import { readPch } from "./pchImport";
import { fakeContext } from "./testAudio";

// The knob beside a filter's Freq input (type III in the manual, page 33): 0 is
// off, 64 leaves the signal as it is, 127 is twice the signal.
const INPUTS = [["FilterC", "FreqMod"], ["FilterD", "FreqMod"], ["FilterE", "FreqMod1"], ["FilterE", "FreqMod2"], ["FilterF", "FreqMod1"], ["FilterF", "FreqMod2"]];
const cutoff = {
  FilterC: (m) => m._filters[0].frequency.level(),
  FilterD: (m) => m._filters[0].frequency.level(),
  FilterE: (m) => m._filter1.frequency.level(),
  FilterF: (m) => m._pitch.hz.level(),
};
let engine;
beforeEach(() => {
  engine = new AudioEngine();
  engine.ctx = fakeContext();
});

test.each(INPUTS)("%s %s: the knob goes from 0 to twice the signal, with the signal itself at 12 o'clock", async (type, port) => {
  const mod = await engine.createModule("m", type);
  const knob = mod.params[`${port}Atten`];
  expect(knob).toMatchObject({ value: 1, min: 0, max: 2 });
  expect(knobPosition(knob)).toBe(0.5);
  await engine.createModule("ctl", "Constant");
  engine.setParam("ctl", "offset", 12); // semitones
  engine.setParam("m", "frequency", 200);
  engine.connect("ctl", "Out", "m", port);
  [[0, 200], [0.5, 200 * Math.SQRT2], [1, 400], [2, 800]].forEach(([at, hz]) => {
    engine.setParam("m", `${port}Atten`, at);
    expect(cutoff[type](mod)).toBeCloseTo(hz, 2);
  });
});

describe(".pch files", () => {
  const read = (number, values) => readPch([
    "[ModuleDump]", "1", `1 ${number} 0 0`, "[/ModuleDump]", "[ParameterDump]", "1", `1 ${number} ${values.length} ${values.join(" ")}`, "[/ParameterDump]", "",
  ].join("\n"));
  const TABLE = [[49, "FreqMod", 3], [51, "FreqMod1", 2], [51, "FreqMod2", 8], [92, "FreqMod1", 3], [92, "FreqMod2", 4]];
  test.each(TABLE)("module %i, %s: 0, 32, 64 and 127 are x0, x0.5, x1 and x2, and nothing is said", (number, port, index) => {
    [[0, 0], [32, 0.5], [64, 1], [127, 2]].forEach(([v, gain]) => {
      const values = PCH_MODULES[number].controls.map((_, i) => (i === index ? v : 0));
      const { patch, report } = read(number, values);
      expect(patch.modules[0].params[`${port}Atten`]).toBe(gain);
      expect(report.differences.join()).not.toMatch(/Freq modulation/);
    });
  });
});

describe("older patches, whose knob went from -1 to 1", () => {
  const cable = (fromId, toId, toPort, fromPort = "Out") => ({ fromId, fromPort, toId, toPort, color: "#fff" });
  const patch = (params, connections, type = "FilterD") => ({
    signalVersion: 8,
    modules: [{ id: "mod_1", type: "Constant", x: 0, y: 0, params: {} }, { id: "mod_4", type, x: 300, y: 40, params }],
    connections,
  });
  test("what was above 0 stays as it is", () => {
    const old = patch({ FreqModAtten: 0.4 }, [cable("mod_1", "mod_4", "FreqMod")]);
    const now = migrateFreqMod(old);
    expect([now.modules, now.connections]).toEqual([old.modules, old.connections]);
  });
  test("below 0, an inverter in the cable keeps the sweep going the same way", async () => {
    const { modules, connections } = migrateFreqMod(patch({ frequency: 1000, FreqModAtten: { value: -0.5 } }, [cable("mod_1", "mod_4", "FreqMod")]));
    expect(modules.map((m) => m.id)).toEqual(["mod_1", "mod_4", "mod_5"]);
    for (const m of modules) {
      await engine.createModule(m.id, m.type);
      Object.entries(m.params).forEach(([k, v]) => engine.setParam(m.id, k, v?.value ?? v));
    }
    engine.setParam("mod_1", "offset", 12);
    connections.forEach((c) => expect(engine.connect(c.fromId, c.fromPort, c.toId, c.toPort)).toBe(true));
    expect(cutoff.FilterD(engine.modules.get("mod_4"))).toBeCloseTo(1000 / Math.SQRT2, 2);
  });
  test("each input of FilterE has its own, and one without a cable needs none", () => {
    const both = { FreqMod1Atten: -1, FreqMod2Atten: -0.2 };
    const added = (connections) => migrateFreqMod(patch(both, connections, "FilterE")).modules.slice(2);
    expect(added([cable("mod_1", "mod_4", "FreqMod1"), cable("mod_1", "mod_4", "FreqMod2")]).map((m) => [m.id, m.type])).toEqual([["mod_5", "InvLevShift"], ["mod_6", "InvLevShift"]]);
    expect(added([cable("mod_1", "mod_4", "FreqMod2")])).toHaveLength(1);
    expect(migrateFreqMod(patch(both, [], "FilterE")).modules[1].params).toEqual({ FreqMod1Atten: 1, FreqMod2Atten: 0.2 });
  });
  test("newer ones and other modules stay as they are", () => {
    const now = { ...patch({ FreqModAtten: 2 }, []), signalVersion: SIGNAL_VERSION };
    expect(migrateFreqMod(now)).toBe(now);
    expect(migrateFreqMod(patch({ FreqModAtten: -0.5 }, [], "Phaser")).modules[1].params).toEqual({ FreqModAtten: -0.5 });
  });
});
