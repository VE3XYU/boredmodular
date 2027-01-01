import AudioEngine from "./AudioEngine";
import { attenuatorPosition } from "./moduleDefs";
import { BANK_FREQS, VOWELS, bandwidthToQ, eqGainDb, ladderDb, ladderFeedback } from "./filterCurves";
import { migrateFilter } from "./patchMigration";
import { knobPosition, knobValue } from "./modulePanels";
import { RATE, loadProcessor, pitchOutput } from "./testAudio";

// What the Filter group does to a sound. The stand-in below works out the
// response of a chain of nodes at one frequency, as a complex number, from the
// formulas in the Web Audio spec.
const add = ([a, b], [c, d]) => [a + c, b + d];
const mul = ([a, b], [c, d]) => [a * c - b * d, a * d + b * c];
const div = ([a, b], [c, d]) => mul([a, b], [c / (c * c + d * d), -d / (c * c + d * d)]);

class FakeParam {
  sources = new Set();
  constructor(value) { this.value = value; }
  setValueAtTime(v) { this.value = v; }
  cancelScheduledValues() {}
  level() { return [...this.sources].reduce((sum, s) => sum + s.level(), this.value); }
}
global.AudioParam = FakeParam;

class FakeNode {
  sources = new Set();
  connect(target) { target.sources.add(this); }
  disconnect(target) { if (target) target.sources.delete(this); }
  stop() {}
  start() {}
  input(f) { return [...this.sources].reduce((sum, s) => add(sum, s.at(f)), [0, 0]); }
  at(f) { return this.input(f); }
  // A control signal: the steady level.
  level() { return [...this.sources].reduce((sum, s) => sum + s.level(), 0); }
}
class FakeGain extends FakeNode {
  gain = new FakeParam(1);
  at(f) { return mul(this.input(f), [this.gain.level(), 0]); }
  level() { return super.level() * this.gain.level(); }
}
class FakeConstant extends FakeNode {
  offset = new FakeParam(1);
  level() { return this.offset.level(); }
}
// Straight lines between the points of a table that spans -1..1.
class FakeShaper extends FakeNode {
  level() {
    const last = this.curve.length - 1;
    const at = Math.max(0, Math.min(last, ((super.level() + 1) / 2) * last));
    const i = Math.min(last - 1, Math.floor(at));
    return this.curve[i] + (at - i) * (this.curve[i + 1] - this.curve[i]);
  }
}
class FakeSource extends FakeNode {
  at() { return [1, 0]; }
}
class FakeBiquad extends FakeNode {
  type = "lowpass";
  frequency = new FakeParam(350);
  Q = new FakeParam(1);
  detune = new FakeParam(0);
  gain = new FakeParam(0);
  at(f) {
    const w0 = (2 * Math.PI * this.frequency.level() * Math.pow(2, this.detune.level() / 1200)) / RATE;
    const [cos, sin, q] = [Math.cos(w0), Math.sin(w0), this.Q.level()];
    const A = Math.pow(10, this.gain.level() / 40);
    const resonant = sin / (2 * Math.pow(10, q / 20)); // LP and HP take Q in dB
    const a = sin / (2 * q);
    const shelf = Math.SQRT2 * sin * Math.sqrt(A); // slope 1
    const c = {
      lowpass: [[(1 - cos) / 2, 1 - cos, (1 - cos) / 2], [1 + resonant, -2 * cos, 1 - resonant]],
      highpass: [[(1 + cos) / 2, -1 - cos, (1 + cos) / 2], [1 + resonant, -2 * cos, 1 - resonant]],
      bandpass: [[a, 0, -a], [1 + a, -2 * cos, 1 - a]],
      peaking: [[1 + a * A, -2 * cos, 1 - a * A], [1 + a / A, -2 * cos, 1 - a / A]],
      lowshelf: [
        [A * (A + 1 - (A - 1) * cos + shelf), 2 * A * (A - 1 - (A + 1) * cos), A * (A + 1 - (A - 1) * cos - shelf)],
        [A + 1 + (A - 1) * cos + shelf, -2 * (A - 1 + (A + 1) * cos), A + 1 + (A - 1) * cos - shelf],
      ],
      highshelf: [
        [A * (A + 1 + (A - 1) * cos + shelf), -2 * A * (A - 1 + (A + 1) * cos), A * (A + 1 + (A - 1) * cos - shelf)],
        [A + 1 - (A - 1) * cos + shelf, 2 * (A - 1 - (A + 1) * cos), A + 1 - (A - 1) * cos - shelf],
      ],
    }[this.type];
    const w = (-2 * Math.PI * f) / RATE;
    const poly = (k) => [k[0] + k[1] * Math.cos(w) + k[2] * Math.cos(2 * w), k[1] * Math.sin(w) + k[2] * Math.sin(2 * w)];
    return mul(this.input(f), div(poly(c[0]), poly(c[1])));
  }
}

