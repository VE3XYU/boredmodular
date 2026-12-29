// A clock that counts samples. Input 0 is Reset. The outputs are 24 pulses per
// beat, 4 pulses per beat, and Sync, which only goes high when the clock starts
// or is reset. `active` is the On button.

const PULSES = 24; // per beat
const PULSE_LENGTH = 0.005; // seconds; at the fastest tempo they are 0.0117 apart

class ClockProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'bpm', defaultValue: 120, minValue: 24, maxValue: 214, automationRate: 'k-rate' },
      { name: 'active', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.running = true;
    this.port.onmessage = () => { this.running = false; };
    this.active = false;
    this.reset = false;
    this.pulse = 0; // which of the 24 comes next
    this.phase = 1; // how far along it is; at 1 it is due
    this.starting = true;
    this.left = [0, 0, 0]; // samples each output stays high
  }

  process(inputs, outputs, params) {
    const resetIn = inputs[0][0];
    const active = params.active[0] > 0;
    const step = (params.bpm[0] * PULSES) / (60 * sampleRate);
    const length = Math.round(PULSE_LENGTH * sampleRate);
    const { left } = this;

    for (let i = 0; i < outputs[0][0].length; i++) {
      const reset = resetIn ? resetIn[i] > 0 : false;
      const restart = (reset && !this.reset) || (active && !this.active);
      this.reset = reset;
      this.active = active;
      if (restart || !active) {
        // Low for one sample, so that every restart makes outputs rise.
        this.pulse = 0;
        this.phase = 1;
        this.starting = true;
        left.fill(0);
      } else {
        if (this.phase >= 1) {
          this.phase -= 1;
          left[0] = length;
          if (this.pulse % 6 === 0) left[1] = length;
          if (this.starting) left[2] = length;
          this.starting = false;
          this.pulse = (this.pulse + 1) % PULSES;
        }
        this.phase += step;
      }
      for (let k = 0; k < 3; k++) outputs[k][0][i] = left[k] > 0 ? 1 : 0;
      for (let k = 0; k < 3; k++) if (left[k] > 0) left[k]--;
    }
    return this.running;
  }
}

registerProcessor('clock-processor', ClockProcessor);
