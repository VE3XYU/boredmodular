// An ADSR envelope, from 0 to 1. It watches its own inputs: 0 is Gate, 1 is
// Retrig, and `held` is the page's gate (the space bar). Above 0 is high.
// Curves: 0 is linear, 1 is logarithmic (linear for now), 2 is exponential.

const EXPONENTIAL = 2;
const FLOOR = 0.001; // where an exponential curve starts or ends, -60 dB
const SMOOTHING = 0.005; // seconds, for a sustain knob turned during a note

const IDLE = 0;
const ATTACK = 1;
const DECAY = 2;
const SUSTAIN = 3;
const RELEASE = 4;

const time = (name, defaultValue) => ({ name, defaultValue, minValue: 0.0001, maxValue: 100, automationRate: 'k-rate' });
const curve = (name) => ({ name, defaultValue: 0, minValue: 0, maxValue: 2, automationRate: 'k-rate' });
const level = (name, defaultValue) => ({ name, defaultValue, minValue: 0, maxValue: 1, automationRate: 'k-rate' });

class EnvelopeProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      time('attack', 0.01), time('decay', 0.2), level('sustain', 0.6), time('release', 0.5),
      curve('attackCurve'), curve('decayCurve'), curve('releaseCurve'), level('held', 0),
    ];
  }

  constructor() {
    super();
    this.running = true;
    this.port.onmessage = () => { this.running = false; };
    this.stage = IDLE;
    this.level = 0;
    this.releasedAt = 0; // the level the release started from
    this.gate = false;
    this.held = false;
    this.retrig = false;
  }

  process(inputs, outputs, params) {
    const gateIn = inputs[0][0];
    const retrigIn = inputs[1][0];
    const out = outputs[0][0];
    const held = params.held[0] > 0;
    if (!gateIn && !held && !this.gate && !this.held && this.stage === IDLE) {
      this.retrig = false;
      return this.running; // outputs start out silent
    }

    const sustain = params.sustain[0];
    const attackTime = params.attack[0] * sampleRate;
    const decayTime = params.decay[0] * sampleRate;
    const releaseTime = params.release[0] * sampleRate;
    const attackExp = params.attackCurve[0] === EXPONENTIAL;
    const decayExp = params.decayCurve[0] === EXPONENTIAL;
    const releaseExp = params.releaseCurve[0] === EXPONENTIAL;
    const attackStep = attackExp ? Math.pow(1 / FLOOR, 1 / attackTime) : 1 / attackTime;
    const decayEnd = decayExp ? Math.max(sustain, FLOOR) : sustain;
    const decayStep = decayExp ? Math.pow(decayEnd, 1 / decayTime) : (1 - sustain) / decayTime;
    const smooth = 1 - Math.exp(-1 / (SMOOTHING * sampleRate));
    let releaseStep = this.releaseStep(releaseExp, releaseTime);

    for (let i = 0; i < out.length; i++) {
      const gate = gateIn ? gateIn[i] > 0 : false;
      const retrig = retrigIn ? retrigIn[i] > 0 : false;
      // Either gate starts it. It closes when both are down.
      if ((gate && !this.gate) || (held && !this.held) || (retrig && !this.retrig && (gate || held))) {
        this.stage = ATTACK; // from the level it is at
      } else if (!gate && !held && (this.gate || this.held)) {
        this.stage = RELEASE;
        this.releasedAt = this.level;
        releaseStep = this.releaseStep(releaseExp, releaseTime);
      }
      this.gate = gate;
      this.held = held;
      this.retrig = retrig;

      if (this.stage === ATTACK) {
        this.level = attackExp ? Math.max(this.level, FLOOR) * attackStep : this.level + attackStep;
        if (this.level >= 1) {
          this.level = 1;
          this.stage = DECAY;
        }
      } else if (this.stage === DECAY) {
        this.level = decayExp ? this.level * decayStep : this.level - decayStep;
        if (this.level <= decayEnd) {
          this.level = Math.max(this.level, 0);
          this.stage = SUSTAIN; // which closes any gap, if the knob was turned up
        }
      } else if (this.stage === SUSTAIN) {
        this.level += (sustain - this.level) * smooth;
      } else if (this.stage === RELEASE) {
        this.level = releaseExp ? this.level * releaseStep : this.level - releaseStep;
        if (this.level <= (releaseExp ? FLOOR : 0)) {
          this.level = 0;
          this.stage = IDLE;
        }
      }
      out[i] = this.level;
    }
    return this.running;
  }

  // The release takes its whole time from any level.
  releaseStep(exponential, samples) {
    return exponential ? Math.pow(FLOOR / Math.max(this.releasedAt, FLOOR), 1 / samples) : this.releasedAt / samples;
  }
}

registerProcessor('envelope-processor', EnvelopeProcessor);
