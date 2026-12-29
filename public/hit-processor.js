// The moving parts of a drum. A rising edge at the input, or at `held` (the
// space bar), starts every output at `from` and lets it fall to `to` in `time`
// seconds. An output that falls to silence ends at 0. A hit keeps the settings
// it started with. Above 0 is high.

const SLOTS = 6;
const SILENCE = 0.0001;

class HitProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    const descriptors = [{ name: 'held', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' }];
    for (let k = 0; k < SLOTS; k++) {
      descriptors.push(
        { name: `from${k}`, defaultValue: 0, minValue: 0, maxValue: 1000, automationRate: 'k-rate' },
        { name: `to${k}`, defaultValue: SILENCE, minValue: SILENCE, maxValue: 1000, automationRate: 'k-rate' },
        { name: `time${k}`, defaultValue: 0.1, minValue: 0.0001, maxValue: 100, automationRate: 'k-rate' },
      );
    }
    return descriptors;
  }

  constructor() {
    super();
    this.running = true;
    this.port.onmessage = () => { this.running = false; };
    this.high = false;
    this.held = false;
    this.slots = Array.from({ length: SLOTS }, () => ({ value: 0, step: 1, left: 0, rest: 0 }));
  }

  hit(params) {
    this.slots.forEach((slot, k) => {
      const from = params[`from${k}`][0];
      const to = params[`to${k}`][0];
      slot.left = from > 0 ? Math.max(1, Math.round(params[`time${k}`][0] * sampleRate)) : 0;
      slot.value = from;
      slot.step = from > 0 ? Math.pow(to / from, 1 / slot.left) : 1;
    });
  }

  process(inputs, outputs, params) {
    const trig = inputs[0][0];
    const held = params.held[0] > 0;
    const length = outputs[0][0].length;
    this.slots.forEach((slot, k) => {
      const to = params[`to${k}`][0];
      slot.rest = to > SILENCE * 1.01 ? to : 0; // the parameter is not exactly SILENCE
    });
    if (held && !this.held) this.hit(params);
    this.held = held;
    for (let i = 0; i < length; i++) {
      const high = trig ? trig[i] > 0 : false;
      if (high && !this.high) this.hit(params);
      this.high = high;
      for (let k = 0; k < outputs.length; k++) {
        const slot = this.slots[k];
        if (slot.left > 0) {
          outputs[k][0][i] = slot.value;
          slot.value *= slot.step;
          slot.left -= 1;
        } else {
          outputs[k][0][i] = slot.rest;
        }
      }
    }
    return this.running;
  }
}

registerProcessor('hit-processor', HitProcessor);
