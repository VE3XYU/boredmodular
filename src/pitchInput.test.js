import AudioEngine from "./AudioEngine";
import { attenuatorPosition } from "./moduleDefs";
import { PITCH_VERSION, migratePitch } from "./patchMigration";
import { clockInto, fakeContext } from "./testAudio";
import { E4_FREQ as E4, noteFreq as hz } from "./units";

// A signal at a Pitch input modulates the oscillator's own tuning in semitones;
// it does not replace it (v3.0 manual, pages 34 and 36). E4 is 0 units.
let engine;
beforeEach(() => {
  engine = new AudioEngine();
  engine.ctx = fakeContext();
});

// What each oscillator actually sounds at.
const native = (m) => m.node.frequency.level();
const sounding = {
  OscA: (m) => m.node.parameters.get("frequency").level(),
  OscB: native,
  OscC: native,
  SpectralOsc: native, // its first partial
  FormantOsc: native,
  MasterOsc: (m) => m._pitch.hz.level(),
};
const PORTS = Object.keys(sounding).flatMap((type) => (type === "OscC" ? ["PitchMod"] : ["Pitch1", "Pitch2"]).map((port) => [type, port]));

const addSeq = async (id, notes) => {
  const seq = await engine.createModule(id, "NoteSeqA");
  engine.restoreInternalState(seq, { pitchValues: notes });
  return { tick: clockInto(engine, seq) };
};
// A module that sends a steady signal.
const addSignal = (id, value) => {
  const Out = engine.ctx.createConstantSource();
  Out.offset.value = value;
  engine.modules.set(id, { id, type: "Source", inputs: {}, outputs: { Out }, params: {}, _nodes: [Out] });
};

describe.each(PORTS)("a note into %s %s", (type, port) => {
  let osc, seq;
  const freq = () => sounding[type](osc);
  beforeEach(async () => {
    osc = await engine.createModule("osc", type);
    seq = await addSeq("seq", [41, 43, 64]);
    expect(engine.connect("seq", "Note", "osc", port)).toBe(true);
    seq.tick();
  });

  test("plays in tune on a new oscillator", () => {
    expect(freq()).toBeCloseTo(hz(41), 2);
  });

  test("still lets coarse move the pitch, now and on the notes after", () => {
    engine.setParam("osc", "coarse", -12);
    expect(freq()).toBeCloseTo(hz(29), 2);
    seq.tick();
    expect(freq()).toBeCloseTo(hz(31), 2);
  });

  test("still lets fine and the pitch display move the pitch", () => {
    engine.setParam("osc", "fine", 50);
    seq.tick();
    expect(freq()).toBeCloseTo(hz(43.5), 2);
    engine.setParam("osc", "fine", 0);
    engine.setParam("osc", "frequency", 220);
    seq.tick(); // E4 is 0 units, so the oscillator sounds at its own pitch
    expect(freq()).toBeCloseTo(220, 2);
  });

  test("is scaled by the input's knob", () => {
    engine.setParam("osc", port + "Atten", attenuatorPosition(0.25));
    expect(freq()).toBeCloseTo(hz(64 - 23 / 4), 2);
    engine.setParam("osc", port + "Atten", 0);
    expect(freq()).toBeCloseTo(E4, 2);
  });

  test("lets go when the cable is removed", () => {
    engine.setParam("osc", "coarse", 3);
    engine.disconnect("seq", "Note", "osc", port);
    expect(freq()).toBeCloseTo(hz(67), 2);
  });
});

test("a keyboard note adds to the oscillator's tuning too", async () => {
  const osc = await engine.createModule("osc", "OscB");
  const kbd = await engine.createModule("kbd", "Keyboard");
  engine.setParam("osc", "kbt", 0); // or the keys would count twice
  engine.connect("kbd", "Note", "osc", "Pitch1");
  expect(native(osc)).toBeCloseTo(E4, 2); // nothing played yet
  engine.setParam("osc", "coarse", -12);
  kbd.playNote(60);
  expect(native(osc)).toBeCloseTo(hz(48), 2);
});

