// The 16 steps of every sequencer. Input 0 is Clk, 1 is Rst; above 0 is high.
// Each output plays one row of the pattern, which the page sends. An output with
// a length sends a gate that long on the steps that are on; one without (null)
// holds the step's value until the next step.

const REPORT_EVERY = 0.03; // seconds, at most, for the lights on the panel

class SequencerProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'steps', defaultValue: 16, minValue: 1, maxValue: 16, automationRate: 'k-rate' }];
  }

  constructor({ processorOptions: { lengths } }) {
    super();
    this.lengths = lengths.map((seconds) => (seconds === null ? null : Math.round(seconds * sampleRate)));
    this.rows = lengths.map(() => []);
    this.level = lengths.map(() => 0);
    this.left = lengths.map(() => 0); // samples a gate stays high
    this.running = true;
    this.clk = false;
    this.rst = false;
    this.toStart();
    this.unreported = Infinity; // samples since the page last heard
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') this.running = false;
      else if (data === 'reset') this.toStart();
      else this.rows = data;
    };
  }

  toStart() {
    this.step = -1; // the one playing
    this.reported = -1;
    this.pending = false; // Rst waits for the next clock
    this.left.fill(0);
  }

  process(inputs, outputs, params) {
    const clkIn = inputs[0][0];
    const rstIn = inputs[1][0];
    const steps = Math.max(1, Math.min(16, Math.floor(params.steps[0])));
    const size = outputs[0][0].length;

    for (let i = 0; i < size; i++) {
      const clk = clkIn ? clkIn[i] > 0 : false;
      const rst = rstIn ? rstIn[i] > 0 : false;
      if (rst && !this.rst) this.pending = true;
      const stepped = clk && !this.clk;
      if (stepped) {
        this.step = this.pending || this.step + 1 >= steps ? 0 : this.step + 1;
        this.pending = false;
      }
      this.clk = clk;
      this.rst = rst;

      for (let k = 0; k < outputs.length; k++) {
        const length = this.lengths[k];
        let level;
        if (length === null) {
          if (stepped) this.level[k] = this.rows[k][this.step] || 0;
          level = this.level[k];
        } else {
          let rest = false;
          if (stepped) {
            // A gate that is still high goes low for a sample, so that it rises.
            rest = this.left[k] > 0;
            this.left[k] = this.rows[k][this.step] ? length + (rest ? 1 : 0) : 0;
          }
          level = this.left[k] > 0 && !rest ? 1 : 0;
          if (this.left[k] > 0) this.left[k]--;
        }
        outputs[k][0][i] = level;
      }
    }

    this.unreported += size;
    if (this.step !== this.reported && this.unreported >= REPORT_EVERY * sampleRate) {
      this.port.postMessage(this.step);
      this.reported = this.step;
      this.unreported = 0;
    }
    return this.running;
  }
}

registerProcessor('sequencer-processor', SequencerProcessor);
