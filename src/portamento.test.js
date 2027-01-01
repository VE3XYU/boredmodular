import PolyEngine from "./PolyEngine";
import { portamentoTime } from "./portamento";
import { fakeContext } from "./testAudio";
import { noteSignal } from "./units";

// The patch's own portamento, and the pitch wheel's range (v3.0 manual, pages 57,
// 58 and 84).
let engine;
beforeEach(async () => {
  engine = new PolyEngine();
  engine.lead.ctx = fakeContext();
  engine.lead.masterGain = engine.lead.ctx.createGain();
  await engine.createModule("o", "MasterOsc");
});
const press = (note) => engine.keys.down("keys", note);
const lift = (note) => engine.keys.up("keys", note);
const KBT = () => engine.lead._keyboard.offset;
// How long the last change takes: 99% of the way in this many seconds.
const slide = (param) => (param.glide ?? 0) * Math.log(100);

test("the time goes from off through the Portamento modules' range", () => {
  expect(portamentoTime(0)).toBe(0);
  expect(portamentoTime(1)).toBeCloseTo(0.0053, 3);
  expect(portamentoTime(127)).toBeCloseTo(1.355, 6);
  for (let t = 1; t < 127; t++) expect(portamentoTime(t + 1)).toBeGreaterThan(portamentoTime(t));
});

test("without it a note is there at once", () => {
  [60, 72].forEach(press);
  expect(KBT().value).toBe(noteSignal(72));
  expect(slide(KBT())).toBe(0);
});

test("Normal slides to every new note, in KBT and in the Keyboard's Note", async () => {
  const kbd = await engine.createModule("k", "Keyboard");
  engine.setPortamento({ time: 90, auto: false });
  press(60);
  lift(60);
  press(72);
  [KBT(), kbd.outputs.Note.offset].forEach((param) => {
    expect(param.value).toBe(noteSignal(72));
    expect(slide(param)).toBeCloseTo(portamentoTime(90), 6);
  });
});

test("Auto slides only while another key is down", () => {
  engine.setPortamento({ time: 90, auto: true });
  press(60);
  expect(slide(KBT())).toBe(0);
  press(72);
  expect(slide(KBT())).toBeCloseTo(portamentoTime(90), 6);
  [60, 72].forEach(lift);
  press(64);
  expect(slide(KBT())).toBe(0);
});

test("a key the pedal holds does not make the next one legato", () => {
  engine.setPortamento({ time: 90, auto: true });
  engine.keys.pedal("keys", true);
  press(60);
  lift(60);
  press(72);
  expect(slide(KBT())).toBe(0);
});

test("it works with one voice only, and comes back when there is one again", async () => {
  engine.setPortamento({ time: 90, auto: false });
  await engine.setVoices(2);
  press(60);
  expect(slide(KBT())).toBe(0);
  await engine.setVoices(1);
  press(62);
  expect(slide(KBT())).toBeCloseTo(portamentoTime(90), 6);
});

test("the notes a patch opens on are there at once", () => {
  engine.setPortamento({ time: 90, auto: false });
  engine.restOn([50]);
  expect(slide(KBT())).toBe(0);
});

test("the settings are saved unless they are the plain ones, and go when the canvas is cleared", () => {
  expect(engine.savedPlaying()).toEqual({});
  engine.setPortamento({ time: 40, auto: true });
  engine.setBendRange(7);
  expect(engine.savedPlaying()).toEqual({ portamento: { time: 40, auto: true }, bendRange: 7 });
  engine.clear();
  expect(engine.savedPlaying()).toEqual({});
});

test.each([[undefined, { time: 0, auto: false }], [{ time: 999, auto: "yes" }, { time: 127, auto: false }], [{ time: "x", auto: true }, { time: 0, auto: true }], [{ time: 3.4 }, { time: 3, auto: false }]])("settings of %j from a file are read as %j", (given, read) => {
  engine.setPortamento(given);
  expect(engine.portamento).toEqual(read);
});

describe("the pitch wheel's range", () => {
  const bent = () => engine.voices.map((v) => v._keyboardBend.offset.value * 64);

  test("moves KBT in every voice, new ones too, and a Keyboard's own Bend goes before it", async () => {
    engine.keys.bend("keys", 1);
    expect(bent()).toEqual([2]);
    engine.setBendRange(12);
    expect(bent()).toEqual([12]);
    await engine.setVoices(3);
    expect(bent()).toEqual([12, 12, 12]);
    await engine.createModule("k", "Keyboard");
    expect(bent()).toEqual([2, 2, 2]);
  });

  test.each([[undefined, 2], ["x", 2], [99, 24], [-3, 0]])("%s from a file is read as %s", (given, semitones) => {
    engine.keys.bend("keys", 1);
    engine.setBendRange(given);
    expect(bent()).toEqual([semitones]);
  });
});
