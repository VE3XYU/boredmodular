import AudioEngine from "./AudioEngine";
import { masterRate } from "./lfoRates";
import { clockInto, BLOCK, fakeContext, loadProcessor } from "./testAudio";
import { E4_FREQ, noteFreq, noteSignal } from "./units";

// One scale for every signal: 1 is 64 units, and at a pitch input one unit is a
// semitone from E4 (docs/SIGNALS.md).

function block(input, { base, limit }) {
  const Processor = loadProcessor("pitch-processor.js");
  const outputs = [[new Float32Array(BLOCK)], [new Float32Array(BLOCK)]];
  expect(new Processor().process([input ? [input] : []], outputs, { base: [base], limit: [limit] })).toBe(true);
  return outputs.map(([channel]) => channel);
}
const run = (signal, params) => block(signal === null ? null : new Float32Array(BLOCK).fill(signal), params).map((c) => c[BLOCK - 1]);

test.each([
  [0, 440, 1, 440],
  [12 / 64, 440, 1, 880],
  [-24 / 64, 440, 1, 110],
  [1.5, 100, 1, 100 * 2 ** (64 / 12)], // held at 64 semitones
  [-1.5, 100, 2, 100 * 2 ** (-96 / 12)], // filters go to 128
])("signal %s on %s Hz, limit %s, gives %s Hz", (signal, base, limit, hz) => {
  const [out, pitch] = run(signal, { base, limit });
  expect(out / hz).toBeCloseTo(1, 4);
  expect(pitch).toBeCloseTo((12 * Math.log2(hz / E4_FREQ)) / 64, 4);
});

test("with nothing patched in it holds its base", () => {
  expect(run(null, { base: 440, limit: 1 })[0]).toBeCloseTo(440, 2);
});

test("follows a signal that changes inside a block", () => {
  const ramp = Float32Array.from({ length: BLOCK }, (_, i) => ((12 / 64) * i) / (BLOCK - 1));
  const [hz] = block(ramp, { base: 440, limit: 1 });
  expect(hz[0]).toBeCloseTo(440, 2);
  expect(hz[BLOCK - 1]).toBeCloseTo(880, 2);
  hz.forEach((v, i) => { if (i) expect(v).toBeGreaterThan(hz[i - 1]); });
});

test("stops running when its module is removed", async () => {
  const osc = await engine.createModule("m", "OscB");
  const { processor } = osc._pitch.node;
  const alive = () => processor.process([[]], [[new Float32Array(BLOCK)], [new Float32Array(BLOCK)]], { base: [440], limit: [1] });
  expect(alive()).toBe(true);
  engine.removeModule("m");
  expect(alive()).toBe(false);
});

test("a note's signal and frequency agree", () => {
  expect(noteSignal(64)).toBe(0);
  expect(noteSignal(127)).toBeCloseTo(63 / 64);
  expect(noteFreq(69)).toBeCloseTo(440);
  expect(noteFreq(64)).toBeCloseTo(E4_FREQ);
});

// ─── What a full signal does at each input ──────────────────────────────────

let engine;
beforeEach(() => {
  engine = new AudioEngine();
  engine.ctx = fakeContext();
});
const addSignal = (id, value) => {
  const Out = engine.ctx.createConstantSource();
  Out.offset.value = value;
  engine.modules.set(id, { id, type: "Source", inputs: {}, outputs: { Out }, params: {}, _nodes: [Out] });
};
const patched = async (type, port, value, params = {}) => {
  const mod = await engine.createModule("m", type);
  Object.entries(params).forEach(([k, v]) => engine.setParam("m", k, v));
  addSignal("cv", value);
  expect(engine.connect("cv", "Out", "m", port)).toBe(true);
  return mod;
};
const UP = 2 ** (64 / 12);

