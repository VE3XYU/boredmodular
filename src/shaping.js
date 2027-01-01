// ─── Transfer functions ─────────────────────────────────────────────────────
// What the shaping modules do to one sample, on the engine's scale: 1 is full
// level (+64 units in the manual). The engine builds its waveshaper tables from
// these and the panel graphs draw them, so what is seen is what is heard.
// `amount` is a knob's travel, 0 to 1.

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Overdrive amplifies into a soft curve. The gain and the curve are fitted to
// the manual's graph, drawn at 12 o'clock; at 0 the signal passes unchanged.
const driveGain = (amount) => 1 / (1 - 0.9 * amount);
const driveBlend = (amount) => Math.min(1, 2 * amount);
// What the soft curve adds to a straight one.
const driveBend = (v) => 0.5 * (v - v * v * v);
function overdrive(x, amount) {
  const v = clamp(x * driveGain(amount), -1, 1);
  return v + driveBlend(amount) * driveBend(v);
}

// WaveWrapper amplifies, and folds back whatever passes full level. By 9 at
// 12 o'clock, counted from the manual's graph.
const wrapGain = (amount) => 1 + 16 * amount;
function fold(v) {
  const at = (((v + 1) % 4) + 4) % 4;
  return at < 2 ? at - 1 : 3 - at;
}

// Quantizer keeps the top bits of a sample and drops the rest.
const QUANTIZER_OFF = 13; // the step above 12 bits
function quantize(x, bits) {
  const step = Math.pow(2, 1 - bits);
  return clamp(Math.floor(x / step) * step, -1, 1 - step);
}

// ─── Panel graphs ───────────────────────────────────────────────────────────
// Corner points of the line for inputs from -1 to 1.

const clipLine = (limit, sym) => (sym ? [[-1, -limit], [-limit, -limit], [limit, limit], [1, limit]] : [[-1, -1], [limit, limit], [1, limit]]);

const DRIVE_STEPS = 80;
const overdriveLine = (amount) =>
  Array.from({ length: DRIVE_STEPS + 1 }, (_, i) => (2 * i) / DRIVE_STEPS - 1).map((x) => [x, overdrive(x, amount)]);

function wrapLine(amount) {
  const gain = wrapGain(amount);
  const corners = [];
  for (let v = 1; v < gain; v += 2) corners.push(v / gain);
  const xs = [-1, ...corners.map((x) => -x).reverse(), ...corners, 1];
  return xs.map((x) => [x, fold(x * gain)]);
}

// ─── SpectralOsc ────────────────────────────────────────────────────────────

const PARTIALS = 8;
const PEAK_STEPS = 64; // the peak is worked out at this many shapes, and read between them
const rolloff = (n) => 1 / Math.sqrt(n);

// How high the wave reaches with every partial above the first at `shape`.
function findPeak(shape, oddOnly) {
  const points = 1024;
  let peak = 1; // the first partial alone
  for (let i = 0; i < points; i++) {
    let sum = 0;
    for (let n = 1; n <= PARTIALS; n += oddOnly ? 2 : 1) sum += (n === 1 ? 1 : shape) * rolloff(n) * Math.sin((2 * Math.PI * n * i) / points);
    peak = Math.max(peak, Math.abs(sum));
  }
  return peak;
}
const peaks = {};
function spectralPeak(shape, mode) {
  peaks[mode] = peaks[mode] || Array.from({ length: PEAK_STEPS + 1 }, (_, i) => findPeak(i / PEAK_STEPS, mode === "odd"));
  const at = shape * PEAK_STEPS;
  const low = Math.min(PEAK_STEPS - 1, Math.floor(at));
  return peaks[mode][low] + (at - low) * (peaks[mode][low + 1] - peaks[mode][low]);
}

export { QUANTIZER_OFF, clipLine, driveBend, driveBlend, driveGain, fold, overdriveLine, quantize, wrapGain, wrapLine, PARTIALS, rolloff, spectralPeak };
