// Turns a pitch signal into a frequency. On the way in, 1 is 64 semitones.
// Output 0 is the frequency in Hz: `base` moved by the signal, which is held to
// `limit` either way. Output 1 is that frequency as a pitch signal, where 0 is E4.

const E4 = 440 * Math.pow(2, -5 / 12);
const OCTAVES = 64 / 12; // in a signal of 1

class PitchProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'base', defaultValue: E4, minValue: 0.0001, maxValue: 1000000, automationRate: 'k-rate' },
      { name: 'limit', defaultValue: 1, minValue: 0, maxValue: 16, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.running = true;
    this.port.onmessage = () => { this.running = false; };
  }

  process(inputs, outputs, params) {
    const signal = inputs[0][0];
    const hz = outputs[0][0];
    const pitch = outputs[1][0];
    const limit = params.limit[0];
    const base = params.base[0];
    const basePitch = Math.log2(base / E4) / OCTAVES;
    let last = NaN;
    let ratio = 1;
    for (let i = 0; i < hz.length; i++) {
      const s = signal ? Math.max(-limit, Math.min(limit, signal[i])) : 0;
      // Most signals hold still for long stretches, and the power is the slow part.
      if (s !== last) {
        ratio = Math.pow(2, s * OCTAVES);
        last = s;
      }
      hz[i] = base * ratio;
      pitch[i] = basePitch + s;
    }
    return this.running;
  }
}

registerProcessor('pitch-processor', PitchProcessor);
