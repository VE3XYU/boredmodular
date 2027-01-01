import AudioEngine from "./AudioEngine";
import { MODULE_DEFS, getPortSignalType } from "./moduleDefs";
import { ENVELOPE_TIMES, shapeAt, timeAt, timePosition } from "./envelopeTimes";
import { formatParam, knobPosition, shownValue, stepKnob, storedValue } from "./modulePanels";
import { migrateEnvelopes } from "./patchMigration";
import { BLOCK, RATE, fakeContext, loadProcessor } from "./testAudio";

// The manual, v3.0, pages 129 to 136. 1 is 64 units.

const ms = (samples) => samples / RATE;
const LIN = 0;
const LOG = 1;
const EXP = 2;
const between = (from, to) => (i) => (i >= from && i < to ? 1 : 0);

// Runs a processor over whole blocks. A signal is a function of the sample.
function run(file, { kind, inputs, blocks = 40, set = {} }) {
  const Processor = loadProcessor(file);
  const node = new Processor({ processorOptions: { kind } });
  const params = Object.fromEntries(Processor.parameterDescriptors.map((d) => [d.name, [set[d.name] ?? d.defaultValue]]));
  const out = [];
  for (let b = 0; b < blocks; b++) {
    const ins = inputs.map((f) => (f ? [Float32Array.from({ length: BLOCK }, (_, i) => f(b * BLOCK + i))] : []));
    const block = new Float32Array(BLOCK);
    node.process(ins, [[block]], params);
    out.push(...block);
  }
  return out;
}
const T = ms(1000);
const TIMES = { attack: T, hold: T, decay: T, release: T, sustain: 0.5 };
// Inputs: Gate or Trig, Retrig, Amp, then the inputs of the time knobs.
const env = (kind, gate, { retrig, amp, mods = [], set, blocks } = {}) =>
  run("envelope-processor.js", { kind, inputs: [gate, retrig, amp, ...mods], blocks, set: { ...TIMES, ...set, amped: amp ? 1 : 0 } });

// An exponential fall is at this share of its way down after half its time.
const HALFWAY = 1 / (1 + Math.exp(3.3 / 2));

describe("ADSR-Env", () => {
  test("Log rises fast and then slowly, Exp the other way round", () => {
    const at = (attackCurve) => env("ADSREnv", () => 1, { set: { attackCurve } });
    const [lin, log, exp] = [LIN, LOG, EXP].map(at);
    expect(lin[500]).toBeCloseTo(0.5, 2);
    expect(log[250]).toBeGreaterThan(0.75);
    expect(exp[750]).toBeLessThan(0.25);
    expect(log[500]).toBeCloseTo(1 - exp[500], 2);
    [lin, log, exp].forEach((out) => expect(Math.max(...out)).toBeCloseTo(1, 5));
  });

  test("Invert turns it upside down, at rest as well", () => {
    const plain = env("ADSREnv", between(200, 3000));
    const inverted = env("ADSREnv", between(200, 3000), { set: { invert: 1 } });
    expect(inverted[100]).toBe(1);
    inverted.forEach((v, i) => expect(v).toBeCloseTo(1 - plain[i], 5));
  });

  test("Amp sets how high it gets", () => {
    const out = env("ADSREnv", () => 1, { amp: () => 0.25 });
    expect(Math.max(...out)).toBeCloseTo(0.25, 5);
    expect(out[4000]).toBeCloseTo(0.125, 3);
    expect(Math.max(...env("ADSREnv", () => 1, { amp: () => 0 }))).toBe(0);
  });

  test("a restart in any curve goes on from the level it is at", () => {
    [LIN, LOG, EXP].forEach((attackCurve) => {
      const out = env("ADSREnv", (i) => between(0, 3000)(i) || between(3300, 9000)(i), { set: { attackCurve } });
      expect(Math.abs(out[3301] - out[3299])).toBeLessThan(0.02);
      expect(Math.max(...out.slice(3300, 4400))).toBeCloseTo(1, 5);
    });
  });
});

