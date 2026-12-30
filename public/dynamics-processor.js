// Compressor and Expander. In: left, right, side chain. Out: left, right. Both
// sides get the same gain, set by the louder one, so the image stays put. Levels
// are in dB, 0 at full level; src/dynamics.js has the same curves for the panel.

const SETTLED = Math.log(100); // 99% of the way in a time
const SILENCE = 1e-10; // -200 dB
const COMPRESSOR_OFF = 12;
const EXPANDER_OFF = -84;
const LISTEN = 0.03; // seconds in which Expander's idea of the level falls by 40 dB
const REPORT = 0.05; // seconds between messages for the meter
const MOST = 60; // dB, the end of the longest meter

const LINGER = 0.025; // seconds the limiter waits before letting go, half a cycle of 20 Hz

const sane = (v) => (v < 1e6 ? v : 0); // NaN and Infinity would stay for good
const decibels = (v) => 20 * Math.log10(Math.max(SILENCE, v));
const factor = (dB) => Math.pow(10, dB / 20);
const share = (time) => 1 - Math.exp(-SETTLED / (time * sampleRate));

const param = (name, defaultValue, minValue, maxValue) => ({ name, defaultValue, minValue, maxValue, automationRate: 'k-rate' });

// Each takes the level that counts and the level of the sound itself, and gives
// the gain. `turnedDown` and `active` are for the meter and its light.
const KINDS = {
  Compressor() {
    let heard = 0;
    let limit = 1;
    let since = 0; // samples since the limiter last had to act
    return {
      gain(key, level, { up, down, threshold, ratio, reference, limiter }) {
        heard += (key - heard) * (key > heard ? up : down);
        let raised = 0;
        this.turnedDown = 0;
        if (threshold < COMPRESSOR_OFF) {
          raised = Math.max(0, reference - threshold) * (1 - 1 / ratio);
          this.turnedDown = Math.max(0, decibels(heard) - threshold) * (1 - 1 / ratio);
        }
        const gain = factor(raised - this.turnedDown);
        // The limiter acts at once, so nothing is ever louder than it.
        const most = limiter < COMPRESSOR_OFF ? factor(limiter) / Math.max(SILENCE, level * gain) : 1;
        since = most < limit * 1.0001 ? 0 : since + 1;
        if (since > LINGER * sampleRate) limit += (1 - limit) * down;
        limit = Math.min(limit, most);
        this.active = limiter < COMPRESSOR_OFF && limit < 0.999;
        if (this.active) this.turnedDown -= decibels(limit);
        else if (limiter >= COMPRESSOR_OFF) limit = 1;
        return gain * limit;
      },
    };
  },

  // Attack opens it and Release closes it.
  Expander() {
    const fall = share(LISTEN);
    let heard = 0;
    let gain = 0;
    let quiet = Infinity; // samples since the sound was above the gate
    return {
      gain(key, _, { up, down, threshold, ratio, gateLevel, gateHold }) {
        heard = key > heard ? key : heard + (key - heard) * fall;
        const level = decibels(heard);
        quiet = level >= gateLevel ? 0 : quiet + 1;
        this.active = gateLevel > EXPANDER_OFF && quiet > (gateHold / 1000) * sampleRate;
        let target = 1;
        if (this.active) target = 0;
        else if (threshold > EXPANDER_OFF && level < threshold) target = factor((level - threshold) * (ratio - 1));
        gain += (target - gain) * (target > gain ? up : down);
        if (gain < SILENCE) gain = 0;
        this.turnedDown = -decibels(gain);
        return gain;
      },
    };
  },
};

class DynamicsProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      param('attack', 0.0005, 0.0001, 10),
      param('release', 0.25, 0.001, 20),
      param('threshold', 0, -84, 12),
      param('ratio', 1, 1, 80),
      param('reference', 0, -30, 12),
      param('limiter', 12, -12, 12),
      param('gateLevel', -84, -84, -12),
      param('gateHold', 0, 0, 508), // ms
      param('sideOn', 0, 0, 1),
      param('monitor', 0, 0, 1),
      param('bypass', 0, 0, 1),
    ];
  }

  constructor({ processorOptions: { kind } }) {
    super();
    this.running = true;
    this.port.onmessage = () => { this.running = false; };
    this.dynamics = KINDS[kind]();
    this.set = {};
    this.wait = 0;
    this.most = 0;
    this.active = false;
    this.told = { dB: 0, active: false };
  }

  process(inputs, outputs, params) {
    const [left, right, side] = inputs.map((x) => x[0]);
    const [[outL], [outR]] = outputs;
    const { set, dynamics } = this;
    for (const name in params) set[name] = params[name][0];
    set.up = share(set.attack);
    set.down = share(set.release);
    const sideOn = set.sideOn > 0.5;
    const monitor = set.monitor > 0.5;
    const bypass = set.bypass > 0.5;
    for (let i = 0; i < outL.length; i++) {
      const l = left ? left[i] : 0;
      const r = right ? right[i] : 0;
      const s = side ? side[i] : 0;
      const level = sane(Math.max(Math.abs(l), Math.abs(r)));
      const gain = dynamics.gain(sideOn ? sane(Math.abs(s)) : level, level, set);
      outL[i] = bypass ? l : monitor ? s : l * gain;
      outR[i] = bypass ? r : monitor ? s : r * gain;
      if (dynamics.turnedDown > this.most) this.most = dynamics.turnedDown;
      if (dynamics.active) this.active = true;
    }
    this.wait -= outL.length;
    if (this.wait <= 0) this.report(bypass);
    return this.running;
  }

  report(bypass) {
    const now = bypass ? { dB: 0, active: false } : { dB: Math.min(MOST, Math.round(this.most * 10) / 10), active: this.active };
    if (now.dB !== this.told.dB || now.active !== this.told.active) {
      this.told = now;
      this.port.postMessage(now);
    }
    this.wait = REPORT * sampleRate;
    this.most = 0;
    this.active = false;
  }
}

registerProcessor('dynamics-processor', DynamicsProcessor);
