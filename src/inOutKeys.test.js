import AudioEngine from "./AudioEngine";
import { getPortSignalType } from "./moduleDefs";
import { getModuleHeight, getPortPosition } from "./moduleLayout";
import { formatParam, isWholeParam } from "./modulePanels";
import { BLOCK, fakeContext, loadProcessor } from "./testAudio";

// KeyboardPatch, NoteDetect and KeybSplit (manual v3.0, pages 94 and 98).
const MIDI = "midi:a:0:";
let engine;
const add = async (id, type, params = {}) => {
  const mod = await engine.createModule(id, type);
  Object.entries(params).forEach(([k, v]) => engine.setParam(id, k, v));
  return mod;
};
const out = (mod, port) => mod.outputs[port].level(0);
const signal = (midi) => (midi - 64) / 64;
const midiDown = (note, velocity = 0.5) => engine.keys.down(MIDI, note, { velocity, exact: true });

beforeEach(() => {
  engine = new AudioEngine();
  engine.ctx = fakeContext();
});

// Everything a gate is told, in order.
const gateLog = (mod) => {
  const log = [];
  const { offset } = mod.outputs.Gate;
  const set = offset.setValueAtTime.bind(offset);
  offset.setValueAtTime = (v, t) => { log.push(v); set(v, t); };
  return log;
};

describe("KeyboardPatch", () => {
  let patch;
  beforeEach(async () => { patch = await add("p", "KeyboardPatch"); });

  test("sends the latest key and holds one gate until the last key is up", () => {
    const log = gateLog(patch);
    midiDown(60, 0.25);
    midiDown(67, 0.75);
    expect([out(patch, "Note"), out(patch, "Vel"), out(patch, "Gate")]).toEqual([signal(67), 0.75, 1]);
    engine.keys.up(MIDI, 67, 0.3);
    expect([out(patch, "Note"), out(patch, "RelVel"), out(patch, "Gate")]).toEqual([signal(67), 0.3, 1]);
    engine.keys.up(MIDI, 60, 0.9);
    expect([out(patch, "RelVel"), out(patch, "Gate")]).toEqual([0.3, 0]); // of the latest note only
    expect(log).toEqual([1, 0]);
  });

  test("the pedal holds the gate", () => {
    engine.keys.pedal(MIDI, true);
    midiDown(60);
    engine.keys.up(MIDI, 60);
    midiDown(60);
    engine.keys.up(MIDI, 60);
    expect(out(patch, "Gate")).toBe(1);
    engine.keys.pedal(MIDI, false);
    expect(out(patch, "Gate")).toBe(0);
  });

  test("the same note from two sources is two keys", () => {
    engine.keys.down("keys", 60);
    midiDown(60);
    engine.keys.up("keys", 60);
    expect(out(patch, "Gate")).toBe(1);
    engine.keys.up(MIDI, 60);
    expect(out(patch, "Gate")).toBe(0);
  });

  test("hears computer keys and every piano at the pitch their Keyboard plays", async () => {
    engine.keys.down("keys", 60);
    expect(out(patch, "Note")).toBe(signal(60)); // no Keyboard, no Oct
    engine.keys.up("keys", 60);
    await add("k1", "Keyboard", { octave: 1 });
    await add("k2", "Keyboard", { octave: -1 });
    engine.keys.down("keys", 60);
    expect(out(patch, "Note")).toBe(signal(72));
    engine.keys.down("piano:k2:", 60, { target: "k2" });
    expect(out(patch, "Note")).toBe(signal(48));
    midiDown(60);
    expect(out(patch, "Note")).toBe(signal(60));
  });

  test("the pitch wheel leaves it alone", () => {
    midiDown(64);
    engine.keys.bend(MIDI, 1);
    expect(out(patch, "Note")).toBe(0);
  });

  test("a key that was down before it existed does nothing", async () => {
    midiDown(60);
    const late = await add("late", "KeyboardPatch");
    engine.keys.up(MIDI, 60);
    expect([out(late, "Gate"), out(late, "RelVel")]).toEqual([0, 0]);
  });
});