describe("AD-Env", () => {
  test("Trig runs to the end after the shortest pulse", () => {
    const out = env("ADEnv", between(100, 101), { set: { gated: 0 } });
    expect(out[99]).toBe(0);
    expect(out[600]).toBeCloseTo(0.5, 2);
    expect(Math.max(...out)).toBeCloseTo(1, 2);
    expect(out[1600]).toBeCloseTo(HALFWAY, 2); // exponential
    expect(out[2200]).toBe(0);
  });

  // The manual's graphs (pages 131 and 133): a fall is still to be heard well into
  // its time, so that a knob at 6 seconds does not sound like one at 3.
  test("a fall can be heard for most of its time, and ends at silence", () => {
    const out = env("ADEnv", between(0, 1), { set: { gated: 0 } });
    expect(out[1250]).toBeGreaterThan(0.4);
    expect(out[1750]).toBeGreaterThan(0.04);
    expect(out[1990]).toBeLessThan(0.002);
    const steps = out.slice(1001, 2100).map((v, i, a) => (i ? a[i - 1] - v : 0));
    steps.forEach((step) => expect(step).toBeGreaterThanOrEqual(0));
    expect(Math.max(...steps)).toBeLessThan(0.005);
  });

  test("Gate starts to fall when the gate drops, over the whole decay time", () => {
    const out = env("ADEnv", between(0, 500), { set: { gated: 1 } });
    expect(Math.max(...out)).toBeCloseTo(0.5, 2);
    expect(out[1400]).toBeGreaterThan(0);
    expect(out[1600]).toBe(0);
  });

  test("a gate that stays high does not hold it up", () => {
    [0, 1].forEach((gated) => expect(env("ADEnv", () => 1, { set: { gated } })[2200]).toBe(0));
  });
});

describe("AHD-Env", () => {
  test("rises, holds and falls, whatever the trigger does next", () => {
    const out = env("AHDEnv", between(0, 1));
    expect(out[500]).toBeCloseTo(0.5, 2);
    [1100, 1500, 1900].forEach((i) => expect(out[i]).toBe(1));
    expect(out[2500]).toBeCloseTo(HALFWAY, 2);
    expect(out[3200]).toBe(0);
  });

  // A full signal moves a time through its whole range of 0.5 ms to 45 s.
  const HALF = Math.log(2) / Math.log(90000);
  test("a positive signal shortens attack and decay, and lengthens the hold", () => {
    const mods = [HALF, HALF, HALF].map((v) => () => v);
    const out = env("AHDEnv", between(0, 1), { mods });
    expect(out[250]).toBeCloseTo(0.5, 2);
    expect(out[2450]).toBe(1); // 500 up, 2000 held
    expect(out[2600]).toBeLessThan(1);
    expect(out[3100]).toBe(0);
  });

  test("a negative one does the opposite", () => {
    const out = env("AHDEnv", between(0, 1), { mods: [-HALF, -HALF, -HALF].map((v) => () => v) });
    expect(out[1000]).toBeCloseTo(0.5, 2);
    expect(out[2450]).toBe(1);
    expect(out[3500]).toBeGreaterThan(0.01);
  });

  test("no signal takes a time out of its range", () => {
    env("AHDEnv", between(0, 1), { mods: [() => 40, () => -40, () => 40] }).forEach((v) => expect(v >= 0 && v <= 1).toBe(true));
    expect(env("AHDEnv", between(0, 1), { mods: [() => 40, () => -40, () => 40] })[100]).toBeLessThan(0.01);
  });
});

describe("Mod-Env", () => {
  const HALF = Math.log(2) / Math.log(90000);
  test("without cables it is an ADSR", () => {
    const set = { decayCurve: EXP, releaseCurve: EXP };
    expect(env("ModEnv", between(0, 3000), { set })).toEqual(env("ADSREnv", between(0, 3000), { set }));
  });

  test("its inputs move A, D and R the other way and S along", () => {
    const out = env("ModEnv", between(0, 3000), { mods: [() => HALF, () => HALF, () => 0.25, () => HALF] });
    expect(out[250]).toBeCloseTo(0.5, 2);
    expect(out[1100]).toBeCloseTo(0.75, 2);
    expect(out[2999]).toBeCloseTo(0.75, 2);
    expect(out[3510]).toBe(0);
  });

  test("the sustain level stays between 0 and 64 units", () => {
    [3, -3].forEach((v) => env("ModEnv", between(0, 3000), { mods: [null, null, () => v] }).forEach((l) => expect(l >= 0 && l <= 1).toBe(true)));
  });
});

