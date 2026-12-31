import AudioEngine from "./AudioEngine";
import { attenuatorPosition, getPortSignalType } from "./moduleDefs";
import { formatParam, knobPosition, roundParam, shownValue, stepKnob, storedValue } from "./modulePanels";
import { BLOCK, RATE, fakeContext, loadProcessor } from "./testAudio";
import { noteSignal } from "./units";

// The manual's Control Modifier group (v3.0, pages 168 to 174). 1 is 64 units.

const control = (kind, { inputs = [], set = {}, blocks = 1 }) => {
  const Processor = loadProcessor("control-processor.js");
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
const steady = (kind, levels, set) => control(kind, { inputs: levels.map((v) => (v === null ? null : () => v)), set })[5];
const after = (at) => (i) => (i >= at ? 1 : 0);
const TENTH = RATE / 10;

describe("Smooth and the portamentos", () => {
  const glide = (kind, inputs, set) => control(kind, { inputs, set: { time: 0.1, ...set }, blocks: 80 });

  test.each(["Smooth", "PortamentoA", "PortamentoB"])("%s takes its time to reach a new level, without overshoot", (kind) => {
    const out = glide(kind, [after(0)]);
    expect(out[TENTH / 10]).toBeGreaterThan(0.2);
    expect(out[TENTH / 2]).toBeLessThan(0.95);
    expect(out[TENTH]).toBeCloseTo(0.99, 3);
    expect(out[out.length - 1]).toBeLessThanOrEqual(1);
  });
  test("PortamentoA with a cable at On glides only while that is high", () => {
    const step = after(1000);
    const off = glide("PortamentoA", [step, () => 0], { gated: 1 });
    expect([off[999], off[1000]]).toEqual([0, 1]);
    const on = glide("PortamentoA", [step, () => 1], { gated: 1 });
    expect(on[1100]).toBeLessThan(0.2);
    const midway = glide("PortamentoA", [step, (i) => (i < 1500 ? 1 : 0)], { gated: 1 });
    expect(midway[1499]).toBeLessThan(0.5);
    expect(midway[1500]).toBe(1);
  });
  // The manual's legato patch only works if Jmp acts on the rise: a held gate must still glide.
  test("PortamentoB jumps when Jmp rises, and glides again while it stays high", () => {
    const melody = (i) => (i < 1000 ? 0 : i < 5000 ? 0.5 : 1);
    const out = glide("PortamentoB", [melody, after(1000)]);
    expect([out[999], out[1000], out[4999]]).toEqual([0, 0.5, 0.5]);
    expect(out[5100]).toBeGreaterThan(0.5);
    expect(out[5100]).toBeLessThan(0.7);
  });
});

describe("the quantizers", () => {
  const units = (kind, semitones, set) => steady(kind, [semitones / 64], set) * 64;

  test("NoteQuant rounds to the nearest step of the grid, counted from 0", () => {
    expect([0.4, 0.6, -0.6, 12.2].map((v) => units("NoteQuant", v, { grid: 1 }))).toEqual([0, 1, -1, 12]);
    expect([5, 7, -7, 20].map((v) => units("NoteQuant", v, { grid: 12 }))).toEqual([0, 12, -12, 24]);
    expect(units("NoteQuant", 3.25, { grid: 0 })).toBe(3.25);
  });
  test("the range scales the signal before it is quantized", () => {
    expect(units("NoteQuant", 64, { grid: 1, span: 12 })).toBe(12);
    expect(units("NoteQuant", 32, { grid: 5, span: 12 })).toBe(5);
    expect(units("NoteQuant", 64, { grid: 1, span: 0 })).toBe(0);
  });

  // E4 is 0, so C4 is -4. The manual's example: C#, G# and A.
  const mask = (...notes) => notes.reduce((sum, n) => sum + 2 ** n, 0);
  const keys = (set) => [...Array(12)].map((_, n) => units("KeyQuant", n - 4, set) + 4);
  test("KeyQuant goes to the closest selected note, in the neighbouring octave too", () => {
    expect(keys({ keys: mask(1, 8, 9) })).toEqual([1, 1, 1, 1, 1, 8, 8, 8, 8, 9, 9, 9]);
    expect(units("KeyQuant", 11.2 - 4, { keys: mask(1, 8, 9) }) + 4).toBe(13);
  });
  test("KeyQuant's Cont gives every selected note an equal part of the octave", () => {
    expect(keys({ keys: mask(1, 8, 9), even: 1 })).toEqual([1, 1, 1, 1, 8, 8, 8, 8, 9, 9, 9, 9]);
    expect(units("KeyQuant", 12 - 4, { keys: mask(1, 8, 9), even: 1 }) + 4).toBe(13);
  });
  test("KeyQuant repeats its notes in every octave of the range", () => {
    const heard = [...Array(129)].map((_, i) => units("KeyQuant", i - 64, { keys: mask(0, 7), span: 32 }));
    heard.forEach((s) => expect([0, 7]).toContain((s + 64) % 12));
    expect([Math.min(...heard), Math.max(...heard)]).toEqual([-33, 32]);
  });
  test("KeyQuant with no note selected only scales", () => {
    expect(units("KeyQuant", 32, { keys: 0, span: 32 })).toBe(16);
  });
});

test("PartialGen transposes to harmonics up and down, 32 at most", () => {
  const ratio = (partial) => 2 ** ((steady("PartialGen", [partial / 64]) * 64) / 12);
  [[0, 1], [1, 1], [2, 2], [3.2, 3], [-2, 1 / 2], [-5, 1 / 5], [32, 32], [50, 32], [-64, 1 / 32]].forEach(([p, r]) => expect(ratio(p)).toBeCloseTo(r, 5));
});

describe("NoteVelScal", () => {
  const out = (note, vel, set) => steady("NoteVelScal", [vel === null ? null : vel / 64, note === null ? null : noteSignal(note)], set) * 64;

  test("without velocity sensitivity it is 64 at the break point, and moves by the gains per octave", () => {
    expect(out(64, 10)).toBeCloseTo(64);
    expect(out(null, null)).toBeCloseTo(64);
    const set = { brkPnt: 60, lGain: -6, rGain: 12 };
    expect(out(48, 0, set)).toBeCloseTo(64 * 10 ** (-6 / 20), 3);
    expect(out(66, 0, set)).toBeCloseTo(64 * 10 ** (6 / 20), 3);
  });
  test("at full sensitivity velocity gives 0 to 85, and 48 gives 64", () => {
    [[0, 0], [48, 64], [64, 85.333]].forEach(([vel, v]) => expect(out(64, vel, { velSens: 1 })).toBeCloseTo(v, 2));
    expect(out(64, 48, { velSens: 0.5 })).toBeCloseTo(64);
    expect(out(64, 0, { velSens: 0.5 })).toBeCloseTo(32);
  });
  test("a steep slope stops at the headroom", () => {
    expect(out(127, 0, { rGain: 24 })).toBe(256);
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
  const units = (mod) => mod.outputs.Out.level() * 64;

  test("Constant sends its value on the scale Uni selects", async () => {
    const mod = await engine.createModule("c", "Constant");
    expect(units(mod)).toBe(0);
    engine.setParam("c", "offset", -64);
    expect(units(mod)).toBe(-64);
    engine.setParam("c", "unipolar", "on");
    expect(units(mod)).toBe(0);
    engine.setParam("c", "offset", 1);
    expect(units(mod)).toBe(32.5);
  });

  test("NoteScaler scales a full signal to its range", async () => {
    const mod = await engine.createModule("n", "NoteScaler");
    addSignal("a", -1);
    engine.connect("a", "Out", "n", "In");
    expect(units(mod)).toBeCloseTo(0);
    engine.setParam("n", "span", 7);
    expect(units(mod)).toBe(-7);
  });

  test("ControlMixer adds its inputs, with Lin and Inv", async () => {
    const mod = await engine.createModule("m", "ControlMixer");
    addSignal("a", 1);
    addSignal("b", 0.5);
    engine.connect("a", "Out", "m", "In1");
    engine.connect("b", "Out", "m", "In2");
    expect(units(mod)).toBe(96);
    engine.setParam("m", "level1", attenuatorPosition(0.25)); // type II until Lin is on
    expect(units(mod)).toBeCloseTo(16 + 32);
    engine.setParam("m", "level1", 0.5);
    engine.setParam("m", "lin", "on");
    expect(units(mod)).toBe(32 + 32);
    engine.setParam("m", "inv2", "on");
    expect(units(mod)).toBe(0);
  });

  test("KeyQuant's buttons and knob reach the processor", async () => {
    const mod = await engine.createModule("k", "KeyQuant");
    addSignal("a", 5 / 64);
    engine.connect("a", "Out", "k", "In");
    expect(units(mod)).toBe(5);
    engine.setParam("k", "keyC", "on");
    expect(units(mod)).toBe(8);
    engine.setParam("k", "keyG", "on");
    expect(units(mod)).toBe(3);
    engine.setParam("k", "span", 0);
    expect(units(mod)).toBe(3); // 0 is E, and G is its closest note
  });

  test("PortamentoA only heeds On while a cable is in it", async () => {
    const mod = await engine.createModule("p", "PortamentoA");
    const note = addSignal("a", 0);
    addSignal("g", 0);
    engine.connect("a", "Out", "p", "In");
    units(mod);
    note(1);
    expect(units(mod)).toBeLessThan(64);
    engine.connect("g", "Out", "p", "On");
    expect(units(mod)).toBe(64);
    note(0);
    expect(units(mod)).toBe(0);
    engine.disconnect("g", "Out", "p", "On");
    note(1);
    expect(units(mod)).toBeLessThan(64);
    engine.connect("g", "Out", "p", "On");
    engine.removeModule("g");
    units(mod);
    note(-1);
    expect(units(mod)).toBeGreaterThan(-64);
  });

  test("a removed module stops its processor", async () => {
    const mod = await engine.createModule("q", "NoteQuant");
    engine.removeModule("q");
    expect(mod.node.processor.running).toBe(false);
  });
});

describe("on the panel", () => {
  const paramsOf = async (type) => {
    const engine = new AudioEngine();
    engine.ctx = fakeContext();
    return (await engine.createModule("m", type)).params;
  };

  test("displays read as in the manual", () => {
    expect([0, 7, 12, 19, 13].map((v) => formatParam("NoteScaler", "span", v))).toEqual(["0 (Oct)", "±7 (5th)", "±12 (Oct)", "±19 (5th)", "±13"]);
    expect([0, 64].map((v) => formatParam("KeyQuant", "span", v))).toEqual(["0", "±64"]);
    expect([0, 12].map((v) => formatParam("NoteQuant", "grid", v))).toEqual(["Off", "12"]);
    expect([4.5, 32, 32.5, 64].map((v) => formatParam("PartialGen", "partialRange", v))).toEqual(["±4.5", "±32", "±32.5*", "±64*"]);
    expect([0, 64, 70, 127].map((v) => formatParam("NoteVelScal", "brkPnt", v))).toEqual(["C-1", "E4", "Bb4", "G9"]);
    expect(formatParam("NoteVelScal", "lGain", 12)).toBe("12dB");
    expect([0.00032, 0.0053, 0.138].map((v) => formatParam("Smooth", "time", v))).toEqual(["0.32ms", "5.3ms", "138ms"]);
  });

  test("Constant counts in units, and in halves with Uni", async () => {
    const params = await paramsOf("Constant");
    const uni = { ...params, unipolar: { ...params.unipolar, value: "on" } };
    const read = (p) => formatParam("Constant", "offset", shownValue("offset", p));
    expect([read(params), read(uni)]).toEqual(["0", "32"]);
    const step = (p) => ({ ...p, offset: { ...p.offset, value: stepKnob("Constant", "offset", p, 1) } });
    expect([read(step(params)), read(step(uni))]).toEqual(["1", "32.5"]);
    expect(storedValue("offset", 0.5, uni)).toBe(-63);
  });

  test("ranges move by whole semitones, and PartialGen's by half a partial", async () => {
    expect([roundParam("span", 6.6), roundParam("partialRange", 6.6), roundParam("velSens", 0.33)]).toEqual([7, 6.5, 0.33]);
    const scaler = await paramsOf("NoteScaler");
    expect(stepKnob("NoteScaler", "span", scaler, 1)).toBe(1);
    const partial = await paramsOf("PartialGen");
    expect(stepKnob("PartialGen", "partialRange", partial, -1)).toBe(63.5);
  });

  test("times turn by ratio", async () => {
    const { time } = await paramsOf("Smooth");
    expect([time.min, time.max]).toEqual([0.00032, 0.318]);
    expect(knobPosition({ ...time, value: Math.sqrt(time.min * time.max) })).toBeCloseTo(0.5);
    const glide = (await paramsOf("PortamentoB")).time;
    expect([glide.min, glide.max, glide.taper]).toEqual([0.0053, 1.355, "log"]);
  });

  test("jacks are blue, but for the yellow On and Jmp", () => {
    [["Constant", "Out", "output"], ["NoteVelScal", "Vel", "input"], ["NoteVelScal", "Note", "input"], ["ControlMixer", "In2", "input"], ["KeyQuant", "Out", "output"]]
      .forEach(([type, port, kind]) => expect([type, port, getPortSignalType(port, kind, type)]).toEqual([type, port, "control"]));
    expect(getPortSignalType("On", "input", "PortamentoA")).toBe("logic");
    expect(getPortSignalType("Jmp", "input", "PortamentoB")).toBe("logic");
  });
});
