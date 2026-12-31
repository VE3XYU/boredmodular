import AudioEngine from "./AudioEngine";
import { SIGNAL_VERSION, migrateClocks } from "./patchMigration";
import { BLOCK, RATE, clockInto, fakeContext, loadProcessor } from "./testAudio";

// The clock counts samples, and a sequencer steps on whatever rises at its own
// Clk input (docs/SIGNALS.md).

// Runs a processor over whole blocks. A signal is a function of the sample.
const start = (file, options) => {
  const Processor = loadProcessor(file);
  const node = new Processor(options);
  const said = [];
  node.port.postMessage = (data) => said.push(data);
  let at = 0;
  const run = ({ inputs, outputs, blocks, set = {}, setAt }) => {
    const out = Array.from({ length: outputs }, () => []);
    for (let b = 0; b < blocks; b++, at += BLOCK) {
      const base = at;
      const ins = inputs.map((f) => (f ? [Float32Array.from({ length: BLOCK }, (_, i) => f(base + i))] : []));
      const outs = out.map(() => [new Float32Array(BLOCK)]);
      const values = { ...set, ...setAt?.(b) };
      node.process(ins, outs, Object.fromEntries(Processor.parameterDescriptors.map((d) => [d.name, [values[d.name] ?? d.defaultValue]])));
      outs.forEach(([ch], k) => { for (const v of ch) out[k].push(v); });
    }
    return out;
  };
  return { run, said, tell: (data) => node.port.onmessage({ data }) };
};
const rises = (signal) => signal.flatMap((v, i) => (v > 0 && !(signal[i - 1] > 0) ? [i] : []));
const pulsesAt = (...starts) => (i) => (starts.some((s) => i >= s && i < s + 50) ? 1 : 0);

describe("the clock processor", () => {
  const clock = (more) => start("clock-processor.js").run({ inputs: [more.reset], outputs: 3, ...more }).map(rises);

  test("sends 24 and 4 pulses a beat, together on the beat, and Sync once at the start", () => {
    const [clk24, clk4, sync] = clock({ blocks: Math.ceil((2 * RATE) / BLOCK), set: { bpm: 60 } });
    expect(clk24.slice(0, 48)).toHaveLength(48);
    expect(clk4.slice(0, 8)).toHaveLength(8);
    clk4.forEach((at, i) => expect(at).toBe(clk24[i * 6]));
    expect(sync).toEqual([clk24[0]]);
  });

  test.each([24, 97.3, 214])("keeps time over a minute at %s BPM", (bpm) => {
    const [, clk4] = clock({ blocks: (60 * RATE) / BLOCK, set: { bpm } });
    clk4.forEach((at, i) => expect(Math.abs(at - clk4[0] - (i * 15 * RATE) / bpm)).toBeLessThanOrEqual(1));
    expect(Math.abs(clk4.length - bpm * 4)).toBeLessThanOrEqual(1);
  });

  test("Reset starts the beat again at once, and sends Sync", () => {
    const [clk24, clk4, sync] = clock({ blocks: 400, set: { bpm: 60 }, reset: pulsesAt(20000) });
    expect(sync).toHaveLength(2);
    expect(sync[1] - 20000).toBeLessThanOrEqual(1);
    expect(clk4.filter((at) => at >= 20000)[0]).toBe(sync[1]);
    expect(Math.abs(clk24.filter((at) => at >= 20000)[1] - sync[1] - 2000)).toBeLessThanOrEqual(1);
  });

  test("a Reset during a pulse still makes a new one", () => {
    const [, clk4, sync] = clock({ blocks: 10, reset: pulsesAt(100) });
    expect([clk4.length, sync.length]).toEqual([2, 2]);
  });

  test("is silent while off, and starts on the beat when turned on", () => {
    const [clk24, clk4, sync] = clock({ blocks: 200, setAt: (b) => ({ active: b < 100 ? 0 : 1 }), reset: pulsesAt(300) });
    expect(sync).toHaveLength(1);
    expect(sync[0] - 100 * BLOCK).toBeLessThanOrEqual(1);
    expect([clk24[0], clk4[0]]).toEqual([sync[0], sync[0]]);
  });

  test("a new tempo carries on from where the beat was", () => {
    const [clk24] = clock({ blocks: 100, setAt: (b) => ({ bpm: b < 40 ? 60 : 120 }) });
    const gaps = clk24.slice(1).map((at, i) => at - clk24[i]);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(2001);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(999);
  });
});

