import AudioEngine from "./AudioEngine";
import { fakeContext } from "./testAudio";

// Every oscillator peaks at full level, 1. SpectralOsc adds partials on top of
// its first one, so it has to turn itself down as the shape brings them in.
let engine;
let osc;
beforeEach(async () => {
  engine = new AudioEngine();
  engine.ctx = fakeContext();
  engine.masterGain = engine.ctx.createGain();
  osc = await engine.createModule("osc", "SpectralOsc");
  engine.setParam("osc", "level", 1);
});

// The highest point of one period, from how loud each partial leaves the module.
const through = (node) => node.gain.level() * (node === osc.outputNode ? 1 : [...node.targets].reduce((sum, next) => sum + through(next), 0));
function peak() {
  const levels = osc._partials.map(({ gain }) => through(gain));
  const wave = Array.from({ length: 4096 }, (_, i) => levels.reduce((sum, level, n) => sum + level * Math.sin((2 * Math.PI * (n + 1) * i) / 4096), 0));
  return Math.max(...wave.map(Math.abs));
}

describe.each(["all", "odd"])("with %s partials", (mode) => {
  beforeEach(() => engine.setParam("osc", "partialsMode", mode));

  test.each([0, 0.1, 0.25, 0.4, 0.6, 0.8, 1])("a shape of %d peaks at full level", (shape) => {
    engine.setParam("osc", "spectralShape", shape);
    expect(peak()).toBeGreaterThan(0.9);
    expect(peak()).toBeLessThan(1.01);
  });

  test.each([-2, -0.5, 0.3, 2])("so does a shape moved by %d at ShapeMod", async (signal) => {
    await engine.createModule("ctl", "Constant");
    engine.setParam("ctl", "offset", signal * 64);
    engine.connect("ctl", "Out", "osc", "ShapeMod");
    expect(peak()).toBeGreaterThan(0.9);
    expect(peak()).toBeLessThan(1.01);
  });
});

test("the shape still sets how strong the upper partials are", () => {
  const second = (shape) => {
    engine.setParam("osc", "spectralShape", shape);
    return through(osc._partials[1].gain) / through(osc._partials[0].gain);
  };
  expect(second(0)).toBeCloseTo(0, 6);
  expect(second(0.5)).toBeCloseTo(0.5 / Math.SQRT2, 2);
  expect(second(1)).toBeCloseTo(1 / Math.SQRT2, 2);
});

test("Odd leaves the even partials out", () => {
  engine.setParam("osc", "partialsMode", "odd");
  expect(osc._partials.map(({ gain }) => through(gain) > 0)).toEqual([true, false, true, false, true, false, true, false]);
});
