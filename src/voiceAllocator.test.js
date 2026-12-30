import { createVoiceAllocator } from "./voiceAllocator";

// Which voice plays a key (v3.0 manual, page 43).
let voices;
const play = (note, count = 3) => voices.take(`keys ${note}`, note, count);
const lift = (note) => voices.release(`keys ${note}`);
beforeEach(() => { voices = createVoiceAllocator(); });

test("a chord gets a voice for each key", () => {
  expect([60, 64, 67].map((n) => play(n))).toEqual([0, 1, 2]);
});

test("a free voice is used before a held one, the one free longest first", () => {
  [60, 64, 67].forEach((n) => play(n));
  lift(67);
  lift(60);
  expect(play(72)).toBe(2);
  expect(play(74)).toBe(0);
});

test("one key again and again goes round the voices, so its tails ring out", () => {
  const used = [1, 2, 3, 4].map(() => {
    const voice = play(60);
    lift(60);
    return voice;
  });
  expect(used).toEqual([0, 1, 2, 0]);
});

test("with none free, the oldest note goes, but never the lowest", () => {
  [48, 64, 67].forEach((n) => play(n));
  expect(play(72)).toBe(1); // 48 is older, and the lowest
  expect(play(74)).toBe(2);
  expect(play(76)).toBe(1);
});

test("a new lowest note takes over that protection", () => {
  [60, 64, 67].forEach((n) => play(n));
  expect(play(48)).toBe(0); // 60 was the lowest until now
  expect(play(72)).toBe(1);
});

test("a note that lost its voice does not free another's", () => {
  [48, 64, 67].forEach((n) => play(n));
  play(72); // takes 64's
  lift(64);
  expect(play(74)).toBe(2); // 67 is the oldest; nothing was free
});

test("a key that sounds already keeps its voice", () => {
  [60, 64].forEach((n) => play(n));
  expect(play(60)).toBe(0);
});

test("after a reset every voice is free", () => {
  [60, 64, 67].forEach((n) => play(n));
  voices.reset();
  expect(play(72)).toBe(0);
});
