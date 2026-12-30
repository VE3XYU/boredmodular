// MIDIGlobal's clock. The outputs are 24 pulses per quarter note, and Sync, one
// pulse every `sync` quarter notes. It counts samples itself, or with `external`
// it passes on what the page posts: one message for each MIDI clock, true if
// Sync comes with it. `active` holds its own clock while a patch loads.

const PULSES = 24; // per quarter note
const PULSE_LENGTH = 0.005; // seconds, as clock-processor.js

class MidiClockProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'bpm', defaultValue: 120, minValue: 24, maxValue: 214, automationRate: 'k-rate' },
      { name: 'sync', defaultValue: 4, minValue: 1, maxValue: 32, automationRate: 'k-rate' },
      { name: 'external', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'active', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.running = true;
    this.waiting = []; // MIDI clocks that have come but not gone out
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') this.running = false;
      else this.waiting.push(data);
    };
    this.external = false;
    this.high = false; // Clock, at the last sample
    this.restart();
  }

  restart() {
    this.count = 0; // pulses since the start
    this.phase = 1; // how far along the next one is; at 1 it is due
    this.left = [0, 0]; // samples each output stays high
    this.low = true; // for one sample, so that every restart makes outputs rise
  }

  process(inputs, outputs, params) {
    const external = params.external[0] > 0;
    const active = params.active[0] > 0;
    const step = (params.bpm[0] * PULSES) / (60 * sampleRate);
    const every = Math.round(params.sync[0]) * PULSES;
    const length = Math.round(PULSE_LENGTH * sampleRate);
    if (external !== this.external || !(external || active)) this.restart();
    if (external !== this.external) this.waiting = [];
    this.external = external;

    for (let i = 0; i < outputs[0][0].length; i++) {
      const { left } = this;
      if (this.low) this.low = false;
      else if (external) {
        // Clocks can come at the same moment. Low for a sample between them.
        if (this.waiting.length && this.high) left.fill(0);
        else if (this.waiting.length) {
          left[0] = length;
          if (this.waiting.shift()) left[1] = length;
        }
      } else if (active) {
        if (this.phase >= 1) {
          this.phase -= 1;
          left[0] = length;
          if (this.count % every === 0) left[1] = length;
          this.count++;
        }
        this.phase += step;
      }
      for (let k = 0; k < 2; k++) {
        outputs[k][0][i] = left[k] > 0 ? 1 : 0;
        if (left[k] > 0) left[k]--;
      }
      this.high = outputs[0][0][i] > 0;
    }
    return this.running;
  }
}

registerProcessor('midi-clock-processor', MidiClockProcessor);
