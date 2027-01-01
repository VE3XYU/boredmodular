import AudioEngine from "./AudioEngine";
import { masterRate, positionOf } from "./lfoRates";
import { formatParam, roundParam, shownValue, stepKnob, storedValue } from "./modulePanels";
import { migrateLfos } from "./patchMigration";
import { BLOCK, RATE, fakeContext, loadProcessor } from "./testAudio";
import { E4_FREQ, noteFreq } from "./units";

// The manual's LFO group (v3.0, pages 118 to 128). 1 is 64 units.

// Runs one kind of LFO. Inputs are functions of the sample number.
const lfo = (kind, { inputs = [], set = {}, blocks = 1 }) => {
  const Processor = loadProcessor("lfo-processor.js");
  const node = new Processor({ processorOptions: { kind } });
  const values = Object.fromEntries(Processor.parameterDescriptors.map((d) => [d.name, [set[d.name] ?? d.defaultValue]]));
  const out = [];
  for (let b = 0; b < blocks; b++) {
    const ins = inputs.map((f) => (f ? [Float32Array.from({ length: BLOCK }, (_, i) => f(b * BLOCK + i))] : []));
    const outs = [[new Float32Array(BLOCK)]];
    node.process(ins, outs, values);
    out.push(...outs[0][0]);
  }
  return out;
};
const PERIOD = 512; // samples, so that a cycle comes out even
const WAVES = { sine: 0, triangle: 1, sawtooth: 2, sawDown: 3, square: 4 };
const cycle = (wave, set, inputs) => lfo("wave", { inputs, set: { frequency: RATE / PERIOD, wave: WAVES[wave], ...set }, blocks: 12 });
const quarters = (out, from = 0) => [0, 1, 2, 3].map((q) => out[from + q * (PERIOD / 4)]);
const pulse = (every, from = 0) => (i) => (i >= from && (i - from) % every < every / 2 ? 1 : 0);
const jumps = (out) => out.slice(1).map((v, i) => Math.abs(v - out[i])).filter((d) => d > 1e-6);

describe("the waves", () => {
  test.each([
    ["sine", [0, 1, 0, -1]],
    ["triangle", [0, 1, 0, -1]],
    ["sawtooth", [-1, -0.5, 0, 0.5]],
    ["sawDown", [1, 0.5, 0, -0.5]],
    ["square", [1, 1, -1, -1]],
  ])("%s", (wave, expected) => {
    quarters(cycle(wave)).forEach((v, q) => expect(v).toBeCloseTo(expected[q], 2));
    quarters(cycle(wave), PERIOD).forEach((v, q) => expect(v).toBeCloseTo(expected[q], 1));
  });

  test("the phase sets where the cycle starts", () => {
    expect(cycle("sine", { phase: 90 })[0]).toBeCloseTo(1);
    expect(cycle("sine", { phase: -90 })[0]).toBeCloseTo(-1);
    expect(cycle("sine", { phase: -180 })[PERIOD / 4]).toBeCloseTo(-1);
  });

  test("a rise at Rst starts the cycle again at that phase, on the sample", () => {
    const out = cycle("sine", { phase: 90 }, [(i) => (i >= 200 ? 1 : 0)]);
    expect(out[199]).toBeLessThan(0);
    expect(out[200]).toBeCloseTo(1);
    expect(out[200 + PERIOD / 2]).toBeCloseTo(-1, 2); // a held gate does it once
  });

  test("the pulse width, and a signal that moves it, stay within 1 and 99%", () => {
    const high = (width, signal) => cycle("square", { width }, [null, signal === undefined ? null : () => signal]).slice(0, PERIOD).filter((v) => v > 0).length / PERIOD;
    expect(high(0.25)).toBeCloseTo(0.25, 2);
    expect(high(0.25, 0.5)).toBeCloseTo(0.75, 2);
    expect(high(0.5, 2)).toBeCloseTo(0.99, 2);
    expect(high(0.5, -2)).toBeCloseTo(0.01, 2);
  });
});

