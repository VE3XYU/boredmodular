import AudioEngine from "./AudioEngine";
import { PITCH_VERSION, migratePitch } from "./patchMigration";

// A signal at a Pitch input modulates the oscillator's own tuning in semitones;
// it does not replace it (v3.0 manual, pages 34 and 36). E4 is 0 units.
class FakeParam {
  value = 0;
  setValueAtTime(v) { this.value = v; }
  linearRampToValueAtTime(v) { this.value = v; }
  exponentialRampToValueAtTime(v) { this.value = v; }
  cancelScheduledValues() {}
}
class FakeNode {
  constructor() {
    ["frequency", "gain", "offset", "Q", "detune", "pulseWidth", "waveform"].forEach((k) => { this[k] = new FakeParam(); });
    this.context = { currentTime: 0 };
    this.parameters = { get: (k) => this[k] };
  }
  connect() {}
  disconnect() {}
  start() {}
  stop() {}
}
const node = () => new FakeNode();
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);
const E4 = hz(64);

let engine;
beforeEach(() => {
  global.AudioParam = FakeParam;
  global.AudioWorkletNode = FakeNode;
  engine = new AudioEngine();
  engine.ctx = {
    currentTime: 0, sampleRate: 8,
    createGain: node, createConstantSource: node, createOscillator: node, createBiquadFilter: node, createBufferSource: node,
    createBuffer: () => ({ getChannelData: () => new Float32Array(16) }),
  };
});

// What each oscillator actually sounds at.
const sounding = {
  OscA: (m) => m.node.frequency.value,
  OscB: (m) => m.node.frequency.value,
  OscC: (m) => m.node.frequency.value,
  SpectralOsc: (m) => m._freqSrc.offset.value,
  FormantOsc: (m) => m.node.frequency.value,
  MasterOsc: (m) => m.node.offset.value,
};
const PORTS = Object.keys(sounding).flatMap((type) => (type === "OscC" ? ["PitchMod"] : ["Pitch1", "Pitch2"]).map((port) => [type, port]));

const addSeq = async (id, notes) => {
  const seq = await engine.createModule(id, "NoteSeqA");
  notes.forEach((n, i) => { seq._pitchValues[i] = n; });
  return seq;
};

describe.each(PORTS)("a note into %s %s", (type, port) => {
  let osc, seq;
  const freq = () => sounding[type](osc);
  beforeEach(async () => {
    osc = await engine.createModule("osc", type);
    seq = await addSeq("seq", [41, 43, 64]);
    expect(engine.connect("seq", "Note", "osc", port)).toBe(true);
    seq.clockTick();
  });

  test("plays in tune on a new oscillator", () => {
    expect(freq()).toBeCloseTo(hz(41), 3);
  });

  test("still lets coarse move the pitch, now and on the notes after", () => {
    engine.setParam("osc", "coarse", -12);
    expect(freq()).toBeCloseTo(hz(29), 3);
    seq.clockTick();
    expect(freq()).toBeCloseTo(hz(31), 3);
  });

  test("still lets fine and the pitch display move the pitch", () => {
    engine.setParam("osc", "fine", 50);
    seq.clockTick();
    expect(freq()).toBeCloseTo(hz(43.5), 3);
    engine.setParam("osc", "fine", 0);
    engine.setParam("osc", "frequency", 220);
    seq.clockTick(); // E4 is 0 units, so the oscillator sounds at its own pitch
    expect(freq()).toBeCloseTo(220, 3);
  });

  test("is scaled by the input's knob", () => {
    engine.setParam("osc", port + "Atten", 0.5); // type II: a quarter of the way
    expect(freq()).toBeCloseTo(hz(64 - 23 / 4), 3);
    engine.setParam("osc", port + "Atten", 0);
    expect(freq()).toBeCloseTo(E4, 3);
  });

  test("lets go when the cable is removed", () => {
    engine.setParam("osc", "coarse", 3);
    engine.disconnect("seq", "Note", "osc", port);
    expect(freq()).toBeCloseTo(hz(67), 3);
  });
});

test("a keyboard note adds to the oscillator's tuning too", async () => {
  const osc = await engine.createModule("osc", "OscB");
  const kbd = await engine.createModule("kbd", "Keyboard");
  engine.connect("kbd", "Note", "osc", "Pitch1");
  engine.setParam("osc", "coarse", -12);
  kbd.playNote(60);
  expect(osc.node.frequency.value).toBeCloseTo(hz(48), 3);
});

test("two notes add up, to no more than 64 semitones either way", async () => {
  const osc = await engine.createModule("osc", "OscA");
  const a = await addSeq("a", [67, 127]);
  const b = await addSeq("b", [68, 127]);
  engine.connect("a", "Note", "osc", "Pitch1");
  engine.connect("b", "Note", "osc", "Pitch2");
  a.clockTick(); b.clockTick();
  expect(osc.node.frequency.value).toBeCloseTo(hz(71), 3);
  a.clockTick(); b.clockTick();
  expect(osc.node.frequency.value).toBeCloseTo(hz(128), 1);
});

test("slaves follow the master's coarse knob while a note is held", async () => {
  await engine.createModule("mst", "MasterOsc");
  const slave = await engine.createModule("slv", "OscSlvC");
  const seq = await addSeq("seq", [57]);
  engine.connect("mst", "Slv", "slv", "Mst");
  engine.connect("seq", "Note", "mst", "Pitch1");
  seq.clockTick();
  engine.setParam("mst", "coarse", -12);
  expect(slave.node.frequency.value).toBeCloseTo(hz(45), 3);
});

test.each([["PercOsc", "frequency"], ["DrumSynth", "masterPitch"]])("a note transposes %s from its own pitch", async (type, key) => {
  const drum = await engine.createModule("drum", type);
  const seq = await addSeq("seq", [76]);
  engine.setParam("drum", key, 100);
  engine.connect("seq", "Note", "drum", "PitchMod");
  engine.connect("seq", "Gate", "drum", "Trig");
  seq.clockTick();
  expect(drum.node.frequency.value).toBeCloseTo(200, 3);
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