let engine, worklets;
beforeEach(() => {
  worklets = [];
  global.AudioWorkletNode = class extends FakeNode {
    constructor(ctx, name, options) {
      super();
      const names = name === "pitch-processor" ? ["base", "limit"] : ["frequency", "feedback", "poles"];
      Object.assign(this, { name, options, port: { postMessage() {} }, parameters: new Map(names.map((k) => [k, new FakeParam(0)])) });
      if (name !== "pitch-processor") worklets.push(this);
    }
    connect(target, output = 0) {
      if (this.name !== "pitch-processor") return super.connect(target);
      return target.sources.add({
        level: () => pitchOutput(super.level(), { base: [this.parameters.get("base").level()], limit: [this.parameters.get("limit").level()] }, output),
      });
    }
  };
  engine = new AudioEngine();
  engine.ctx = {
    currentTime: 0,
    sampleRate: RATE,
    createGain: () => new FakeGain(),
    createConstantSource: () => new FakeConstant(),
    createBiquadFilter: () => new FakeBiquad(),
    createWaveShaper: () => new FakeShaper(),
    createAnalyser: () => Object.assign(new FakeNode(), {
      getFloatTimeDomainData(data) { data.fill(0); data[3] = -this.peak; },
    }),
  };
  const Out = new FakeSource();
  engine.modules.set("src", { id: "src", type: "Source", inputs: {}, outputs: { Out }, params: {}, _nodes: [Out] });
  const Ctl = new FakeConstant();
  engine.modules.set("ctl", { id: "ctl", type: "Source", inputs: {}, outputs: { Out: Ctl }, params: {}, _nodes: [Ctl] });
});

const add_ = async (type, params = {}) => {
  await engine.createModule("m", type);
  engine.connect("src", "Out", "m", "In");
  Object.entries(params).forEach(([k, v]) => engine.setParam("m", k, v));
  return engine.modules.get("m");
};
const db = (f, port = "Out") => 20 * Math.log10(Math.max(1e-9, Math.hypot(...engine.modules.get("m").outputs[port].at(f))));

// ─── FilterA and FilterB ────────────────────────────────────────────────────

// The processor itself, run on a sine wave.
function onePole(mode, cutoff, f, channels = 1) {
  const Processor = loadProcessor("one-pole-processor.js");
  const node = new Processor({ processorOptions: { mode } });
  const peaks = Array(channels).fill(0);
  for (let block = 0; block < 400; block++) {
    const make = (fill) => Array.from({ length: channels }, (_, c) => Float32Array.from({ length: 128 }, (_, i) => fill(block * 128 + i, c)));
    const input = make((n, c) => (c + 1) * Math.sin((2 * Math.PI * f * n) / RATE));
    const output = make(() => 0);
    node.process([input], [output], { frequency: [cutoff] });
    if (block > 200) output.forEach((ch, c) => ch.forEach((v) => { peaks[c] = Math.max(peaks[c], Math.abs(v)); }));
  }
  return { node, db: peaks.map((p, c) => 20 * Math.log10(p / (c + 1))) };
}

test.each([
  ["lowpass", 500, 500, -3.01],
  ["lowpass", 500, 50, 0],
  ["lowpass", 500, 4000, -18.1], // three octaves up at 6 dB each
  ["highpass", 500, 500, -3.01],
  ["highpass", 500, 5000, 0],
  ["highpass", 500, 62.5, -18.1],
])("the %s one-pole at %s Hz passes %s Hz at %s dB", (mode, cutoff, f, level) => {
  expect(Math.abs(onePole(mode, cutoff, f).db[0] - level)).toBeLessThan(0.3);
});