describe("a rate below 0", () => {
  const backwards = { frequency: -RATE / PERIOD };
  test("plays the wave backwards", () => {
    const out = cycle("sawtooth", backwards);
    expect(out[10]).toBeGreaterThan(out[20]);
    quarters(cycle("sine", backwards), PERIOD).forEach((v, q) => expect(v).toBeCloseTo([0, -1, 0, 1][q], 1));
    cycle("square", backwards).forEach((v) => expect(Math.abs(v)).toBe(1));
  });

  test.each(["RndStepGen", "RandomGen"])("%s has no backwards, and runs at the same pace", (kind) => {
    const out = lfo(kind, { set: backwards, blocks: 80 });
    expect(new Set(out).size).toBeGreaterThan(10);
    out.forEach((v) => expect(Math.abs(v) <= 1).toBe(true));
  });
});

describe("the random generators", () => {
  const at = { frequency: RATE / PERIOD };
  test("RndStepGen holds a level for each cycle, and moves by half the range at most", () => {
    const out = lfo("RndStepGen", { set: at, blocks: 800 });
    const moves = jumps(out);
    expect(moves.length).toBeGreaterThan(190);
    expect(moves.length).toBeLessThan(201);
    expect(Math.max(...moves)).toBeLessThanOrEqual(0.5 + 1e-6);
    expect(Math.max(...out)).toBeGreaterThan(0.8);
    expect(Math.min(...out)).toBeLessThan(-0.8);
    out.forEach((v) => expect(Math.abs(v) <= 1).toBe(true));
  });
  test("RandomGen moves without jumps", () => {
    const out = lfo("RandomGen", { set: at, blocks: 400 });
    expect(Math.max(...jumps(out))).toBeLessThanOrEqual(2 / PERIOD + 1e-6);
    expect(Math.max(...out) - Math.min(...out)).toBeGreaterThan(1);
  });
  test("ClkRndGen takes a new value at each clock; Col keeps neighbours close", () => {
    const run = (colored) => lfo("ClkRndGen", { inputs: [pulse(64)], set: { colored }, blocks: 400 });
    [run(0), run(1)].forEach((out) => expect(jumps(out).length).toBeGreaterThan(790));
    expect(Math.max(...jumps(run(0)))).toBeGreaterThan(1.2);
    expect(Math.max(...jumps(run(1)))).toBeLessThanOrEqual(0.5 + 1e-6);
  });
  test("RndPulsGen sends 0 and 1, more often and shorter when it is denser", () => {
    const edges = (frequency) => {
      const out = lfo("RndPulsGen", { set: { frequency }, blocks: 2000 });
      expect(new Set(out)).toEqual(new Set([0, 1]));
      return jumps(out).length;
    };
    const seconds = (2000 * BLOCK) / RATE;
    const [few, many] = [edges(10), edges(100)];
    expect(few / seconds / 20).toBeGreaterThan(0.5);
    expect(few / seconds / 20).toBeLessThan(1.6);
    expect(many / few).toBeGreaterThan(5);
  });
});

