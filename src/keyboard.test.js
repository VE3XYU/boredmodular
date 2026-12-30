import AudioEngine from "./AudioEngine";
import { getModuleHeight, getPortPosition } from "./moduleLayout";
import { MODULE_DEFS, getPortColor } from "./moduleDefs";
import { isWholeParam } from "./modulePanels";
import { fakeContext } from "./testAudio";

// Keys reach a Keyboard through the tracker, from the computer or from MIDI.
const MIDI = "midi:a:0";
let engine, kbd;
const add = async (id, type, params = {}) => {
  const mod = await engine.createModule(id, type);
  Object.entries(params).forEach(([k, v]) => engine.setParam(id, k, v));
  return mod;
};
const out = (port, mod = kbd) => mod.outputs[port].level(0);
const note = (midi) => (midi - 64) / 64;

beforeEach(async () => {
  engine = new AudioEngine();
  engine.ctx = fakeContext();
  kbd = await add("k", "Keyboard");
});

test("a computer key plays with the Keyboard's octave, a MIDI key at its own pitch", () => {
  engine.setParam("k", "octave", 1);
  engine.keys.down("keys", 60);
  expect(out("Note")).toBeCloseTo(note(72));
  engine.keys.down(MIDI, 60, { velocity: 0.25, exact: true });
  expect(out("Note")).toBeCloseTo(note(60));
  expect(out("Vel")).toBeCloseTo(0.25);
});

test("Rel Vel is 0 until a key is let go, and stays until the next", () => {
  expect(out("RelVel")).toBe(0);
  engine.keys.down(MIDI, 60);
  engine.keys.up(MIDI, 60, 0.75);
  expect(out("RelVel")).toBe(0.75);
  engine.keys.down(MIDI, 62);
  expect(out("RelVel")).toBe(0.75);
});

test("only the newest key ends the note, whichever source it came from", () => {
  engine.keys.down("keys", 60);
  engine.keys.down(MIDI, 60, { exact: true });
  engine.keys.up("keys", 60);
  engine.ctx.currentTime = 1;
  expect(out("Gate")).toBe(1);
  engine.keys.up(MIDI, 60);
  expect(out("Gate")).toBe(0);
});

test("the pedal keeps the gate up; Rel Vel follows the key", () => {
  engine.keys.pedal(MIDI, true);
  engine.keys.down(MIDI, 60);
  engine.keys.up(MIDI, 60, 0.5);
  expect([out("Gate"), out("RelVel")]).toEqual([1, 0.5]);
  engine.keys.pedal(MIDI, false);
  expect(out("Gate")).toBe(0);
});

test("a key for one Keyboard leaves the others alone", async () => {
  const other = await add("k2", "Keyboard");
  engine.keys.down("piano:k", 60, { target: "k" });
  expect([out("Gate"), out("Gate", other)]).toEqual([1, 0]);
});

describe("pitch bend", () => {
  test("moves Note by up to 2 semitones, or what Bend says", () => {
    engine.keys.down(MIDI, 64, { exact: true });
    engine.keys.bend(MIDI, -1);
    expect(out("Note") * 64).toBeCloseTo(-2);
    engine.setParam("k", "bend", 24);
    expect(out("Note") * 64).toBeCloseTo(-24);
    engine.keys.bend(MIDI, 0);
    expect(out("Note") * 64).toBeCloseTo(0);
  });

  const kbt = () => engine._keyboardSignal().level(0) * 64;

  test("moves everything on KBT, by the range of the Keyboard that was played", async () => {
    await add("k2", "Keyboard", { bend: 12 });
    engine.keys.down("piano:k2", 64, { target: "k2" });
    engine.keys.bend(MIDI, 1);
    expect(kbt()).toBeCloseTo(12);
  });

  test("moves KBT when no key has been played, as over a sequencer", () => {
    engine.keys.bend(MIDI, 1);
    expect(kbt()).toBeCloseTo(2);
  });

  test("before any key, comes from the first Keyboard that is not muted", async () => {
    await add("k2", "Keyboard", { bend: 12 });
    engine.setMute("k", true);
    engine.keys.bend(MIDI, 1);
    expect(kbt()).toBeCloseTo(12);
  });

  test("of a muted Keyboard does not move KBT, and without one it does", () => {
    engine.keys.bend(MIDI, 1);
    engine.setMute("k", true);
    expect(kbt()).toBeCloseTo(0);
    engine.setMute("k", false);
    expect(kbt()).toBeCloseTo(2);
    engine.setParam("k", "bend", 12);
    engine.removeModule("k");
    expect(kbt()).toBeCloseTo(2);
  });

  test("reaches a Keyboard added while the wheel is held", async () => {
    engine.keys.bend(MIDI, 1);
    expect(out("Note", await add("k2", "Keyboard")) * 64).toBeCloseTo(2);
  });
});

test("keys pressed before there is any sound do no harm", () => {
  const silent = new AudioEngine();
  silent.keys.down("keys", 60);
  silent.keys.bend(MIDI, 1);
  silent.keys.up("keys", 60);
});

test("Rel Vel sits where the manual has it, and Bend is a whole number that fits in the space there was", () => {
  expect(getPortPosition({ type: "Keyboard", x: 0, y: 0, params: kbd.params }, "RelVel", true)).toMatchObject({ x: 244, y: 14 });
  expect(getModuleHeight("Keyboard", kbd.params)).toBe(75); // or it would cover its neighbour in saved patches
  expect(MODULE_DEFS.Keyboard.outputs).toEqual(["Note", "Gate", "Vel", "RelVel"]);
  expect(getPortColor("RelVel", "output", "Keyboard")).toBe(getPortColor("Vel", "output", "Keyboard"));
  expect(kbd.params.bend).toMatchObject({ value: 2, min: 0, max: 24 });
  expect(isWholeParam("bend")).toBe(true);
});