test("the one-pole keeps two channels apart and is silent with nothing patched in", () => {
  const { node, db: levels } = onePole("lowpass", 500, 500, 2);
  levels.forEach((l) => expect(l).toBeCloseTo(-3.01, 1));
  const out = [new Float32Array(128)];
  expect(node.process([[]], [out], { frequency: [500] })).toBe(true);
  expect(Math.max(...out[0])).toBe(0);
});

test.each([["FilterA", "lowpass"], ["FilterB", "highpass"]])("%s is a one-pole %s from 12 Hz to 20 kHz", async (type, mode) => {
  const mod = await add_(type);
  expect(worklets[0]).toMatchObject({ name: "one-pole-processor", options: { processorOptions: { mode } } });
  const cutoff = worklets[0].parameters.get("frequency");
  expect(cutoff.value).toBe(504);
  engine.setParam("m", "frequency", 5);
  expect(cutoff.value).toBe(12);
  engine.setParam("m", "frequency", 99999);
  expect(cutoff.value).toBe(20000);
  expect(Object.keys(mod.params)).toEqual(["frequency"]);
});

// ─── FilterD ────────────────────────────────────────────────────────────────

test("FilterD has a lowpass, a bandpass and a highpass output, each 12 dB per octave", async () => {
  await add_("FilterD", { frequency: 1000, resonance: 0 });
  expect(db(100, "LP")).toBeCloseTo(0, 0);
  expect(db(4000, "LP") - db(2000, "LP")).toBeLessThan(-10);
  expect(db(8000, "HP")).toBeCloseTo(0, 0);
  expect(db(250, "HP") - db(500, "HP")).toBeLessThan(-10);
  expect(db(1000, "BP")).toBeCloseTo(0, 1);
  expect(db(125, "BP")).toBeLessThan(-14);
  expect(db(8000, "BP")).toBeLessThan(-14);
});

test("FilterD's resonance raises the cutoff on LP and HP and narrows BP", async () => {
  await add_("FilterD", { frequency: 1000, resonance: 127 });
  expect(db(1000, "LP")).toBeCloseTo(18, 1);
  expect(db(1000, "HP")).toBeCloseTo(18, 1);
  expect(db(1000, "BP")).toBeCloseTo(0, 1);
  expect(db(500, "BP")).toBeLessThan(-20);
});

test("a cable in FilterD's modulation input moves all three outputs, by the knob's amount", async () => {
  const mod = await add_("FilterD", { frequency: 1000 });
  engine.modules.get("ctl").outputs.Out.offset.value = 12 / 64;
  engine.connect("ctl", "Out", "m", "FreqMod");
  const expectCutoffs = (hz) => mod._filters.forEach((f) => expect(f.frequency.level()).toBeCloseTo(hz, 2));
  expectCutoffs(2000);
  engine.setParam("m", "FreqModAtten", 0.5);
  expectCutoffs(1000 * Math.SQRT2);
});

describe("keyboard tracking", () => {
  const cutoff = () => engine.modules.get("m")._filters[0].frequency.level();
  const play = (note, id = "k") => engine.modules.get(id).playNote(note);
  beforeEach(async () => {
    await engine.createModule("k", "Keyboard");
    await add_("FilterD", { frequency: 1000 });
  });

  test("needs no cable: at Key the cutoff moves a semitone per key from E4", () => {
    expect(cutoff()).toBe(1000);
    play(64);
    expect(cutoff()).toBeCloseTo(1000);
    play(76);
    expect(cutoff()).toBeCloseTo(2000);
    engine.modules.get("k").releaseNote(76);
    expect(cutoff()).toBeCloseTo(2000); // held after the key is let go, for the release
  });

  test.each([[0, 1000], [0.5, 1000 * Math.SQRT2], [2, 4000]])("set to %s, an octave up gives %s Hz", (kbt, hz) => {
    play(76);
    engine.setParam("m", "kbt", kbt);
    expect(cutoff()).toBeCloseTo(hz);
  });

  test("follows the knob, the Keyboard's octave and a filter added later", async () => {
    engine.setParam("k", "octave", 1);
    play(64);
    engine.setParam("m", "frequency", 500);
    expect(cutoff()).toBeCloseTo(1000);
    await engine.createModule("late", "FilterD");
    expect(engine.modules.get("late")._filters[0].frequency.level()).toBeCloseTo(660);
  });

  test("ignores a muted Keyboard, and lets go when the Keyboard is removed", () => {
    engine.setMute("k", true);
    play(76);
    expect(cutoff()).toBe(1000);
    engine.setMute("k", false);
    play(76);
    engine.removeModule("k");
    expect(cutoff()).toBe(1000);
  });
});

