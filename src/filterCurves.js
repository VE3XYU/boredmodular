// Numbers and curves for the equalizers and the FilterBank, shared by the audio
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

export { BANK_FREQS, BANK_Q, bandwidthToQ, eqGainDb };
