import PolyEngine, { MODULE_COPIES } from "./PolyEngine";
import { PANELS } from "./modulePanels";
import { fakeContext } from "./testAudio";
import { E4_FREQ, noteFreq, noteSignal } from "./units";

// Several voices at once: a copy of the patch for each (v3.0 manual, page 211).
let engine;
beforeEach(() => {
  engine = new PolyEngine();
  engine.lead.ctx = fakeContext();
  engine.lead.masterGain = engine.lead.ctx.createGain();
});
const add = async (id, type, params = {}) => {
  const mod = await engine.createModule(id, type);
  Object.entries(params).forEach(([k, v]) => engine.setParam(id, k, v));
  return mod;
};
const copies = (id) => engine.voices.map((v) => v.modules.get(id));
const pitches = (id) => copies(id).map((m) => m._pitch.hz.level());
const gates = (id) => copies(id).map((m) => m.outputs.Gate.offset.level());
const press = (note) => engine.keys.down("keys", note);
const lift = (note) => engine.keys.up("keys", note);

describe("a chord", () => {
  beforeEach(async () => {
    await add("o", "MasterOsc", { frequency: E4_FREQ });
    await engine.setVoices(3);
  });

  test("each key gets a pitch of its own, without a Keyboard", () => {
    [60, 64, 67].forEach(press);
    pitches("o").forEach((hz, i) => expect(hz).toBeCloseTo(noteFreq([60, 64, 67][i]), 2));
  });

  test("starts on the notes a patch was saved with", async () => {
    engine.restOn([48, 52, 55]);
    pitches("o").forEach((hz, i) => expect(hz).toBeCloseTo(noteFreq([48, 52, 55][i]), 2));
    await engine.setVoices(1);
    await engine.setVoices(4);
    pitches("o").forEach((hz, i) => expect(hz).toBeCloseTo(noteFreq([48, 52, 55, 64][i]), 2));
  });

  test("a voice keeps its pitch when its key goes up", () => {
    press(60);
    lift(60);
    expect(pitches("o")[0]).toBeCloseTo(noteFreq(60), 2);
  });

  test("the pitch wheel moves every voice", () => {
    [60, 64, 67].forEach(press);
    engine.keys.bend("midi", 1);
    pitches("o").forEach((hz, i) => expect(hz).toBeCloseTo(noteFreq([62, 66, 69][i]), 2));
  });
});

// The original kept these when a patch was stored in the synth (v3.0 manual, page 67).
describe("the notes a patch is saved with", () => {
  beforeEach(async () => {
    await add("k", "Keyboard");
    await engine.setVoices(3);
  });
  const velocities = () => copies("k").map((m) => Math.round(m.outputs.Vel.offset.level() * 127));

  test("are none until a key is played", () => {
    expect(engine.savedNotes()).toEqual({});
  });

  test("are the last of each voice, also after the keys go up", () => {
    engine.keys.down("midi", 48, { velocity: 41 / 127, exact: true });
    engine.keys.down("midi", 52, { velocity: 52 / 127, exact: true });
    engine.keys.up("midi", 48);
    expect(engine.savedNotes()).toEqual({ restNotes: [48, 52], restVelocities: [41, 52] });
  });

  test("stay as they came where no key was played", () => {
    engine.restOn([48, 52, 55], [41, 52, 69]);
    expect(engine.savedNotes()).toEqual({ restNotes: [48, 52, 55], restVelocities: [41, 52, 69] });
    engine.keys.down("midi", 60, { velocity: 1, exact: true });
    expect(engine.savedNotes()).toEqual({ restNotes: [60, 52, 55], restVelocities: [127, 52, 69] });
  });

  test("bring back pitch and velocity, without a gate", () => {
    engine.restOn([48, 52, 55], [41, 52, 69]);
    expect(velocities()).toEqual([41, 52, 69]);
    expect(gates("k")).toEqual([0, 0, 0]);
    engine.restOn([48]); // from before velocities were saved
    expect(velocities()).toEqual([0, 0, 0]);
  });

  test("count the Keyboard's Oct, and stay in MIDI's range", () => {
    engine.setParam("k", "octave", 1);
    press(60);
    engine.keys.down("piano:k:", 120, { target: "k" });
    expect(engine.savedNotes().restNotes).toEqual([72, 127]);
  });

  test("are those of a single voice too", async () => {
    await engine.setVoices(1);
    [60, 64].forEach(press);
    expect(engine.savedNotes().restNotes).toEqual([64]);
  });

  test("are no more than the voices asked for", async () => {
    [60, 64, 67].forEach(press);
    await engine.setVoices(2);
    expect(engine.savedNotes().restNotes).toEqual([60, 64]);
  });

  test("are gone when the canvas is cleared", () => {
    press(60);
    engine.clear();
    expect(engine.savedNotes()).toEqual({});
  });
});

