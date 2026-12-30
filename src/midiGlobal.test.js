import AudioEngine from "./AudioEngine";
import { getPortSignalType } from "./moduleDefs";
import { getModuleLayout, getPortPosition } from "./moduleLayout";
import { formatParam, isWholeParam } from "./modulePanels";
import { BLOCK, RATE, fakeContext, loadProcessor } from "./testAudio";

// MIDIGlobal (manual v3.0, pages 95, and 52 and 53 for its settings).

const rises = (signal) => signal.flatMap((v, i) => (v > 0 && !(signal[i - 1] > 0) ? [i] : []));

describe("the processor", () => {
  const Processor = loadProcessor("midi-clock-processor.js");
  // `at` is called before each block, to change settings or send clocks.
  const run = (blocks, set = {}, at = () => {}) => {
    const node = new Processor();
    const values = Object.fromEntries(Processor.parameterDescriptors.map((d) => [d.name, d.defaultValue]));
    Object.assign(values, set);
    const out = [[], []];
    for (let b = 0; b < blocks; b++) {
      at(b, { values, clock: (sync = false) => node.port.onmessage({ data: sync }) });
      const block = [[new Float32Array(BLOCK)], [new Float32Array(BLOCK)]];
      node.process([], block, Object.fromEntries(Object.entries(values).map(([k, v]) => [k, [v]])));
      block.forEach(([ch], k) => out[k].push(...ch));
    }
    return out;
  };
  const SECOND = RATE / BLOCK;

  test("Internal sends 24 clocks a beat, and Sync on the first of every few beats", () => {
    const [clock, sync] = run(Math.ceil(4.9 * SECOND), { bpm: 60, sync: 2 }).map(rises);
    expect(clock.length).toBe(Math.floor((Math.ceil(4.9 * SECOND) * BLOCK - 1) / 2000) + 1);
    expect(sync).toEqual([clock[0], clock[48], clock[96]]);
  });

  test.each([24, 97.3, 214])("Internal keeps time over a minute at %s BPM", (bpm) => {
    const [clock] = run(60 * SECOND, { bpm }).map(rises);
    const off = clock.map((at, i) => Math.abs(at - clock[0] - (i * 60 * RATE) / (bpm * 24)));
    expect(Math.max(...off)).toBeLessThanOrEqual(1);
  });

  test("waits while a patch loads, then starts on the beat", () => {
    const [clock, sync] = run(200, {}, (b, { values }) => { values.active = b < 100 ? 0 : 1; }).map(rises);
    expect(clock[0]).toBe(sync[0]);
    expect(clock[0] - 100 * BLOCK).toBeLessThanOrEqual(1);
  });

  test("External is silent until clocks come, whatever BPM says", () => {
    const [clock, sync] = run(400, { external: 1, bpm: 214 }, (b, { clock: tick }) => {
      if (b === 100) tick(true);
      if (b === 200) tick();
    }).map(rises);
    expect(clock).toEqual([100 * BLOCK, 200 * BLOCK]);
    expect(sync).toEqual([100 * BLOCK]);
  });

  test("clocks that arrive together still rise one by one, each with its own Sync", () => {
    const [clock, sync] = run(10, { external: 1 }, (b, { clock: tick }) => {
      if (b === 1) [false, true, false].forEach((s) => tick(s));
    });
    expect(rises(clock)).toHaveLength(3);
    expect(rises(sync)).toEqual([rises(clock)[1]]);
  });

  test("a clock that comes just as a pulse ends still rises", () => {
    const [clock] = run(80, { external: 1 }, (b, { clock: tick }) => {
      if (b === 1) for (let i = 0; i < 9; i++) tick();
      if (b === 3) tick(); // the ninth pulse, from sample 16, ends with block 2
    });
    expect(rises(clock)).toHaveLength(10);
  });

  test("a change of source leaves nothing behind, and Internal starts on the beat", () => {
    const [clock, sync] = run(300, { external: 1, bpm: 60 }, (b, { values, clock: tick }) => {
      if (b === 99) [1, 2, 3, 4].forEach(() => tick());
      if (b === 100) values.external = 0;
    }).map(rises);
    const after = clock.filter((at) => at >= 100 * BLOCK);
    expect(Math.abs(after[1] - after[0] - 2000)).toBeLessThanOrEqual(1);
    expect(sync).toEqual([after[0]]);
  });

  test("stops when its module is removed", () => {
    const node = new Processor();
    const params = Object.fromEntries(Processor.parameterDescriptors.map((d) => [d.name, [d.defaultValue]]));
    const go = () => node.process([], [[new Float32Array(BLOCK)], [new Float32Array(BLOCK)]], params);
    expect(go()).toBe(true);
    node.port.onmessage({ data: "stop" });
    expect(go()).toBe(false);
  });
});

