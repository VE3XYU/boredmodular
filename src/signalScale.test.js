import { BLOCK, loadProcessor } from "./testAudio";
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

test("a note's signal and frequency agree", () => {
  expect(noteSignal(64)).toBe(0);
  expect(noteSignal(127)).toBeCloseTo(63 / 64);
  expect(noteFreq(69)).toBeCloseTo(440);
  expect(noteFreq(64)).toBeCloseTo(E4_FREQ);
});
