// ─── Compressor and Expander ────────────────────────────────────────────────
// What they do to a steady level, in dB, where 0 dB is full level (64 units).
// dynamics-processor.js does the same to the sound; the panel graphs draw this.
// A threshold, limiter or gate at the end of its range is Off.

const THRESHOLD_OFF = 12; // Compressor's threshold and limiter
const EXPANDER_OFF = -84; // Expander's threshold and gate

// The original's 67 ratios, with bigger steps further up. 80 is n:1.
const RATIO_RANGES = [[10, 20, 1], [22, 50, 2], [55, 100, 5], [110, 200, 10], [220, 500, 20], [550, 800, 50]]; // in tenths
const RATIOS = RATIO_RANGES.flatMap(([from, to, step]) => Array.from({ length: (to - from) / step + 1 }, (_, i) => (from + i * step) / 10));

const ratioAt = (at) => RATIOS[Math.round(Math.max(0, Math.min(1, at)) * (RATIOS.length - 1))];
const ratioIndex = (ratio) => RATIOS.reduce((best, r, i) => (Math.abs(r - ratio) < Math.abs(RATIOS[best] - ratio) ? i : best), 0);
const nearestRatio = (ratio) => RATIOS[ratioIndex(ratio)];
const stepRatioTable = (ratio, dir) => RATIOS[Math.max(0, Math.min(RATIOS.length - 1, ratioIndex(ratio) + dir))];
const ratioKnob = (ratio) => ratioIndex(ratio) / (RATIOS.length - 1);

// Above the threshold the level rises more slowly. Everything is then raised so
// that a sound at the reference level keeps its level.
function compressorOut(level, { threshold, ratio, reference, limiter }) {
  let out = level;
  if (threshold < THRESHOLD_OFF) {
    if (level > threshold) out = threshold + (level - threshold) / ratio;
    out += Math.max(0, reference - threshold) * (1 - 1 / ratio);
  }
  return limiter < THRESHOLD_OFF ? Math.min(limiter, out) : out;
}

function expanderOut(level, { threshold, ratio, gateLevel }) {
  if (gateLevel > EXPANDER_OFF && level < gateLevel) return -Infinity;
  if (threshold > EXPANDER_OFF && level < threshold) return threshold - (threshold - level) * ratio;
  return level;
}

export { EXPANDER_OFF, RATIOS, THRESHOLD_OFF, compressorOut, expanderOut, nearestRatio, ratioAt, ratioKnob, stepRatioTable };
