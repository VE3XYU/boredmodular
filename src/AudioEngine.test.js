import AudioEngine from "./AudioEngine";

// What the mixer modules do to a signal. The stand-in below works out the
// steady level at a node from its sources: enough for gains, offsets, switches
// and waveshapers, where a constant going in must give a known constant out.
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
  connect(target, output, input) {
    (target.inputs?.[input] || target.sources).add(this);
    return target;
  }
  disconnect(target, output, input) {
    if (target) (target.inputs?.[input] || target.sources).delete(this);
  }
  input(channel) {
    return [...this.sources].reduce((sum, s) => sum + s.level(channel), 0);
  }
}
class FakeGain extends FakeNode {
  gain = new FakeParam(1);
  level(channel) {
    return this.input(channel) * this.gain.level();
  }
}
// Channel 0 is left, 1 is right. A mono source has the same level in both.
class FakeSplitter extends FakeNode {
  connect(target, output, input) {
    (target.inputs?.[input] || target.sources).add({ level: () => this.input(output) });
  }
}
class FakeMerger extends FakeNode {
  inputs = [new Set(), new Set()];
  level(channel) {
    return [...this.inputs[channel]].reduce((sum, s) => sum + s.level(), 0);
  }
}
// A steady signal has no delay to hear, so mark it with the delay time instead:
// that tells one delay line from another.
class FakeDelay extends FakeNode {
  delayTime = new FakeParam(0);
  level(channel) {
    return this.input(channel) * this.delayTime.value;
  }
}
class FakeOscillator extends FakeNode {
  frequency = new FakeParam(440);
  start() {}
  stop() {}
  level() {
    return 0;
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
// Reads the curve the way the Web Audio spec does: the table spans -1..1, holds
// its end values beyond that, and is joined by straight lines in between.
class FakeShaper extends FakeNode {
  curve = null;
  level() {
    const x = this.input();
    if (!this.curve) return x;
    const last = this.curve.length - 1;
    const at = Math.max(0, Math.min(last, ((x + 1) / 2) * last));
    const i = Math.min(last - 1, Math.floor(at));
    return this.curve[i] + (at - i) * (this.curve[i + 1] - this.curve[i]);
  }
}

class FakeAnalyser extends FakeNode {
  getFloatTimeDomainData(samples) {
    samples.fill(this.input());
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
    createWaveShaper: () => new FakeShaper(),
    createChannelSplitter: () => new FakeSplitter(),
    createChannelMerger: () => new FakeMerger(),
    createDelay: () => new FakeDelay(),
    createOscillator: () => new FakeOscillator(),
    createAnalyser: () => new FakeAnalyser(),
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

// ─── Audio modifiers ────────────────────────────────────────────────────────

// What a module makes of a list of steady input levels.
function shape(id, levels) {
  const src = `level for ${id}`;
  if (!engine.modules.has(src)) {
    addSource(src, { Out: 0 });
    engine.connect(src, "Out", id, "In");
  }
  return levels.map((v) => {
    engine.modules.get(src).outputs.Out.offset.value = v;
    return out(id);
  });
}
const expectLevels = (actual, expected) => {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((v, i) => expect(v).toBeCloseTo(expected[i], 4));
};

test("Clip cuts only positive peaks until Sym is pressed", async () => {
  await engine.createModule("m", "Clip");
  engine.setParam("m", "clip", 0.25);
  expectLevels(shape("m", [-1, -0.5, 0, 0.2, 0.5, 1]), [-1, -0.5, 0, 0.2, 0.25, 0.25]);
  engine.setParam("m", "sym", "on");
  expectLevels(shape("m", [-1, -0.5, -0.2, 0, 0.2, 0.5, 1]), [-0.25, -0.25, -0.2, 0, 0.2, 0.25, 0.25]);
});

test("the Clip knob is the limit itself: fully up leaves a full-scale signal whole", async () => {
  await engine.createModule("m", "Clip");
  engine.setParam("m", "sym", "on");
  engine.setParam("m", "clip", 1);
  expectLevels(shape("m", [-1, -0.7, 0.7, 1]), [-1, -0.7, 0.7, 1]);
  engine.setParam("m", "clip", 0);
  expectLevels(shape("m", [-1, 1]), [0, 0]);
});

test("an option a patch file got wrong does not silence a module", async () => {
  await engine.createModule("clip", "Clip");
  engine.setParam("clip", "sym", "maybe");
  expectLevels(shape("clip", [0.25]), [0.25]);
  await engine.createModule("diode", "Diode");
  engine.setParam("diode", "mode", "toString");
  expectLevels(shape("diode", [0.25]), [0.25]);
  await engine.createModule("shift", "InvLevShift");
  engine.setParam("shift", "range", "toString");
  expectLevels(shape("shift", [0.25]), [0.25]);
});

// Traced from the manual's graph, which is drawn with the knob at 12 o'clock.
test("Overdrive is clean at 0 and follows the manual's graph at 12 o'clock", async () => {
  await engine.createModule("m", "Overdrive");
  const at12 = shape("m", [-1, -0.6, 0, 0.11, 0.22, 0.33, 0.6, 1]);
  [-1, -1, 0, 0.3, 0.58, 0.8, 1, 1].forEach((v, i) => expect(Math.abs(at12[i] - v)).toBeLessThan(0.04));
  engine.setParam("m", "overdrive", 0);
  expectLevels(shape("m", [-1, -0.6, 0, 0.3, 1]), [-1, -0.6, 0, 0.3, 1]);
  engine.setParam("m", "overdrive", 1);
  expectLevels(shape("m", [-1, -0.1, 0, 0.1, 1]), [-1, -1, 0, 1, 1]);
});

test("WaveWrapper folds back what passes full scale", async () => {
  await engine.createModule("m", "WaveWrapper");
  engine.setParam("m", "wrap", 0);
  expectLevels(shape("m", [-1, -0.4, 0, 0.4, 1]), [-1, -0.4, 0, 0.4, 1]);
  engine.setParam("m", "wrap", 1 / 16); // amplifies by 2
  expectLevels(shape("m", [-1, -0.75, -0.5, 0.5, 0.75, 1]), [0, -0.5, -1, 1, 0.5, 0]);
  engine.setParam("m", "wrap", 0.5); // by 9, as in the manual's graph
  expectLevels(shape("m", [1 / 9, 2 / 9, 3 / 9, 5 / 9, 7 / 9, 1]), [1, 0, -1, 1, -1, 1]);
});

test("Quantizer drops to the step below, on a scale of 2 to the power of its bits", async () => {
  await engine.createModule("m", "Quantizer");
  const levels = [-1, -0.3, -0.1, 0, 0.1, 0.3, 0.99];
  expectLevels(shape("m", levels), levels);
  engine.setParam("m", "bits", 3);
  expectLevels(shape("m", levels), [-1, -0.5, -0.25, 0, 0, 0.25, 0.75]);
  engine.setParam("m", "bits", 1);
  expectLevels(shape("m", levels), [-1, -1, -1, 0, 0, 0, 0]);
  engine.setParam("m", "bits", 13);
  expectLevels(shape("m", levels), levels);
});

test("a Quantizer keeps one shaper however often its bits change", async () => {
  const mod = await engine.createModule("m", "Quantizer");
  const before = mod._nodes.length;
  [12, 5, 5, 13, 1].forEach((bits) => engine.setParam("m", "bits", bits));
  expect(mod._nodes).toHaveLength(before);
  expect(mod.inputs.In).toBe(mod.node);
  expect(out("m")).toBe(0);
});

test.each([
  ["bypass", [-0.8, 0, 0.6]],
  ["half", [0, 0, 0.6]],
  ["full", [0.8, 0, 0.6]],
])("Diode on %s turns -0.8, 0 and 0.6 into %s", async (mode, expected) => {
  await engine.createModule("m", "Diode");
  engine.setParam("m", "mode", mode);
  expectLevels(shape("m", [-0.8, 0, 0.6]), expected);
});

test.each([
  ["bipolar", "off", [-1, 0, 0.5]],
  ["bipolar", "on", [1, 0, -0.5]],
  ["negative", "off", [-1, -0.5, -0.25]],
  ["negative", "on", [0, -0.5, -0.75]],
  ["positive", "off", [0, 0.5, 0.75]],
  ["positive", "on", [1, 0.5, 0.25]],
])("InvLevShift on %s with Inv %s turns -1, 0 and 0.5 into %s", async (range, inv, expected) => {
  await engine.createModule("m", "InvLevShift");
  engine.setParam("m", "range", range);
  engine.setParam("m", "inv", inv);
  expectLevels(shape("m", [-1, 0, 0.5]), expected);
});

test("a new InvLevShift gives a positive signal, as the manual pictures it", async () => {
  await engine.createModule("m", "InvLevShift");
  expectLevels(shape("m", [-1, 0, 1]), [0, 0.5, 1]);
});

// [knob, output with the modulator at -1, 0 and 1], for a carrier of 0.8
test.each([
  [0, [0.8, 0.8, 0.8]], // carrier untouched
  [0.5, [0, 0.4, 0.8]], // deepest AM: the modulator just closes it
  [1, [-0.8, 0, 0.8]], // RM: the product alone
])("RingMod at %s", async (depth, expected) => {
  await engine.createModule("m", "RingMod");
  engine.setParam("m", "depth", depth);
  addSource("mod", { Out: 0 });
  engine.connect("mod", "Out", "m", "Mod");
  const levels = [-1, 0, 1].map((v) => {
    engine.modules.get("mod").outputs.Out.offset.value = v;
    return shape("m", [0.8])[0];
  });
  expectLevels(levels, expected);
});

// The knob sets the starting amount; a modulator adds to it through its
// attenuator, and together they stay inside the knob's travel.
test.each([
  ["Clip", "clip", "ClipMod"],
  ["Overdrive", "overdrive", "DriveMod"],
  ["WaveWrapper", "wrap", "WrapMod"],
  ["RingMod", "depth", "DepthMod"],
])("%s: a modulator moves the amount like its knob does", async (type, key, port) => {
  await engine.createModule("knob", type);
  await engine.createModule("cable", type);
  addSource("cv", { Quarter: 0.25, High: 5, Low: -5 });
  const same = (at) => {
    engine.setParam("knob", key, at);
    expect(shape("cable", [0.3])[0]).toBeCloseTo(shape("knob", [0.3])[0], 6);
  };
  engine.setParam("cable", key, 0.5);
  engine.connect("cv", "Quarter", "cable", port);
  same(0.75);
  engine.setParam("cable", `${port}Atten`, 0.4);
  same(0.6);
  engine.setParam("cable", `${port}Atten`, 0);
  same(0.5);
  engine.setParam("cable", `${port}Atten`, 1);
  engine.connect("cv", "High", "cable", port);
  same(1);
  engine.disconnect("cv", "High", "cable", port);
  engine.connect("cv", "Low", "cable", port);
  same(0);
});

test.each([
  ["Fade1to2", "In", "Out1"],
  ["Fade2to1", "In1", "Out"],
])("a cable into %s is made and can be pulled again", async (type, input, output) => {
  const errors = jest.spyOn(console, "error").mockImplementation(() => {});
  await engine.createModule("m", type);
  engine.setParam("m", "fade", -1);
  expect(engine.connect("src", "A", "m", input)).toBe(true);
  expect(out("m", output)).toBe(0.5);
  engine.disconnect("src", "A", "m", input);
  expect(out("m", output)).toBe(0);
  engine.connect("src", "A", "m", input);
  engine.removeModule("m");
  expect(engine.connections).toEqual([]);
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});

// ─── Stereo ─────────────────────────────────────────────────────────────────

test("StereoChorus has one voice on the left and another on the right, both with the dry signal", async () => {
  await engine.createModule("m", "Chorus");
  engine.connect("src", "D", "m", "In");
  expect(out("m", "L")).toBeCloseTo(0.7 + 0.5 * 0.015);
  expect(out("m", "R")).toBeCloseTo(0.7 + 0.5 * 0.02);
  engine.setParam("m", "mix", 0);
  expect([out("m", "L"), out("m", "R")]).toEqual([0.7, 0.7]);
});

test("StereoChorus's B sends the input to both sides as it came in, whatever its knobs say", async () => {
  await engine.createModule("m", "Chorus");
  engine.connect("src", "D", "m", "In");
  const [left, right] = [out("m", "L"), out("m", "R")];
  engine.setParam("m", "bypass", "on");
  expect([out("m", "L"), out("m", "R")]).toEqual([1, 1]);
  engine.setParam("m", "mix", 0.9);
  expect([out("m", "L"), out("m", "R")]).toEqual([1, 1]);
  engine.setParam("m", "mix", 0.5);
  engine.setParam("m", "bypass", "off");
  expect([out("m", "L"), out("m", "R")]).toEqual([left, right]);
});

describe("Output", () => {
  // Left and right level at the speakers, with the level knob fully up.
  const heard = () => [0, 1].map((channel) => engine.masterGain.level(channel));

  beforeEach(async () => {
    engine.masterGain = new FakeGain();
    await engine.createModule("o", "Output");
    engine.setParam("o", "level", 1);
  });

  test("sends L to the left and R to the right", () => {
    engine.connect("src", "A", "o", "InL");
    engine.connect("src", "C", "o", "InR");
    expect(heard()).toEqual([0.5, -0.5]);
  });

  test.each(["InL", "InR"])("plays a cable in %s alone on both sides", (port) => {
    engine.connect("src", "A", "o", port);
    expect(heard()).toEqual([0.5, 0.5]);
  });

  test("goes back to both sides when one of the two cables is pulled", () => {
    engine.connect("src", "A", "o", "InL");
    engine.connect("src", "C", "o", "InR");
    engine.disconnect("src", "A", "o", "InL");
    expect(heard()).toEqual([-0.5, -0.5]);
  });

  test("keeps a panned signal where it is, through one jack or both", () => {
    engine.modules.get("src").outputs.A.level = (channel) => [0.2, 0.8][channel];
    engine.connect("src", "A", "o", "InL");
    expect(heard()).toEqual([0.2, 0.8]);
    engine.connect("src", "A", "o", "InR");
    expect(heard()).toEqual([0.2, 0.8]);
  });

  test("mute silences both sides", () => {
    engine.connect("src", "A", "o", "InL");
    engine.connect("src", "C", "o", "InR");
    engine.setMute("o", true);
    expect(heard().map(Math.abs)).toEqual([0, 0]);
  });
});

describe("the output buses", () => {
  const heard = () => [0, 1].map((channel) => engine.masterGain.level(channel));
  const received = (id = "p") => [out(id, "L"), out(id, "R")];
  const add = async (id, type, params = {}) => {
    const mod = await engine.createModule(id, type);
    Object.entries(params).forEach(([key, v]) => engine.setParam(id, key, v));
    return mod;
  };

  beforeEach(async () => {
    engine.masterGain = new FakeGain();
    await add("p", "PolyAreaIn");
  });

  test.each([
    ["1", [0.5, 0], [0, 0]],
    ["2", [0, 0.5], [0, 0]],
    ["3", [0.5, 0], [0, 0]],
    ["4", [0, 0.5], [0, 0]],
    ["CVA L", [0, 0], [0.5, 0]],
    ["CVA R", [0, 0], [0, 0.5]],
  ])("1 output on %s", async (dest, speakers, cva) => {
    await add("o", "Output1", { level: 1, dest });
    engine.connect("src", "A", "o", "In");
    expect([heard(), received()]).toEqual([speakers, cva]);
  });

  test("1 output starts on bus 1 at half level, and can be sent somewhere else and back", async () => {
    const mod = await add("o", "Output1");
    engine.connect("src", "D", "o", "In");
    expect([mod.params.dest.value, mod.params.level.value]).toEqual(["1", 0.5]);
    expect(heard()).toEqual([0.5, 0]);
    ["CVA R", "2", "CVA L", "CVA R", "4", "1"].forEach((dest) => engine.setParam("o", "dest", dest));
    expect([heard(), received()]).toEqual([[0.5, 0], [0, 0]]);
  });

  test("4 outputs plays 1 and 3 on the left, 2 and 4 on the right", async () => {
    await add("o", "Output4", { level: 1 });
    ["A", "B", "C", "D"].forEach((port, i) => engine.connect("src", port, "o", `In${i + 1}`));
    expect(heard()).toEqual([0, 1.25]); // 0.5 - 0.5, 0.25 + 1
    engine.setParam("o", "level", 0.5);
    expect(heard()).toEqual([0, 0.625]);
  });

  test.each(["Output1", "Output4"])("%s is silenced by its M button", async (type) => {
    const mod = await add("o", type, { level: 1 });
    engine.connect("src", "A", "o", Object.keys(mod.inputs)[0]);
    expect(heard()).toEqual([0.5, 0]);
    engine.setMute("o", true);
    expect(heard()).toEqual([0, 0]);
  });

  test("Output starts on 1/2, sounds the same on 3/4, and leaves the speakers on CVA", async () => {
    const mod = await add("o", "Output", { level: 1 });
    expect(mod.params.dest.value).toBe("1/2");
    engine.connect("src", "A", "o", "InL");
    engine.connect("src", "C", "o", "InR");
    engine.setParam("o", "dest", "3/4");
    expect([heard(), received()]).toEqual([[0.5, -0.5], [0, 0]]);
    engine.setParam("o", "dest", "CVA");
    expect([heard(), received()]).toEqual([[0, 0], [0.5, -0.5]]);
  });

  test("one cable alone stays on its own side on CVA, and plays on both sides again after", async () => {
    await add("o", "Output", { level: 1, dest: "CVA" });
    engine.connect("src", "A", "o", "InR");
    expect(received()).toEqual([0, 0.5]);
    engine.setParam("o", "dest", "1/2");
    expect([heard(), received()]).toEqual([[0.5, 0.5], [0, 0]]);
  });

  test("a destination no button offers plays as the first one", async () => {
    await add("o", "Output1", { level: 1, dest: "toString" });
    engine.connect("src", "A", "o", "In");
    expect(heard()).toEqual([0.5, 0]);
  });

  test("PolyAreaIn adds up everything sent to CVA, and every one of them gets it all", async () => {
    await add("p2", "PolyAreaIn");
    await add("o", "Output1", { level: 1, dest: "CVA L" });
    await add("o2", "Output1", { level: 1, dest: "CVA L" });
    engine.connect("src", "A", "o", "In");
    engine.connect("src", "B", "o2", "In");
    expect([received("p"), received("p2")]).toEqual([[0.75, 0], [0.75, 0]]);
    engine.removeModule("o2");
    expect(received()).toEqual([0.5, 0]);
  });

  test("+6 dB doubles it, and nothing gets past 0 dB", async () => {
    addSource("loud", { Out: 3 });
    const mod = engine.modules.get("p");
    await add("o", "Output1", { level: 1, dest: "CVA L" });
    engine.connect("loud", "Out", "o", "In");
    expect(received()).toEqual([3, 0]);
    expect(mod.peakLevels()).toEqual([3, 0]);
    engine.setParam("p", "boost", "on");
    expect(received()).toEqual([4, 0]);
    expect(mod.peakLevels()).toEqual([6, 0]); // the meter shows that it clips
    engine.setParam("p", "boost", "off");
    expect(received()).toEqual([3, 0]);
  });

  test("a removed PolyAreaIn takes nothing more from the bus", async () => {
    const before = engine._bus("cva");
    const listeners = () => engine.modules.get("p").node.sources.size;
    expect(listeners()).toBe(1);
    const gone = engine.modules.get("p");
    engine.removeModule("p");
    expect(gone.node.sources.size).toBe(0);
    expect(engine._bus("cva")).toBe(before);
  });
});