describe("gates", () => {
  test("Keyboard opens only the voice of its key", async () => {
    await add("k", "Keyboard");
    await engine.setVoices(3);
    press(60);
    press(64);
    expect(gates("k")).toEqual([1, 1, 0]);
    lift(60);
    expect(gates("k")).toEqual([0, 1, 0]);
  });

  test("KeyboardPatch and NoteDetect hear every key in every voice", async () => {
    await add("p", "KeyboardPatch");
    await add("d", "NoteDetect", { note: 64 });
    await engine.setVoices(2);
    press(60);
    expect([gates("p"), gates("d")]).toEqual([[1, 1], [0, 0]]);
    press(64);
    expect(copies("p").map((m) => m.outputs.Note.offset.level())).toEqual([noteSignal(64), noteSignal(64)]);
    expect(gates("d")).toEqual([1, 1]);
    lift(60);
    lift(64);
    expect([gates("p"), gates("d")]).toEqual([[0, 0], [0, 0]]);
  });

  test("a key held while the number of voices changes still ends", async () => {
    await add("k", "Keyboard");
    press(60);
    await engine.setVoices(2);
    lift(60);
    expect(gates("k")).toEqual([0, 0]);
  });

  test("with one voice, the newest key plays and the older ones do not come back", async () => {
    await add("k", "Keyboard");
    press(60);
    press(64);
    expect(copies("k")[0].outputs.Note.offset.level()).toBe(noteSignal(64));
    lift(60);
    expect(gates("k")).toEqual([1]);
    lift(64);
    expect(gates("k")).toEqual([0]);
  });
});

describe("the canvas reaches every voice", () => {
  test("a new voice is a copy of what is there", async () => {
    await add("n", "NoteSeqA");
    await add("o", "OscA", { coarse: 7 });
    await add("m", "Mixer3");
    engine.connect("o", "Out", "m", "In1");
    engine.setMute("o", true);
    engine.editPattern("n", "_pitchValues", 2, 71);
    await engine.setVoices(2);
    const [, voice] = engine.voices;
    expect(voice.connections.map(({ fromId, toId }) => [fromId, toId])).toEqual([["o", "m"]]);
    expect(voice.modules.get("o").params.coarse.value).toBe(7);
    expect(voice.modules.get("o")._muted).toBe(true);
    expect(voice.modules.get("n")._pitchValues[2]).toBe(71);
  });

  test("so do knobs, cables, mutes, patterns, new modules and removed ones", async () => {
    await add("o", "OscA");
    await add("n", "NoteSeqA");
    await engine.setVoices(3);
    await add("m", "Mixer3");
    engine.setParam("o", "coarse", 5);
    expect(engine.connect("o", "Out", "m", "In1")).toBe(true);
    engine.setMute("o", true);
    engine.editPattern("n", "_gatePattern", 3, false);
    engine.voices.forEach((v) => {
      expect(v.modules.get("o").params.coarse.value).toBe(5);
      expect(v.connections).toHaveLength(1);
      expect(v.modules.get("o")._muted).toBe(true);
      expect(v.modules.get("n")._gatePattern[3]).toBe(false);
    });
    engine.disconnect("o", "Out", "m", "In1");
    engine.removeModule("m");
    engine.voices.forEach((v) => {
      expect(v.connections).toHaveLength(0);
      expect([...v.modules.keys()]).toEqual(["o", "n"]);
    });
    expect(engine.connect("o", "Out", "m", "In1")).toBe(false);
  });

  test("lights and steps show the voice played last", async () => {
    await add("k", "Keyboard");
    await engine.setVoices(2);
    press(60);
    press(64);
    expect(engine.modules).toBe(engine.voices[1].modules);
    await engine.setVoices(1);
    expect(engine.modules).toBe(engine.voices[0].modules);
  });
});

