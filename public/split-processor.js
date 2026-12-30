// KeybSplit: a note, its gate and its velocity go through while the gate is high
// and the note is from Lower to Upper. Otherwise the gate is low, and note and
// velocity stay as they were, so that a sound fades out at its own pitch.

const limit = (name, defaultValue) => ({ name, defaultValue, minValue: 0, maxValue: 127, automationRate: 'k-rate' });

class SplitProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [limit('lower', 0), limit('upper', 127)]; // MIDI notes
  }

  constructor() {
    super();
    this.running = true;
    this.port.onmessage = () => { this.running = false; };
    this.note = 0;
    this.vel = 0;
  }

  process(inputs, outputs, params) {
    const [note, gate, vel] = inputs.map((input) => input[0]);
    const [noteOut, gateOut, velOut] = outputs.map((output) => output[0]);
    // A key is a semitone wide with its note in the middle, so that two splits
    // side by side leave no gap for a note that is a little off.
    const from = Math.round(params.lower[0]) - 0.5;
    const to = Math.round(params.upper[0]) + 0.5;
    for (let i = 0; i < gateOut.length; i++) {
      const signal = note ? note[i] : 0;
      const key = signal * 64 + 64;
      const through = !!gate && gate[i] > 0 && key >= from && key < to;
      if (through) {
        this.note = signal;
        this.vel = vel ? vel[i] : 0;
      }
      noteOut[i] = this.note;
      gateOut[i] = through ? 1 : 0;
      velOut[i] = this.vel;
    }
    return this.running;
  }
}

registerProcessor('split-processor', SplitProcessor);
