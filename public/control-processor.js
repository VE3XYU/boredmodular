// The Control Modifier group, and Sample&Hold. `kind` picks one module; each is a function that
// takes one sample from its two inputs and gives the output. 1 is 64 units, so
// a semitone is 1/64 and 0 is E4.

const SETTLED = Math.log(100); // a glide has come 99% of the way in its time
const HEADROOM = 4; // 256 units
const C4 = -4; // in semitones from E4

const nearest = (v) => Math.floor(v + 0.5);

// Closer to the input by the same share every sample, so it never overshoots.
const glider = () => {
  let level = 0;
  return (target, share) => {
    level += (target - level) * share;
    if (Math.abs(target - level) < 1e-7) level = target;
    return level;
  };
};

const KINDS = {
  Smooth() {
    const glide = glider();
    return (x, _, { share }) => glide(x, share);
  },

  // `gated` says whether On has a cable. Without one it always glides.
  PortamentoA() {
    const glide = glider();
    return (x, on, { share, gated }) => glide(x, gated && !(on > 0) ? 1 : share);
  },

  // Jumps when Jmp rises and glides on from there. That is what makes the
  // manual's legato patch (v3.0, page 169) work, where a gate is held.
  PortamentoB() {
    const glide = glider();
    let high = false;
    return (x, jmp, { share }) => {
      const rose = jmp > 0 && !high;
      high = jmp > 0;
      return glide(x, rose ? 1 : share);
    };
  },

  // Keeps the input as it was when Trig last rose.
  SampleHold() {
    let level = 0;
    let high = false;
    return (x, trig) => {
      if (trig > 0 && !high) level = x;
      high = trig > 0;
      return level;
    };
  },

  NoteQuant: () => (x, _, { span, grid }) => (grid ? (nearest((x * span) / grid) * grid) / 64 : (x * span) / 64),

  KeyQuant: () => (x, _, { span, notes, even }) => {
    const v = x * span;
    if (!notes.length) return v / 64;
    const from = v - C4;
    if (even) {
      // Each key is a semitone wide with its note in the middle, so the octave
      // starts half a semitone below C (figure on page 171).
      const octave = Math.floor((from + 0.5) / 12);
      const at = (from + 0.5) / 12 - octave;
      return (notes[Math.min(notes.length - 1, Math.floor(at * notes.length))] + octave * 12 + C4) / 64;
    }
    const octave = Math.floor(from / 12) * 12;
    const at = from - octave;
    let best = notes[notes.length - 1] - 12; // the last one of the octave below
    for (const note of notes) if (Math.abs(note - at) < Math.abs(best - at)) best = note;
    if (Math.abs(notes[0] + 12 - at) < Math.abs(best - at)) best = notes[0] + 12;
    return (best + octave + C4) / 64;
  },

  // Partial 1 is the oscillator's own pitch, and so is 0. Below 0 it goes down
  // to 1/2, 1/3 and so on.
  PartialGen: () => (x, _, { span }) => {
    const partial = Math.max(-32, Math.min(32, nearest(x * span)));
    const semitones = 12 * Math.log2(Math.max(1, Math.abs(partial)));
    return (Math.sign(partial) * semitones) / 64;
  },

  // Velocity 48 gives 64 units at any sensitivity.
  NoteVelScal: () => (vel, note, { velSens, brkPnt, lGain, rGain }) => {
    const level = 1 + velSens * ((vel * 4) / 3 - 1);
    const octaves = (note * 64 + 64 - brkPnt) / 12;
    const dB = octaves < 0 ? -octaves * lGain : octaves * rGain;
    const out = level * Math.pow(10, dB / 20);
    return Math.max(-HEADROOM, Math.min(HEADROOM, out));
  },
};

const param = (name, defaultValue, minValue, maxValue) => ({ name, defaultValue, minValue, maxValue, automationRate: 'k-rate' });

class ControlProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      param('time', 0.1, 0.0001, 10), // seconds
      param('gated', 0, 0, 1),
      param('span', 64, 0, 64), // where a full signal ends up
      param('grid', 0, 0, 127), // semitones, 0 is off
      param('keys', 0, 0, 4095), // a bit per note, C first
      param('even', 0, 0, 1),
      param('velSens', 0, 0, 1),
      param('brkPnt', 64, 0, 127), // a MIDI note
      param('lGain', 0, -24, 24), // dB per octave
      param('rGain', 0, -24, 24),
    ];
  }

  constructor({ processorOptions: { kind } }) {
    super();
    this.running = true;
    this.port.onmessage = () => { this.running = false; };
    this.step = KINDS[kind]();
    this.set = { notes: [] };
    this.keys = 0;
  }

  process(inputs, outputs, params) {
    const a = inputs[0]?.[0];
    const b = inputs[1]?.[0];
    const { set } = this;
    for (const name in params) set[name] = params[name][0];
    set.share = 1 - Math.exp(-SETTLED / (set.time * sampleRate));
    set.gated = set.gated > 0.5;
    set.even = set.even > 0.5;
    set.grid = Math.round(set.grid);
    if (set.keys !== this.keys) {
      this.keys = set.keys;
      set.notes = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].filter((n) => (set.keys >> n) & 1);
    }
    const out = outputs[0][0];
    for (let i = 0; i < out.length; i++) out[i] = this.step(a ? a[i] : 0, b ? b[i] : 0, set);
    return this.running;
  }
}

registerProcessor('control-processor', ControlProcessor);