describe("how many voices", () => {
  const told = [];
  beforeEach(() => {
    told.length = 0;
    engine.onVoices = (v) => told.push(v);
  });

  test("between 1 and 32, and one after clearing", async () => {
    await add("o", "OscA");
    await engine.setVoices(99);
    expect(engine.voiceCount).toEqual({ requested: 32, current: 32 });
    await engine.setVoices(-4);
    expect(engine.voiceCount).toEqual({ requested: 1, current: 1 });
    await engine.setVoices(3);
    expect(told[told.length - 1]).toEqual({ requested: 3, current: 3 });
    engine.clear();
    expect(engine.voiceCount).toEqual({ requested: 1, current: 1 });
    expect(engine.voices).toHaveLength(1);
  });

  test("a heavy patch gets as many as fit, and more again once it is lighter", async () => {
    for (let i = 0; i < 50; i += 1) await add(`c${i}`, "Constant");
    await engine.setVoices(8);
    expect(engine.voiceCount).toEqual({ requested: 8, current: MODULE_COPIES / 50 });
    await add("one more", "Constant");
    await engine.settled();
    expect(engine.voiceCount.current).toBe(3);
    for (let i = 0; i < 30; i += 1) engine.removeModule(`c${i}`);
    await engine.settled();
    expect(engine.voiceCount.current).toBe(8);
  });

  test("a patch with a common area stays at one, until that is gone", async () => {
    await add("o", "OscA");
    await add("p", "PolyAreaIn");
    await engine.setVoices(4);
    expect(engine.voiceCount).toEqual({ requested: 4, current: 1 });
    engine.removeModule("p");
    await engine.settled();
    expect(engine.voiceCount.current).toBe(4);
    await engine.createModule("c", "Chorus", { common: true });
    await engine.settled();
    expect(engine.voiceCount.current).toBe(1);
  });

  test("a voice that goes takes nothing with it that the others use", async () => {
    await add("k", "Keyboard");
    await add("a", "AudioIn");
    await engine.setVoices(2);
    const stop = jest.spyOn(engine.mic, "stop");
    engine.keys.down("piano:k:", 60, { target: "k" });
    await engine.setVoices(1);
    expect(stop).not.toHaveBeenCalled();
    expect(gates("k")).toEqual([1]);
  });
});

describe("LFOs", () => {
  const MONO = ["LFOA", "LFOB", "LFO", "LFOSlvA", "ClkRndGen", "PatternGen"];
  const drivenBy = (out) => out.sources.map((s) => s.node);

  test.each(MONO)("%s: Mono makes one of all voices, and is on the panel", async (type) => {
    await add("l", type);
    await engine.setVoices(3);
    const [first, ...others] = copies("l");
    others.forEach((m) => expect(drivenBy(m.outputNode)).toEqual([m.node]));
    engine.setParam("l", "mono", "on");
    others.forEach((m) => expect(drivenBy(m.outputNode)).toEqual([first.node]));
    expect(drivenBy(first.outputNode)).toEqual([first.node]);
    engine.setParam("l", "mono", "off");
    others.forEach((m) => expect(drivenBy(m.outputNode)).toEqual([m.node]));
    expect(PANELS[type].buttons.find((b) => b.key === "mono").toggle).toEqual(["off", "on"]);
  });

  test("a voice added later joins a Mono LFO", async () => {
    await add("l", "LFOA", { mono: "on" });
    await engine.setVoices(2);
    const [first, second] = copies("l");
    expect(drivenBy(second.outputNode)).toEqual([first.node]);
  });

  test("a voice with a Mono LFO can go, and the lead's plays on", async () => {
    await add("l", "LFOA", { mono: "on" });
    await engine.setVoices(3);
    engine.keys.down("keys", 60);
    engine.keys.down("keys", 64);
    engine.keys.down("keys", 67);
    await engine.setVoices(2);
    const [first, second] = copies("l");
    expect(engine.modules.get("l")).toBeDefined();
    expect(drivenBy(second.outputNode)).toEqual([first.node]);
    engine.removeModule("l");
    expect(engine.modules.size).toBe(0);
  });

  test("a Mono one is restarted or clocked by any voice", async () => {
    await add("l", "LFOA", { mono: "on" });
    await add("k", "Keyboard");
    await engine.setVoices(2);
    engine.connect("k", "Gate", "l", "Rst");
    press(60);
    lift(60);
    press(64); // the second voice's
    expect(copies("l")[0].inputs.Rst.level()).toBe(1);
  });

  test("without Mono the voices start at different points", async () => {
    jest.spyOn(Math, "random").mockReturnValue(0.25);
    await add("l", "LFOA");
    await engine.setVoices(2);
    const [first, second] = copies("l").map((m) => m.node.level(0));
    jest.restoreAllMocks();
    expect(Math.abs(first)).toBeLessThan(0.05); // a sine at its start
    expect(second).toBeGreaterThan(0.95); // a quarter further on
  });
});
