import AudioEngine from "./AudioEngine";
import { BLOCK, RATE, fakeContext, loadProcessor } from "./testAudio";

function noise(pink, seconds) {
  const Processor = loadProcessor("noise-processor.js");
  const node = new Processor();
  const out = new Float32Array(Math.ceil((seconds * RATE) / BLOCK) * BLOCK);
  for (let i = 0; i < out.length; i += BLOCK) expect(node.process([], [[out.subarray(i, i + BLOCK)]], { pink: [pink] })).toBe(true);
  return out;
}
const mean = (x, f) => x.reduce((sum, v, i) => sum + f(v, i), 0) / x.length;

test("noise never plays the same stretch again", () => {
  [0, 1].forEach((pink) => {
    const x = noise(pink, 5);
    // It used to be a loop of 2 seconds.
    const lag = 2 * RATE;
    const head = x.slice(0, 2 * RATE);
    expect(Math.abs(mean(head, (v, i) => v * x[i + lag])) / mean(head, (v) => v * v)).toBeLessThan(0.05);
  });
});

test("white fills the whole scale evenly, and pink is darker", () => {
  const [white, pink] = [0, 1].map((p) => noise(p, 2));
  expect(Math.sqrt(mean(white, (v) => v * v))).toBeCloseTo(1 / Math.sqrt(3), 2);
  expect(Math.max(...white.slice(0, 40000))).toBeLessThanOrEqual(1);
  // How much of it is in the steps from sample to sample.
  const bright = (x) => mean(x, (v, i) => (i ? (v - x[i - 1]) ** 2 : 0)) / mean(x, (v) => v * v);
  expect(bright(white)).toBeCloseTo(2, 1);
  expect(bright(pink)).toBeLessThan(0.5);
});

test("the Color buttons choose which one a Noise makes", async () => {
  const engine = new AudioEngine();
  engine.ctx = fakeContext();
  const mod = await engine.createModule("n", "Noise");
  const pink = () => mod.node.parameters.get("pink").value;
  expect(pink()).toBe(0);
  engine.setParam("n", "color", "pink");
  expect(pink()).toBe(1);
  engine.setParam("n", "color", "white");
  expect(pink()).toBe(0);
  expect(mod.outputs.Out.gain.value).toBe(0.3);
});