test("two notes add up, to no more than 64 semitones either way", async () => {
  const osc = await engine.createModule("osc", "OscA");
  const a = await addSeq("a", [67, 127]);
  const b = await addSeq("b", [68, 127]);
  engine.connect("a", "Note", "osc", "Pitch1");
  engine.connect("b", "Note", "osc", "Pitch2");
  a.tick(); b.tick();
  expect(sounding.OscA(osc)).toBeCloseTo(hz(71), 2);
  a.tick(); b.tick();
  expect(sounding.OscA(osc) / hz(128)).toBeCloseTo(1, 4);
});

test("a note through LevAdd transposes", async () => {
  const osc = await engine.createModule("osc", "OscB");
  await engine.createModule("add", "LevAdd");
  const seq = await addSeq("seq", [64]);
  engine.setParam("add", "unipolar", "off");
  engine.setParam("add", "offset", 12);
  engine.connect("seq", "Note", "add", "In");
  engine.connect("add", "Out", "osc", "Pitch1");
  seq.tick();
  expect(native(osc)).toBeCloseTo(hz(76), 2);
});

test.each([[1, 128], [attenuatorPosition(0.25), 80]])("a full signal with the input's knob at %s moves the pitch to note %s", async (knob, note) => {
  const osc = await engine.createModule("osc", "OscB");
  addSignal("lfo", 1);
  engine.connect("lfo", "Out", "osc", "Pitch1");
  engine.setParam("osc", "Pitch1Atten", knob);
  expect(native(osc) / hz(note)).toBeCloseTo(1, 4);
});

test("FM depth does not grow with the note", async () => {
  const osc = await engine.createModule("osc", "OscB");
  const seq = await addSeq("seq", [64, 76]);
  addSignal("mod", 1);
  engine.connect("seq", "Note", "osc", "Pitch1");
  engine.connect("mod", "Out", "osc", "FmMod");
  engine.setParam("osc", "fmDepth", 1000 * attenuatorPosition(0.25)); // 250 Hz
  [64, 76].forEach((note) => {
    seq.tick();
    expect(native(osc)).toBeCloseTo(hz(note) + 250, 2);
  });
});

test.each([["PercOsc", "frequency"], ["DrumSynth", "masterPitch"]])("a note transposes %s from its own pitch", async (type, key) => {
  const drum = await engine.createModule("drum", type);
  const seq = await addSeq("seq", [76]);
  engine.setParam("drum", key, 100);
  engine.connect("seq", "Note", "drum", "PitchMod");
  engine.connect("seq", "Gate", "drum", "Trig");
  seq.tick();
  expect(native(drum)).toBeCloseTo(200, 2);
});

test("DrumSynth's second oscillator keeps its ratio to the first", async () => {
  const drum = await engine.createModule("drum", "DrumSynth");
  engine.setParam("drum", "masterPitch", 100);
  engine.setParam("drum", "slaveRatio", 2.5);
  addSignal("cv", 12 / 64);
  engine.connect("cv", "Out", "drum", "PitchMod");
  expect(drum._slaveOsc.frequency.level()).toBeCloseTo(500, 2);
});

test("PercOsc's fine knob is in cents", async () => {
  const drum = await engine.createModule("drum", "PercOsc");
  engine.setParam("drum", "frequency", 440);
  engine.setParam("drum", "fine", 50);
  expect(native(drum)).toBeCloseTo(hz(69.5), 2);
});

