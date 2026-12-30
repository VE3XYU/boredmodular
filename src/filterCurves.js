// Numbers and curves for the equalizers, FilterBank, FilterF and VocalFilter, shared by the audio
// engine and the panel graphs.

// The bands printed over the FilterBank's sliders, in Hz.
const BANK_FREQS = [50, 75, 110, 170, 250, 380, 570, 850, 1300, 1900, 2900, 4200, 6400, 8300];

// Each band is two bandpasses of this Q in a row. With every other band upside
// down, all bands fully up add to a nearly flat response.
const BANK_Q = 1.5;

// The Q of a peak that is `octaves` wide at half its gain.
const bandwidthToQ = (octaves) => 1 / (2 * Math.sinh((Math.LN2 / 2) * octaves));

// What an equalizer does to a frequency, in dB. With `band` it is a shelf,
// without it a peak.
function eqGainDb({ frequency, eqGain, bandwidth, band }, f) {
  const A = Math.pow(10, eqGain / 40);
  const w = f / frequency;
  if (!band) {
    const side = (1 - w * w) ** 2;
    const slope = w / bandwidthToQ(bandwidth);
    return 10 * Math.log10((side + (slope * A) ** 2) / (side + (slope / A) ** 2));
  }
  const w2 = band === "lo" ? w * w : 1 / (w * w);
  const slope = 2 * A * w2;
  return 20 * Math.log10(A) + 10 * Math.log10(((A - w2) ** 2 + slope) / ((1 - A * w2) ** 2 + slope));
}

// The resonance knob of FilterC, FilterD and FilterE, 0 to 127, as what each
// stage does at the cutoff, in dB. From flat to a peak of 18 dB in all, however
// many stages share it. The manual gives no figures; these are the ones an
// editor for the original draws its curves with.
const FLAT = 20 * Math.log10(Math.SQRT1_2);
const TOP_PEAK = 18;
const resonanceDb = (resonance, stages) => FLAT + ((TOP_PEAK / stages - FLAT) * resonance) / 127;
const resonanceAt = (dB, stages) => Math.max(0, Math.min(127, (127 * (dB - FLAT)) / (TOP_PEAK / stages - FLAT)));

// GC turns a lowpass or highpass down by half of its peak.
const gcGain = (resonance, stages) => Math.pow(10, -Math.max(0, resonanceDb(resonance, stages) * stages) / 40);

// FilterF's resonance, 0 to 127, as the feedback of a four-stage ladder. It
// oscillates from 4, which the knob passes just before its end.
const ladderFeedback = (resonance) => (4.2 * resonance) / 127;

// What FilterF does to a quiet sound at frequency f, in dB.
function ladderDb({ frequency, resonance, slope }, f) {
  const k = ladderFeedback(resonance);
  const w = f / frequency;
  const angle = 4 * Math.atan(w);
  const stages = (1 + w * w) ** 2; // (1 + jw)^4 has this size and that angle
  const loop = Math.hypot(stages * Math.cos(angle) + k, stages * Math.sin(angle));
  const heard = Math.pow(1 + w * w, (4 - parseInt(slope, 10) / 6) / 2);
  return 20 * Math.log10(((1 + k) * heard) / Math.max(1e-6, loop));
}

// Phaser at rest, as phaser-processor.js makes it: the sound that goes in plus
// what a row of allpass filters makes of it, some of which goes round again.
const PHASER_Q = 3;
const PHASER_WIDEST = 1.1; // octaves between two filters at full Spread
const PHASER_LOOP = 0.85;
// Digital filters bend the scale near the top. The graph takes 48 kHz.
const bent = (f) => Math.tan((Math.PI * Math.max(10, Math.min(0.45 * 48000, f))) / 48000);
function phaserDb({ frequency, peaks, spread, feedback }, f) {
  const count = Math.round(peaks);
  let angle = 0;
  for (let n = 0; n < count; n++) {
    const w = bent(f) / bent(frequency * Math.pow(2, (n - (count - 1) / 2) * spread * PHASER_WIDEST));
    angle -= 2 * Math.atan2(w / PHASER_Q, 1 - w * w);
  }
  const loop = feedback * PHASER_LOOP;
  const back = Math.hypot(1 - loop * Math.cos(angle), loop * Math.sin(angle));
  return 20 * Math.log10(Math.max(1e-6, (Math.abs(Math.cos(angle / 2)) * Math.sqrt(1 - loop)) / back));
}

// The nine vowels of Swedish, which AA, AE and OE (Å, Ä, Ö) point to: the first
// four formants in Hz, averaged over 50 men, from G. Fant, "Speech Sounds and
// Features" (MIT Press, 1973). So O is as in "food" and AA as in "law".
const VOWELS = [
  ["A", 600, 925, 2540, 3320],
  ["E", 345, 2250, 2850, 3540],
  ["I", 255, 2190, 3150, 3730],
  ["O", 290, 595, 2330, 3260],
  ["U", 285, 1640, 2250, 3250],
  ["Y", 260, 2060, 2675, 3310],
  ["AA", 390, 690, 2415, 3160],
  ["AE", 505, 1935, 2540, 3370],
  ["OE", 380, 1730, 2290, 3225],
].map(([name, ...formants]) => ({ name, formants, levels: formantLevels(formants) }));

// How loud each formant is beside the loudest: a vocal tract is a row of
// resonances, so each one is raised or lowered by the slopes of the others.
function formantLevels(formants) {
  const widths = [60, 80, 120, 180]; // typical bandwidths in Hz
  const raw = formants.map((f, i) => formants.reduce(
    (level, other, j) => (i === j ? level : level / Math.abs(1 - (f / other) ** 2)), f / widths[i],
  ));
  return raw.map((level) => level / Math.max(...raw));
}

// Between two vowels a formant moves by equal ratios. `at` runs from the first
// of the three chosen vowels (0) over the second (0.5) to the third (1).
function vowelValue(chosen, key, formant, at) {
  const from = at < 0.5 ? 0 : 1;
  const [a, b] = [from, from + 1].map((i) => VOWELS[chosen[i]][key][formant]);
  return a * Math.pow(b / a, at * 2 - from);
}

export { gcGain, resonanceAt, resonanceDb, BANK_FREQS, BANK_Q, VOWELS, bandwidthToQ, eqGainDb, ladderDb, ladderFeedback, phaserDb, vowelValue };