describe("NoteDetect", () => {
  let detect;
  beforeEach(async () => { detect = await add("d", "NoteDetect"); });
  const all = () => ["Gate", "Vel", "RelVel"].map((p) => out(detect, p));

  test("starts at C4 and hears no other note", () => {
    expect(detect.params.note).toMatchObject({ value: 60, min: 0, max: 127 });
    midiDown(61, 0.9);
    engine.keys.up(MIDI, 61, 0.9);
    expect(all()).toEqual([0, 0, 0]);
    midiDown(60, 0.25);
    expect(all()).toEqual([1, 0.25, 0]);
    midiDown(72, 0.9);
    expect(all()).toEqual([1, 0.25, 0]);
    engine.keys.up(MIDI, 60, 0.75);
    expect(all()).toEqual([0, 0.25, 0.75]);
  });

  test("hears a computer key where Oct puts it, and lets go after Oct has moved", async () => {
    await add("k", "Keyboard", { octave: 1 });
    engine.setParam("d", "note", 72);
    engine.keys.down("keys", 60);
    expect(out(detect, "Gate")).toBe(1);
    engine.setParam("k", "octave", 0);
    engine.keys.up("keys", 60);
    expect(out(detect, "Gate")).toBe(0);
  });

  test("the pedal holds the gate, and striking the key again starts it again", () => {
    const log = gateLog(detect);
    engine.keys.pedal(MIDI, true);
    midiDown(60);
    engine.keys.up(MIDI, 60);
    expect(out(detect, "Gate")).toBe(1);
    midiDown(60);
    expect(log).toEqual([1, 0, 1]);
    engine.keys.up(MIDI, 60);
    engine.keys.pedal(MIDI, false);
    expect(out(detect, "Gate")).toBe(0);
  });

  test("turning the knob lets go of the key that was held", () => {
    midiDown(60);
    engine.setParam("d", "note", 62);
    expect(out(detect, "Gate")).toBe(0);
    engine.keys.up(MIDI, 60, 0.9);
    expect(all()).toEqual([0, 0.5, 0]);
  });
});

test("moving the knob within the same note keeps the gate", async () => {
  const detect = await add("d", "NoteDetect");
  midiDown(60);
  engine.setParam("d", "note", 60);
  expect(out(detect, "Gate")).toBe(1);
});

test("a piano key that is down ends when its Keyboard is removed, and no other key does", async () => {
  const patch = await add("p", "KeyboardPatch");
  await add("k1", "Keyboard");
  await add("k10", "Keyboard");
  engine.keys.down("piano:k1:", 60, { target: "k1" });
  engine.keys.down("piano:k10:", 62, { target: "k10" });
  engine.removeModule("k1");
  expect(out(patch, "Gate")).toBe(1);
  engine.removeModule("k10");
  expect(out(patch, "Gate")).toBe(0);
});

// Web Audio only looks at the clock every few ms, so a sequencer's messages can
// share a moment. Each strike must still reach an envelope as a rise.
describe.each(["Keyboard", "KeyboardPatch", "NoteDetect"])("fast notes on %s", (type) => {
  let edges;
  beforeEach(async () => {
    edges = [];
    const { offset } = (await add("m", type)).outputs.Gate;
    offset.setValueAtTime = (v, t) => edges.push([v, +t.toFixed(4)]);
    offset.cancelScheduledValues = (t) => { edges = edges.filter((e) => e[1] < t); };
    engine.ctx.currentTime = 1;
  });
  const up = () => engine.keys.up(MIDI, 60);

  test("a note with no length still sounds", () => {
    midiDown(60); up();
    expect(edges).toEqual([[1, 1], [0, 1.005]]);
  });
  test("a note that follows at once starts again", () => {
    midiDown(60);
    engine.ctx.currentTime = 2;
    up(); midiDown(60);
    expect(edges).toEqual([[1, 1], [0, 2], [1, 2.005]]);
    engine.ctx.currentTime = 2.001;
    up();
    expect(edges.slice(3)).toEqual([[0, 2.01]]);
  });
  test("slower notes are not delayed", () => {
    midiDown(60);
    engine.ctx.currentTime = 1.02;
    up();
    engine.ctx.currentTime = 1.04;
    midiDown(60);
    expect(edges).toEqual([[1, 1], [0, 1.02], [1, 1.04]]);
  });
});