// ─── Equalizers ─────────────────────────────────────────────────────────────

test("EqMid starts flat and lifts or cuts a band as wide as BW says", async () => {
  await add_("EqMid", { frequency: 1000 });
  [50, 1000, 12000].forEach((f) => expect(db(f)).toBeCloseTo(0, 3));
  engine.setParam("m", "eqGain", 18);
  expect(db(1000)).toBeCloseTo(18, 1);
  // The edges of the band are at half the gain.
  [2, 1, 0.1, 0.02].forEach((bw) => {
    engine.setParam("m", "bandwidth", bw);
    [-0.5, 0.5].forEach((half) => expect([bw, Math.abs(db(1000 * Math.pow(2, half * bw)) - 9) < 0.3]).toEqual([bw, true]));
  });
  engine.setParam("m", "eqGain", -18);
  expect(db(1000)).toBeCloseTo(-18, 1);
});

test("EqShelving lifts everything on the side Hi or Lo picks", async () => {
  await add_("EqShelving", { frequency: 1000, eqGain: 12, band: "lo" });
  expect([db(30), db(1000), db(15000)].map(Math.round)).toEqual([12, 6, 0]);
  engine.setParam("m", "band", "hi");
  expect([db(30), db(1000), db(15000)].map(Math.round)).toEqual([0, 6, 12]);
});

test.each(["EqMid", "EqShelving"])("%s: the input knob turns the sound down and B leaves out the equalizer only", async (type) => {
  await add_(type, { frequency: 1000, eqGain: 18, InAtten: 0.5 });
  const wet = db(700);
  engine.setParam("m", "bypass", "on");
  [100, 700, 1000, 9000].forEach((f) => expect(db(f)).toBeCloseTo(-6.02, 1));
  engine.setParam("m", "bypass", "off");
  expect(db(700)).toBeCloseTo(wet);
});

test("an equalizer's light reads the loudest moment at its output", async () => {
  const mod = await add_("EqMid");
  mod._meter.peak = 2.5;
  expect(mod.peakLevel()).toBeCloseTo(2.5);
});

test.each([
  [{ frequency: 1000, eqGain: 12, bandwidth: 1 }],
  [{ frequency: 400, eqGain: -9, bandwidth: 2 }],
  [{ frequency: 1000, eqGain: 12, band: "lo" }],
  [{ frequency: 1000, eqGain: -12, band: "hi" }],
])("the graph shows what the equalizer does at %j", async (values) => {
  await add_(values.band ? "EqShelving" : "EqMid", values);
  [100, 300, 700, 1000, 2000].forEach((f) => expect(Math.abs(eqGainDb(values, f) - db(f))).toBeLessThan(0.4));
});

test("a band's width in octaves becomes a Q", () => {
  expect(bandwidthToQ(1)).toBeCloseTo(Math.SQRT2);
});

// ─── FilterBank ─────────────────────────────────────────────────────────────

const setBands = (v) => BANK_FREQS.forEach((_, i) => engine.setParam("m", `band${i + 1}`, v));

test("FilterBank with every slider up is close to flat, and silent with every slider down", async () => {
  await add_("FilterBank");
  for (let f = 50; f <= 8300; f *= 1.05) expect([Math.round(f), Math.abs(db(f)) < 1.3]).toEqual([Math.round(f), true]);
  setBands(0);
  [50, 850, 5000].forEach((f) => expect(db(f)).toBeLessThan(-150));
});

