import AudioEngine from "./AudioEngine";
import { getPortSignalType } from "./moduleDefs";
import { formatParam, knobPosition } from "./modulePanels";
import { BLOCK, RATE, fakeContext, loadProcessor } from "./testAudio";

// The manual's Logic group (v3.0, pages 175 to 179). Above 0 is high.

// Runs one kind of logic over whole blocks. A signal is a function of the
// sample; `set` can change per block.
const logic = (kind, { inputs = [], set = () => ({}), blocks = 40, outputs = 1 }) => {
  const Processor = loadProcessor("logic-processor.js");
  const node = new Processor({ processorOptions: { kind } });
  const out = Array.from({ length: outputs }, () => []);
  for (let b = 0; b < blocks; b++) {
    const ins = inputs.map((f) => (f ? [Float32Array.from({ length: BLOCK }, (_, i) => f(b * BLOCK + i))] : []));
    const outs = out.map(() => [new Float32Array(BLOCK)]);
    const values = set(b);
    node.process(ins, outs, Object.fromEntries(Processor.parameterDescriptors.map((d) => [d.name, [values[d.name] ?? d.defaultValue]])));
    outs.forEach(([ch], k) => out[k].push(...ch));
  }
  return out;
};
// Where a signal changes: [sample, new level].
const changes = (signal) => signal.flatMap((v, i) => (v !== (signal[i - 1] ?? 0) ? [[i, v]] : []));
const rises = (signal) => changes(signal).filter(([, v]) => v === 1).map(([i]) => i);
const high = (...spans) => (i) => (spans.some(([from, to]) => i >= from && i < to) ? 1 : 0);
const clock = (period) => (i) => (i % period < period / 2 ? 1 : 0);
const always = (values) => () => values;
const MS10 = 480; // samples

describe("time modules", () => {
  const timed = (kind, ...spans) => changes(logic(kind, { inputs: [high(...spans)], set: always({ time: 0.01 }) })[0]);

  test("PosEdgeDelay delays the start and not the end", () => {
    expect(timed("PosEdgeDelay", [100, 1000])).toEqual([[100 + MS10, 1], [1000, 0]]);
  });
  test("PosEdgeDelay sends nothing for a gate shorter than the delay", () => {
    expect(timed("PosEdgeDelay", [100, 400], [500, 900])).toEqual([]);
  });
  test("NegEdgeDelay delays the end, and a new gate before that extends it", () => {
    expect(timed("NegEdgeDelay", [100, 200])).toEqual([[100, 1], [200 + MS10, 0]]);
    expect(timed("NegEdgeDelay", [100, 200], [400, 500])).toEqual([[100, 1], [500 + MS10, 0]]);
  });
  test("Pulse has its own length, whatever the gate's, and a new start extends it", () => {
    expect(timed("Pulse", [100, 110])).toEqual([[100, 1], [100 + MS10, 0]]);
    expect(timed("Pulse", [100, 3000])).toEqual([[100, 1], [100 + MS10, 0]]);
    expect(timed("Pulse", [100, 110], [300, 310])).toEqual([[100, 1], [300 + MS10, 0]]);
  });
  test("LogicDelay delays both, however many gates are under way", () => {
    expect(timed("LogicDelay", [100, 150], [200, 260])).toEqual([[580, 1], [630, 0], [680, 1], [740, 0]]);
  });
  test("LogicDelay reaches 18 seconds", () => {
    const blocks = Math.ceil((18.1 * RATE) / BLOCK);
    expect(rises(logic("LogicDelay", { inputs: [high([100, 200])], set: always({ time: 18 }), blocks })[0])).toEqual([100 + 18 * RATE]);
  });

  // 10 blocks are 1280 samples.
  const turned = (kind, from, to, ...spans) => changes(logic(kind, { inputs: [high(...spans)], set: (b) => ({ time: b < 10 ? from : to }) })[0]);
  test("a longer time does not interrupt a gate that is already through", () => {
    expect(turned("PosEdgeDelay", 0.01, 0.05, [100, 3000])).toEqual([[580, 1], [3000, 0]]);
    expect(turned("NegEdgeDelay", 0.01, 0.05, [100, 200])).toEqual([[100, 1], [680, 0]]);
  });
  test("a shorter time cuts a long one off", () => {
    expect(turned("Pulse", 18, 0.001, [100, 200])).toEqual([[100, 1], [1280 + 48, 0]]);
  });
});