describe("PatternGen", () => {
  const CLOCK = 64;
  const play = (set, clocks, more = []) => {
    const out = lfo("PatternGen", { inputs: [pulse(CLOCK), ...more], set: { steps: 8, ...set }, blocks: (clocks * CLOCK) / BLOCK });
    return Array.from({ length: clocks }, (_, c) => out[c * CLOCK + 5]);
  };
  test("repeats after the number of steps, and is always the same for a number", () => {
    const a = play({ pattern: 5, bank: 3 }, 16);
    expect(a.slice(8)).toEqual(a.slice(0, 8));
    expect(play({ pattern: 5, bank: 3 }, 16)).toEqual(a);
    expect(new Set(a).size).toBe(8);
    a.forEach((v) => expect(v >= 0 && v <= 1).toBe(true));
  });
  test("patterns across the banks differ", () => {
    const seen = new Set();
    for (let bank = 0; bank < 128; bank += 9) for (let pattern = 0; pattern < 128; pattern += 9) seen.add(play({ pattern, bank }, 4).join());
    expect(seen.size).toBe(15 * 15);
  });
  test("a signal moves the pattern number by its units, on into the next bank", () => {
    expect(play({ pattern: 10 }, 8, [null, () => 5 / 64])).toEqual(play({ pattern: 15 }, 8));
    expect(play({ pattern: 100, bank: 2 }, 8, [null, () => 1])).toEqual(play({ pattern: 36, bank: 3 }, 8));
    expect(play({ pattern: 0, bank: 0 }, 8, [null, () => -1 / 64])).toEqual(play({ pattern: 127, bank: 127 }, 8));
  });
  test("a reset waits for the next clock and then plays step 1", () => {
    const plain = play({}, 8);
    const reset = play({}, 8, [(i) => (i >= 3 * CLOCK + 40 ? 1 : 0)]);
    expect(reset).toEqual([...plain.slice(0, 4), ...plain.slice(0, 4)]);
  });
  test("a reset together with a clock makes that clock play step 1", () => {
    const plain = play({}, 8);
    expect(play({}, 6, [(i) => (i >= 3 * CLOCK ? 1 : 0)])).toEqual([...plain.slice(0, 3), ...plain.slice(0, 3)]);
  });
  test("Low delta keeps the steps close together", () => {
    const biggest = (low) => Math.max(...[1, 2, 3, 4].flatMap((pattern) => jumps(play({ pattern, low, steps: 32 }, 32))));
    expect(biggest(1)).toBeLessThanOrEqual(0.125 + 1e-6);
    expect(biggest(0)).toBeGreaterThan(0.6);
  });
});

describe("rates", () => {
  test("the three ranges are the manual's", () => {
    const ends = (range) => [masterRate(0, range), masterRate(127, range)];
    const [hi, lo, sub] = ["hi", "lo", "sub"].map(ends);
    expect(hi[0]).toBeCloseTo(0.26, 2);
    expect(hi[1]).toBeCloseTo(392, 0);
    expect(lo[0]).toBeCloseTo(0.02, 2);
    expect(lo[1]).toBeCloseTo(24.4);
    expect(1 / lo[0]).toBeCloseTo(62.9, 1);
    expect(1 / sub[0]).toBeCloseTo(699);
    expect(1 / sub[1]).toBeCloseTo(5.46, 2);
    expect(masterRate(64, "lo")).toBeCloseTo(0.64, 2); // as pictured, at 12 o'clock
  });
  test.each(["hi", "lo", "sub"])("a rate in %s goes back to its position", (range) => {
    expect(positionOf(masterRate(40.5, range), range)).toBeCloseTo(40.5);
  });
});

const REST = masterRate(64, "lo");

