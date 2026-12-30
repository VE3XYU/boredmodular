// ─── LFO rates ──────────────────────────────────────────────────────────────
// A rate knob has the original's 128 positions, 0 to 127, and in Hi and Lo each
// is a semitone. That is how the manual's figures fit together (v3.0, pages 118
// to 123): 392 Hz is 127 semitones above 0.26 Hz, and 24.4 Hz above 62.9 seconds.
// Sub counts in even steps of 1/699 Hz instead, which gives 699 and 5.46 seconds.

const fastest = (range) => (range === "hi" ? 392 : 24.4); // anything unknown counts as Lo
const SUB_STEP = 1 / 699;
const CENTRE = 64;

const masterRate = (position, range) => (
  range === "sub" ? (position + 1) * SUB_STEP : fastest(range) * Math.pow(2, (position - 127) / 12)
);
const positionOf = (hz, range) => (
  range === "sub" ? hz / SUB_STEP - 1 : 127 + 12 * Math.log2(hz / fastest(range))
);

// A slave's knob is a ratio to its master, 0.025 to 38. Without a master it runs
// as a master in Lo would.
const slaveRatio = (position) => Math.pow(2, (position - CENTRE) / 12);
const ratioPosition = (ratio) => CENTRE + 12 * Math.log2(ratio);

// RndPulsGen: how many pulses a second, on average. The manual gives no figures.
const pulseRate = (density) => 0.25 * Math.pow(2, density / 16);

export { masterRate, positionOf, pulseRate, ratioPosition, slaveRatio };