describe("LogicInv, LogicProc and the comparators", () => {
  const steady = (kind, levels, values = {}) => logic(kind, { inputs: levels.map((v) => (v === null ? null : () => v)), set: always(values), blocks: 1 })[0][5];

  test("LogicInv: above 0 gives low, 0 or below gives high, and so does no cable", () => {
    expect([1, 1 / 64, 0, -1, null].map((v) => steady("LogicInv", [v]))).toEqual([0, 0, 1, 1, 1]);
  });
  test.each([
    ["AND", 0, [0, 0, 0, 1]],
    ["OR", 1, [0, 1, 1, 1]],
    ["XOR", 2, [0, 1, 1, 0]],
  ])("LogicProc %s", (_, mode, expected) => {
    expect([[-1, 0], [0.2, -1], [0, 1], [0.1, 1]].map((pair) => steady("LogicProc", pair, { mode }))).toEqual(expected);
  });
  test("CompareLev is high from the limit up, and the limit is in units", () => {
    expect([31, 32, 33].map((u) => steady("CompareLev", [u / 64], { limit: 32 }))).toEqual([0, 1, 1]);
    expect([-33, -32].map((u) => steady("CompareLev", [u / 64], { limit: -32 }))).toEqual([0, 1]);
    expect(steady("CompareLev", [null], { limit: 1 })).toBe(0);
  });
  test("CompareAB is high while A is at or above B", () => {
    expect([[0.4, 0.5], [0.5, 0.5], [0.6, 0.5], [null, 0.1], [null, -0.1]].map((pair) => steady("CompareAB", pair))).toEqual([0, 1, 1, 0, 1]);
  });
});

describe("the clock dividers", () => {
  const PERIOD = 100;
  const divided = (divider, rst = null, blocks = 40) => logic("ClkDiv", { inputs: [clock(PERIOD), rst], set: always({ divider }), blocks })[0];

  test.each([1, 2, 3, 6, 128])("divides by %i, from the first clock on, and is high half the time", (n) => {
    const out = changes(divided(n, null, 220));
    out.slice(0, 6).forEach(([at, v], i) => expect([at, v]).toEqual([i * n * PERIOD / 2, i % 2 ? 0 : 1]));
    expect(out.length).toBeGreaterThan(4);
  });
  test("Rst starts the count again, and the next clock comes through", () => {
    expect(rises(divided(4, high([550, 560]))).slice(0, 4)).toEqual([0, 400, 600, 1000]);
  });
  test("Rst together with a clock makes that clock the first, even while the output is high", () => {
    expect(rises(divided(4, high([500, 560]))).slice(0, 4)).toEqual([0, 400, 501, 900]);
    expect(rises(divided(4, high([700, 760]))).slice(0, 4)).toEqual([0, 400, 700, 1100]);
  });
  test("Rst held high resets once", () => {
    expect(rises(divided(2, () => 1)).slice(0, 3)).toEqual([0, 200, 400]);
  });
  test("a smaller divider takes over at once", () => {
    const out = logic("ClkDiv", { inputs: [clock(PERIOD), null], set: (b) => ({ divider: b < 10 ? 128 : 2 }) })[0];
    expect(rises(out).filter((at) => at > 1280).length).toBeGreaterThan(10);
  });

  const fixed = (rst = null) => logic("ClkDivFix", { inputs: [clock(PERIOD), rst], blocks: 60, outputs: 3 });
  test("ClkDivFix turns 24 clocks into 2, 3 and 4, together on the beat", () => {
    const beat = fixed().map((out) => rises(out).filter((at) => at < 24 * PERIOD).map((at) => at / PERIOD));
    expect(beat).toEqual([[0, 12], [0, 8, 16], [0, 6, 12, 18]]);
    expect(changes(fixed()[1]).slice(0, 2)).toEqual([[0, 1], [400, 0]]);
  });
  test("ClkDivFix: Rst starts all three again", () => {
    fixed(high([950, 960])).forEach((out) => {
      expect(out[960]).toBe(0);
      expect(rises(out)).toContain(1000);
    });
    // On the clock itself: 16 is high at clock 13, so it drops for a sample first.
    expect(rises(fixed(high([1300, 1310]))[2])).toContain(1301);
    expect(rises(fixed(high([1300, 1310]))[1])).toContain(1300);
  });
});