describe("KeybSplit", () => {
  // Runs it over one block per step. A step is [note, gate, velocity].
  const split = (lower, upper, steps) => {
    const node = new (loadProcessor("split-processor.js"))();
    return steps.map((step) => {
      const outs = [0, 1, 2].map(() => [new Float32Array(BLOCK)]);
      node.process(step.map((v) => (v === null ? [] : [new Float32Array(BLOCK).fill(v)])), outs, { lower: [lower], upper: [upper] });
      return outs.map(([ch]) => ch[BLOCK - 1]);
    });
  };

  test("passes notes from Lower to Upper, both included", () => {
    const gates = [59, 60, 72, 73].map((n) => split(60, 72, [[signal(n), 1, 0.5]])[0]);
    expect(gates).toEqual([[0, 0, 0], [signal(60), 1, 0.5], [signal(72), 1, 0.5], [0, 0, 0]]);
  });

  test("keeps the last note and velocity when the gate drops or the note leaves", () => {
    const kept = [signal(60), 0, 0.5];
    expect(split(48, 72, [[signal(60), 1, 0.5], [signal(62), 0, 0.25], [signal(80), 1, 1]])).toEqual([[signal(60), 1, 0.5], kept, kept]);
  });

  test("a held gate follows a legato line in and out of the range", () => {
    expect(split(60, 72, [[signal(50), 1, 1], [signal(65), 1, 1], [signal(80), 1, 1]]).map(([, gate]) => gate)).toEqual([0, 1, 0]);
  });

  test("two splits side by side share every note out, also between semitones", () => {
    [59, 59.4, 59.5, 59.6, 60].forEach((n) => {
      const step = [[signal(n), 1, 1]];
      expect(split(0, 59, step)[0][1] + split(60, 127, step)[0][1]).toBe(1);
    });
  });

  test("any gate above 0 is high, no gate passes nothing, and so does Lower above Upper", () => {
    expect(split(0, 127, [[0, 0.1, 1]])[0][1]).toBe(1);
    expect(split(0, 127, [[0, null, 1]])[0][1]).toBe(0);
    expect(split(72, 60, [[signal(66), 1, 1]])[0][1]).toBe(0);
  });

  test("a new one passes everything a Keyboard plays, and its knobs reach the processor", async () => {
    const kbd = await add("k", "Keyboard");
    const mod = await add("s", "KeybSplit");
    [["Note", "NoteIn"], ["Gate", "GateIn"], ["Vel", "VelIn"]].forEach(([from, to]) => engine.connect("k", from, "s", to));
    const read = () => ["Note", "Gate", "Vel"].map((p) => out(mod, p));
    expect([mod.params.lower.value, mod.params.upper.value]).toEqual([0, 127]);
    kbd.playNote(127, { velocity: 0.5 });
    expect(read()).toEqual([signal(127), 1, 0.5]);
    engine.setParam("s", "upper", 126);
    expect(out(mod, "Gate")).toBe(0);
  });
});

test("panels are the size of the manual's, with notes shown by name", async () => {
  const mods = [];
  for (const type of ["KeyboardPatch", "NoteDetect", "KeybSplit"]) mods.push(await add(type, type));
  expect(mods.map((m) => getModuleHeight(m.type, m.params))).toEqual([45, 30, 45]);
  const at = (type, port, isOutput) => getPortPosition({ type, x: 0, y: 0, params: engine.modules.get(type).params }, port, isOutput);
  expect(at("KeyboardPatch", "Gate", true)).toMatchObject({ x: 110, y: 33 });
  expect(at("NoteDetect", "Vel", true)).toMatchObject({ x: 216, y: 14 });
  expect(at("KeybSplit", "GateIn", false)).toMatchObject({ x: 206, y: 21 });
  expect([formatParam("NoteDetect", "note", 60), formatParam("KeybSplit", "lower", 0), formatParam("KeybSplit", "upper", 127)]).toEqual(["C4", "C-1", "G9"]);
  expect(["note", "lower", "upper"].every(isWholeParam)).toBe(true);
});

test("jacks have the manual's colours", () => {
  const types = (type, kind, ports) => ports.map((p) => getPortSignalType(p, kind, type));
  expect(types("KeyboardPatch", "output", ["Note", "Gate", "Vel", "RelVel"])).toEqual(["control", "logic", "control", "control"]);
  expect(types("NoteDetect", "output", ["Gate", "Vel", "RelVel"])).toEqual(["logic", "control", "control"]);
  expect(types("KeybSplit", "input", ["NoteIn", "GateIn", "VelIn"])).toEqual(["control", "logic", "control"]);
  expect(types("KeybSplit", "output", ["Note", "Gate", "Vel"])).toEqual(["control", "logic", "control"]);
});
