// The Logic group. `kind` picks one module; each is a function that takes one
// sample from its two inputs and says what its outputs do. Above 0 is high.
// Times are in samples.

const LONGEST = 18; // seconds

const rising = () => {
  let before = false;
  return (now) => {
    const rose = now && !before;
    before = now;
    return rose;
  };
};

const KINDS = {
  PosEdgeDelay() {
    let waited = 0;
    let through = false; // a longer time does not take back a gate that is out
    return (a, b, { time }, out) => {
      if (a > 0) {
        waited++;
        through = through || waited > time;
      } else {
        waited = 0;
        through = false;
      }
      out[0] = through;
    };
  },

  NegEdgeDelay() {
    let left = 0;
    return (a, b, { time }, out) => {
      left = a > 0 ? time : Math.min(left, time);
      out[0] = a > 0 || left > 0;
      if (!(a > 0) && left > 0) left--;
    };
  },

  Pulse() {
    const rose = rising();
    let left = 0;
    return (a, b, { time }, out) => {
      left = rose(a > 0) ? time : Math.min(left, time);
      out[0] = left > 0;
      if (left > 0) left--;
    };
  },

  LogicDelay() {
    const past = new Uint8Array(LONGEST * sampleRate + 1);
    let at = 0;
    return (a, b, { time }, out) => {
      past[at] = a > 0 ? 1 : 0;
      out[0] = past[(at - time + past.length) % past.length];
      at = (at + 1) % past.length;
    };
  },

  LogicInv: () => (a, b, _, out) => { out[0] = !(a > 0); },

  LogicProc: () => (a, b, { mode }, out) => {
    const x = a > 0;
    const y = b > 0;
    out[0] = mode === 0 ? x && y : mode === 1 ? x || y : x !== y;
  },

  CompareLev: () => (a, b, { limit }, out) => { out[0] = a >= limit; },
  CompareAB: () => (a, b, _, out) => { out[0] = a >= b; },

  // Counts both edges of the clock, so that its output is high for half the
  // time whatever the division. Dividing by 1 gives the clock itself.
  ClkDiv() {
    const [rose, reset] = [rising(), rising()];
    let clock = false;
    let edges = -1; // since the output last changed; -1 waits for a clock
    let level = false;
    return (a, b, { divider }, out) => {
      const wasHigh = level;
      const restart = reset(b > 0);
      if (restart) {
        edges = -1;
        level = false;
      }
      const rise = rose(a > 0);
      const edge = a > 0 !== clock;
      clock = a > 0;
      if (edges < 0) {
        if (rise) {
          edges = 0;
          level = true;
        }
      } else if (edge && ++edges >= divider) {
        edges = 0;
        level = !level;
      }
      // Low for one sample when it starts again while high, so that it rises.
      out[0] = level && !(restart && wasHigh);
    };
  },

  // 24 clocks become 2, 3 and 4.
  ClkDivFix() {
    const [rose, reset] = [rising(), rising()];
    const periods = [12, 8, 6];
    const levels = [false, false, false];
    let count = -1; // the clock of the 24 that came last; -1 waits for one
    return (a, b, _, out) => {
      const restart = reset(b > 0);
      if (restart) count = -1;
      if (rose(a > 0)) count = (count + 1) % 24;
      for (let k = 0; k < 3; k++) {
        const level = count >= 0 && count % periods[k] < periods[k] / 2;
        out[k] = level && !(restart && levels[k]);
        levels[k] = level;
      }
    };
  },
};

const param = (name, defaultValue, minValue, maxValue) => ({ name, defaultValue, minValue, maxValue, automationRate: 'k-rate' });

class LogicProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      param('time', 0.138, 0.001, LONGEST), // seconds
      param('limit', 0, -64, 64), // units
      param('divider', 1, 1, 128),
      param('mode', 0, 0, 2), // AND, OR, XOR
    ];
  }

  constructor({ processorOptions: { kind } }) {
    super();
    this.running = true;
    this.port.onmessage = () => { this.running = false; };
    this.step = KINDS[kind]();
    this.out = [0, 0, 0];
  }

  process(inputs, outputs, params) {
    const a = inputs[0]?.[0];
    const b = inputs[1]?.[0];
    const set = {
      time: Math.round(params.time[0] * sampleRate),
      limit: params.limit[0] / 64,
      divider: Math.round(params.divider[0]),
      mode: params.mode[0],
    };
    const { out } = this;
    for (let i = 0; i < outputs[0][0].length; i++) {
      this.step(a ? a[i] : 0, b ? b[i] : 0, set, out);
      for (let k = 0; k < outputs.length; k++) outputs[k][0][i] = out[k] ? 1 : 0;
    }
    return this.running;
  }
}

registerProcessor('logic-processor', LogicProcessor);