describe("the sequencer processor", () => {
  const LENGTH = 0.01; // 480 samples
  const sequencer = (rows, lengths = [null, LENGTH]) => {
    const seq = start("sequencer-processor.js", { processorOptions: { lengths } });
    seq.tell(rows);
    return (more) => seq.run({ inputs: [more.clk, more.rst], outputs: lengths.length, blocks: 60, ...more });
  };
  const VALUES = [0.1, 0.2, 0.3, 0.4];
  const at = (out, ...samples) => samples.map((s) => Number(out[s].toFixed(3)));

  test("moves one step for each rise at Clk, on the very sample, and starts again after the last", () => {
    const [value, gate] = sequencer([VALUES, [1, 0, 1, 1]])({ clk: pulsesAt(1000, 2000, 3000, 4000), set: { steps: 3 } });
    expect(at(value, 999, 1000, 1999, 2000, 3000, 4000)).toEqual([0, 0.1, 0.1, 0.2, 0.3, 0.1]);
    expect(rises(gate)).toEqual([1000, 3000, 4000]);
    expect(at(gate, 1479, 1480)).toEqual([1, 0]);
  });

  test("Rst waits for the next clock", () => {
    const [value] = sequencer([VALUES, []])({ clk: pulsesAt(1000, 2000, 3000), rst: pulsesAt(2500), set: { steps: 4 } });
    expect(at(value, 2000, 2999, 3000)).toEqual([0.2, 0.2, 0.1]);
  });

  test("Rst on the same sample as the clock plays step 1", () => {
    const [value] = sequencer([VALUES, []])({ clk: pulsesAt(1000, 2000, 3000), rst: pulsesAt(2000), set: { steps: 4 } });
    expect(at(value, 2000, 3000)).toEqual([0.1, 0.2]);
  });

  test("Rst held high resets once", () => {
    const [value] = sequencer([VALUES, []])({ clk: pulsesAt(1000, 2000, 3000), rst: (i) => (i > 500 ? 1 : 0), set: { steps: 4 } });
    expect(at(value, 3000)).toEqual([0.3]);
  });

  test("a clock faster than the gate still gives every step its own rise", () => {
    const [, gate] = sequencer([[], [1, 1, 1, 1]])({ clk: pulsesAt(1000, 1200, 1400), set: { steps: 4 } });
    expect(rises(gate)).toEqual([1000, 1201, 1401]);
  });

  test("a step without a gate ends the one before", () => {
    const [, gate] = sequencer([[], [1, 0]])({ clk: pulsesAt(1000, 1200), set: { steps: 2 } });
    expect(at(gate, 1199, 1200)).toEqual([1, 0]);
  });

  test("tells the page which step is playing, but not at the speed of an oscillator", () => {
    const seq = start("sequencer-processor.js", { processorOptions: { lengths: [null] } });
    seq.tell([VALUES]);
    seq.run({ inputs: [pulsesAt(1000, 20000), null], outputs: 1, blocks: 300 });
    expect(seq.said).toEqual([0, 1]);
    seq.run({ inputs: [(i) => i % 2, null], outputs: 1, blocks: 375 }); // one second
    expect(seq.said.length).toBeLessThan(40);
  });

  test("a reset from the page ends the gate, and the next clock plays step 1", () => {
    const seq = start("sequencer-processor.js", { processorOptions: { lengths: [null, LENGTH] } });
    seq.tell([VALUES, [1, 1, 1, 1]]);
    seq.run({ inputs: [pulsesAt(0, 100), null], outputs: 2, blocks: 1 });
    seq.tell("reset");
    const [value, gate] = seq.run({ inputs: [pulsesAt(1000), null], outputs: 2, blocks: 10 });
    expect(rises(gate)).toEqual([1000 - BLOCK]);
    expect(at(value, 1000 - BLOCK)).toEqual([0.1]);
  });
});

