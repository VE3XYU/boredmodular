import { renderToStaticMarkup } from "react-dom/server";
import AudioEngine from "./AudioEngine";
import { getPortSignalType } from "./moduleDefs";
import { getModuleHeight, getModuleLayout, getPortPosition } from "./moduleLayout";
import { moduleName } from "./moduleNames";
import { PANELS } from "./modulePanels";
import { LevelMeters, levelWidth, micText } from "./PanelControls";
import { fakeContext } from "./testAudio";

// 1 Output, 4 Outputs, PolyAreaIn and AudioIn (manual v3.0, pages 96 to 98).
// What they send where is in AudioEngine.test.js.
let engine, made;
const add = async (id, type, params = {}) => {
  const mod = await engine.createModule(id, type);
  Object.entries(params).forEach(([k, v]) => engine.setParam(id, k, v));
  return mod;
};

beforeEach(() => {
  engine = new AudioEngine();
  engine.ctx = fakeContext();
  engine.masterGain = engine.ctx.createGain();
  made = [];
  const { createDelay } = engine.ctx;
  engine.ctx.createDelay = (max) => {
    made.push(createDelay(max));
    return made[made.length - 1];
  };
});

describe("a loop through the CVA bus", () => {
  const delays = () => made.filter((d) => d.sources.length).length;
  const intoCva = () => engine._bus("cva").sources.length;
  beforeEach(async () => {
    await add("p", "PolyAreaIn");
    await add("m", "Mixer3");
    await add("o", "Output");
    engine.connect("p", "L", "m", "In1");
  });

  test("gets a delay from the cable that closes it", () => {
    engine.setParam("o", "dest", "CVA");
    expect(delays()).toBe(0);
    engine.connect("m", "Out", "o", "InL");
    expect(delays()).toBe(1);
    engine.disconnect("p", "L", "m", "In1");
    expect(delays()).toBe(0);
  });

  test("gets a delay from the button that closes it, and loses it again", () => {
    engine.connect("m", "Out", "o", "InL");
    expect(delays()).toBe(0);
    engine.setParam("o", "dest", "CVA");
    expect([delays(), intoCva()]).toEqual([1, 1]);
    engine.setParam("o", "dest", "1/2");
    expect([delays(), intoCva()]).toEqual([0, 0]);
  });

  test("goes direct again when a cable of it is pulled", () => {
    engine.connect("m", "Out", "o", "InL");
    engine.setParam("o", "dest", "CVA");
    engine.disconnect("m", "Out", "o", "InL");
    expect([delays(), intoCva()]).toEqual([0, 1]);
    engine.connect("m", "Out", "o", "InL");
    expect([delays(), intoCva()]).toEqual([1, 1]);
  });

  test("gives a cable its direct connection back when the button opens the loop", () => {
    engine.setParam("o", "dest", "CVA");
    engine.connect("m", "Out", "o", "InL");
    engine.setParam("o", "dest", "3/4");
    expect(delays()).toBe(0);
    expect(engine.modules.get("o").inputs.InL.sources).toHaveLength(1);
  });

  test("leaves nothing behind when its Output or PolyAreaIn is removed", () => {
    engine.connect("m", "Out", "o", "InL");
    engine.setParam("o", "dest", "CVA");
    engine.removeModule("p");
    expect([delays(), intoCva()]).toEqual([0, 1]);
    engine.removeModule("o");
    expect(engine.connections).toEqual([]);
  });
});

