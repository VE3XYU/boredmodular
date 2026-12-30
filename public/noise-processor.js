// Noise that never repeats, so that a Sample&Hold gets a new value every time.
// White, or pink by Paul Kellet's refined filter.

class NoiseProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'pink', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' }];
  }

  constructor() {
    super();
    this.running = true;
    this.port.onmessage = () => { this.running = false; };
    this.b = new Float64Array(7);
  }

  process(inputs, outputs, params) {
    const out = outputs[0][0];
    const { b } = this;
    if (params.pink[0] > 0.5) {
      for (let i = 0; i < out.length; i++) {
        const w = Math.random() * 2 - 1;
        b[0] = 0.99886 * b[0] + w * 0.0555179;
        b[1] = 0.99332 * b[1] + w * 0.0750759;
        b[2] = 0.96900 * b[2] + w * 0.1538520;
        b[3] = 0.86650 * b[3] + w * 0.3104856;
        b[4] = 0.55000 * b[4] + w * 0.5329522;
        b[5] = -0.7616 * b[5] - w * 0.0168980;
        out[i] = (b[0] + b[1] + b[2] + b[3] + b[4] + b[5] + b[6] + w * 0.5362) * 0.11;
        b[6] = w * 0.115926;
      }
    } else {
      for (let i = 0; i < out.length; i++) out[i] = Math.random() * 2 - 1;
    }
    return this.running;
  }
}

registerProcessor('noise-processor', NoiseProcessor);