describe("in the engine", () => {
  let engine;
  beforeEach(() => {
    engine = new AudioEngine();
    engine.ctx = fakeContext();
  });
  // Something that goes high and low.
  const addSignal = (id) => {
    const Out = engine.ctx.createConstantSource();
    Out.offset.value = 0;
    engine.modules.set(id, { id, type: "Source", inputs: {}, outputs: { Out }, params: {}, _nodes: [Out] });
    return (read) => [0, 1].forEach((v) => { Out.offset.value = v; read(); });
  };

  test.each(["OnOff", "Switch4to1"])("any signal steps a sequencer, also through %s", async (type) => {
    const seq = await engine.createModule("seq", "CtrlSeq");
    engine.restoreInternalState(seq, { values: [64, 32] });
    const between = await engine.createModule("x", type);
    const pulse = addSignal("lfo");
    if (type === "OnOff") engine.setParam("x", "on", "on");
    expect(engine.connect("lfo", "Out", "x", Object.keys(between.inputs)[0])).toBe(true);
    expect(engine.connect("x", Object.keys(between.outputs)[0], "seq", "Clk")).toBe(true);
    const read = () => seq.outputs.Out.level();
    pulse(read);
    expect(read()).toBe(1);
    pulse(read);
    expect(read()).toBe(0.5);
  });

  test("muting the clock stops the sequence", async () => {
    const seq = await engine.createModule("seq", "CtrlSeq");
    engine.restoreInternalState(seq, { values: [64, 32] });
    const pulse = addSignal("clk");
    engine.connect("clk", "Out", "seq", "Clk");
    engine.setMute("clk", true);
    pulse(() => seq.outputs.Out.level());
    expect(seq.outputs.Out.level()).toBe(0);
  });

  test("an edit is heard the next time its step plays, and the light follows", async () => {
    const seq = await engine.createModule("seq", "CtrlSeq");
    const tick = clockInto(engine, seq);
    seq._values[1] = 16; // what the panel does
    engine.setParam("seq", "steps", 2);
    tick(); tick();
    expect(seq.outputs.Out.level()).toBe(0.25);
    for (let i = 0; i < 30; i++) seq.outputs.Out.level();
    expect(seq._currentStep).toBe(1);
  });

  test("garbage in steps leaves it as it was", async () => {
    const seq = await engine.createModule("seq", "EventSeq");
    engine.setParam("seq", "steps", "many");
    expect(seq.params.steps.value).toBe(16);
    engine.setParam("seq", "steps", 0);
    expect(seq.params.steps.value).toBe(1);
  });

  test("a sequence can reset the clock that drives it", async () => {
    await engine.createModule("clk", "ClkGen");
    await engine.createModule("seq", "EventSeq");
    expect(engine.connect("clk", "Clk4", "seq", "Clk")).toBe(true);
    expect(engine.connect("seq", "Out1", "clk", "Reset")).toBe(true);
    expect(engine.connections.filter((c) => c.delay)).toHaveLength(1);
  });

  test("a loop gets one delay, so Clk and Rst still arrive together", async () => {
    await engine.createModule("clk", "ClkGen");
    await engine.createModule("seq", "EventSeq");
    engine.connect("clk", "Clk4", "seq", "Clk");
    engine.connect("seq", "Out1", "clk", "Reset");
    engine.connect("clk", "Sync", "seq", "Rst");
    const delayed = () => engine.connections.filter((c) => c.delay).map((c) => c.toPort);
    expect(delayed()).toEqual(["Reset"]);
    engine.disconnect("clk", "Clk4", "seq", "Clk");
    expect(delayed()).toEqual(["Reset"]); // Sync still closes a loop
    engine.disconnect("clk", "Sync", "seq", "Rst");
    expect(delayed()).toEqual([]);
  });

  test("a clock turned off just after loading stays off", async () => {
    const clk = await engine.createModule("clk", "ClkGen");
    engine.startClocks();
    const cancel = jest.spyOn(clk._on, "cancelScheduledValues");
    engine.setParam("clk", "active", "off");
    expect(cancel).toHaveBeenCalled();
    expect(clk._on.value).toBe(0);
  });

  test("a saved value beyond the slider is held at its end", async () => {
    const seq = await engine.createModule("seq", "CtrlSeq");
    engine.restoreInternalState(seq, { values: [1e300, -1e300] });
    expect(seq._values.slice(0, 2)).toEqual([64, -64]);
  });

  test("a ClkGen with a damaged On button stays off after loading", async () => {
    const clk = await engine.createModule("clk", "ClkGen");
    engine.setParam("clk", "active", "banana");
    engine.startClocks();
    expect(clk._on.value).toBe(0);
  });

  test("a loaded patch starts all its clocks on one beat, except those that are off", async () => {
    const [a, b, off] = [await engine.createModule("a", "ClkGen"), await engine.createModule("b", "ClkGen"), await engine.createModule("off", "ClkGen")];
    engine.setParam("off", "active", "off");
    engine.holdClocks();
    expect([a, b, off].map((m) => m._on.value)).toEqual([0, 0, 0]);
    const times = [];
    [a, b].forEach((m) => { m._on.setValueAtTime = (v, t) => times.push([v, t]); });
    engine.startClocks();
    expect(times).toEqual([[1, times[0][1]], [1, times[0][1]]]);
    expect(off._on.value).toBe(0);
  });
});

