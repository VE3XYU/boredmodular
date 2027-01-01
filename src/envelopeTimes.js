// ─── Envelope times ─────────────────────────────────────────────────────────
// The original's 128 positions of a time knob, in seconds. It showed them
// rounded; where two read the same (13 ms, 1.1 s) these are spread to fit between
// their neighbours. The manual's pictures and its range (v3.0, page 130) agree.

const ENVELOPE_TIMES = [
  0.0005, 0.0007, 0.001, 0.0013, 0.0015, 0.0018, 0.0021, 0.0023, 0.0026, 0.0029, 0.0032, 0.0035, 0.0039, 0.0042, 0.0046, 0.0049,
  0.0053, 0.0057, 0.0061, 0.0066, 0.007, 0.0075, 0.008, 0.0085, 0.0091, 0.0097, 0.01, 0.011, 0.012, 0.0127, 0.0134, 0.014,
  0.015, 0.016, 0.017, 0.019, 0.02, 0.021, 0.023, 0.024, 0.026, 0.028, 0.03, 0.032, 0.035, 0.037, 0.04, 0.043,
  0.047, 0.051, 0.055, 0.059, 0.064, 0.069, 0.075, 0.081, 0.088, 0.095, 0.103, 0.112, 0.122, 0.132, 0.143, 0.156,
  0.17, 0.185, 0.201, 0.219, 0.238, 0.26, 0.283, 0.308, 0.336, 0.367, 0.4, 0.436, 0.476, 0.52, 0.567, 0.619,
  0.676, 0.738, 0.806, 0.881, 0.962, 1.05, 1.15, 1.3, 1.4, 1.5, 1.6, 1.8, 2, 2.1, 2.3, 2.6,
  2.8, 3.1, 3.3, 3.7, 4, 4.4, 4.8, 5.2, 5.7, 6.3, 6.8, 7.5, 8.2, 9, 9.8, 10.7,
  11.7, 12.8, 14, 15.3, 16.8, 18.3, 20.1, 21.9, 24, 26.3, 28.7, 31.4, 34.4, 37.6, 41.1, 45,
];
const LAST = ENVELOPE_TIMES.length - 1;

// A knob can stop between two positions. `at` is how far it is turned, 0 to 1.
function timeAt(at) {
  const position = Math.max(0, Math.min(1, at)) * LAST;
  const i = Math.min(LAST - 1, Math.floor(position + 1e-9));
  const between = Math.max(0, position - i);
  return ENVELOPE_TIMES[i] * Math.pow(ENVELOPE_TIMES[i + 1] / ENVELOPE_TIMES[i], between);
}

function timePosition(time) {
  if (!(time > ENVELOPE_TIMES[0])) return 0;
  const above = ENVELOPE_TIMES.findIndex((t) => t >= time);
  if (above < 0) return 1;
  const [from, to] = [ENVELOPE_TIMES[above - 1], ENVELOPE_TIMES[above]];
  return (above - 1 + Math.log(time / from) / Math.log(to / from)) / LAST;
}

// The next of the 128 positions up or down.
function stepTime(time, dir) {
  const position = timePosition(time) * LAST;
  const next = dir > 0 ? Math.floor(position + 1e-6) + 1 : Math.ceil(position - 1e-6) - 1;
  return ENVELOPE_TIMES[Math.max(0, Math.min(LAST, next))];
}

// The level part of the way (t, 0 to 1) through a stage, as in
// envelope-processor.js. Used to draw it.
const FLOOR = 0.001;
const FALL = 3.3;
const fall = (t) => (Math.exp(-FALL * t) - Math.exp(-FALL)) / (1 - Math.exp(-FALL));
function shapeAt(curve, from, to, t) {
  if (t >= 1) return to;
  if (curve === "exp") {
    if (to < from) return to + (from - to) * fall(t);
    const start = Math.max(from, FLOOR);
    return start * Math.pow(Math.max(to, FLOOR) / start, t);
  }
  if (curve === "log") return to > from ? to - (to - from) * Math.pow(FLOOR, t) : from - (from - to) * Math.pow(FLOOR, 1 - t);
  return from + (to - from) * t;
}

export { ENVELOPE_TIMES, shapeAt, stepTime, timeAt, timePosition };