describe("in the engine", () => {
  let engine;
  beforeEach(() => {
    engine = new AudioEngine();
    engine.ctx = fakeContext();
    engine._workletReady = Promise.resolve();
  });
  const add = async (id, type, params = {}) => {
    const mod = await engine.createModule(id, type);
    Object.entries(params).forEach(([k, v]) => engine.setParam(id, k, v));
    return mod;
  };
  const rate = (mod) => mod.node.parameters.get("frequency").level();
  const send = (id, jack, v) => {
    const source = engine.ctx.createConstantSource();
    source.offset.value = v;
    source.connect(engine.modules.get(id).inputs[jack]);
  };
  const SLAVES = ["LFOSlvA", "LFOSlvB", "LFOSlvC", "LFOSlvD", "LFOSlvE", "RndStepGen", "RandomGen"];

  test.each(["LFOA", "LFOB", "LFO"])("%s: rate, range and rate modulation", async (type) => {
    const mod = await add("m", type);
    expect(rate(mod)).toBeCloseTo(REST, 3);
    engine.setParam("m", "range", "hi");
    engine.setParam("m", "speed", 127);
    expect(rate(mod)).toBeCloseTo(392, 0);
    engine.setParam("m", "speed", 64);
    send("m", "RateMod", 12 / 64);
    expect(rate(mod) / masterRate(76, "hi")).toBeCloseTo(1, 4);
  });

  test.each(["LFOA", "LFOB"])("%s: KBT is off at first; at Key an octave doubles the rate", async (type) => {
    const mod = await add("m", type);
    const keys = await add("k", "Keyboard");
    keys.playNote(76);
    expect(rate(mod)).toBeCloseTo(REST, 3);
    engine.setParam("m", "kbt", 1);
    expect(rate(mod)).toBeCloseTo(2 * REST, 3);
  });

  test.each(SLAVES)("%s without a master runs at the rate of its knob", async (type) => {
    const mod = await add("s", type);
    expect(rate(mod)).toBeCloseTo(REST, 3);
    engine.setParam("s", "speed", 127);
    expect(rate(mod)).toBeCloseTo(24.4, 1);
  });

  test.each(SLAVES)("%s follows a master LFO at its ratio, and lets go of it", async (type) => {
    const mod = await add("s", type, { speed: 76 }); // 2:1
    await add("m", "LFOA", { range: "hi", speed: 100 });
    expect(engine.connect("m", "Slv", "s", "Mst")).toBe(true);
    expect(rate(mod) / masterRate(100, "hi")).toBeCloseTo(2, 3);
    engine.setParam("m", "range", "sub");
    expect(rate(mod) / masterRate(100, "sub")).toBeCloseTo(2, 3);
    engine.disconnect("m", "Slv", "s", "Mst");
    expect(rate(mod)).toBeCloseTo(2 * REST, 3);
  });

  // An ordinary signal at Mst counts in Hz: 128 units are the highest pitch, G9.
  const UNIT = noteFreq(127) / 128 / 32;
  describe.each(SLAVES)("%s with an ordinary signal at Mst", (type) => {
    let mod;
    beforeEach(async () => {
      mod = await add("s", type);
      await add("k", "Constant", { offset: 0 });
      expect(engine.connect("k", "Out", "s", "Mst")).toBe(true);
    });

    test.each([[0, 0], [1, 1], [2, 2], [10, 10], [-10, -10]])("%d units: %d times the lowest step", (units, times) => {
      engine.setParam("k", "offset", units);
      expect(rate(mod)).toBeCloseTo(times * UNIT, 2);
    });

    test("its knob is a ratio, whether it turns before or after", () => {
      engine.setParam("k", "offset", 4);
      engine.setParam("s", "speed", 76);
      expect(rate(mod)).toBeCloseTo(8 * UNIT, 2);
    });

    test("what comes in is held to 128 units", async () => {
      await add("a", "Amplifier", { level: 4 });
      engine.disconnect("k", "Out", "s", "Mst");
      engine.connect("k", "Out", "a", "In");
      engine.connect("a", "Out", "s", "Mst");
      engine.setParam("k", "offset", 64);
      expect(rate(mod)).toBeCloseTo(128 * UNIT, 1);
    });

    test("without the cable it runs on its own again, and a grey cable works as ever", async () => {
      engine.setParam("k", "offset", 10);
      engine.disconnect("k", "Out", "s", "Mst");
      expect(rate(mod)).toBeCloseTo(REST, 3);
      await add("m", "LFOA", { range: "hi", speed: 100 });
      engine.connect("m", "Slv", "s", "Mst");
      expect(rate(mod)).toBeCloseTo(masterRate(100, "hi"), 3);
    });

    test("removing or muting what sends it", () => {
      engine.setParam("k", "offset", 10);
      engine.setMute("k", true);
      expect(rate(mod)).toBeCloseTo(0, 6);
      engine.removeModule("k");
      expect(rate(mod)).toBeCloseTo(REST, 3);
    });
  });

  test("a slave LFO that sets its own rate gets the delay every loop needs", async () => {
    await add("s", "LFOSlvA");
    expect(engine.connect("s", "Out", "s", "Mst")).toBe(true);
    expect(engine.connections[0].delay).toBeTruthy();
    engine.disconnect("s", "Out", "s", "Mst");
    expect(rate(engine.modules.get("s"))).toBeCloseTo(REST, 3);
  });

  test("a slave LFO runs five octaves below an oscillator, and a slave oscillator five above an LFO", async () => {
    const mod = await add("s", "LFOSlvC");
    await add("o", "OscA");
    engine.connect("o", "Slv", "s", "Mst");
    expect(rate(mod)).toBeCloseTo(E4_FREQ / 32, 2);
    await add("m", "LFO", { range: "hi", speed: 127 });
    const osc = await add("so", "OscSlvC");
    engine.connect("m", "Slv", "so", "Mst");
    expect(osc.node.frequency.level() / (masterRate(127, "hi") * 32)).toBeCloseTo(1, 3);
  });

  test("1 BPM on ClkGen is 1 Hz on a slave at 1:1", async () => {
    const mod = await add("s", "LFOSlvB");
    await add("c", "ClkGen");
    engine.connect("c", "Slv", "s", "Mst");
    expect(rate(mod)).toBeCloseTo(120, 1);
    engine.setParam("c", "bpm", 60);
    expect(rate(mod)).toBeCloseTo(60, 1);
  });

  test("a master removed from its slave leaves it running on its own", async () => {
    const mod = await add("s", "LFOSlvC");
    await add("m", "LFOA", { range: "hi" });
    engine.connect("m", "Slv", "s", "Mst");
    engine.removeModule("m");
    expect(rate(mod)).toBeCloseTo(REST, 3);
  });

  test("a rate that modulates its own master gets the delay every loop needs", async () => {
    await add("m", "LFOA");
    await add("s", "LFOSlvA");
    engine.connect("m", "Slv", "s", "Mst");
    engine.connect("s", "Out", "m", "RateMod");
    expect(engine.connections.some((c) => c.delay)).toBe(true);
  });

  test("a damaged range or wave in a patch file does no harm", async () => {
    const mod = await add("m", "LFOA", { range: "toString", waveform: "nope" });
    expect(rate(mod)).toBeCloseTo(REST, 3);
    expect(mod.node.parameters.get("wave").level()).toBe(0);
  });

  test("the panel's settings reach the processor", async () => {
    const mod = await add("m", "LFOA", { waveform: "sawDown", phase: -90 });
    const at = (m, name) => m.node.parameters.get(name).level();
    expect([at(mod, "wave"), at(mod, "phase")]).toEqual([3, -90]);
    const b = await add("b", "LFOB", { pulseWidth: 0.2 });
    expect([at(b, "wave"), at(b, "width")]).toEqual([4, 0.2]);
    const pattern = await add("p", "PatternGen", { pattern: 7, bank: 9, steps: 128, delta: "low" });
    expect(["pattern", "bank", "steps", "low"].map((k) => at(pattern, k))).toEqual([7, 9, 128, 1]);
    const clocked = await add("c", "ClkRndGen", { colored: "on" });
    expect(at(clocked, "colored")).toBe(1);
    const pulses = await add("r", "RndPulsGen");
    const before = rate(pulses);
    engine.setParam("r", "density", 127);
    expect(rate(pulses)).toBeGreaterThan(before);
  });
});

