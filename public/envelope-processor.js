// The Envelope group, but for EnvFollower. `kind` picks the module. It watches its
// own inputs: 0 is Gate or Trig, 1 is Retrig, 2 is Amp, and from 3 on the inputs
// that move the knobs. `held` is the page's gate (the space bar). Above 0 is high.

const LINEAR = 0;
const LOGARITHMIC = 1;
const EXPONENTIAL = 2;
const FLOOR = 0.001; // where an exponential rise starts, -60 dB
const FALL = 3.3; // how bent an exponential fall is, from the graphs in the manual (pages 131 and 133)
const SMOOTHING = 0.005; // seconds, for a sustain knob turned during a note
const SHORTEST = 0.0005;
const LONGEST = 45;
const TRAVEL = Math.log(LONGEST / SHORTEST); // of a time knob, for a full signal

const BIPOLAR = 0; // Multi-Env's `segments`, in the order of its buttons
const RISE_EXPONENTIAL = 1;

const clamp = (v, low, high) => Math.max(low, Math.min(high, v));
const shorter = (time, signal) => (signal ? clamp(time * Math.exp(-signal * TRAVEL), SHORTEST, LONGEST) : time);

// An exponential fall from 1 that is at 0 when its time is over.
const fall = (t) => (Math.exp(-FALL * t) - Math.exp(-FALL)) / (1 - Math.exp(-FALL));

// The level part of the way (t, 0 to 1) through a stage. An exponential rise is
// even in dB; logarithmic is the same curve turned round.
function shape(curve, from, to, t) {
  if (t >= 1) return to;
  if (curve === EXPONENTIAL) {
    if (to < from) return to + (from - to) * fall(t);
    const start = Math.max(from, FLOOR);
    return start * Math.pow(Math.max(to, FLOOR) / start, t);
  }
  if (curve === LOGARITHMIC) return to > from ? to - (to - from) * Math.pow(FLOOR, t) : from - (from - to) * Math.pow(FLOOR, 1 - t);
  return from + (to - from) * t;
}

// How far into a rise from 0 to 1 a level is.
function progress(curve, level) {
  if (level <= 0) return 0;
  if (level >= 1) return 1;
  if (curve === EXPONENTIAL) return clamp(1 - Math.log(level) / Math.log(FLOOR), 0, 1);
  if (curve === LOGARITHMIC) return clamp(Math.log(1 - level) / Math.log(FLOOR), 0, 1);
  return level;
}

// For each kind:
//   stages    how many there are
//   release   the stage a dropped gate goes to, or -1 when it does not matter.
//             The stage before it is the one that sustains, if `sustains`.
//   aim       where stage `i` is going: sets e.to, e.time and e.curve. `m` holds
//             the signals at the knobs' inputs.
const adsr = {
  stages: 3,
  release: () => 2,
  sustains: true,
  aim(e, i, s, m) {
    if (i === 0) {
      e.to = 1;
      e.time = shorter(s.attack, m[0]);
      e.curve = s.attackCurve;
    } else if (i === 1) {
      e.to = clamp(s.sustain + m[2], 0, 1);
      e.time = shorter(s.decay, m[1]);
      e.curve = s.decayCurve;
    } else {
      e.to = 0;
      e.time = shorter(s.release, m[3]);
      e.curve = s.releaseCurve;
    }
  },
};
const KINDS = {
  ADSREnv: adsr,
  // No curve buttons: the attack is straight, the rest exponential.
  ModEnv: {
    ...adsr,
    aim(e, i, s, m) {
      adsr.aim(e, i, s, m);
      e.curve = i === 0 ? LINEAR : EXPONENTIAL;
    },
  },
  ADEnv: {
    stages: 2,
    release: (s) => (s.gated > 0.5 ? 1 : -1),
    sustains: false,
    aim(e, i, s) {
      e.to = i === 0 ? 1 : 0;
      e.time = i === 0 ? s.attack : s.decay;
      e.curve = i === 0 ? LINEAR : EXPONENTIAL;
    },
  },
  AHDEnv: {
    stages: 3,
    release: () => -1,
    sustains: false,
    aim(e, i, s, m) {
      e.to = i < 2 ? 1 : 0;
      e.time = i === 0 ? shorter(s.attack, m[0]) : i === 1 ? shorter(s.hold, -m[1]) : shorter(s.decay, m[2]);
      e.curve = i < 2 ? LINEAR : EXPONENTIAL;
    },
  },
  MultiEnv: {
    stages: 5,
    release: (s) => Math.round(s.sustainAt) || -1,
    sustains: true,
    aim(e, i, s) {
      const bipolar = s.segments === BIPOLAR;
      const knob = i === 0 ? s.l1 : i === 1 ? s.l2 : i === 2 ? s.l3 : s.l4;
      e.to = i === 4 ? 0 : bipolar ? knob * 2 - 1 : knob;
      e.time = i === 0 ? s.t1 : i === 1 ? s.t2 : i === 2 ? s.t3 : i === 3 ? s.t4 : s.t5;
      e.curve = bipolar || (e.to > e.from && s.segments !== RISE_EXPONENTIAL) ? LINEAR : EXPONENTIAL;
    },
  },
};

