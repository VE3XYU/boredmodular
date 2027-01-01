// The LFO group. `kind` picks one; each is a function that takes one sample from
// its inputs and gives the output. 1 is 64 units. Above 0 is high. `start` is how
// far along its cycle a wave begins, 0 to 1.

const COLORED_STEP = 0.5; // 32 units, the furthest a colored value moves at once
const LOW_DELTA = 0.125;
const PATTERNS = 128 * 128;

const rising = () => {
  let before = false;
  return (now) => {
    const rose = now && !before;
    before = now;
    return rose;
  };
};

// Folds a value back in at the ends, so that none is more likely than another.
const reflect = (v, low, high) => (v > high ? 2 * high - v : v < low ? 2 * low - v : v);
const white = () => Math.random() * 2 - 1;
const near = (v) => reflect(v + white() * COLORED_STEP, -1, 1);

// Always the same number from 0 to 1 for the same pattern and step.
const fixedRandom = (pattern, step) => {
  let h = Math.imul(pattern * 128 + step + 1, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const patternLevel = (pattern, step, low) => {
  if (!low) return fixedRandom(pattern, step);
  let level = fixedRandom(pattern, 0);
  for (let i = 1; i <= step; i++) level = reflect(level + (fixedRandom(pattern, i) * 2 - 1) * LOW_DELTA, 0, 1);
  return level;
};

// `t` is how far along the cycle is, 0 to 1.
const WAVES = [
  (t) => Math.sin(2 * Math.PI * t),
  (t) => 1 - Math.abs(((t + 0.25) % 1) * 4 - 2),
  (t) => 2 * t - 1,
  (t) => 1 - 2 * t,
  (t, width) => (t < width ? 1 : -1),
];

const KINDS = {
  // Rst, and a signal that moves the pulse width.
  wave(start) {
    const reset = rising();
    let t = start;
    return (rst, pw, _, step, { wave, phase, width }) => {
      if (reset(rst > 0)) t = 0;
      const out = WAVES[wave]((t + phase) % 1, Math.max(0.01, Math.min(0.99, width + pw)));
      t = (((t + step) % 1) + 1) % 1; // a rate below 0 runs it backwards
      return out;
    };
  },

  RndStepGen() {
    let t = 0;
    let level = white();
    return (a, b, c, step) => {
      const out = level;
      t += Math.abs(step);
      if (t >= 1) {
        t %= 1;
        level = near(level);
      }
      return out;
    };
  },

  RandomGen() {
    let t = 0;
    let from = white();
    let to = white();
    return (a, b, c, step) => {
      const out = from + (to - from) * t;
      t += Math.abs(step);
      if (t >= 1) {
        t %= 1;
        from = to;
        to = white();
      }
      return out;
    };
  },

  // As likely to change at one moment as at any other.
  RndPulsGen() {
    let high = false;
    return (a, b, c, step) => {
      if (Math.random() < 2 * step) high = !high;
      return high ? 1 : 0;
    };
  },

  ClkRndGen() {
    const clock = rising();
    let level = 0;
    return (clk, b, c, step, { colored }) => {
      if (clock(clk > 0)) level = colored ? near(level) : white();
      return level;
    };
  },

  // Clk, Rst, and a signal that moves the pattern number by its units.
  PatternGen() {
    const [clock, reset] = [rising(), rising()];
    let at = -1; // the step that plays; the next clock moves on from it
    let level = 0;
    return (clk, rst, select, step, { pattern, bank, steps, low }) => {
      if (reset(rst > 0)) at = -1;
      if (clock(clk > 0)) {
        at = (at + 1) % steps;
        const number = bank * 128 + pattern + Math.round(select * 64);
        level = patternLevel(((number % PATTERNS) + PATTERNS) % PATTERNS, at, low);
      }
      return level;
    };
  },
};

const param = (name, defaultValue, minValue, maxValue) => ({ name, defaultValue, minValue, maxValue, automationRate: 'k-rate' });

class LfoProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { ...param('frequency', 0, -sampleRate / 2, sampleRate / 2), automationRate: 'a-rate' },
      param('wave', 0, 0, WAVES.length - 1),
      param('phase', 0, -180, 180), // degrees
      param('width', 0.5, 0.01, 0.99),
      param('colored', 0, 0, 1),
      param('pattern', 0, 0, 127),
      param('bank', 0, 0, 127),
      param('steps', 16, 1, 128),
      param('low', 0, 0, 1),
    ];
  }

  constructor({ processorOptions: { kind } }) {
    super();
    this.running = true;
    this.step = KINDS[kind](0);
    // "reset" starts it over, so that the LFOs of a loaded patch start together.
    // "scatter" does so at any point of the cycle, for the other voices' LFOs.
    this.port.onmessage = ({ data }) => {
      if (data === 'reset') this.step = KINDS[kind](0);
      else if (data === 'scatter') this.step = KINDS[kind](Math.random());
      else this.running = false;
    };
    this.set = {};
  }

  process(inputs, outputs, params) {
    const [a, b, c] = [0, 1, 2].map((k) => inputs[k]?.[0]);
    const { frequency } = params;
    const { set } = this;
    for (const name in params) set[name] = params[name][0];
    for (const name of ['wave', 'pattern', 'bank', 'steps']) set[name] = Math.round(set[name]);
    set.phase = (set.phase / 360 + 1) % 1;
    set.colored = set.colored > 0.5;
    set.low = set.low > 0.5;
    const out = outputs[0][0];
    for (let i = 0; i < out.length; i++) {
      const hz = frequency.length > 1 ? frequency[i] : frequency[0];
      out[i] = this.step(a ? a[i] : 0, b ? b[i] : 0, c ? c[i] : 0, hz / sampleRate, set);
    }
    return this.running;
  }
}

registerProcessor('lfo-processor', LfoProcessor);