describe("reading and turning the rate", () => {
  const master = (speed, range) => ({ speed: { value: speed, min: 0, max: 127 }, range: { value: range } });
  const slave = (speed, unit) => ({ speed: { value: speed, min: 0, max: 127 }, unit: { value: unit } });
  const read = (p) => formatParam("LFOA", "speed", shownValue("speed", p), p);

  test("masters read in Hz, or seconds a cycle when slow", () => {
    expect([master(64, "lo"), master(127, "hi"), master(0, "sub"), master(127, "sub")].map(read)).toEqual(["0.64Hz", "392.0Hz", "699.0s", "5.46s"]);
  });
  test("slaves read as a ratio or a rate", () => {
    expect([64, 76, 52].map((v) => read(slave(v, "ratio")))).toEqual(["1:1", "2:1", "1:2"]);
    expect([64, 0].map((v) => read(slave(v, "rate")))).toEqual(["0.64Hz", "62.9s"]);
  });
  test("a typed value is read in the unit on show", () => {
    expect(masterRate(storedValue("speed", 1, master(64, "lo")), "lo")).toBeCloseTo(1);
    expect(1 / masterRate(storedValue("speed", 60, master(0, "sub")), "sub")).toBeCloseTo(60);
    expect(storedValue("speed", 2, slave(64, "ratio"))).toBeCloseTo(76);
    expect(storedValue("speed", 0, master(64, "lo"))).toBe(64);
  });
  test("one arrow click is one of the original's 128 steps", () => {
    expect(stepKnob("LFOA", "speed", master(64, "lo"), 1)).toBe(65);
    expect(stepKnob("LFOA", "speed", master(64.4, "lo"), -1)).toBe(64);
    const phase = { phase: { value: 0, min: -180, max: 177.1875 } };
    expect(stepKnob("LFOA", "phase", phase, 1)).toBeCloseTo(360 / 128);
    expect(roundParam("phase", 90.5)).toBe(90);
  });
});