const param = (name, defaultValue, minValue, maxValue) => ({ name, defaultValue, minValue, maxValue, automationRate: 'k-rate' });
const time = (name, defaultValue) => param(name, defaultValue, 0.0001, 100);
const level = (name, defaultValue) => param(name, defaultValue, 0, 1);
const curve = (name) => param(name, LINEAR, LINEAR, EXPONENTIAL);

const RESTING = -1;
const NONE = new Float32Array(4);

class EnvelopeProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      time('attack', 0.0005), time('hold', 0.015), time('decay', 0.52), level('sustain', 1), time('release', 0.0005),
      curve('attackCurve'), curve('decayCurve'), curve('releaseCurve'),
      level('invert', 0),
      level('gated', 0), // AD-Env: Gate rather than Trig
      level('l1', 1), level('l2', 0), level('l3', 0), level('l4', 0), // Multi-Env's knobs, 0 to 1
      time('t1', 0.0005), time('t2', 0.013), time('t3', 0.013), time('t4', 0.013), time('t5', 0.0005),
      param('sustainAt', 3, 0, 4), // 1 to 4, or 0 for none
      param('segments', 2, 0, 2),
      level('amped', 0), // whether Amp has a cable
      level('held', 0),
    ];
  }

  constructor({ processorOptions } = {}) {
    super();
    this.running = true;
    this.port.onmessage = () => { this.running = false; };
    this.kind = KINDS[processorOptions?.kind] || KINDS.ADSREnv;
    this.stage = RESTING;
    this.sustaining = false;
    this.level = 0;
    this.from = 0; // the level this stage began at
    this.t = 0; // how much of it is done, 0 to 1
    this.to = 0;
    this.time = 1;
    this.curve = LINEAR;
    this.gate = false;
    this.held = false;
    this.retrig = false;
    this.set = {};
    this.moved = new Float32Array(4);
  }

  // A first stage that rises to the top takes up the curve where the level is.
  // So the attack time is for the whole way up.
  start() {
    this.sustaining = false;
    this.stage = 0;
    this.from = this.level;
    this.t = 0;
    this.kind.aim(this, 0, this.set, this.moved);
    if (this.kind === KINDS.MultiEnv) return;
    this.from = 0;
    this.t = progress(this.curve, this.level);
  }

  go(stage) {
    this.sustaining = false;
    this.stage = stage;
    this.from = this.level;
    this.t = 0;
  }

  process(inputs, outputs, params) {
    const gateIn = inputs[0][0];
    const retrigIn = inputs[1]?.[0];
    const ampIn = inputs[2]?.[0];
    const out = outputs[0][0];
    const { set, kind, moved } = this;
    for (const name in params) set[name] = params[name][0];
    const held = set.held > 0;
    const inverted = set.invert > 0.5;
    const amped = set.amped > 0.5;
    if (!gateIn && !held && !this.gate && !this.held && this.stage === RESTING && !inverted) {
      this.retrig = false;
      return this.running; // outputs start out silent
    }

    const [m0, m1, m2, m3] = [3, 4, 5, 6].map((k) => inputs[k]?.[0]);
    const modulated = m0 || m1 || m2 || m3;
    if (!modulated) moved.set(NONE);
    const release = kind.release(set);
    const smooth = 1 - Math.exp(-1 / (SMOOTHING * sampleRate));

    for (let i = 0; i < out.length; i++) {
      const gate = gateIn ? gateIn[i] > 0 : false;
      const retrig = retrigIn ? retrigIn[i] > 0 : false;
      if (modulated) {
        moved[0] = m0 ? m0[i] : 0;
        moved[1] = m1 ? m1[i] : 0;
        moved[2] = m2 ? m2[i] : 0;
        moved[3] = m3 ? m3[i] : 0;
      }
      // Either gate starts it. It closes when both are down.
      if ((gate && !this.gate) || (held && !this.held) || (retrig && !this.retrig && (gate || held))) {
        this.start();
      } else if (!gate && !held && (this.gate || this.held) && this.stage !== RESTING && this.stage < release) {
        this.go(release);
      }
      this.gate = gate;
      this.held = held;
      this.retrig = retrig;
      const open = gate || held;

      if (this.stage !== RESTING) {
        kind.aim(this, this.stage, set, moved);
        if (this.sustaining) {
          // Another level may have been chosen to sustain at: then move on.
          if (open && this.stage === release - 1) this.level += (this.to - this.level) * smooth;
          else this.go(this.stage + 1);
        } else {
          this.t += 1 / (this.time * sampleRate);
          this.level = shape(this.curve, this.from, this.to, this.t);
          if (this.t >= 1) {
            if (open && kind.sustains && this.stage === release - 1) this.sustaining = true;
            else if (this.stage === kind.stages - 1) this.stage = RESTING;
            else this.go(this.stage + 1);
          }
        }
      }
      const level = inverted ? 1 - this.level : this.level;
      out[i] = amped ? level * (ampIn ? ampIn[i] : 0) : level;
    }
    return this.running;
  }
}

registerProcessor('envelope-processor', EnvelopeProcessor);