test("each slider works on its own band", async () => {
  await add_("FilterBank");
  BANK_FREQS.forEach((freq, i) => {
    setBands(0);
    engine.setParam("m", `band${i + 1}`, 1);
    expect([freq, Math.abs(db(freq)) < 0.1]).toEqual([freq, true]);
    expect([freq, db(freq / 2) < -12, db(freq * 2) < -12]).toEqual([freq, true, true]);
    engine.setParam("m", `band${i + 1}`, 0.5);
    expect(db(freq)).toBeCloseTo(-6.02, 1);
    setBands(1);
    engine.setParam("m", `band${i + 1}`, 0);
    // The top two bands are printed close together, so one covers for the other.
    expect([freq, db(freq) < (freq === 8300 ? -6 : -10)]).toEqual([freq, true]);
  });
});

test("B on FilterBank passes the sound untouched, whatever the sliders say", async () => {
  await add_("FilterBank");
  setBands(0);
  engine.setParam("m", "bypass", "on");
  [20, 850, 15000].forEach((f) => expect(db(f)).toBeCloseTo(0, 6));
});

// ─── Knobs that turn by ratio ───────────────────────────────────────────────

test("frequency knobs of the new filters stand where the manual pictures them", () => {
  const twelve = (min, max, value) => Math.abs(knobPosition({ min, max, value, taper: "log" }) - 0.5) < 0.03;
  expect(twelve(12, 20000, 504)).toBe(true);
  expect(twelve(10, 15800, 330)).toBe(true);
  expect(twelve(20, 16000, 471)).toBe(true);
  const p = { min: 12, max: 20000, value: 504, taper: "log" };
  expect(knobValue(p, knobPosition(p))).toBeCloseTo(504);
  expect([knobValue(p, 0), knobValue(p, 1)].map(Math.round)).toEqual([12, 20000]);
  expect(knobPosition({ min: 0, max: 4, value: 1 })).toBe(0.25);
});

// ─── The old Filter module ──────────────────────────────────────────────────

test("a Filter in an old patch becomes a FilterE with the same settings and cables", () => {
  const old = {
    modules: [
      { id: "f", type: "Filter", x: 5, y: 6, num: 1, params: { frequency: 800, FreqModAtten: { value: 0.3 }, ResModAtten: 0.2, filterType: "notch" } },
      { id: "c", type: "FilterC", params: { FreqModAtten: 0.5 } },
    ],
    connections: [
      { fromId: "l", fromPort: "Out", toId: "f", toPort: "FreqMod", color: "#fff" },
      { fromId: "l", fromPort: "Out", toId: "f", toPort: "ResMod" },
      { fromId: "l", fromPort: "Out", toId: "c", toPort: "FreqMod" },
    ],
  };
  const { modules, connections } = migrateFilter(old);
  expect(modules).toEqual([
    { id: "f", type: "FilterE", x: 5, y: 6, num: 1, params: { frequency: 800, FreqMod1Atten: { value: 0.3 }, ResModAtten: 0.2, filterType: "notch" } },
    old.modules[1],
  ]);
  expect(connections.map((c) => c.toPort)).toEqual(["FreqMod1", "ResMod", "FreqMod"]);
  expect(migrateFilter({ modules: [{ id: "f", type: "Filter" }] }).modules[0].type).toBe("FilterE");
});

// ─── FilterF ────────────────────────────────────────────────────────────────

// Run the ladder for a while and return the second half of what comes out.
function ladder({ cutoff = 1000, feedback = 0, poles = 4, seconds = 0.5, input = () => 0, patched = true, node }) {
  const processor = node || new (loadProcessor("ladder-processor.js"))();
  const blocks = Math.ceil((seconds * RATE) / 128);
  const heard = [];
  for (let block = 0; block < blocks; block++) {
    const x = Float32Array.from({ length: 128 }, (_, i) => input(block * 128 + i));
    const out = new Float32Array(128);
    const frequency = typeof cutoff === "function" ? Float32Array.from({ length: 128 }, (_, i) => cutoff(block * 128 + i)) : [cutoff];
    processor.process([patched ? [x] : []], [[out]], { frequency, feedback: [feedback], poles: [poles] });
    if (block >= blocks / 2) heard.push(...out);
  }
  return heard;
}
const sine = (f, level = 1) => (n) => level * Math.sin((2 * Math.PI * f * n) / RATE);
const peakOf = (samples) => samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
// The part of a signal at one frequency, in dB.
const partDb = (samples, f) => {
  const [re, im] = samples.reduce(([a, b], v, n) => {
    const w = (2 * Math.PI * f * n) / RATE;
    return [a + v * Math.cos(w), b + v * Math.sin(w)];
  }, [0, 0]);
  return 20 * Math.log10((2 * Math.hypot(re, im)) / samples.length);
};
const QUIET = 0.01;
const ladderResponse = (f, options) => partDb(ladder({ ...options, input: sine(f, QUIET) }), f) - 20 * Math.log10(QUIET);

