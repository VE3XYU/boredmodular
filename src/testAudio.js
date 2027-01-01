import { readFileSync } from "fs";
import { join } from "path";

// Stand-ins for Web Audio in tests. They work out the steady level at a node
// from its sources, which is enough to follow a control signal along a cable.
// Levels are the engine's: 1 here is 64 units in the manual.

export const RATE = 48000;
export const BLOCK = 128;

// A worklet from public/, as the browser would register it.
export function loadProcessor(file) {
  let Processor;
  const code = readFileSync(join(__dirname, "../public", file), "utf8");
  // eslint-disable-next-line no-new-func
  new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", code)(class { port = { postMessage() {} }; }, (_, p) => { Processor = p; }, RATE);
  return Processor;
}

// What the real pitch processor puts out, given a steady input (or none).
const Pitch = loadProcessor("pitch-processor.js");
export function pitchOutput(signal, params, output) {
  const outputs = [[new Float32Array(BLOCK)], [new Float32Array(BLOCK)]];
  new Pitch().process([signal === null ? [] : [new Float32Array(BLOCK).fill(signal)]], outputs, params);
  return outputs[output][0][BLOCK - 1];
}

class FakeParam {
  sources = [];
  constructor(value) { this.value = value; }
  setValueAtTime(v) { Object.assign(this, { value: v, glide: 0 }); }
  setTargetAtTime(v, at, glide) { Object.assign(this, { value: v, glide }); } // there at once; `glide` is its time constant
  linearRampToValueAtTime(v) { this.value = v; }
  exponentialRampToValueAtTime(v) { this.value = v; }
  cancelScheduledValues() {}
  level() { return this.sources.reduce((sum, s) => sum + s.node.level(s.output), this.value); }
}

class FakeNode {
  sources = [];
  context = { currentTime: 0 };
  targets = new Set();
  connect(target, output = 0, input = 0) {
    this.targets.add(target);
    if (!target.sources.some((s) => s.node === this && s.output === output && s.input === input)) target.sources.push({ node: this, output, input });
    return target;
  }
  disconnect(target) {
    // As in a browser: a node cannot let go of what it is not connected to.
    if (target && !this.targets.has(target)) throw Object.assign(new Error("not connected"), { name: "InvalidAccessError" });
    (target ? [target] : [...this.targets]).forEach((t) => {
      t.sources = t.sources.filter((s) => s.node !== this);
      this.targets.delete(t);
    });
  }
  start() {}
  stop() {}
  input(index = 0) { return this.sources.reduce((sum, s) => sum + (s.input === index ? s.node.level(s.output) : 0), 0); }
  level() { return this.input(); }
}

const withParams = (names) => class extends FakeNode {
  constructor() {
    super();
    Object.entries(names).forEach(([name, value]) => { this[name] = new FakeParam(value); });
  }
};
class FakeGain extends withParams({ gain: 1 }) {
  level() { return this.input() * this.gain.level(); }
}
class FakeConstant extends withParams({ offset: 1 }) {
  level() { return this.offset.level(); }
}
// Tests read where an oscillator is tuned, not what it sounds like.
class FakeOscillator extends withParams({ frequency: 440, detune: 0 }) {
  level() { return 0; }
}
// Reads its curve as a browser does: between points, and held at both ends.
class FakeShaper extends FakeNode {
  curve = null;
  level() {
    if (!this.curve) return this.input();
    const last = this.curve.length - 1;
    const at = Math.max(0, Math.min(last, ((this.input() + 1) / 2) * last));
    const low = Math.floor(at);
    return this.curve[low] + (at - low) * (this.curve[Math.min(last, low + 1)] - this.curve[low]);
  }
}
class FakeBiquad extends withParams({ frequency: 350, detune: 0, Q: 1, gain: 0 }) {}
class FakeDelay extends withParams({ delayTime: 0 }) {}
class FakePanner extends withParams({ pan: 0 }) {}
class FakeBufferSource extends withParams({ playbackRate: 1 }) {
  level() { return 0; }
}

// Runs the real processor on steady inputs where that says something.
// Each look at anything but a pitch moves it on by one block. Other worklets
// make sound, so here they only hold their parameters.
const CONTROL = new Set(["pitch-processor", "envelope-processor", "follower-processor", "hit-processor", "clock-processor", "midi-clock-processor", "sequencer-processor", "logic-processor", "control-processor", "lfo-processor", "digitizer-processor", "phaser-processor", "dynamics-processor", "split-processor"]);
class FakeWorklet extends FakeNode {
  constructor(ctx, name, options = {}) {
    super();
    Object.assign(this, { name, options });
    const Processor = loadProcessor(`${name}.js`);
    this.parameters = new Map(Processor.parameterDescriptors.map((d) => [d.name, new FakeParam(d.defaultValue)]));
    if (CONTROL.has(name)) {
      this.processor = new Processor(options);
      this.port = { postMessage: (data) => this.processor.port.onmessage({ data }) };
      this.processor.port.postMessage = (data) => this.port.onmessage?.({ data });
    }
  }
  level(output) {
    if (!this.processor) return 0;
    const { numberOfInputs = 1, numberOfOutputs = 1 } = this.options;
    const inputs = Array.from({ length: numberOfInputs }, (_, k) => (
      this.sources.some((s) => s.input === k) ? [new Float32Array(BLOCK).fill(this.input(k))] : []
    ));
    const outputs = Array.from({ length: numberOfOutputs }, () => [new Float32Array(BLOCK)]);
    this.processor.process(inputs, outputs, Object.fromEntries([...this.parameters].map(([name, p]) => [name, [p.level()]])));
    return outputs[output][0][BLOCK - 1];
  }
}

export function fakeContext() {
  global.AudioParam = FakeParam;
  global.AudioWorkletNode = FakeWorklet;
  return {
    currentTime: 0,
    sampleRate: RATE,
    createGain: () => new FakeGain(),
    createConstantSource: () => new FakeConstant(),
    createOscillator: () => new FakeOscillator(),
    createBiquadFilter: () => new FakeBiquad(),
    createDelay: () => new FakeDelay(),
    createStereoPanner: () => new FakePanner(),
    createWaveShaper: () => new FakeShaper(),
    createChannelSplitter: () => new FakeNode(),
    createChannelMerger: () => new FakeNode(),
    createBufferSource: () => new FakeBufferSource(),
    createAnalyser: () => Object.assign(new FakeNode(), { getFloatTimeDomainData() {} }),
    createBuffer: () => ({ getChannelData: () => new Float32Array(16) }),
  };
}

// Patches a clock into a sequencer. Each call is one pulse.
export function clockInto(engine, seq) {
  const clock = engine.ctx.createConstantSource();
  clock.offset.value = 0;
  clock.connect(seq.inputs.Clk);
  return () => [0, 1].forEach((v) => {
    clock.offset.value = v;
    seq.node.level(0);
  });
}