describe("Multi-Env", () => {
  const BIPOLAR = 0;
  const UNI_EXP = 1;
  const UNI_LIN = 2;
  const S = ms(500);
  const set = { l1: 1, l2: 0.25, l3: 0.5, l4: 0.75, t1: S, t2: S, t3: S, t4: S, t5: S, sustainAt: 3, segments: UNI_LIN };
  const multi = (gate, more = {}) => env("MultiEnv", gate, { set: { ...set, ...more } });

  test("goes through its levels, holds at the one that sustains, and finishes when the gate drops", () => {
    const out = multi(between(0, 3000));
    expect(out[501]).toBeCloseTo(1, 1);
    expect(out[1001]).toBeCloseTo(0.25, 1);
    [1600, 2500, 2999].forEach((i) => expect(out[i]).toBeCloseTo(0.5, 3));
    expect(out[3501]).toBeCloseTo(0.75, 1);
    expect(out[4100]).toBe(0);
  });

  test("a gate that drops early skips to what comes after the sustain level", () => {
    const out = multi(between(0, 250));
    expect(out[249]).toBeCloseTo(0.5, 2);
    expect(out[750]).toBeCloseTo(0.75, 1);
    expect(Math.max(...out)).toBeLessThan(0.76);
    expect(out[1300]).toBe(0);
  });

  test("without a sustain level it runs to the end, gate or no gate", () => {
    const [short, long] = [between(0, 1), () => 1].map((gate) => multi(gate, { sustainAt: 0 }));
    expect(short).toEqual(long);
    expect(short[2000]).toBeCloseTo(0.75, 1);
    expect(short[2600]).toBe(0);
  });

  test("only the rising parts choose between Lin and Exp; what falls is exponential", () => {
    const [lin, exp] = [UNI_LIN, UNI_EXP].map((segments) => multi(() => 1, { segments }));
    expect(lin[250]).toBeCloseTo(0.5, 2);
    expect(exp[250]).toBeLessThan(0.1);
    [lin, exp].forEach((out) => expect(out[750]).toBeCloseTo(0.25 + 0.75 * HALFWAY, 2)); // from 1 to 1/4
  });

  test("Bipolar reads the same knobs from -64 to 64, in straight lines", () => {
    const out = multi(() => 1, { segments: BIPOLAR });
    expect(out[501]).toBeCloseTo(1, 1);
    expect(out[750]).toBeCloseTo(0.25, 1);
    expect(out[1001]).toBeCloseTo(-0.5, 1);
    expect(out[2500]).toBeCloseTo(0, 3);
  });
});

describe("EnvFollower", () => {
  const follow = (signal, set) => run("follower-processor.js", { inputs: [signal], blocks: 100, set });
  const sine = (level) => (i) => level * Math.sin((2 * Math.PI * 1000 * i) / RATE);

  test("follows how loud a sound is, up and down", () => {
    const out = follow((i) => (i < 6000 ? sine(0.5)(i) : 0), { attack: 0.0005, release: 0.1 });
    expect(Math.max(...out)).toBeCloseTo(0.5, 1);
    expect(Math.min(...out)).toBeGreaterThanOrEqual(0);
    expect(out[5900]).toBeGreaterThan(0.45);
    expect(out[6000 + 4800]).toBeCloseTo(0.005, 2); // 99% of the way in the release time
  });

  test("a longer attack takes longer to get there", () => {
    const [fast, slow] = [0.0005, 0.3].map((attack) => follow(() => 1, { attack, release: 0.1 }));
    expect(fast[100]).toBeCloseTo(1, 2);
    expect(slow[1000]).toBeLessThan(0.4);
  });

  test("a negative signal counts as much as a positive one", () => {
    expect(follow(() => -0.5, {})[9000]).toBeCloseTo(0.5, 2);
  });
});

describe("the time knobs", () => {
  test("have the original's 128 positions, each longer than the last", () => {
    expect(ENVELOPE_TIMES).toHaveLength(128);
    ENVELOPE_TIMES.slice(1).forEach((t, i) => expect(t).toBeGreaterThan(ENVELOPE_TIMES[i]));
    expect([ENVELOPE_TIMES[0], ENVELOPE_TIMES[127]]).toEqual([0.0005, 45]);
  });

  test.each([[29, "13m"], [32, "15m"], [77, "520m"], [0, "0.5m"]])("position %s reads %s, as in the manual's pictures", (at, text) => {
    expect(formatParam("ADSREnv", "attack", ENVELOPE_TIMES[at])).toBe(text);
  });

  test("a time can sit between two positions", () => {
    [0, 0.1234, 0.5, 0.999, 1].forEach((at) => expect(timePosition(timeAt(at))).toBeCloseTo(at, 6));
    expect(timePosition(0.6)).toBeGreaterThan(timePosition(0.52));
  });

  test("an arrow goes to the next position", () => {
    const params = (value) => ({ decay: { value, min: 0.0005, max: 45, taper: "envelope" } });
    expect(stepKnob("ADSREnv", "decay", params(0.52), 1)).toBe(ENVELOPE_TIMES[78]);
    expect(stepKnob("ADSREnv", "decay", params(0.52), -1)).toBe(ENVELOPE_TIMES[76]);
    expect(stepKnob("ADSREnv", "decay", params(0.53), -1)).toBe(0.52);
  });
});

