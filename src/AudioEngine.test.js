import AudioEngine from "./AudioEngine";

// What the mixer modules do to a signal. The stand-in below works out the
// steady level at a node from its sources: enough for gains, offsets and
// switches, where a constant going in must give a known constant coming out.
// Levels are the engine's: 1 here is +64 units in the manual.
class FakeParam {
  constructor(value) {
    this.value = value;
    this.sources = new Set();
  }
  setValueAtTime(v) {
    this.value = v;
  }
  level() {
    return [...this.sources].reduce((sum, s) => sum + s.level(), this.value);
  }
}

class FakeNode {
  constructor() {
    this.sources = new Set();
  }
  connect(target) {
    target.sources.add(this);
  }
  disconnect(target) {
    if (target) target.sources.delete(this);
  }
  input() {
    return [...this.sources].reduce((sum, s) => sum + s.level(), 0);
  }
}
class FakeGain extends FakeNode {
  gain = new FakeParam(1);
  level() {
    return this.input() * this.gain.level();
  }
}
class FakeConstant extends FakeNode {
  offset = new FakeParam(1);
  start() {}
  stop() {}
  level() {
    return this.offset.level();
  }
}

let engine;

// A source module whose outputs hold steady levels.
function addSource(id, levels) {
  const outputs = {};
  Object.entries(levels).forEach(([port, level]) => {
    outputs[port] = new FakeConstant();
    outputs[port].offset.value = level;
  });
  engine.modules.set(id, { id, type: "Source", inputs: {}, outputs, params: {}, _nodes: Object.values(outputs) });
}

const out = (id, port = "Out") => {
  const mod = engine.modules.get(id);
  return (mod._muteGains?.[port] || mod.outputs[port]).level();
};

beforeEach(() => {
  engine = new AudioEngine();
  engine.ctx = {
    currentTime: 0,
    createGain: () => new FakeGain(),
    createConstantSource: () => new FakeConstant(),
  };
  addSource("src", { A: 0.5, B: 0.25, C: -0.5, D: 1 });
});

test.each([
  [-1, 0.5, 0],
  [-0.5, 0.25, 0],
  [0, 0, 0],
  [0.5, 0, 0.25],
  [1, 0, 0.5],
])("1to2Fade at %s gives %s and %s", async (fade, one, two) => {
  await engine.createModule("m", "Fade1to2");
  engine.connect("src", "A", "m", "In");
  engine.setParam("m", "fade", fade);
  expect([out("m", "Out1"), out("m", "Out2")]).toEqual([one, two]);
});

test.each([
  [-1, 0.5],
  [-0.5, 0.25],
  [0, 0],
  [0.5, 0.125],
  [1, 0.25],
])("2to1Fade at %s gives %s", async (fade, level) => {
  await engine.createModule("m", "Fade2to1");
  engine.connect("src", "A", "m", "In1");
  engine.connect("src", "B", "m", "In2");
  engine.setParam("m", "fade", fade);
  expect(out("m")).toBe(level);
});

test.each([
  ["Fade1to2", "Out1"],
  ["Fade1to2", "Out2"],
  ["Fade2to1", "Out"],
])("a new %s is silent at %s, its knob at 12 o'clock", async (type, port) => {
  await engine.createModule("m", type);
  engine.connect("src", "A", "m", type === "Fade1to2" ? "In" : "In1");
  expect(out("m", port)).toBe(0);
});

// The knob keeps its position when Uni is pressed; only its scale changes.
test.each([
  ["off", 127, 0.5],
  ["off", 0, 0],
  ["off", -127, -0.5],
  ["on", 127, 0.5],
  ["on", 0, 0.25],
  ["on", -127, 0],
])("LevMult with Uni %s and the knob at %s gives %s", async (unipolar, gain, level) => {
  await engine.createModule("m", "LevMult");
  engine.connect("src", "A", "m", "In");
  engine.setParam("m", "gain", gain);
  engine.setParam("m", "unipolar", unipolar);
  expect(out("m")).toBeCloseTo(level, 6);
});

test.each([
  ["off", 64, 1.5],
  ["off", 0, 0.5],
  ["off", -64, -0.5],
  ["on", 64, 1.5],
  ["on", 0, 1],
  ["on", -64, 0.5],
])("LevAdd with Uni %s and the knob at %s gives %s", async (unipolar, offset, level) => {
  await engine.createModule("m", "LevAdd");
  engine.connect("src", "A", "m", "In");
  engine.setParam("m", "unipolar", unipolar);
  engine.setParam("m", "offset", offset);
  expect(out("m")).toBeCloseTo(level, 6);
});

test("LevMult and LevAdd start at the values the manual shows: 64 and 32", async () => {
  await engine.createModule("mult", "LevMult");
  await engine.createModule("add", "LevAdd");
  engine.connect("src", "D", "mult", "In");
  expect(out("mult")).toBeCloseTo(64 / 127, 6);
  expect(out("add")).toBeCloseTo(32 / 64, 6);
});

test("OnOff passes or blocks a patched signal", async () => {
  await engine.createModule("m", "OnOff");
  engine.connect("src", "B", "m", "In");
  expect(out("m")).toBe(0.25);
  engine.setParam("m", "on", "off");
  expect(out("m")).toBe(0);
});

test("OnOff gives +64 or 0 units while nothing is patched in", async () => {
  await engine.createModule("m", "OnOff");
  expect(out("m")).toBe(1);
  engine.setParam("m", "on", "off");
  expect(out("m")).toBe(0);
  engine.setParam("m", "on", "on");

  engine.connect("src", "A", "m", "In");
  engine.connect("src", "B", "m", "In");
  expect(out("m")).toBe(0.75);
  engine.disconnect("src", "A", "m", "In");
  expect(out("m")).toBe(0.25);
  engine.removeModule("src");
  expect(out("m")).toBe(1);
});

test("4-1Switch passes only the selected input, at that input's level", async () => {
  await engine.createModule("m", "Switch4to1");
  ["A", "B", "C", "D"].forEach((port, i) => engine.connect("src", port, "m", `In${i + 1}`));
  expect(out("m")).toBe(0.5);
  const heard = ["1", "2", "3", "4"].map((n) => {
    engine.setParam("m", "select", n);
    return out("m");
  });
  expect(heard).toEqual([0.5, 0.25, -0.5, 1]);
  engine.setParam("m", "level4", 0.5);
  engine.setParam("m", "level1", 0);
  expect(out("m")).toBe(0.5);
});

test("1-4Switch sends its input only to the selected output", async () => {
  await engine.createModule("m", "Switch1to4");
  engine.connect("src", "A", "m", "In");
  const outs = () => ["Out1", "Out2", "Out3", "Out4"].map((port) => out("m", port));
  expect(outs()).toEqual([0.5, 0, 0, 0]);
  engine.setParam("m", "select", "3");
  engine.setParam("m", "level", 0.5);
  expect(outs()).toEqual([0, 0, 0.25, 0]);
});

test("mute silences every output of a 1-4Switch", async () => {
  await engine.createModule("m", "Switch1to4");
  await engine.createModule("to", "Mixer3");
  engine.connect("src", "A", "m", "In");
  engine.connect("m", "Out1", "to", "In1");
  engine.connect("m", "Out2", "to", "In2");
  expect(out("to")).toBeGreaterThan(0);
  engine.setMute("m", true);
  engine.setParam("m", "select", "2");
  expect(out("to")).toBe(0);
});