describe("a slave", () => {
  const slaveFreq = (id = "slv") => {
    const m = engine.modules.get(id);
    return (m.node.frequency || m.node.parameters.get("frequency")).level();
  };
  beforeEach(() => engine.createModule("mst", "MasterOsc"));

  test.each(["OscSlvA", "OscSlvB", "OscSlvC", "OscSlvD", "OscSlvE", "OscSlvFM"])("%s follows a signal at its master's pitch input", async (type) => {
    await engine.createModule("slv", type);
    addSignal("lfo", 12 / 64);
    engine.connect("mst", "Slv", "slv", "Mst");
    engine.connect("lfo", "Out", "mst", "Pitch1");
    expect(slaveFreq()).toBeCloseTo(hz(76), 2);
  });

  test("follows the master's coarse knob while a note is held", async () => {
    await engine.createModule("slv", "OscSlvC");
    const seq = await addSeq("seq", [57]);
    engine.connect("mst", "Slv", "slv", "Mst");
    engine.connect("seq", "Note", "mst", "Pitch1");
    seq.tick();
    engine.setParam("mst", "coarse", -12);
    expect(slaveFreq()).toBeCloseTo(hz(45), 2);
  });

  test("keeps its own partials, detune and fine on top", async () => {
    await engine.createModule("slv", "OscSlvC");
    engine.connect("mst", "Slv", "slv", "Mst");
    engine.setParam("slv", "partials", 2);
    engine.setParam("slv", "detune", 7);
    engine.setParam("slv", "fine", 50);
    expect(slaveFreq()).toBeCloseTo(hz(64 + 12 + 7.5), 2);
  });

  test("OscSineBank keeps each partial's ratio", async () => {
    const bank = await engine.createModule("bank", "OscSineBank");
    engine.setParam("mst", "frequency", 110);
    engine.connect("mst", "Slv", "bank", "Mst");
    const freqs = () => bank._oscs.map((o) => o.parameters.get("frequency").level());
    freqs().forEach((f, i) => expect(f).toBeCloseTo(110 * (i + 1), 2));
    engine.setParam("bank", "tune2", 3);
    engine.setParam("bank", "fine2", 50);
    expect(freqs()[1]).toBeCloseTo(330 * 2 ** (0.5 / 12), 2);
  });

  test("rests at E4 without a master, and goes back there when its master is removed", async () => {
    await engine.createModule("slv", "OscSlvC");
    expect(slaveFreq()).toBeCloseTo(E4, 2);
    engine.setParam("mst", "frequency", 110);
    engine.connect("mst", "Slv", "slv", "Mst");
    expect(slaveFreq()).toBeCloseTo(110, 2);
    engine.removeModule("mst");
    expect(slaveFreq()).toBeCloseTo(E4, 2);
  });

  test("does not move when its master is muted", async () => {
    await engine.createModule("slv", "OscSlvC");
    engine.setParam("mst", "frequency", 110);
    engine.setMute("mst", true);
    engine.connect("mst", "Slv", "slv", "Mst");
    expect(slaveFreq()).toBeCloseTo(110, 2);
    engine.setMute("mst", false);
    engine.setMute("mst", true);
    expect(slaveFreq()).toBeCloseTo(110, 2);
  });

  test("lets go when the cable is pulled", async () => {
    await engine.createModule("slv", "OscSlvC");
    engine.setParam("mst", "frequency", 110);
    engine.connect("mst", "Slv", "slv", "Mst");
    engine.disconnect("mst", "Slv", "slv", "Mst");
    expect(slaveFreq()).toBeCloseTo(E4, 2);
  });

  test("only takes a grey cable, and a grey cable fits nothing else", async () => {
    await engine.createModule("slv", "OscSlvC");
    await engine.createModule("osc", "OscB");
    expect(engine.connect("osc", "Out", "slv", "Mst")).toBe(false);
    expect(engine.connect("mst", "Slv", "osc", "Pitch1")).toBe(false);
    expect(engine.connections).toEqual([]);
  });
});

describe("patches saved before notes added to the tuning", () => {
  const old = {
    modules: [
      { id: "mod_1", type: "Keyboard", params: {} },
      { id: "mod_2", type: "OscB", params: { frequency: { value: 220 }, coarse: { value: -12 } } },
      { id: "mod_3", type: "OscC", params: { frequency: 110 } },
      { id: "mod_4", type: "FormantOsc" },
      { id: "mod_5", type: "OscA", params: {} },
      { id: "mod_6", type: "OscA", params: { frequency: 330 } },
    ],
    connections: [
      { fromId: "mod_1", fromPort: "Note", toId: "mod_2", toPort: "PitchMod1" },
      { fromId: "mod_1", fromPort: "Note", toId: "mod_3", toPort: "PitchMod" },
      { fromId: "mod_1", fromPort: "Vel", toId: "mod_6", toPort: "Pitch1" },
    ],
  };
  const freqs = (patch) => patch.modules.slice(1).map((m) => m.params.frequency);

  test("stay in tune: played oscillators move to E4, the rest keep their pitch", () => {
    const now = migratePitch(old);
    expect(freqs(now)).toEqual([E4, E4, 150, 220, 330]);
    expect(now.modules[1].params.coarse).toEqual({ value: -12 });
  });

  test("a patch saved since is left alone", () => {
    const patch = { ...old, pitchVersion: PITCH_VERSION };
    expect(migratePitch(patch)).toBe(patch);
  });
});