describe("patches from when the engine stepped the sequencers itself", () => {
  const convert = (modules, cables, version = 3) => {
    const out = migrateClocks({
      signalVersion: version,
      modules: modules.map(([id, type, params]) => ({ id, type, ...(params ? { params } : {}) })),
      connections: cables.map(([fromId, fromPort, toId, toPort]) => ({ fromId, fromPort, toId, toPort })),
    });
    const raw = (v) => (v && typeof v === "object" ? v.value : v);
    return {
      steps: (id) => raw(out.modules.find((m) => m.id === id).params?.steps),
      cables: out.connections.map((c) => [c.fromId, c.fromPort, c.toId, c.toPort].join(" ")),
    };
  };
  const [C, S] = [["c", "ClkGen"], ["s", "NoteSeqA"]];

  test("Sync into Rst came every beat, so the sequence stops after 4 steps", () => {
    const { steps, cables } = convert([C, S], [["c", "Clk4", "s", "Clk"], ["c", "Sync", "s", "Rst"]]);
    expect(steps("s")).toBe(4);
    expect(cables).toEqual(["c Clk4 s Clk", "c Sync s Rst"]);
  });

  test("a shorter sequence, or one without Rst, keeps its length", () => {
    const wires = [["c", "Clk4", "s", "Clk"], ["c", "Sync", "s", "Rst"]];
    expect(convert([C, ["s", "CtrlSeq", { steps: { value: 3 } }]], wires).steps("s")).toBe(3);
    expect(convert([C, ["s", "CtrlSeq", { steps: 12 }]], wires.slice(0, 1)).steps("s")).toBe(12);
  });

  test("every output of the clock stepped a sequencer 4 times a beat", () => {
    expect(convert([C, S], [["c", "Clk24", "s", "Clk"]]).cables).toEqual(["c Clk4 s Clk"]);
    expect(convert([C, S], [["c", "Clk24", "s", "Clk"], ["c", "Clk4", "s", "Clk"]]).cables).toEqual(["c Clk4 s Clk"]);
  });

  test("and every output reset it once a beat", () => {
    const { steps, cables } = convert([C, S], [["c", "Clk24", "s", "Clk"], ["c", "Clk4", "s", "Rst"]]);
    expect(steps("s")).toBe(4);
    expect(cables).toEqual(["c Clk4 s Clk", "c Sync s Rst"]);
  });

  test("a reset from another clock counts that clock's beats", () => {
    const { steps } = convert(
      [["c", "ClkGen", { bpm: 120 }], ["d", "ClkGen", { bpm: 60 }], S],
      [["c", "Clk4", "s", "Clk"], ["d", "Sync", "s", "Rst"]],
    );
    expect(steps("s")).toBe(8);
  });

  test("a clock that is off or muted never reset anything", () => {
    const wires = [["c", "Clk4", "s", "Clk"], ["d", "Sync", "s", "Rst"]];
    expect(convert([C, ["d", "ClkGen", { active: { value: "off" } }], S], wires).steps("s")).toBeUndefined();
  });

  test("a cable that did nothing goes if it would get in the clock's way, and otherwise stays", () => {
    const lfo = [["l", "Out", "s", "Clk"]];
    expect(convert([C, S, ["l", "LFO"]], [["c", "Clk4", "s", "Clk"], ...lfo]).cables).toEqual(["c Clk4 s Clk"]);
    expect(convert([S, ["l", "LFO"]], lfo).cables).toEqual(["l Out s Clk"]);
  });

  test("other cables, and newer patches, are left alone", () => {
    expect(convert([C, ["d", "PercOsc"]], [["c", "Clk24", "d", "Trig"]]).cables).toEqual(["c Clk24 d Trig"]);
    const now = { signalVersion: SIGNAL_VERSION, modules: [], connections: [] };
    expect(SIGNAL_VERSION).toBe(10);
    expect(migrateClocks(now)).toBe(now);
  });
});
