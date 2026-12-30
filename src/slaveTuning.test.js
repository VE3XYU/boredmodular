import AudioEngine from "./AudioEngine";
import { formatParam, shownValue, tuneTo } from "./modulePanels";
import { fakeContext } from "./testAudio";

// What a slave's display says, from its three tuning params.
const p = (params) => Object.fromEntries(Object.entries({ partials: 1, detune: 0, fine: 0, ...params }).map(([k, value]) => [k, { value }]));
const reads = (params) => formatParam("OscSlvD", "partials", shownValue("partials", p(params)));

test.each([
  [{}, "1:1"],
  [{ fine: 3.125 }, "x1.002"], // 4 of 128 steps
  [{ fine: -3.125 }, "x0.998"],
  [{ fine: 0.78125 }, "x1.000"], // one step off is already not 1:1
  [{ detune: 12 }, "2:1"],
  [{ detune: -24 }, "1:4"],
  [{ detune: 7 }, "x1.498"],
  [{ detune: 19, fine: 2.34375 }, "3:1"], // the nearest step to it
  [{ partials: 2, detune: 7 }, "x2.997"], // from an older patch
])("%o reads %s", (params, text) => {
  expect(reads(params)).toBe(text);
});

test("a ratio picked with the arrows or typed sets Detune and Fine to it", () => {
  [1, 2, 3, 7, 32, 1 / 3, 1 / 32, 1.002, 0.0243, 39.152].forEach((ratio) => {
    const params = tuneTo("partials", ratio);
    expect(params.partials).toBe(1);
    expect(Number.isInteger(params.detune)).toBe(true);
    expect(Math.abs(params.fine)).toBeLessThanOrEqual(50);
    expect(shownValue("partials", p(params)) / ratio).toBeCloseTo(1, 6);
  });
  expect(tuneTo("tune3", 5)).toEqual({ tune3: 5, fine3: 0 });
});

test("OscSineBank's displays count its Fine knobs too", () => {
  const params = { tune2: { value: 1 }, fine2: { value: 3.125 } };
  expect(formatParam("OscSineBank", "tune2", shownValue("tune2", params))).toBe("x1.002");
});

test("a slave LFO's ratio has three decimals below 1, as the original shows it", () => {
  expect(formatParam("LFOSlvC", "speed", Math.pow(2, -33 / 12), { unit: { value: "ratio" }, speed: { value: 31 } })).toBe("x0.149");
});

test.each(["OscSlvA", "OscSlvB", "OscSlvC", "OscSlvD", "OscSlvE", "OscSlvFM"])("%s: Detune reaches the manual's 64 semitones", async (type) => {
  const engine = new AudioEngine();
  engine.ctx = fakeContext();
  const mod = await engine.createModule("m", type);
  expect(mod.params.detune).toMatchObject({ min: -64, max: 64 });
});