describe("old patches", () => {
  const convert = (modules, connections = []) => migrateLfos({ signalVersion: 4, modules, connections });
  const rateOf = ({ params }) => masterRate(params.speed, params.range || "lo");

  test.each([[0.05], [0.4], [2], [40]])("an LFO at %s Hz keeps its speed", (hz) => {
    const [m] = convert([{ id: "a", type: "LFO", params: { rate: hz, amount: 0.3 } }]).modules;
    expect(rateOf(m)).toBeCloseTo(hz, 5);
    expect(m.params.amount).toBe(0.3);
    expect(m.params.rate).toBeUndefined();
  });
  test("an LFO without a saved rate ran at 2 Hz", () => {
    expect(rateOf(convert([{ id: "a", type: "LFO" }]).modules[0])).toBeCloseTo(2, 5);
  });
  test.each([["hi", 2, 2], ["lo", 2, 0.2], ["sub", 2, 0.02], ["sub", 0.05, 1 / 699]])("LFOA in %s at %s ran at %s Hz", (range, value, hz) => {
    const [m] = convert([{ id: "a", type: "LFOA", params: { rate: { value }, range } }]).modules;
    expect(rateOf(m)).toBeCloseTo(hz, 5);
  });
  test("LFOA: phase counts from -180, and Random, which never worked, becomes the sine it was", () => {
    const [a, b] = convert([
      { id: "a", type: "LFOA", params: { phase: 270, waveform: "random" } },
      { id: "b", type: "LFOA", params: { phase: 90, waveform: "square" } },
    ]).modules;
    expect([a.params.phase, a.params.waveform, b.params.phase, b.params.waveform]).toEqual([-90, "sine", 90, "square"]);
  });
  test("LFOA's SlvOut carried its sound, so the cable moves to Out", () => {
    const cable = { fromId: "a", fromPort: "SlvOut", toId: "o", toPort: "FmMod", color: "#9aa" };
    const { connections } = convert([{ id: "a", type: "LFOA" }, { id: "o", type: "OscA" }], [cable, { ...cable, fromPort: "Out" }, { ...cable, toPort: "Pitch1" }]);
    expect(connections.map((c) => `${c.fromPort} ${c.toPort}`)).toEqual(["Out FmMod", "Out Pitch1"]);
  });
  test("RandomGen keeps its pace, and its depth, which was slight", () => {
    const [m] = convert([{ id: "a", type: "RandomGen", params: { rate: 1, smoothing: 5, amount: 1 } }]).modules;
    expect(rateOf(m)).toBeCloseTo(5, 5);
    expect(m.params.amount).toBeGreaterThan(0.01);
    expect(m.params.amount).toBeLessThan(0.04);
  });
  test("a patch saved since is left alone", () => {
    const patch = { signalVersion: 5, modules: [{ id: "a", type: "LFO", params: { speed: 3 } }], connections: [] };
    expect(migrateLfos(patch)).toBe(patch);
  });
});