test.each([[2, 12], [3, 18], [4, 24]])("FilterF with %s poles falls by %s dB per octave", (poles, slope) => {
  expect(Math.abs(ladderResponse(100, { poles }))).toBeLessThan(0.3);
  expect(ladderResponse(8000, { poles, cutoff: 500 }) - ladderResponse(4000, { poles, cutoff: 500 })).toBeLessThan(-slope + 1);
  expect(ladderResponse(4000, { poles, cutoff: 500 }) - ladderResponse(2000, { poles, cutoff: 500 })).toBeGreaterThan(-slope - 2);
});

test.each([2, 3, 4])("FilterF's graph shows what %s poles do, with resonance and without", (poles) => {
  [0, 60, 100].forEach((resonance) => {
    [100, 500, 1000, 1500, 3000].forEach((f) => {
      const shown = ladderDb({ frequency: 1000, resonance, slope: `${poles * 6}dB` }, f);
      const heard = ladderResponse(f, { poles, feedback: ladderFeedback(resonance) });
      expect([resonance, f, Math.abs(shown - heard) < 0.7]).toEqual([resonance, f, true]);
    });
  });
});

test("FilterF whistles by itself at 127, at the cutoff, and is silent at 100", () => {
  [220, 1000, 9000].forEach((cutoff) => {
    const heard = ladder({ cutoff, feedback: ladderFeedback(127), seconds: 2, patched: false });
    expect([cutoff, peakOf(heard) > 0.2, peakOf(heard) < 1]).toEqual([cutoff, true, true]);
    expect([cutoff, partDb(heard, cutoff) > 20 * Math.log10(peakOf(heard)) - 1]).toEqual([cutoff, true]);
  });
  expect(peakOf(ladder({ feedback: ladderFeedback(100), patched: false }))).toBeLessThan(0.001);
});

test("FilterF stays inside its headroom whatever goes in", () => {
  const wild = (n) => 200 + Math.sin(n / 7) * 12000;
  [2, 3, 4].forEach((poles) => {
    const heard = ladder({ poles, cutoff: wild, feedback: ladderFeedback(127), input: (n) => (n % 97 < 48 ? 50 : -50) });
    expect(heard.every(Number.isFinite)).toBe(true);
    expect(peakOf(heard)).toBeLessThan(8);
  });
});

test("FilterF: slope, resonance, both modulation inputs, KBT and B", async () => {
  const mod = await add_("FilterF", { frequency: 1000 });
  const at = (name) => worklets[0].parameters.get(name).level();
  expect(worklets[0].name).toBe("ladder-processor");
  expect([at("frequency"), at("poles"), at("feedback")]).toEqual([1000, 4, 0]);
  engine.setParam("m", "slope", "18dB");
  engine.setParam("m", "resonance", 127);
  expect(at("poles")).toBe(3);
  engine.setParam("m", "slope", "nonsense"); // from a damaged patch file
  expect(at("poles")).toBe(4);
  expect(at("feedback")).toBeGreaterThan(4); // where a ladder starts to oscillate
  engine.modules.get("ctl").outputs.Out.offset.value = 12 / 64;
  engine.connect("ctl", "Out", "m", "FreqMod1");
  engine.connect("ctl", "Out", "m", "FreqMod2");
  engine.setParam("m", "FreqMod2Atten", 0.5);
  expect(at("frequency")).toBeCloseTo(2000 * Math.SQRT2, 2);
  engine.disconnect("ctl", "Out", "m", "FreqMod1");
  engine.disconnect("ctl", "Out", "m", "FreqMod2");
  await engine.createModule("k", "Keyboard");
  engine.modules.get("k").playNote(76);
  expect(at("frequency")).toBeCloseTo(2000);
  engine.setParam("m", "bypass", "on");
  expect([mod._bypass.wet.gain.value, mod._bypass.dry.gain.value]).toEqual([0, 1]);
});