test("the shapes drawn on a panel are the ones that are heard", () => {
  [[LIN, "lin"], [LOG, "log"], [EXP, "exp"]].forEach(([attackCurve, name]) => {
    const out = env("ADSREnv", () => 1, { set: { attackCurve, decayCurve: attackCurve } });
    [200, 500, 800].forEach((i) => {
      expect(shapeAt(name, 0, 1, i / 1000)).toBeCloseTo(out[i], 1);
      expect(shapeAt(name, 1, 0.5, i / 1000)).toBeCloseTo(out[1000 + i], 1);
    });
  });
});

describe("in the engine", () => {
  let engine;
  beforeEach(() => {
    engine = new AudioEngine();
    engine.ctx = fakeContext();
  });
  const add = async (id, type, set = {}) => {
    const mod = await engine.createModule(id, type);
    Object.entries(set).forEach(([k, v]) => engine.setParam(id, k, v));
    return mod;
  };
  const signal = (id, value) => {
    const Out = engine.ctx.createConstantSource();
    Out.offset.value = value;
    engine.modules.set(id, { id, type: "Source", inputs: {}, outputs: { Out }, params: {}, _nodes: [Out] });
    return Out.offset;
  };
  const plug = (...cable) => expect(engine.connect(...cable)).toBe(true);
  const settle = (node) => {
    let level;
    for (let i = 0; i < 30; i++) level = node.level();
    return level;
  };
  const GROUP = ["ADSREnv", "ADEnv", "ModEnv", "AHDEnv", "MultiEnv", "EnvFollower"];

  test.each(GROUP)("%s has the ports and params that its definition and panel name", async (type) => {
    const mod = await add("e", type);
    const { inputs, modInputs, outputs } = MODULE_DEFS[type];
    expect(Object.keys(mod.inputs).sort()).toEqual([...inputs, ...modInputs].sort());
    expect(Object.keys(mod.outputs).sort()).toEqual([...outputs].sort());
    Object.values(mod.params).forEach((p) => p.options && expect(p.options).toContain(p.value));
  });

  test("a new one starts with the original's settings", async () => {
    const shown = async (type) => {
      const { params } = await add(type, type);
      return Object.fromEntries(Object.keys(params).map((k) => [k, params[k].options ? params[k].value : formatParam(type, k, shownValue(k, params), params)]));
    };
    const adsr = { attack: "0.5m", decay: "520m", sustain: "64", release: "0.5m", invert: "off" };
    expect(await shown("ADSREnv")).toEqual({ ...adsr, attackCurve: "log", decayCurve: "exp", releaseCurve: "exp" });
    expect(await shown("ModEnv")).toMatchObject({ ...adsr, AttackModAtten: "0.00", SustainModAtten: "0.00" });
    expect(await shown("ADEnv")).toEqual({ attack: "0.5m", decay: "520m", trigger: "trig" });
    expect(await shown("AHDEnv")).toMatchObject({ attack: "0.5m", hold: "15m", decay: "520m", HoldModAtten: "0.00" });
    expect(await shown("MultiEnv")).toEqual({
      l1: "64", l2: "22.5", l3: "32", l4: "0", t1: "0.5m", t2: "13m", t3: "13m", t4: "13m", t5: "0.5m", sustainAt: "L3", segments: "unilin",
    });
    expect(await shown("EnvFollower")).toEqual({ attack: "Fast", release: "80m" });
  });

  test("Env carries what opens the amplifier, inverted or not", async () => {
    const mod = await add("e", "ADSREnv", { decay: 0.0005, sustain: 0.25 });
    const gate = signal("g", 1);
    signal("s", 0.5);
    plug("g", "Out", "e", "Gate");
    plug("s", "Out", "e", "In");
    expect(settle(mod.outputs.Env)).toBeCloseTo(0.25, 2);
    expect(settle(mod.outputs.Out)).toBeCloseTo(0.125, 2);
    engine.setParam("e", "invert", "on");
    expect(settle(mod.outputs.Env)).toBeCloseTo(0.75, 2);
    expect(settle(mod.outputs.Out)).toBeCloseTo(0.375, 2);
    gate.value = 0;
    expect(settle(mod.outputs.Out)).toBeCloseTo(0.5, 2);
  });

  test.each(["ADSREnv", "ModEnv", "MultiEnv"])("%s: Amp counts only while it has a cable", async (type) => {
    const mod = await add("e", type);
    signal("g", 1);
    signal("a", 0.5);
    plug("g", "Out", "e", "Gate");
    const full = settle(mod.outputs.Env);
    expect(full).toBeGreaterThan(0.4);
    plug("a", "Out", "e", "Amp");
    expect(settle(mod.outputs.Env)).toBeCloseTo(full / 2, 2);
    engine.disconnect("a", "Out", "e", "Amp");
    expect(settle(mod.outputs.Env)).toBeCloseTo(full, 2);
  });

  test("Mod-Env's S input works through its knob", async () => {
    const mod = await add("e", "ModEnv", { sustain: 0.25, decay: 0.0005 });
    signal("g", 1);
    signal("m", 0.5);
    plug("g", "Out", "e", "Gate");
    plug("m", "Out", "e", "SustainMod");
    expect(settle(mod.outputs.Env)).toBeCloseTo(0.25, 2);
    engine.setParam("e", "SustainModAtten", 0.5);
    expect(settle(mod.outputs.Env)).toBeCloseTo(0.5, 2);
  });

  test.each([["ADEnv", "Trig"], ["AHDEnv", "Trig"], ["ModEnv", "Gate"], ["MultiEnv", "Gate"]])("the space bar opens %s, and so does a cable to %s", async (type, port) => {
    const slow = { ADEnv: { decay: 1 }, AHDEnv: { hold: 1 } }[type];
    const bar = await add("bar", type, slow);
    const cable = await add("cable", type, slow);
    signal("g", 1);
    plug("g", "Out", "cable", port);
    engine.triggerEnvelopes();
    [bar, cable].forEach((mod) => expect(settle(mod.outputs.Env)).toBeGreaterThan(0.4));
  });

  test("Env and what a follower sends are blue; so are Amp and the time inputs", () => {
    GROUP.slice(0, 5).forEach((type) => {
      expect(getPortSignalType("Env", "output", type)).toBe("control");
      expect(getPortSignalType("Amp", "modInput", type)).toBe("control");
      expect(getPortSignalType("Out", "output", type)).toBe("audio");
    });
    expect(getPortSignalType("DecayMod", "modInput", "ModEnv")).toBe("control");
    expect(getPortSignalType("Out", "output", "EnvFollower")).toBe("control");
  });

  test("Multi-Env's levels read on the scale the buttons choose", async () => {
    const { params } = await add("e", "MultiEnv");
    const read = (p) => ["l1", "l2", "l3", "l4"].map((k) => formatParam("MultiEnv", k, shownValue(k, p), p));
    expect(read(params)).toEqual(["64", "22.5", "32", "0"]);
    const bipolar = { ...params, segments: { ...params.segments, value: "bipolar" } };
    expect(read(bipolar)).toEqual(["64", "-19", "0", "-64"]);
    expect(storedValue("l1", 0, bipolar)).toBe(0.5);
    expect(knobPosition(params.l3)).toBe(0.5);
  });
});

describe("old patches", () => {
  const load = (params, signalVersion = 5) => migrateEnvelopes({ modules: [{ id: "e", type: "ADSREnv", params }], signalVersion }).modules[0].params;

  test("an envelope keeps the settings it had, saved or not", () => {
    expect(load({ attack: 0.3, attackCurve: "exp" })).toEqual({
      attack: 0.3, decay: 0.2, sustain: 0.6, release: 0.5, attackCurve: "exp", decayCurve: "lin", releaseCurve: "lin",
    });
    expect(load(undefined).decay).toBe(0.2);
  });

  test("a patch saved since is left alone", () => {
    expect(load({ attack: 0.3 }, 6)).toEqual({ attack: 0.3 });
  });
});