describe("in the engine", () => {
  let engine;
  const add = async (id, params = {}) => {
    const mod = await engine.createModule(id, "MIDIGlobal");
    Object.entries(params).forEach(([k, v]) => engine.setParam(id, k, v));
    return mod;
  };
  const send = (...bytes) => engine.midiClock.receive("a", bytes);
  const posted = (mod) => jest.spyOn(mod.node.port, "postMessage");
  const at = (mod, name) => mod.node.parameters.get(name).value;
  beforeEach(() => {
    engine = new AudioEngine();
    engine.ctx = fakeContext();
  });

  test("starts on the internal clock at 120 BPM, with Sync every 4 beats", async () => {
    const mod = await add("m");
    expect(mod.params).toMatchObject({ source: { value: "Int" }, bpm: { value: 120, min: 24, max: 214 }, syncEvery: { value: 4, min: 1, max: 32 } });
    expect(["external", "bpm", "sync"].map((n) => at(mod, n))).toEqual([0, 120, 4]);
    engine.setParam("m", "source", "Ext");
    engine.setParam("m", "syncEvery", 99);
    expect(["external", "sync"].map((n) => at(mod, n))).toEqual([1, 32]);
  });

  test("passes MIDI clocks on, with Sync by the song's position", async () => {
    const mod = await add("m", { source: "Ext", syncEvery: 1 });
    const post = posted(mod);
    send(0xfa);
    for (let i = 0; i < 25; i++) send(0xf8);
    const syncs = post.mock.calls.map(([sync]) => sync);
    expect(syncs).toEqual([true, ...new Array(23).fill(false), true]);
    post.mockClear();
    send(0xfc);
    send(0xf8); // stopped: a clock, but never a Sync
    expect(post.mock.calls).toEqual([[false]]);
  });

  test("on Internal it hears no clocks, but Active still follows Start and Stop", async () => {
    const mod = await add("m");
    const post = posted(mod);
    const active = () => mod.outputs.Active.level();
    expect(active()).toBe(0);
    send(0xfa);
    send(0xf8);
    expect([active(), post.mock.calls.length]).toEqual([1, 0]);
    send(0xfc);
    expect(active()).toBe(0);
    send(0xfb);
    expect(active()).toBe(1);
  });

  test("Active drops between a Stop and a Continue that come together", async () => {
    const mod = await add("m");
    const times = [];
    send(0xfa);
    mod.outputs.Active.offset.setValueAtTime = (v, t) => times.push([v, t]);
    send(0xfc);
    send(0xfb);
    expect(times.map(([v]) => v)).toEqual([0, 1]);
    expect(times[1][1]).toBeGreaterThan(times[0][1]);
  });

  test("one added while the song plays is active at once", async () => {
    send(0xfa);
    expect((await add("m")).outputs.Active.level()).toBe(1);
  });

  test("clocks that come while the sound is asleep do not pile up", async () => {
    const mod = await add("m", { source: "Ext" });
    const post = posted(mod);
    engine.ctx.state = "suspended";
    send(0xf8);
    expect(post).not.toHaveBeenCalled();
  });

  test("a loaded patch starts it together with the other clocks", async () => {
    const [mod, clk] = [await add("m"), await engine.createModule("c", "ClkGen")];
    engine.holdClocks();
    expect([mod, clk].map((m) => at(m, "active"))).toEqual([0, 0]);
    const times = [];
    [mod, clk].forEach((m) => { m.node.parameters.get("active").setValueAtTime = (v, t) => times.push([v, t]); });
    engine.startClocks();
    expect(times).toEqual([[1, times[0][1]], [1, times[0][1]]]);
  });

  test("the panel is the manual's, with the settings in the strip", async () => {
    const { params } = await add("m");
    const layout = getModuleLayout("MIDIGlobal", params);
    expect(layout.stripY).toBe(30);
    const port = (name) => getPortPosition({ type: "MIDIGlobal", x: 0, y: 0, params }, name, true);
    expect(["Clock", "Sync", "Active"].map(port)).toEqual([{ x: 126, y: 14 }, { x: 185, y: 14 }, { x: 244, y: 14 }]);
    expect([...layout.knobs.keys()]).toEqual(["bpm", "syncEvery"]);
    expect([...layout.selects.keys()]).toEqual(["source"]);
    expect(["Clock", "Sync", "Active"].map((p) => getPortSignalType(p, "output", "MIDIGlobal"))).toEqual(["logic", "logic", "logic"]);
    expect([formatParam("MIDIGlobal", "syncEvery", 4), isWholeParam("syncEvery")]).toEqual(["4", true]);
  });
});
