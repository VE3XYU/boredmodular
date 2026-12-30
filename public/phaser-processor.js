// Phaser: up to six allpass filters in a row, mixed with the sound that goes in.
// Each turns the phase by 180 degrees at its own frequency, where the two cancel
// out and leave a notch. phaserDb in src/filterCurves.js draws the same.
// In: the sound, a signal that moves the center by semitones, and one that moves
// the spread through its travel.

const MOST = 6;
const Q = 3;
const WIDEST = 1.1; // octaves between two filters at full Spread; the notches stand a little wider
const LOOP = 0.85; // of the sound comes back at full feedback
const SWEEP = Math.log2(160) / 2; // octaves either way: the whole range of the center knob
const EVERY = 8; // samples between two looks at where the filters stand

// Far above any sound; stops what fast modulation can pump up. NaN becomes 0.
const LOUDEST = 16;
const hold = (v) => (v >= -LOUDEST && v <= LOUDEST ? v : v > 0 ? LOUDEST : v < 0 ? -LOUDEST : 0);
const settle = (v) => (Math.abs(v) < 1e-20 ? 0 : hold(v));

const param = (name, defaultValue, minValue, maxValue) => ({ name, defaultValue, minValue, maxValue, automationRate: 'k-rate' });

class PhaserProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      param('frequency', 1290, 1, 48000),
      param('spread', 0.5, 0, 1),
      param('peaks', 6, 1, MOST),
      param('feedback', 0, -1, 1),
      param('rate', 0.5, 0, 100), // Hz
      param('depth', 0.5, 0, 1),
      param('lfoOn', 1, 0, 1),
    ];
  }

  constructor() {
    super();
    this.running = true;
    this.port.onmessage = () => { this.running = false; };
    // Each filter is a state-variable one, which stays stable however fast it is
    // moved. `s1` and `s2` are its memory.
    this.s1 = new Float64Array(MOST);
    this.s2 = new Float64Array(MOST);
    this.a = new Float64Array(MOST);
    this.b = new Float64Array(MOST);
    this.count = 0;
    this.t = 0;
  }

  // Sets the filters around the center frequency.
  place(center, gap, count) {
    const top = sampleRate * 0.45;
    for (let n = 0; n < count; n++) {
      const f = Math.max(10, Math.min(top, center * Math.pow(2, (n - (count - 1) / 2) * gap)));
      const g = Math.tan((Math.PI * f) / sampleRate);
      this.a[n] = 1 / (1 + g * (g + 1 / Q));
      this.b[n] = g * this.a[n];
    }
  }

  process(inputs, outputs, params) {
    const [sound, freqMod, spreadMod] = inputs.map((x) => x[0]);
    const out = outputs[0][0];
    const { s1, s2, a, b } = this;
    const count = Math.round(params.peaks[0]);
    // A filter that comes back into use starts empty.
    for (let n = this.count; n < count; n++) s1[n] = s2[n] = 0;
    this.count = count;
    const loop = params.feedback[0] * LOOP;
    const level = Math.sqrt(1 - loop) / 2; // keeps the peaks from growing as fast as the loop
    const depth = params.lfoOn[0] > 0.5 ? params.depth[0] * SWEEP : 0;
    const step = params.rate[0] / sampleRate;
    for (let i = 0; i < out.length; i++) {
      if (i % EVERY === 0) {
        const octaves = (freqMod ? (freqMod[i] * 64) / 12 : 0) + depth * Math.sin(2 * Math.PI * this.t);
        const spread = Math.max(0, Math.min(1, params.spread[0] + (spreadMod ? spreadMod[i] || 0 : 0)));
        this.place(params.frequency[0] * Math.pow(2, Math.max(-20, Math.min(20, octaves || 0))), spread * WIDEST, count);
      }
      this.t = (this.t + step) % 1;
      // What comes out of the row is `through` times what goes in, plus `rest`,
      // so the feedback can be worked out without a delay.
      let through = 1;
      let rest = 0;
      for (let n = 0; n < count; n++) {
        const pass = 1 - (2 / Q) * b[n];
        rest = rest * pass - (2 / Q) * (a[n] * s1[n] - b[n] * s2[n]);
        through *= pass;
      }
      const x0 = sound ? sound[i] : 0;
      const into = hold((hold(x0) + loop * rest) / (1 - loop * through));
      let x = into;
      for (let n = 0; n < count; n++) {
        const v1 = a[n] * s1[n] + b[n] * (x - s2[n]);
        const v2 = s2[n] + (b[n] / a[n]) * v1;
        s1[n] = settle(2 * v1 - s1[n]);
        s2[n] = settle(2 * v2 - s2[n]);
        x -= (2 / Q) * v1;
      }
      out[i] = (into + x) * level;
    }
    return this.running;
  }
}

registerProcessor('phaser-processor', PhaserProcessor);
