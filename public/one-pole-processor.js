// 6 dB per octave lowpass or highpass, -3 dB at `frequency`. Web Audio's own
// filters start at 12 dB, or cannot be turned while they play.

class OnePoleProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'frequency', defaultValue: 1000, minValue: 0, maxValue: 24000, automationRate: 'k-rate' }];
  }

  constructor(options) {
    super();
    this.highpass = options.processorOptions.mode === 'highpass';
    this.state = [];
  }

  process(inputs, outputs, params) {
    const input = inputs[0];
    const cutoff = Math.min(params.frequency[0], sampleRate * 0.49);
    const g = Math.tan((Math.PI * cutoff) / sampleRate);
    const k = g / (1 + g);
    outputs[0].forEach((out, c) => {
      const x = input[c];
      if (!x) {
        this.state[c] = 0;
        return;
      }
      let s = this.state[c] || 0;
      for (let i = 0; i < out.length; i++) {
        const v = (x[i] - s) * k;
        const low = v + s;
        s = low + v;
        out[i] = this.highpass ? x[i] - low : low;
      }
      this.state[c] = s;
    });
    return true;
  }
}

registerProcessor('one-pole-processor', OnePoleProcessor);