const cutoffs = {
  FilterC: (m) => m._filters.map((f) => f.frequency.level()),
  FilterD: (m) => m._filters.map((f) => f.frequency.level()),
  FilterE: (m) => [m._filter1, m._filter2].map((f) => f.frequency.level()),
  FilterF: (m) => [m._pitch.hz.level()],
};
const FILTER_PORTS = [["FilterC", "FreqMod"], ["FilterD", "FreqMod"], ["FilterE", "FreqMod1"], ["FilterE", "FreqMod2"], ["FilterF", "FreqMod1"], ["FilterF", "FreqMod2"]];
test.each(FILTER_PORTS)("%s %s: a full signal moves every cutoff in the module 64 semitones", async (type, port) => {
  const mod = await patched(type, port, 1, { frequency: 100 });
  cutoffs[type](mod).forEach((f) => expect(f / (100 * UP)).toBeCloseTo(1, 4));
  engine.setParam("m", "frequency", 200);
  cutoffs[type](mod).forEach((f) => expect(f / (200 * UP)).toBeCloseTo(1, 4));
  engine.setParam("m", port + "Atten", 0);
  cutoffs[type](mod).forEach((f) => expect(f).toBeCloseTo(200, 2));
});

test("FilterE follows its inputs at 24 dB too", async () => {
  const mod = await patched("FilterE", "FreqMod1", 12 / 64, { frequency: 100, slope: "24dB" });
  cutoffs.FilterE(mod).forEach((f) => expect(f).toBeCloseTo(200, 2));
});

test("keyboard tracking and a cable together stop at 128 semitones", async () => {
  const mod = await patched("FilterD", "FreqMod", 1.5, { frequency: 10, kbt: 2 });
  const kbd = await engine.createModule("kbd", "Keyboard");
  kbd.playNote(88); // 24 above E4, tracked twice over: 48. With the cable, 144
  cutoffs.FilterD(mod).forEach((f) => expect(f / (10 * 2 ** (128 / 12))).toBeCloseTo(1, 4));
});

test("a full signal at LFOA RateMod moves the rate 64 semitones, in its range", async () => {
  const mod = await patched("LFOA", "RateMod", 1, { speed: 20, range: "lo" });
  expect(mod.node.parameters.get("frequency").level() / (masterRate(20, "lo") * UP)).toBeCloseTo(1, 4);
});

test.each([
  ["Panner", "PanMod", (m) => [m.node.pan], 2],
  ["FilterE", "ResMod", (m) => [m._filter1.Q, m._filter2.Q], 18 - 20 * Math.log10(Math.SQRT1_2)],
  ["FilterC", "ResMod", (m) => [m._filters[0].Q, m._filters[2].Q], 18 - 20 * Math.log10(Math.SQRT1_2)],
  ["ShortDelay", "TimeMod", (m) => [m._delay.delayTime], 0.00265],
])("%s %s: a full signal is the knob's whole travel", async (type, port, params, travel) => {
  const mod = await patched(type, port, 1);
  params(mod).forEach((p) => expect(p.level() - p.value).toBeCloseTo(travel, 6));
  engine.setParam("m", port + "Atten", 0.5);
  params(mod).forEach((p) => expect(p.level() - p.value).toBeCloseTo(travel / 2, 6));
});

test("VocalFilter FreqMod: a full signal shifts the formants 64 semitones", async () => {
  const mod = await patched("VocalFilter", "FreqMod", 1);
  mod._formants.forEach((f) => expect(f.detune.level()).toBeCloseTo(6400, 3));
});

test.each(["LFO", "LFOA", "RandomGen"])("%s sends full level until Amt is turned down", async (type) => {
  const mod = await engine.createModule("m", type);
  expect(mod.params.amount).toMatchObject({ value: 1, min: 0, max: 1 });
  expect(mod.outputs.Out.gain.value).toBe(1);
});

test("a CtrlSeq step at 64 sends a full signal", async () => {
  const seq = await engine.createModule("m", "CtrlSeq");
  engine.restoreInternalState(seq, { values: [64, -32] });
  const tick = clockInto(engine, seq);
  tick();
  expect(seq.outputs.Out.level()).toBe(1);
  tick();
  expect(seq.outputs.Out.level()).toBe(-0.5);
});