describe("AudioIn", () => {
  let stream, wanted;
  const settle = () => new Promise((done) => setTimeout(done));
  beforeEach(() => {
    const t = { label: "Mic", stopped: false, stop() { this.stopped = true; } };
    stream = { track: t, getTracks: () => [t], getAudioTracks: () => [t] };
    wanted = 0;
    navigator.mediaDevices = { getUserMedia: async () => { wanted += 1; return stream; } };
    engine.ctx.createMediaStreamSource = () => Object.assign(engine.ctx.createConstantSource(), { stream });
  });
  afterEach(() => { delete navigator.mediaDevices; });

  test("adding one, or opening a patch with one, asks for no microphone", async () => {
    const mod = await add("a", "AudioIn", { on: "on", mic: "on" });
    expect(wanted).toBe(0);
    expect(engine.mic.status().state).toBe("off");
    expect(mod.params).toEqual({});
  });

  test("the loudest input reads 0 dB, which is 256 units", async () => {
    await add("a", "AudioIn");
    await engine.mic.start();
    expect(engine._bus("mic").level()).toBe(4);
  });

  test("removing the last one turns the microphone off, and not before", async () => {
    await add("a", "AudioIn");
    await add("b", "AudioIn");
    await engine.mic.start();
    engine.removeModule("a");
    expect([stream.track.stopped, engine.mic.status().state]).toEqual([false, "on"]);
    engine.removeModule("b");
    expect([stream.track.stopped, engine.mic.status().state]).toEqual([true, "off"]);
  });

  test("a permission given after the last one is gone turns nothing on", async () => {
    await add("a", "AudioIn");
    engine.mic.start();
    engine.removeModule("a");
    await settle();
    expect([stream.track.stopped, engine.mic.status().state]).toEqual([true, "off"]);
  });

  test("has room for its button and what it says", () => {
    const layout = getModuleLayout("AudioIn", {});
    expect(layout.h).toBe(50);
    expect(layout.mic).toMatchObject({ y: 33, h: 14 });
    ["off", "asking", "on", "blocked", "missing", "failed", "lost", "unsupported"].forEach((state) => {
      const text = micText({ state, name: "A very long name for an audio interface with many inputs" });
      expect([state, text.length > 0, text.length <= 46]).toEqual([state, true, true]);
    });
  });
});

describe("the two meters", () => {
  const meter = PANELS.AudioIn.levels;
  const right = meter.x + meter.w;

  test("reach the number printed for the level", () => {
    const mark = (dB) => meter.marks.find(([v]) => v === dB)[1];
    [30, 10, 5, 1, 0].forEach((dB) => {
      expect(meter.x + levelWidth(meter, 4 * 10 ** (-dB / 20))).toBeCloseTo(mark(dB), 6);
    });
    expect(meter.x + levelWidth(meter, 4 * 10 ** (-6 / 20))).toBeCloseTo((mark(7) + mark(5)) / 2, 6);
  });

  test("are empty in silence and full above 0 dB", () => {
    expect([0, 1e-5, 4.01, 400].map((peak) => levelWidth(meter, peak))).toEqual([0, 0, meter.w, meter.w]);
  });

  test.each(["AudioIn", "PolyAreaIn"])("draw on %s", (type) => {
    const svg = renderToStaticMarkup(<LevelMeters {...PANELS[type].levels} read={() => [1, 0]} />);
    expect(svg).not.toMatch(/NaN|undefined/);
    expect(PANELS[type].levels.marks[8][1]).toBeLessThan(PANELS[type].levels.x + PANELS[type].levels.w);
  });

  test("stay on the module", () => expect(right).toBeLessThan(222));
});

test("panels are the size of the manual's, with its names", async () => {
  const types = ["PolyAreaIn", "Output1", "Output", "Output4"];
  const mods = [];
  for (const type of types) mods.push(await add(type, type));
  expect(mods.map((m) => getModuleHeight(m.type, m.params))).toEqual([30, 45, 45, 45]);
  expect(["Output1", "Output4", "PolyAreaIn", "AudioIn"].map((type) => moduleName({ type, num: 1 }))).toEqual(["1 output1", "4 outputs1", "PolyAreaIn1", "AudioIn1"]);
  const at = (type, port, isOutput) => getPortPosition({ type, x: 0, y: 0, params: engine.modules.get(type).params }, port, isOutput);
  expect(at("Output1", "In", false)).toMatchObject({ x: 206, y: 28 });
  expect(at("Output4", "In1", false)).toMatchObject({ x: 116, y: 27 });
  expect(at("PolyAreaIn", "R", true)).toMatchObject({ x: 244, y: 20 });
  expect(["In1", "In2", "In3", "In4"].map((p) => getPortSignalType(p, "input", "Output4"))).toEqual(Array(4).fill("audio"));
  expect(["L", "R"].map((p) => getPortSignalType(p, "output", "AudioIn"))).toEqual(["audio", "audio"]);
});
