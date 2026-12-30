// EnvFollower: how loud a sound is. It goes up towards the sound's peaks in the
// attack time and down in the release time, 99% of the way, as the glides in
// control-processor.js do.

const SETTLED = Math.log(100);

const time = (name, defaultValue) => ({ name, defaultValue, minValue: 0.0001, maxValue: 10, automationRate: 'k-rate' });

class FollowerProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [time('attack', 0.0005), time('release', 0.08)];
  }

  constructor() {
    super();
    this.running = true;
    this.port.onmessage = () => { this.running = false; };
    this.level = 0;
  }

  process(inputs, outputs, params) {
    const sound = inputs[0]?.[0];
    const out = outputs[0][0];
    const up = 1 - Math.exp(-SETTLED / (params.attack[0] * sampleRate));
    const down = 1 - Math.exp(-SETTLED / (params.release[0] * sampleRate));
    for (let i = 0; i < out.length; i++) {
      const peak = sound ? Math.abs(sound[i]) : 0;
      this.level += (peak - this.level) * (peak > this.level ? up : down);
      if (this.level < 1e-7) this.level = 0;
      out[i] = this.level;
    }
    return this.running;
  }
}

registerProcessor('follower-processor', FollowerProcessor);
