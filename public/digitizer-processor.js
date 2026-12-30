// Digitizer: takes a sample of the sound at its own rate, keeps the top bits, and
// holds that until the next. In: the sound, and a signal that moves the rate by
// semitones. At the browser's own rate or above, every sample is taken.

const param = (name, defaultValue, minValue, maxValue) => ({ name, defaultValue, minValue, maxValue, automationRate: 'k-rate' });

class DigitizerProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      param('bits', 12, 1, 12),
      param('sampleRate', 1318.5, 1, 100000),
      param('quantOff', 0, 0, 1),
      param('sampleOff', 0, 0, 1),
    ];
  }

  constructor() {
    super();
    this.running = true;
    this.port.onmessage = () => { this.running = false; };
    this.due = 1; // the next sample is taken when this reaches 1
    this.held = 0;
  }

  process(inputs, outputs, params) {
    const [sound, mod] = inputs.map((x) => x[0]);
    const out = outputs[0][0];
    const base = params.sampleRate[0] / sampleRate;
    const every = params.sampleOff[0] > 0.5;
    const whole = params.quantOff[0] > 0.5;
    // As quantize() in src/shaping.js.
    const step = Math.pow(2, 1 - Math.round(params.bits[0]));
    for (let i = 0; i < out.length; i++) {
      this.due += mod ? base * Math.pow(2, Math.max(-20, Math.min(20, (mod[i] * 64) / 12 || 0))) : base;
      if (every || this.due >= 1) {
        this.due = every ? 1 : this.due % 1;
        const x = sound ? sound[i] : 0;
        this.held = whole ? x : Math.max(-1, Math.min(1 - step, Math.floor(x / step) * step));
      }
      out[i] = this.held;
    }
    return this.running;
  }
}

registerProcessor('digitizer-processor', DigitizerProcessor);