// ─── VocalFilter ────────────────────────────────────────────────────────────

const formants = () => engine.modules.get("m")._formants.map((f) => f.frequency.level() * Math.pow(2, f.detune.level() / 1200));
const closeTo = (expected) => formants().forEach((f, i) => expect(Math.abs(f / expected[i] - 1)).toBeLessThan(0.005));

test("VocalFilter has the manual's nine vowels and starts with A, E, I and the navigator on E", async () => {
  expect(VOWELS.map((v) => v.name)).toEqual(["A", "E", "I", "O", "U", "Y", "AA", "AE", "OE"]);
  const mod = await add_("VocalFilter");
  expect(["vowel1", "vowel2", "vowel3"].map((k) => VOWELS[mod.params[k].value].name)).toEqual(["A", "E", "I"]);
  closeTo(VOWELS[1].formants);
});

test("the navigator moves the peaks from vowel to vowel, instead of mixing", async () => {
  await add_("VocalFilter");
  engine.setParam("m", "navigator", 0);
  closeTo(VOWELS[0].formants);
  engine.setParam("m", "navigator", 1);
  closeTo(VOWELS[2].formants);
  engine.setParam("m", "navigator", 0.25);
  closeTo(VOWELS[0].formants.map((f, i) => Math.sqrt(f * VOWELS[1].formants[i])));
  engine.setParam("m", "vowel1", 8);
  engine.setParam("m", "navigator", 0);
  closeTo(VOWELS[8].formants);
});

test("a cable moves the navigator, and stops at the outer vowels", async () => {
  await add_("VocalFilter");
  engine.connect("ctl", "Out", "m", "VowelMod");
  engine.modules.get("ctl").outputs.Out.offset.value = 0.5;
  closeTo(VOWELS[2].formants);
  engine.modules.get("ctl").outputs.Out.offset.value = 30;
  closeTo(VOWELS[2].formants);
  engine.modules.get("ctl").outputs.Out.offset.value = -30;
  closeTo(VOWELS[0].formants);
});

test("Freq shifts every peak by the same ratio; a cable does too, until it is pulled", async () => {
  await add_("VocalFilter");
  engine.setParam("m", "shift", 12);
  closeTo(VOWELS[1].formants.map((f) => f * 2));
  engine.setParam("m", "shift", 0);
  engine.modules.get("ctl").outputs.Out.offset.value = 12 / 64;
  engine.connect("ctl", "Out", "m", "FreqMod");
  closeTo(VOWELS[1].formants.map((f) => f * 2));
  engine.setParam("m", "FreqModAtten", attenuatorPosition(0.25));
  closeTo(VOWELS[1].formants.map((f) => f * Math.pow(2, 3 / 12)));
  engine.disconnect("ctl", "Out", "m", "FreqMod");
  closeTo(VOWELS[1].formants);
});

test("every vowel peaks at its formants, more so with more resonance", async () => {
  await add_("VocalFilter", { InAtten: 1 });
  VOWELS.forEach(({ name, formants: [f1, f2] }, i) => {
    engine.setParam("m", "vowel2", i);
    const dip = () => Math.max(db(f1), db(f2)) - db(Math.sqrt(f1 * f2));
    engine.setParam("m", "resonance", 2);
    const soft = dip();
    engine.setParam("m", "resonance", 32);
    expect([name, dip() > soft + 3]).toEqual([name, true]);
    expect([name, db(f1) < 3, db(f1) > -12]).toEqual([name, true, true]);
  });
});

test("changing vowels leaves no old nodes behind", async () => {
  const mod = await add_("VocalFilter");
  const count = mod._nodes.length;
  for (let i = 0; i < 9; i++) engine.setParam("m", "vowel3", i);
  expect(mod._nodes).toHaveLength(count);
  mod._formants.forEach((f) => expect(f.frequency.sources.size).toBe(1)); // the vowel
});