describe("in the engine", () => {
  let engine;
  beforeEach(() => {
    engine = new AudioEngine();
    engine.ctx = fakeContext();
  });
  const addSignal = (id, value = 0) => {
    const Out = engine.ctx.createConstantSource();
    Out.offset.value = value;
    engine.modules.set(id, { id, type: "Source", inputs: {}, outputs: { Out }, params: {}, _nodes: [Out] });
    return (v) => { Out.offset.value = v; };
  };

  test("two gates through LogicProc, and its buttons", async () => {
    const proc = await engine.createModule("p", "LogicProc");
    addSignal("a", 1);
    const b = addSignal("b", 0);
    expect(engine.connect("a", "Out", "p", "In1")).toBe(true);
    expect(engine.connect("b", "Out", "p", "In2")).toBe(true);
    const read = () => proc.outputs.Out.level();
    expect(read()).toBe(0);
    b(1);
    expect(read()).toBe(1);
    engine.setParam("p", "mode", "xor");
    expect(read()).toBe(0);
    b(0);
    expect(read()).toBe(1);
    engine.setParam("p", "mode", "nonsense"); // reads as AND
    expect(read()).toBe(0);
  });

  test("knobs reach the processor, and garbage does not", async () => {
    const lev = await engine.createModule("l", "CompareLev");
    addSignal("a", 0.5);
    engine.connect("a", "Out", "l", "A");
    engine.setParam("l", "limit", 33);
    expect(lev.outputs.Out.level()).toBe(0);
    engine.setParam("l", "limit", "loud");
    engine.setParam("l", "limit", 32);
    expect(lev.outputs.Out.level()).toBe(1);
    const div = await engine.createModule("d", "ClkDiv");
    engine.setParam("d", "divider", 1000);
    expect(div.params.divider.value).toBe(128);
  });

  test("an inverter fed by its own output gets the loop's delay", async () => {
    await engine.createModule("i", "LogicInv");
    expect(engine.connect("i", "Out", "i", "In")).toBe(true);
    expect(engine.connections[0].delay).toBeDefined();
  });

  test("a removed module stops its processor", async () => {
    const mod = await engine.createModule("i", "LogicInv");
    engine.removeModule("i");
    expect(mod.node.processor.running).toBe(false);
  });

  test("a divided clock steps a sequencer", async () => {
    const seq = await engine.createModule("s", "CtrlSeq");
    await engine.createModule("d", "ClkDivFix");
    engine.restoreInternalState(seq, { values: [64, 32] });
    const clk = addSignal("c");
    engine.connect("c", "Out", "d", "Clk");
    engine.connect("d", "Out16", "s", "Clk");
    const heard = Array.from({ length: 7 }, () => [0, 1].map((v) => { clk(v); return seq.outputs.Out.level(); })[1]);
    expect(heard).toEqual([1, 1, 1, 1, 1, 1, 0.5]);
  });
});

describe("on the panel", () => {
  test("138 ms is about 12 o'clock, as in the manual's pictures", async () => {
    const engine = new AudioEngine();
    engine.ctx = fakeContext();
    const { params } = await engine.createModule("p", "Pulse");
    expect(knobPosition(params.time)).toBeCloseTo(0.5, 1);
    expect([0.001, 0.138, 1.5, 18].map((v) => formatParam("Pulse", "time", v))).toEqual(["1.0ms", "138ms", "1.50s", "18.0s"]);
  });
  test("cables are yellow for logic and blue for the compared levels", () => {
    expect(getPortSignalType("Out", "output", "CompareLev")).toBe("logic");
    expect(getPortSignalType("A", "input", "CompareLev")).toBe("control");
    expect(getPortSignalType("In2", "input", "LogicProc")).toBe("logic");
    expect(getPortSignalType("OutT8", "output", "ClkDivFix")).toBe("logic");
  });
});
