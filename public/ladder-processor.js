// Lowpass in the manner of the classic analog synthesizers: four one-pole stages
// in a row, the last fed back to the first. `poles` picks the stage that is
// heard: 2, 3 or 4, for 12, 18 or 24 dB per octave. From a feedback of 4 the
// filter oscillates at its cutoff. The passband stays at full level.

const HEADROOM = 4; // times full level, where the input stage saturates

class LadderProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'frequency', defaultValue: 330, minValue: -100000, maxValue: 100000, automationRate: 'a-rate' },
      { name: 'feedback', defaultValue: 0, minValue: 0, maxValue: 5, automationRate: 'k-rate' },
      { name: 'poles', defaultValue: 4, minValue: 2, maxValue: 4, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.channels = [];
  }

  process(inputs, outputs, params) {
    const { frequency } = params;
    const feedback = params.feedback[0];
    const poles = Math.round(params.poles[0]);
    const top = sampleRate * 0.45;
    outputs[0].forEach((out, c) => {
      const x = inputs[0][c];
      const mem = this.channels[c] || (this.channels[c] = { s: new Float64Array(4), last: 0 });
      const { s } = mem;
      let y = mem.last;
      let k = 0;
      for (let i = 0; i < out.length; i++) {
        if (i === 0 || frequency.length > 1) {
          const g = Math.tan((Math.PI * Math.max(5, Math.min(top, frequency[i]))) / sampleRate);
          k = g / (1 + g);
        }
        // A trace of noise, as in any circuit, so that it can start to oscillate.
        const input = (1 + feedback) * (x ? x[i] : 0) + (Math.random() - 0.5) * 1e-5;
        // The last stage's output depends on itself through the feedback:
        // y = k^4 * saturate(input - feedback * y) + rest. Solve by Newton's method.
        const rest = (((s[0] * k + s[1]) * k + s[2]) * k + s[3]) * (1 - k);
        const k4 = k * k * k * k;
        let into = 0;
        for (let n = 0; n < 8; n++) {
          const bent = Math.tanh((input - feedback * y) / HEADROOM);
          into = HEADROOM * bent;
          const step = (y - k4 * into - rest) / (1 + k4 * feedback * (1 - bent * bent));
          y -= step;
          if (Math.abs(step) < 1e-7) break;
        }
        let stage = into;
        for (let n = 0; n < 4; n++) {
          const v = (stage - s[n]) * k;
          stage = v + s[n];
          s[n] = stage + v;
          if (n === poles - 1) out[i] = stage;
        }
        y = stage;
      }
      mem.last = y;
    });
    return true;
  }
}

registerProcessor('ladder-processor', LadderProcessor);
