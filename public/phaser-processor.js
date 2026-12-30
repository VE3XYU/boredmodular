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
    // What went into each filter one and two samples ago; the last pair is what
    // came out of the last filter.
    this.one = new Float64Array(MOST + 1);
    this.two = new Float64Array(MOST + 1);
    this.a = new Float64Array(MOST);
    this.b = new Float64Array(MOST);
    this.back = 0;
    this.t = 0;
  }

  // Sets the filters around `octaves` from the center frequency.
  place(center, gap, count) {
    const top = sampleRate * 0.45;
    for (let n = 0; n < count; n++) {
      const f = Math.max(10, Math.min(top, center * Math.pow(2, (n - (count - 1) / 2) * gap)));
      const w = (2 * Math.PI * f) / sampleRate;
      const alpha = Math.sin(w) / (2 * Q);
      this.a[n] = (-2 * Math.cos(w)) / (1 + alpha);
      this.b[n] = (1 - alpha) / (1 + alpha);
    }
  }

  process(inputs, outputs, params) {
    const [sound, freqMod, spreadMod] = inputs.map((x) => x[0]);
    const out = outputs[0][0];
    const { one, two, a, b } = this;
    const count = Math.round(params.peaks[0]);
    const loop = params.feedback[0] * LOOP;
    const level = Math.sqrt(1 - loop) / 2; // keeps the peaks from growing as fast as the loop
    const depth = params.lfoOn[0] > 0.5 ? params.depth[0] * SWEEP : 0;
    const step = params.rate[0] / sampleRate;
    for (let i = 0; i < out.length; i++) {
      if (i % EVERY === 0) {
        const octaves = (freqMod ? (freqMod[i] * 64) / 12 : 0) + depth * Math.sin(2 * Math.PI * this.t);
        const spread = Math.max(0, Math.min(1, params.spread[0] + (spreadMod ? spreadMod[i] : 0)));
        this.place(params.frequency[0] * Math.pow(2, Math.max(-20, Math.min(20, octaves))), spread * WIDEST, count);
      }
      this.t = (this.t + step) % 1;
      const into = (sound ? sound[i] : 0) + loop * this.back;
      let x = into;
      for (let n = 0; n < count; n++) {
        let y = b[n] * (x - two[n + 1]) + a[n] * (one[n] - one[n + 1]) + two[n];
        if (Math.abs(y) < 1e-20) y = 0;
        two[n] = one[n];
        one[n] = x;
        x = y;
      }
      two[count] = one[count];
      one[count] = x;
      this.back = x;
      out[i] = (into + x) * level;
    }
    return this.running;
  }
}

registerProcessor('phaser-processor', PhaserProcessor);
