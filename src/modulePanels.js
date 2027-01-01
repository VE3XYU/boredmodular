// ─── Module panels ──────────────────────────────────────────────────────────
//
// Where every control sits on each module. Coordinates are measured from the
// panel pictures in the reference manual (sourcemats/), one unit per picture
// pixel: every panel is 255 wide and a multiple of 15 tall. (x, y) is the
// centre for jacks and knobs, and the top left for everything with a size.
//
//   title    name drawn at the top left
//   h        panel height
//   ports    portName -> [x, y]
//   knobs    paramKey -> [x, y, radius]
//   resets   paramKey -> preset value; draws the green triangle above the knob
//   lcds     paramKey -> [x, y, w, h]
//   buttons  { key, value } picks one option; { key, toggle: [off, on] } flips
//   arrows   { key, dir: "h" | "v" } step a param down / up
//   sliders  paramKey -> [x, y, w, h]; turned like a knob, by dragging or arrows
//   presets  { text, values } sets several params at once
//   light    [x, y] shows the module's output level; rateLight blinks with an LFO
//   units    paramKey -> the param that says what its display counts in; a click there switches it
//   gateLight   [x, y] is lit while the Gate or Trig jack is high
//   meter    { x, y, w, h, marks: [[dB, x], ...], light } fills from the right by how far the module turns the sound down
//   levels   { x, w, h, ys, numbersY, marks: [[dB, x], ...] } the level bars of two channels
//   mic      true adds a row underneath with the button for the microphone
//   mute     centre of the M button (default: after the title)
//   labels   [text, x, baseline, anchor]; anchor is middle unless given
//   attenFirst   attenuators sit left of their jacks instead of right: true, or the ports where they do
//   frames, lines, fills, glyphs, graph   decoration
//
// Ports and params a panel does not place go in a strip underneath it (see
// moduleLayout.js). That is where controls this synth adds to the original
// live, so the panel above the strip can stay true to the manual. Controls the
// manual shows but the engine lacks are left as blank space, not drawn dead.

import { bipolarPosition, unipolarValue } from "./moduleDefs";
import { BANK_FREQS, VOWELS } from "./filterCurves";
import { masterRate, positionOf, ratioPosition, slaveRatio } from "./lfoRates";
import { stepTime, timeAt, timePosition } from "./envelopeTimes";
import { QUANTIZER_OFF } from "./shaping";
import { EXPANDER_OFF, THRESHOLD_OFF, nearestRatio, ratioAt, ratioKnob, stepRatioTable } from "./dynamics";

const LARGE = 14;
const SMALL = 10;
const ATTEN = 9; // attenuators and mixer levels

const M_BESIDE_OUT = 229;
const OUT_X = 244;

const waveButtons = (x, y, w, step, vertical, values) =>
  values.map((value, i) => ({
    key: "waveform",
    value,
    glyph: value,
    x: vertical ? x : x + i * step,
    y: vertical ? y + i * step : y,
    w,
    h: vertical ? 12 : 13,
  }));

const waveBox = (glyph) => ({ glyph, x: 232, y: 4, w: 18, h: 16 });

// Input, small processing box, output: the row at the right edge of many modules.
const inBoxOut = (y) => ({
  lines: [`M213 ${y}H220M231 ${y}H238`],
  frames: [{ x: 220, y: y - 5, w: 11, h: 11, solid: true }],
});
const inAmpOut = (y) => `M213 ${y}H220M220 ${y - 6}V${y + 6}L231 ${y}ZM231 ${y}H238`;

// Clip, Overdrive and WaveWrapper share one panel: a modulation input, a large
// knob and the transfer curve it sets.
const transferPanel = (title, kind, knob, label, port) => ({
  title,
  h: 45,
  ports: { [port]: [71, 28], In: [206, 33], Out: [OUT_X, 33] },
  knobs: { [`${port}Atten`]: [93, 28, ATTEN], [knob]: [129, 26, LARGE] },
  labels: [[label, 129, 10]],
  graph: { kind, x: 155, y: 3, w: 39, h: 39 },
  ...inBoxOut(33),
});

// Curved marks either side of a fade knob.
const fadeSweep = [
  "M108 6Q101 8 101 15V21Q101 22 103 22Q106 22 106 19Q104 17 105 12Q106 9 108 7.5Z",
  "M129 6Q136 8 136 15V21Q136 22 134 22Q131 22 131 19Q133 17 132 12Q131 9 129 7.5Z",
];

// FilterA and FilterB differ only in the slope drawn between the jacks.
const onePolePanel = (title, slope) => ({
  title,
  h: 30,
  ports: { In: [206, 14], Out: [OUT_X, 14] },
  knobs: { frequency: [174, 14, SMALL] },
  lcds: { frequency: [111, 8, 48, 13] },
  labels: [["6dB", 225, 10]],
  lines: [slope],
});

// The right-hand end of a module with a B button: input, bypass, output.
const bypassRow = (y) => ({
  ports: { In: [206, y], Out: [OUT_X, y] },
  button: { key: "bypass", toggle: ["off", "on"], text: "B", x: 221, y: y - 6, w: 14, h: 13 },
  line: `M213 ${y}H221M235 ${y}H238`,
});
const ladderEnd = bypassRow(77);
const eqEnd = bypassRow(47);
const bankEnd = bypassRow(93);
const phaserEnd = bypassRow(90);
const bankLabel = (freq) => (freq < 1000 ? String(freq) : (freq / 1000).toFixed(1));
const allBands = (value) => Object.fromEntries(BANK_FREQS.map((_, i) => [`band${i + 1}`, value]));

// For a long title, which leaves no room beside it.
const BELOW_TITLE = { mute: [11, 21] };

// AudioIn and PolyAreaIn: a level bar for each side, and the dB numbers between.
const inputMeter = (x) => ({
  x, w: 99, h: 4, ys: [4, 21], numbersY: 18,
  marks: [[30, 1.5], [20, 15.5], [10, 27.5], [7, 43], [5, 54], [3, 66], [2, 77], [1, 86], [0, 96.5]].map(([dB, at]) => [dB, x + at]),
});

// The four Logic modules with a time knob. Between the jacks: the gate that
// comes in, drawn grey, and the one that goes out.
const timerPanel = (title, glyph, incoming) => ({
  title,
  h: 30,
  ports: { In: [206, 14], Out: [OUT_X, 14] },
  knobs: { time: [167, 14, SMALL] },
  lcds: { time: [107, 8, 46, 13] },
  lines: [incoming],
  glyphs: [{ glyph, x: 217, y: 9, w: 16, h: 10, bare: true }],
  ...BELOW_TITLE,
});

// KeyQuant's twelve buttons, laid out like a keyboard: [note, left edge].
const quantKeys = [
  ...[["Cs", 30], ["Ds", 52], ["Fs", 97], ["Gs", 119], ["Bb", 141]].map((k) => [...k, 20]),
  ...[["C", 20], ["D", 42], ["E", 64], ["F", 86], ["G", 107], ["A", 129], ["B", 151]].map((k) => [...k, 35]),
].map(([note, x, y]) => ({ key: `key${note}`, toggle: ["off", "on"], text: note.replace("s", "#"), x, y, w: 19, h: 13 }));

const portamentoPanel = (title, jack, extra) => ({
  title,
  h: 30,
  ports: { [jack]: [184, 14], In: [206, 14], Out: [OUT_X, 14] },
  knobs: { time: [131, 14, SMALL] },
  labels: [["Time", 119, 18, "end"], extra],
  ...inBoxOut(14),
});

// Compressor and Expander: six knobs under a graph and a meter. `marks` are the
// numbers printed under the meter.
const dynamicsPanel = (title, kind, { knobs, marks, light }) => ({
  title,
  h: 105,
  ports: { InL: [10, 22], InR: [10, 39], Side: [35, 22], L: [OUT_X, 75], R: [OUT_X, 92] },
  knobs: Object.fromEntries(knobs.map(([key, , x]) => [key, [x, 88, SMALL]])),
  lcds: Object.fromEntries(knobs.map(([key, , , x, w]) => [key, [x, 61, w, 13]])),
  buttons: [
    { key: "sideOn", toggle: ["off", "on"], text: "Act", x: 32, y: 33, w: 26, h: 13 },
    { key: "monitor", toggle: ["off", "on"], text: "Mon", x: 66, y: 33, w: 26, h: 13 },
    { key: "bypass", toggle: ["off", "on"], text: "B", x: 237, y: 52, w: 14, h: 13 },
  ],
  labels: [
    ["L", 21, 26], ["Side chain", 44, 26, "start"], ["R", 21, 43], ["L", 232, 78], ["R", 232, 96],
    ["Gain reduction dB", 197, 11], [light[0], light[1] - 6, 42, "end"],
    ...marks.map(([dB, x]) => [String(dB), x, 27]), ...knobs.map(([, text, x]) => [text, x, 58]),
  ],
  lines: ["M62 28V39M58 39H66"],
  graph: { kind, x: 97, y: 3, w: 46, h: 46 },
  meter: { x: 150, y: 14, w: 99, h: 4, marks, light: [light[1], 39] },
});

const selectButtons = (y) =>
  ["1", "2", "3", "4"].map((value, i) => ({ key: "select", value, text: value, x: 172 + i * 20, y, w: 20, h: 14 }));

// The slave oscillators B, C, D, E and FM share everything left of x = 150.
const slaveLeft = {
  h: 45,
  ports: { Mst: [11, 34], Out: [OUT_X, 33] },
  knobs: { detune: [104, 26, LARGE], fine: [135, 28, SMALL] },
  resets: { fine: 0 },
  lcds: { partials: [32, 16, 53, 13] },
  arrows: [{ key: "partials", dir: "h", x: 65, y: 31, w: 19, h: 10 }],
  mute: [M_BESIDE_OUT, 33],
  labels: [
    ["Mst", 4, 24, "start"],
    ["Partials", 63, 40, "end"],
    ["Detune", 104, 10],
    ["Fine", 135, 10],
  ],
};
const slaveOsc = (title, glyph, extra) => ({
  ...slaveLeft,
  title,
  ports: { ...slaveLeft.ports, ...extra.ports },
  knobs: { ...slaveLeft.knobs, ...extra.knobs },
  resets: { ...slaveLeft.resets, ...extra.resets },
  lcds: { ...slaveLeft.lcds, ...extra.lcds },
  labels: [...slaveLeft.labels, ...extra.labels],
  frames: extra.frames || [],
  lines: extra.lines || [],
  glyphs: [waveBox(glyph)],
});

const SINE_BANK = [1, 2, 3, 4, 5, 6].map((n) => ({ n, dx: (n - 1) * 41 }));
const byOsc = (fn) => Object.fromEntries(SINE_BANK.map(fn));

// The right-hand end of an envelope: the amplifier, and its level at Env.
const envelopeEnd = (y, envY) => ({
  ports: { In: [206, y], Out: [OUT_X, y], Env: [OUT_X, envY] },
  label: ["Env", 225, envY + 3],
  lines: [inAmpOut(y), `M225 ${envY + 6}V${y - 3}`],
});
const adsrEnd = envelopeEnd(63, 43);
const modEnd = envelopeEnd(78, 57);
const ahdEnd = envelopeEnd(63, 42);
const multiEnd = envelopeEnd(92, 73);

// Sixteen sequencer columns: `x` is the left edge of the first, 12 apart.
const SEQ_COLS = 16;
const SEQ_STEP = 12;
const seqNumbers = (x, baseline) =>
  Array.from({ length: SEQ_COLS }, (_, i) => [String(i + 1), x + 5 + i * SEQ_STEP, baseline]);

// The master LFOs A and B share all but the right-hand end, slave LFOs B to E all
// but the picture of the wave.
const LFO_WAVES = ["sine", "triangle", "sawtooth", "sawDown", "square"];
const rangeButtons = (x, y) => ["Hi", "Lo", "Sub"].map((text, i) => ({ key: "range", value: text.toLowerCase(), text, x, y: y + i * 14, w: 19, h: 13 }));
const monoButton = (x, y) => ({ key: "mono", toggle: ["off", "on"], text: "Mono", x, y, w: 26, h: 13 });
const masterLfoLeft = {
  h: 75,
  ports: { Rst: [13, 33], Slv: [13, 63], RateMod: [30, 56] },
  knobs: { RateModAtten: [52, 57, ATTEN], speed: [80, 51, LARGE], kbt: [137, 57, SMALL], phase: [183, 16, SMALL] },
  resets: { kbt: 1 },
  lcds: { speed: [47, 19, 45, 13], phase: [137, 12, 31, 13] },
  buttons: [monoButton(97, 5), ...rangeButtons(101, 24)],
  labels: [["Rst", 13, 24], ["Rate", 25, 29, "start"], ["Rate", 31, 48], ["Slv", 13, 54], ["Phase", 152, 10], ["KBT", 137, 38]],
  graph: { kind: "lfo", x: 201, y: 6, w: 47, h: 18 },
  edges: [[4, 33]],
};
const slaveLfo = (title, picture, wider = 0) => ({
  title,
  h: 30,
  ports: { Mst: [118 - wider, 14], Out: [OUT_X, 18] },
  knobs: { speed: [191, 14, ATTEN] },
  lcds: { speed: [132 - wider, 8, 45 + wider, 13] },
  units: { speed: "unit" },
  rateLight: [OUT_X, 6],
  labels: [["Mst", 109 - wider, 18, "end"]],
  glyphs: [{ x: 213, y: 6, w: 19, h: 17, ...picture }],
});

const PANELS = {
  // ── Oscillators ──
  MasterOsc: {
    title: "MasterOsc",
    h: 45,
    ports: { Slv: [11, 34], Pitch1: [164, 28], Pitch2: [206, 28] },
    knobs: { coarse: [104, 26, LARGE], fine: [135, 28, SMALL], Pitch1Atten: [186, 29, ATTEN], Pitch2Atten: [228, 29, ATTEN] },
    resets: { fine: 0 },
    lcds: { frequency: [32, 21, 53, 13] },
    buttons: [{ key: "kbt", toggle: ["off", "on"], text: "KBT", x: 228, y: 4, w: 23, h: 13 }],
    mute: [186, 8], // no room for it beside the title
    labels: [["Slv", 4, 25, "start"], ["Coarse", 104, 10], ["Fine", 135, 10], ["Pitch", 165, 19], ["Pitch", 206, 19]],
  },
  OscA: {
    title: "OscA",
    h: 90,
    ports: { Slv: [15, 47], Pitch1: [11, 74], Pitch2: [53, 74], FmMod: [98, 74], Sync: [148, 74], PWMod: [181, 65], Out: [OUT_X, 78] },
    knobs: {
      coarse: [82, 40, LARGE], fine: [115, 41, SMALL], kbt: [148, 41, SMALL], pulseWidth: [193, 39, SMALL], pwModDepth: [203, 66, ATTEN],
      Pitch1Atten: [33, 75, ATTEN], Pitch2Atten: [75, 75, ATTEN], fmDepth: [120, 75, ATTEN],
    },
    resets: { fine: 0, kbt: 1, pulseWidth: 0.5 },
    lcds: { frequency: [10, 26, 53, 13] },
    buttons: waveButtons(229, 9, 21, 14, true, ["square", "sawtooth", "triangle", "sine"]),
    mute: [M_BESIDE_OUT, 78],
    labels: [
      ["Freq", 10, 23, "start"], ["Slv", 24, 51, "start"], ["Coarse", 82, 22], ["Fine", 115, 22], ["KBT", 148, 22], ["PWidth", 193, 19],
      ["Pitch", 13, 65], ["Pitch", 53, 65], ["FMA", 99, 65], ["Sync", 148, 65],
    ],
    frames: [{ x: 170, y: 9, w: 47, h: 71 }],
    lines: ["M217 15H229"],
    edges: [[139, 74]],
  },
  OscB: {
    title: "OscB",
    h: 90,
    ports: { Slv: [15, 47], Pitch1: [11, 74], Pitch2: [53, 74], FmMod: [98, 74], Out: [OUT_X, 78] },
    knobs: {
      coarse: [82, 40, LARGE], fine: [115, 41, SMALL], kbt: [148, 41, SMALL],
      Pitch1Atten: [33, 75, ATTEN], Pitch2Atten: [75, 75, ATTEN], fmDepth: [120, 75, ATTEN],
    },
    resets: { fine: 0, kbt: 1 },
    lcds: { frequency: [10, 26, 53, 13] },
    buttons: waveButtons(229, 9, 21, 14, true, ["square", "sawtooth", "triangle", "sine"]),
    mute: [M_BESIDE_OUT, 78],
    labels: [
      ["Freq", 10, 23, "start"], ["Slv", 24, 51, "start"], ["Coarse", 82, 22], ["Fine", 115, 22], ["KBT", 148, 22],
      ["Pitch", 13, 65], ["Pitch", 53, 65], ["FMA", 99, 65],
    ],
  },
  OscC: {
    title: "OscC",
    h: 60,
    ports: { Slv: [13, 47], PitchMod: [49, 43], AM: [186, 12], FMA: [172, 43], Out: [OUT_X, 48] },
    knobs: {
      PitchModAtten: [71, 44, ATTEN], coarse: [104, 39, LARGE], fine: [135, 43, SMALL],
      fmDepth: [194, 44, ATTEN],
    },
    resets: { fine: 0 },
    lcds: { frequency: [32, 18, 53, 13] },
    buttons: [{ key: "kbt", toggle: ["off", "on"], text: "KBT", x: 200, y: 13, w: 24, h: 14 }],
    mute: [M_BESIDE_OUT, 48],
    labels: [
      ["Freq", 6, 23, "start"], ["Slv", 22, 51, "start"], ["Coarse", 104, 23], ["Fine", 135, 23],
      ["AM", 178, 16, "end"], ["FMA", 172, 34],
    ],
    frames: [{ x: 3, y: 14, w: 149, h: 42 }],
    glyphs: [waveBox("sine")],
  },
  SpectralOsc: {
    title: "SpectralOsc",
    h: 75,
    ports: { Slv: [12, 33], Pitch1: [12, 58], Pitch2: [57, 58], FMA: [103, 58], ShapeMod: [173, 57], Out: [OUT_X, 63] },
    knobs: {
      coarse: [109, 26, LARGE], fine: [145, 28, SMALL], spectralShape: [187, 34, SMALL], ShapeModAtten: [195, 59, ATTEN],
      Pitch1Atten: [34, 59, ATTEN], Pitch2Atten: [79, 59, ATTEN], fmDepth: [125, 59, ATTEN],
    },
    resets: { fine: 0 },
    lcds: { frequency: [35, 25, 53, 13] },
    buttons: [
      { key: "kbt", toggle: ["off", "on"], text: "KBT", x: 139, y: 53, w: 21, h: 13 },
      { key: "partialsMode", value: "odd", text: "Odd", x: 212, y: 37, w: 19, h: 13 },
      { key: "partialsMode", value: "all", text: "All", x: 231, y: 37, w: 19, h: 13 },
    ],
    mute: [M_BESIDE_OUT, 63],
    labels: [
      ["Slv", 12, 24], ["Freq", 62, 21], ["Coarse", 110, 10], ["Fine", 145, 10], ["Spectral", 186, 12], ["shape", 187, 21],
      ["Partials", 231, 33], ["Pitch", 13, 50], ["Pitch", 57, 50], ["FMA", 103, 50],
    ],
    frames: [{ x: 163, y: 3, w: 45, h: 67 }],
    glyphs: [waveBox("spectral")],
  },
  FormantOsc: {
    title: "FormantOsc",
    h: 60,
    ports: { Pitch1: [13, 42], Pitch2: [54, 42], Slv: [162, 48], Out: [OUT_X, 48] },
    knobs: {
      Pitch1Atten: [35, 43, ATTEN], Pitch2Atten: [76, 43, ATTEN], coarse: [108, 39, LARGE], fine: [138, 43, SMALL],
      timbre: [217, 21, SMALL],
    },
    resets: { fine: 0 },
    lcds: { frequency: [34, 19, 53, 13], timbre: [173, 15, 29, 13] },
    buttons: [{ key: "kbt", toggle: ["off", "on"], text: "KBT", x: 182, y: 39, w: 25, h: 14 }],
    mute: [M_BESIDE_OUT, 48],
    labels: [["Freq", 6, 23, "start"], ["Coarse", 108, 23], ["Fine", 138, 23], ["Timbre", 188, 12], ["Slv", 162, 39]],
    frames: [{ x: 4, y: 14, w: 148, h: 42 }],
    glyphs: [waveBox("formant")],
  },
  OscSlvA: {
    title: "OscSlvA",
    h: 60,
    ports: { Mst: [11, 48], Sync: [22, 32], FMA: [173, 43], AM: [232, 29], Out: [OUT_X, 48] },
    knobs: { detune: [114, 34, LARGE], fine: [145, 36, SMALL], fmDepth: [195, 44, ATTEN] },
    resets: { fine: 0 },
    lcds: { partials: [40, 22, 53, 13] },
    arrows: [{ key: "partials", dir: "h", x: 74, y: 38, w: 19, h: 10 }],
    buttons: waveButtons(162, 4, 22, 22, false, ["sine", "triangle", "sawtooth", "square"]),
    mute: [M_BESIDE_OUT, 48],
    labels: [
      ["Mst", 20, 52, "start"], ["Sync", 22, 23], ["Partials", 72, 47, "end"], ["Detune", 114, 16], ["Fine", 146, 16],
      ["FMA", 174, 33], ["AM", 224, 33, "end"],
    ],
    edges: [[12, 32]],
  },
  OscSlvB: slaveOsc("OscSlvB", "square", {
    ports: { PwMod: [161, 26] },
    knobs: { PwModAtten: [183, 26, ATTEN], pulseWidth: [206, 25, SMALL] },
    resets: { pulseWidth: 0.5 },
    labels: [["PW", 161, 14]],
    frames: [{ x: 152, y: 5, w: 67, h: 34 }],
  }),
  OscSlvC: slaveOsc("OscSlvC", "sawtooth", {
    ports: { FMA: [172, 24] },
    knobs: { fmDepth: [194, 25, ATTEN] },
    labels: [["FMA", 172, 15]],
  }),
  OscSlvD: slaveOsc("OscSlvD", "triangle", {
    ports: { FMA: [172, 24] },
    knobs: { fmDepth: [194, 25, ATTEN] },
    labels: [["FMA", 172, 15]],
  }),
  OscSlvE: slaveOsc("OscSlvE", "sine", {
    ports: { FMA: [163, 25], AM: [208, 25] },
    knobs: { fmDepth: [185, 26, ATTEN] },
    labels: [["FMA", 164, 16], ["AM", 209, 16]],
  }),
  OscSlvFM: {
    ...slaveOsc("OscSlvFM", "sine", {
      ports: { Sync: [163, 19], FMB: [187, 19] },
      knobs: { fmDepth: [209, 20, ATTEN] },
      lcds: { octShift: [157, 28, 36, 13] },
      labels: [["Sync", 162, 10], ["FMB", 188, 10]],
      lines: ["M149 3V42"],
    }),
    edges: [[154, 19]],
  },
  OscSineBank: {
    title: "OscSineBank",
    h: 150,
    ports: {
      ...byOsc(({ n, dx }) => [`AM${n}`, [13 + dx, 121]]),
      Mst: [49, 139], Sync: [101, 139], MixIn: [151, 139], Out: [OUT_X, 139],
    },
    knobs: {
      ...byOsc(({ n, dx }) => [`tune${n}`, [32 + dx, 56, SMALL]]),
      ...byOsc(({ n, dx }) => [`fine${n}`, [32 + dx, 86, SMALL]]),
      ...byOsc(({ n, dx }) => [`level${n}`, [32 + dx, 118, SMALL]]),
    },
    resets: byOsc(({ n }) => [`fine${n}`, 0]),
    lcds: byOsc(({ n, dx }) => [`tune${n}`, [6 + dx, 23, 38, 12]]),
    arrows: SINE_BANK.map(({ n, dx }) => ({ key: `tune${n}`, dir: "v", x: 8 + dx, y: 48, w: 10, h: 20 })),
    labels: [
      ["Sine slave oscillator bank", 169, 10],
      ...SINE_BANK.flatMap(({ n, dx }) => [
        [`Osc${n}`, 25 + dx, 21], ["Tune", 25 + dx, 45], ["level", 33 + dx, 107], ["am", 13 + dx, 113],
      ]),
      ["Mst", 59, 143, "start"], ["Sync", 110, 143, "start"], ["Mix in", 161, 143, "start"],
    ],
    lines: ["M34 131H194"],
    edges: [[92, 139]],
  },
  Noise: {
    title: "Noise",
    h: 30,
    ports: { Out: [OUT_X, 14] },
    buttons: [
      { key: "color", value: "white", text: "White", x: 126, y: 8, w: 30, h: 13 },
      { key: "color", value: "pink", text: "Pink", x: 156, y: 8, w: 30, h: 13 },
    ],
    glyphs: [{ glyph: "noise", x: 213, y: 6, w: 18, h: 16 }],
  },
  PercOsc: {
    title: "PercOsc",
    h: 60,
    ports: { Amp: [13, 32], Trig: [13, 48], PitchMod: [112, 40], Out: [OUT_X, 48] },
    knobs: {
      click: [56, 37, SMALL], decay: [82, 37, SMALL], PitchModAtten: [134, 41, ATTEN],
      frequency: [171, 32, LARGE], fine: [201, 33, SMALL],
    },
    resets: { fine: 0 },
    lcds: { frequency: [101, 12, 53, 13] },
    buttons: [{ key: "punch", toggle: ["off", "on"], text: "Punch", x: 221, y: 23, w: 29, h: 13 }],
    mute: [M_BESIDE_OUT, 48],
    labels: [
      ["Amp", 14, 23], ["Trig", 21, 52, "start"], ["Click", 55, 24], ["Dcy", 82, 24], ["Pitch", 171, 13], ["Fine", 201, 13],
    ],
    frames: [{ x: 96, y: 4, w: 119, h: 50 }],
    glyphs: [waveBox("perc")],
    edges: [[4, 48]],
  },
  DrumSynth: {
    title: "DrumSynth",
    h: 135,
    ports: { Trig: [13, 39], VelMod: [13, 79], PitchMod: [13, 120], Out: [OUT_X, 123] },
    knobs: {
      masterPitch: [45, 64, SMALL], masterDecay: [45, 89, SMALL], masterLevel: [45, 116, SMALL],
      slaveRatio: [100, 64, SMALL], slaveDecay: [100, 89, SMALL], slaveLevel: [100, 116, SMALL],
      filterFreq: [135, 37, SMALL], filterRes: [160, 37, SMALL], filterSweep: [185, 37, SMALL], filterDecay: [211, 37, SMALL],
      bendAmt: [145, 77, SMALL], bendDecay: [169, 77, SMALL], click: [206, 77, SMALL], noiseLevel: [237, 77, SMALL],
    },
    lcds: { masterPitch: [29, 36, 43, 13], slaveRatio: [75, 36, 41, 13] },
    buttons: [
      { key: "filterMode", value: "HP", text: "HP", x: 227, y: 6, w: 22, h: 13 },
      { key: "filterMode", value: "BP", text: "BP", x: 227, y: 21, w: 22, h: 13 },
      { key: "filterMode", value: "LP", text: "LP", x: 227, y: 36, w: 22, h: 13 },
    ],
    mute: [M_BESIDE_OUT, 123],
    labels: [
      ["Trig", 13, 30], ["Vel", 13, 70], ["Pitch", 13, 111],
      ["OSC", 73, 24], ["Master", 50, 33], ["Slave", 96, 33], ["Tune", 72, 66], ["Dcy", 72, 92], ["Lvl", 72, 119],
      ["Noise Filter", 172, 12], ["Freq", 135, 24], ["Res", 160, 24], ["Swp", 185, 24], ["Dcy", 211, 24],
      ["B", 127, 63], ["e", 127, 70], ["n", 127, 77], ["d", 127, 85],
      ["Amt", 145, 64], ["Dcy", 169, 64], ["Click", 205, 64], ["Noise", 237, 64],
    ],
    frames: [{ x: 26, y: 15, w: 93, h: 114 }, { x: 122, y: 3, w: 130, h: 48 }],
    lines: ["M122.5 57V86", "M185.5 57V86"],
  },

  // ── Filters ──
  FilterA: onePolePanel("FilterA", "M218.5 12V23.5H232C229 18 224 13 218.5 13"),
  FilterB: onePolePanel("FilterB", "M232.5 12V23.5H219C222 18 227 13 232.5 13"),
  FilterC: {
    title: "FilterC",
    h: 60,
    ports: { In: [206, 34], HP: [OUT_X, 19], BP: [OUT_X, 34], LP: [OUT_X, 49] },
    knobs: { frequency: [78, 37, LARGE], resonance: [163, 37, LARGE] },
    lcds: { frequency: [11, 32, 46, 13], resonance: [112, 24, 23, 13] },
    buttons: [{ key: "gainComp", toggle: ["off", "on"], text: "GC", x: 112, y: 41, w: 23, h: 13 }],
    labels: [
      ["12db static multimode filter", 152, 10], ["Freq", 33, 28], ["Resonance", 124, 22],
      ["HP", 235, 23, "end"], ["BP", 235, 38, "end"], ["LP", 235, 53, "end"],
    ],
    frames: [{ x: 5, y: 18, w: 92, h: 38 }],
    lines: ["M213 34H221M221 19H217V49H221"],
  },
  FilterD: {
    title: "FilterD",
    h: 75,
    ports: { FreqMod: [26, 55], In: [206, 47], HP: [OUT_X, 30], BP: [OUT_X, 47], LP: [OUT_X, 63] },
    knobs: { FreqModAtten: [48, 56, ATTEN], frequency: [84, 48, LARGE], kbt: [119, 44, SMALL], resonance: [168, 55, LARGE] },
    resets: { kbt: 1 },
    lcds: { frequency: [10, 29, 46, 13], resonance: [157, 25, 23, 13] },
    labels: [
      ["12db multimode filter", 158, 10], ["Freq", 33, 25], ["KBT", 119, 26], ["Resonance", 168, 22],
      ["HP", 235, 34, "end"], ["BP", 235, 51, "end"], ["LP", 235, 67, "end"],
    ],
    frames: [{ x: 5, y: 15, w: 132, h: 55 }],
    lines: ["M213 47H221M221 30H217V63H221"],
  },
  FilterE: {
    title: "FilterE",
    h: 90,
    ports: { FreqMod1: [14, 47], FreqMod2: [14, 71], ResMod: [154, 73], In: [206, 79], Out: [OUT_X, 79] },
    knobs: {
      FreqMod1Atten: [36, 48, ATTEN], FreqMod2Atten: [36, 72, ATTEN], frequency: [69, 49, LARGE], kbt: [98, 68, SMALL],
      resonance: [167, 45, LARGE], ResModAtten: [176, 74, ATTEN],
    },
    resets: { kbt: 1 },
    lcds: { frequency: [46, 20, 46, 13], resonance: [166, 16, 23, 13] },
    buttons: [
      { key: "filterType", value: "notch", text: "BR", x: 115, y: 21, w: 20, h: 13 },
      { key: "filterType", value: "highpass", text: "HP", x: 115, y: 35, w: 20, h: 13 },
      { key: "filterType", value: "bandpass", text: "BP", x: 115, y: 49, w: 20, h: 13 },
      { key: "filterType", value: "lowpass", text: "LP", x: 115, y: 64, w: 20, h: 13 },
      { key: "gainComp", toggle: ["off", "on"], text: "GC", x: 142, y: 16, w: 22, h: 13 },
      { key: "slope", value: "12dB", text: "12", x: 203, y: 51, w: 20, h: 13 },
      { key: "slope", value: "24dB", text: "24", x: 223, y: 51, w: 20, h: 13 },
    ],
    mute: [M_BESIDE_OUT, 79],
    labels: [["Freq", 24, 29, "start"], ["KBT", 98, 50], ["Res", 166, 13], ["dB/Oct", 223, 48]],
    frames: [{ x: 4, y: 16, w: 108, h: 69 }, { x: 138, y: 3, w: 54, h: 83 }],
    lines: ["M213 79H223"],
    graph: { kind: "filter", x: 196, y: 4, w: 54, h: 34 },
  },

  FilterF: {
    title: "FilterF",
    h: 90,
    ports: { FreqMod1: [14, 38], FreqMod2: [14, 66], ...ladderEnd.ports },
    knobs: {
      FreqMod1Atten: [36, 39, ATTEN], FreqMod2Atten: [36, 67, ATTEN], frequency: [74, 61, LARGE],
      kbt: [115, 57, SMALL], resonance: [160, 61, LARGE],
    },
    resets: { kbt: 1 },
    lcds: { frequency: [52, 29, 46, 13], resonance: [149, 29, 23, 13] },
    buttons: [
      ...["12", "18", "24"].map((text, i) => ({ key: "slope", value: `${text}dB`, text, x: 190 + i * 20, y: 50, w: 20, h: 14 })),
      ladderEnd.button,
    ],
    labels: [["Classic LP filter", 142, 10], ["Freq", 73, 26], ["KBT", 115, 38], ["Res", 160, 26], ["dB/Oct", 219, 47]],
    frames: [{ x: 5, y: 16, w: 127, h: 68 }, { x: 138, y: 16, w: 44, h: 68 }],
    lines: [ladderEnd.line],
    graph: { kind: "ladder", x: 191, y: 3, w: 55, h: 35 },
  },
  VocalFilter: {
    title: "VocalFilter",
    h: 75,
    ports: { FreqMod: [47, 57], VowelMod: [97, 57], In: [206, 61], Out: [OUT_X, 61] },
    knobs: {
      resonance: [16, 49, SMALL], shift: [68, 33, SMALL], FreqModAtten: [69, 57, ATTEN],
      VowelModAtten: [119, 57, ATTEN], navigator: [148, 53, LARGE], InAtten: [184, 60, ATTEN],
    },
    attenFirst: ["In"],
    resets: { resonance: 8, shift: 0 },
    lcds: { vowel1: [89, 23, 27, 13], vowel2: [130, 17, 27, 13], vowel3: [172, 23, 27, 13] },
    arrows: [
      { key: "vowel1", dir: "v", x: 117, y: 20, w: 11, h: 19 },
      { key: "vowel2", dir: "v", x: 159, y: 14, w: 11, h: 19 },
      { key: "vowel3", dir: "v", x: 201, y: 20, w: 11, h: 19 },
    ],
    labels: [["Vowel navigator", 149, 10], ["Res", 16, 30], ["Freq", 46, 26]],
    frames: [{ x: 32, y: 15, w: 51, h: 55 }, { x: 220, y: 56, w: 11, h: 11, solid: true }],
    lines: inBoxOut(61).lines,
  },
  FilterBank: {
    title: "Filter Bank",
    h: 105,
    ports: bankEnd.ports,
    sliders: Object.fromEntries(BANK_FREQS.map((_, i) => [`band${i + 1}`, [13 + i * 17, 25, 11, 47]])),
    presets: [
      { text: "Min", values: allBands(0), x: 107, y: 87, w: 21, h: 14 },
      { text: "Max", values: allBands(1), x: 135, y: 87, w: 21, h: 14 },
    ],
    buttons: [bankEnd.button],
    labels: [...BANK_FREQS.map((freq, i) => [bankLabel(freq), 18.5 + i * 17, 23]), ["Presets", 101, 97, "end"]],
    frames: [{ x: 8, y: 14, w: 242, h: 64 }],
    lines: [bankEnd.line],
  },
  EqMid: {
    title: "EqMid",
    h: 60,
    ports: eqEnd.ports,
    knobs: { frequency: [21, 36, LARGE], eqGain: [111, 41, SMALL], bandwidth: [154, 41, SMALL], InAtten: [184, 46, ATTEN] },
    attenFirst: true,
    lcds: { frequency: [41, 30, 44, 13], eqGain: [92, 14, 38, 13], bandwidth: [136, 14, 38, 13] },
    buttons: [eqEnd.button],
    light: [OUT_X, 36],
    labels: [["Freq", 62, 28], ["Gain", 112, 12], ["BW", 156, 12]],
    lines: [eqEnd.line],
    graph: { kind: "eq", x: 195, y: 2, w: 55, h: 30 },
  },
  EqShelving: {
    title: "EqShelving",
    h: 60,
    ports: eqEnd.ports,
    knobs: { frequency: [20, 37, LARGE], eqGain: [124, 42, SMALL], InAtten: [184, 46, ATTEN] },
    attenFirst: true,
    lcds: { frequency: [41, 31, 44, 13], eqGain: [101, 15, 45, 13] },
    buttons: [
      { key: "band", value: "hi", text: "Hi", x: 160, y: 5, w: 20, h: 14 },
      { key: "band", value: "lo", text: "Lo", x: 160, y: 19, w: 20, h: 14 },
      eqEnd.button,
    ],
    light: [OUT_X, 36],
    labels: [["Freq", 62, 28], ["Gain", 123, 12]],
    lines: [eqEnd.line],
    graph: { kind: "eq", x: 195, y: 2, w: 55, h: 30 },
  },

  // ── Modulators ──
  ADSREnv: {
    title: "ADSR-Env",
    h: 75,
    ports: { Gate: [13, 30], Retrig: [13, 47], Amp: [13, 63], ...adsrEnd.ports },
    knobs: { attack: [71, 58, SMALL], decay: [108, 58, SMALL], sustain: [145, 58, SMALL], release: [182, 58, SMALL] },
    lcds: { attack: [55, 33, 33, 13], decay: [92, 33, 33, 13], sustain: [129, 33, 33, 13], release: [166, 33, 33, 13] },
    buttons: [
      ...["log", "lin", "exp"].map((value, i) => ({ key: "attackCurve", value, glyph: value, x: 55 + i * 22, y: 16, w: 22, h: 13 })),
      { key: "invert", toggle: ["off", "on"], glyph: "invert", x: 150, y: 16, w: 24, h: 13 },
    ],
    gateLight: [13, 18],
    labels: [["A", 53, 66], ["D", 90, 66], ["S", 127, 66], ["R", 164, 66], ["Gate", 22, 34, "start"], ["Retrig", 22, 52, "start"], ["Amp", 22, 68, "start"], adsrEnd.label],
    lines: adsrEnd.lines,
    graph: { kind: "envelope", x: 183, y: 3, w: 68, h: 26 },
    edges: [[4, 47]],
  },
  ADEnv: {
    title: "AD-Env",
    h: 45,
    ports: { Trig: [14, 34], Amp: [47, 34], In: [206, 34], Out: [OUT_X, 34], Env: [OUT_X, 16] },
    knobs: { attack: [111, 29, SMALL], decay: [163, 29, SMALL] },
    lcds: { attack: [94, 4, 33, 13], decay: [147, 4, 33, 13] },
    buttons: [{ key: "trigger", toggle: ["trig", "gate"], text: "Gate", x: 6, y: 13, w: 25, h: 14 }],
    gateLight: [26, 34],
    // Only in Trig mode, where the edge is all that counts.
    trigEdge: { key: "trigger", value: "trig", at: [4, 34] },
    labels: [["Amp", 48, 25], ["Attack", 98, 35, "end"], ["Dcy", 150, 35, "end"]],
    lines: [inAmpOut(34)],
    graph: { kind: "adEnvelope", x: 195, y: 2, w: 39, h: 24 },
  },
  ModEnv: {
    title: "Mod-Env",
    h: 90,
    ports: { Amp: [14, 31], Gate: [13, 55], Retrig: [13, 79], AttackMod: [40, 73], DecayMod: [80, 73], SustainMod: [120, 73], ReleaseMod: [160, 73], ...modEnd.ports },
    knobs: {
      attack: [53, 44, SMALL], decay: [90, 44, SMALL], sustain: [126, 44, SMALL], release: [163, 44, SMALL],
      AttackModAtten: [62, 73, ATTEN], DecayModAtten: [102, 73, ATTEN], SustainModAtten: [142, 73, ATTEN], ReleaseModAtten: [182, 73, ATTEN],
    },
    lcds: { attack: [34, 17, 33, 13], decay: [71, 17, 33, 13], sustain: [107, 17, 33, 13], release: [143, 17, 33, 13] },
    buttons: [{ key: "invert", toggle: ["off", "on"], glyph: "invert", x: 181, y: 37, w: 24, h: 14 }],
    gateLight: [25, 55],
    labels: [["Amp", 14, 22], ["Gate", 13, 46], ["Retrig", 15, 70], ["A", 37, 49], ["D", 75, 49], ["S", 111, 49], ["R", 148, 49], modEnd.label],
    lines: modEnd.lines,
    graph: { kind: "envelope", x: 181, y: 4, w: 69, h: 27 },
    edges: [[4, 79]],
  },
  AHDEnv: {
    title: "AHD-Env",
    h: 75,
    ports: { Trig: [13, 33], Amp: [14, 63], AttackMod: [59, 61], HoldMod: [107, 61], DecayMod: [155, 61], ...ahdEnd.ports },
    knobs: {
      attack: [60, 40, SMALL], hold: [107, 40, SMALL], decay: [155, 40, SMALL],
      AttackModAtten: [81, 61, ATTEN], HoldModAtten: [129, 61, ATTEN], DecayModAtten: [177, 61, ATTEN],
    },
    lcds: { attack: [40, 15, 33, 13], hold: [88, 15, 33, 13], decay: [137, 15, 33, 13] },
    gateLight: [26, 33],
    labels: [["Trig", 13, 24], ["Amp", 15, 54], ["A", 44, 42], ["H", 90, 42], ["D", 138, 42], ahdEnd.label],
    lines: ahdEnd.lines,
    graph: { kind: "ahdEnvelope", x: 182, y: 4, w: 71, h: 26 },
    edges: [[4, 33]],
  },
  MultiEnv: {
    title: "Multi-Env",
    h: 105,
    ports: { Gate: [12, 38], Amp: [12, 87], ...multiEnd.ports },
    knobs: {
      l1: [45, 48, SMALL], l2: [80, 48, SMALL], l3: [115, 48, SMALL], l4: [150, 48, SMALL],
      t1: [45, 88, SMALL], t2: [80, 88, SMALL], t3: [115, 88, SMALL], t4: [150, 88, SMALL], t5: [185, 88, SMALL],
    },
    lcds: {
      l1: [25, 22, 33, 13], l2: [60, 22, 33, 13], l3: [95, 22, 33, 13], l4: [130, 22, 33, 13],
      t1: [25, 63, 33, 13], t2: [60, 63, 33, 13], t3: [95, 63, 33, 13], t4: [130, 63, 33, 13], t5: [165, 63, 33, 13],
      sustainAt: [196, 45, 19, 13],
    },
    arrows: [{ key: "sustainAt", dir: "v", x: 217, y: 42, w: 10, h: 20 }],
    buttons: ["bipolar", "uniexp", "unilin"].map((value, i) => ({ key: "segments", value, glyph: value === "bipolar" ? "segments" : value, x: 97 + i * 22, y: 4, w: 22, h: 13 })),
    gateLight: [12, 50],
    labels: [
      ["Gate", 12, 29], ["Amp", 13, 78], ["Sustain", 211, 40], multiEnd.label,
      ...["L1", "L2", "L3", "L4"].map((text, i) => [text, 29 + i * 35, 46]),
      ...["T1", "T2", "T3", "T4", "T5"].map((text, i) => [text, 29 + i * 35, 86]),
    ],
    lines: multiEnd.lines,
    graph: { kind: "multiEnvelope", x: 169, y: 4, w: 84, h: 26 },
  },
  EnvFollower: {
    title: "EnvFollower",
    h: 45,
    ...BELOW_TITLE,
    ports: { In: [206, 33], Out: [OUT_X, 33] },
    knobs: { attack: [118, 29, SMALL], release: [173, 29, SMALL] },
    lcds: { attack: [99, 4, 37, 13], release: [154, 4, 37, 13] },
    labels: [["Atk", 104, 34, "end"], ["Rel", 159, 34, "end"]],
    ...inBoxOut(33),
  },
  LFO: {
    title: "LFOC",
    h: 60,
    ports: { Slv: [10, 48], RateMod: [35, 44], Out: [OUT_X, 48] },
    knobs: { RateModAtten: [57, 45, ATTEN], speed: [112, 34, LARGE] },
    lcds: { speed: [50, 18, 45, 13] },
    buttons: [...rangeButtons(131, 10), monoButton(178, 32), ...waveButtons(156, 6, 19, 19, false, LFO_WAVES)],
    mute: [M_BESIDE_OUT, 48],
    rateLight: [OUT_X, 36],
    labels: [["Rate", 112, 16], ["Rate", 34, 34], ["Slv", 10, 38]],
  },
  LFOA: {
    title: "LFOA",
    ...masterLfoLeft,
    ports: { ...masterLfoLeft.ports, Out: [OUT_X, 63] },
    buttons: [...masterLfoLeft.buttons, ...waveButtons(156, 33, 19, 19, false, LFO_WAVES)],
    mute: [M_BESIDE_OUT, 63],
    rateLight: [OUT_X, 52],
  },
  LFOB: {
    title: "LFOB",
    ...masterLfoLeft,
    ports: { ...masterLfoLeft.ports, PwMod: [168, 53], Out: [OUT_X, 63] },
    knobs: { ...masterLfoLeft.knobs, PwModAtten: [191, 54, ATTEN], pulseWidth: [215, 52, SMALL] },
    resets: { ...masterLfoLeft.resets, pulseWidth: 0.5 },
    labels: [...masterLfoLeft.labels, ["PW", 159, 42, "start"]],
    frames: [{ x: 156, y: 32, w: 75, h: 36 }],
    rateLight: [OUT_X, 51],
  },
  LFOSlvA: {
    title: "LFOSlvA",
    h: 60,
    ports: { Mst: [13, 27], Rst: [13, 48], Out: [OUT_X, 48] },
    knobs: { speed: [102, 37, LARGE], phase: [183, 16, SMALL] },
    lcds: { speed: [41, 19, 45, 13], phase: [140, 13, 29, 13] },
    units: { speed: "unit" },
    buttons: [monoButton(50, 41), ...waveButtons(123, 38, 19, 19, false, LFO_WAVES)],
    mute: [M_BESIDE_OUT, 48],
    rateLight: [OUT_X, 36],
    labels: [["Mst", 22, 31, "start"], ["Rst", 22, 52, "start"], ["Rate", 102, 18], ["Phase", 154, 10]],
    graph: { kind: "lfo", x: 201, y: 6, w: 47, h: 18 },
    edges: [[4, 48]],
  },
  LFOSlvB: slaveLfo("LFOSlvB", { glyph: "sawtooth" }),
  LFOSlvC: slaveLfo("LFOSlvC", { glyph: "sine" }),
  LFOSlvD: slaveLfo("LFOSlvD", { glyph: "square" }),
  LFOSlvE: slaveLfo("LFOSlvE", { glyph: "triangle" }),
  ClkGen: {
    title: "ClkGen",
    h: 45,
    ports: { Reset: [14, 21], Slv: [14, 35], Clk24: [OUT_X, 9], Clk4: [OUT_X, 22], Sync: [OUT_X, 35] },
    knobs: { bpm: [138, 26, ATTEN] },
    lcds: { bpm: [71, 20, 53, 13] },
    buttons: [{ key: "active", toggle: ["off", "on"], text: "On", x: 154, y: 20, w: 24, h: 13 }],
    labels: [["Reset", 22, 25, "start"], ["Slv", 22, 39, "start"], ["Rate", 97, 17], ["24 pulses/b", 234, 13, "end"], ["4 pulses/b", 234, 26, "end"], ["Sync", 234, 39, "end"]],
    edges: [[5, 21]],
  },
  ClkRndGen: {
    title: "ClkRndGen",
    h: 30,
    ports: { Clk: [206, 14], Out: [OUT_X, 14] },
    buttons: [monoButton(109, 8), { key: "colored", toggle: ["off", "on"], text: "Col", x: 139, y: 8, w: 26, h: 13 }],
    labels: [["Clk", 192, 18, "end"]],
    glyphs: [{ glyph: "randomSteps", x: 217, y: 8, w: 16, h: 14, bare: true }],
    edges: [[196, 14]],
  },
  RndStepGen: { ...slaveLfo("RndStepGen", { glyph: "randomSteps", bare: true }), ...BELOW_TITLE },
  RandomGen: { ...slaveLfo("RandomGen", { glyph: "random", bare: true }, 8), ...BELOW_TITLE },
  RndPulsGen: {
    title: "RndPulsGen",
    h: 30,
    ports: { Out: [OUT_X, 18] },
    knobs: { density: [191, 14, ATTEN] },
    rateLight: [OUT_X, 6],
    labels: [["Density", 177, 18, "end"]],
    glyphs: [{ glyph: "randomPulses", x: 214, y: 8, w: 18, h: 14, bare: true }],
  },
  PatternGen: {
    title: "PatternGen",
    h: 60,
    ...BELOW_TITLE,
    ports: { Clk: [14, 47], Rst: [41, 47], PatMod: [79, 31], Out: [OUT_X, 48] },
    knobs: { pattern: [113, 41, SMALL], bank: [152, 41, SMALL] },
    lcds: { pattern: [102, 15, 23, 13], bank: [141, 15, 23, 13], steps: [178, 20, 23, 13] },
    arrows: [{ key: "steps", dir: "v", x: 204, y: 17, w: 10, h: 20 }],
    buttons: [{ key: "delta", toggle: ["high", "low"], text: "Low", x: 228, y: 15, w: 24, h: 13 }, monoButton(182, 42)],
    labels: [["Clk", 14, 38], ["Rst", 41, 38], ["Pattern", 113, 12], ["Bank", 152, 12], ["Step", 189, 17], ["Delta", 239, 12], ["Out", OUT_X, 39]],
    lines: ["M79 25V21H102M125 21H141"],
    edges: [[5, 47], [31, 47]],
  },
  EventSeq: {
    title: "EventSeq",
    h: 75,
    ports: { Clk: [13, 21], Rst: [13, 43], Out1: [OUT_X, 50], Out2: [OUT_X, 64] },
    lcds: { steps: [175, 5, 23, 13] },
    arrows: [{ key: "steps", dir: "v", x: 202, y: 2, w: 10, h: 20 }],
    labels: [
      ["Clk", 22, 25, "start"], ["Rst", 13, 35], ["Step", 170, 15, "end"], ["Out", 243, 41],
      ...seqNumbers(28, 33),
    ],
    lines: ["M218 50H238M218 64H238"],
    edges: [[4, 21], [4, 43]],
    seq: { x: 28, w: 10, ledY: 38, y: 44, rowH: 13, rowStep: 14 },
  },
  CtrlSeq: {
    title: "CtrlSeq",
    h: 105,
    ports: { Clk: [13, 33], Rst: [13, 62], Out: [OUT_X, 93] },
    lcds: { steps: [162, 5, 30, 13] },
    arrows: [{ key: "steps", dir: "h", x: 195, y: 6, w: 20, h: 10 }],
    labels: [["Clk", 13, 24], ["Rst", 13, 53], ["Step", 157, 15, "end"], ["Out", 243, 84], ...seqNumbers(26, 30)],
    edges: [[4, 33], [4, 62]],
    seq: { x: 26, w: 10, ledY: 35, y: 41, h: 45 },
  },
  NoteSeqA: {
    title: "NoteSeqA",
    h: 105,
    ports: { Clk: [13, 33], Rst: [13, 62], Gate: [OUT_X, 78], Note: [OUT_X, 93] },
    lcds: { steps: [169, 4, 30, 13] },
    arrows: [{ key: "steps", dir: "h", x: 202, y: 5, w: 20, h: 10 }],
    labels: [
      ["Clk", 13, 24], ["Rst", 13, 53], ["Step", 164, 15, "end"], ["Gate", 235, 82, "end"], ["Note", 235, 97, "end"],
      ...seqNumbers(24, 30),
    ],
    edges: [[4, 33], [4, 62]],
    // The gate row is ours; it uses the blank band under the sliders.
    seq: { x: 24, w: 10, ledY: 35, y: 41, h: 45, gateY: 89, gateH: 10 },
  },
  NoteSeqB: {
    title: "NoteSeqB",
    h: 135,
    ports: { Clk: [13, 32], Rst: [13, 59], Gate: [243, 96], Note: [243, 123] },
    lcds: { steps: [157, 4, 30, 13] },
    arrows: [{ key: "steps", dir: "h", x: 190, y: 5, w: 20, h: 10 }],
    // Drawn as the scroll bar beside the grid.
    scrolls: { baseOctave: [221, 39, 10, 71] },
    labels: [["Clk", 13, 24], ["Rst", 13, 51], ["Step", 153, 14, "end"], ["Gate", 243, 87], ["Note", 243, 114], ...seqNumbers(28, 28)],
    edges: [[4, 32], [4, 59]],
    seq: { x: 28, w: 11, ledY: 33, y: 39, h: 72, stepY: 112, stepH: 20 },
  },

  // ── Level ──
  Amplifier: {
    title: "Amplifier",
    h: 30,
    ports: { In: [206, 14], Out: [OUT_X, 14] },
    knobs: { level: [122, 14, ATTEN] },
    lcds: { level: [138, 8, 38, 13] },
    lines: [inAmpOut(14), "M157 7V4H225V10"],
  },
  GainControl: {
    title: "GainControl",
    h: 30,
    ports: { Ctrl: [140, 14], In: [206, 14], Out: [OUT_X, 14] },
    buttons: [{ key: "unipolar", toggle: ["off", "on"], glyph: "unipolar", x: 160, y: 8, w: 23, h: 13 }],
    labels: [["Control", 130, 18, "end"]],
    lines: [inAmpOut(14), "M147 14H160M183 14H192V3H225V10"],
  },
  Mixer3: {
    title: "Mixer",
    h: 30,
    ports: { In1: [97, 14], In2: [148, 14], In3: [199, 14], Out: [OUT_X, 14] },
    knobs: { level1: [119, 14, ATTEN], level2: [170, 14, ATTEN], level3: [221, 14, ATTEN] },
    labels: [["1", 87, 18], ["2", 138, 18], ["3", 189, 18]],
  },
  Mixer8: {
    title: "Mixer",
    h: 60,
    ports: {
      ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`In${n}`, [17 + (n - 1) * 27, 22]])),
      Out: [OUT_X, 48],
    },
    knobs: Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`level${n}`, [17 + (n - 1) * 27, 42, ATTEN]])),
    labels: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => [String(n), 7 + (n - 1) * 27, 26]),
  },
  XFade: {
    title: "X-Fade",
    h: 45,
    ports: { FadeMod: [97, 26], InA: [206, 13], InB: [206, 31], Out: [OUT_X, 22] },
    knobs: { fade: [158, 24, SMALL] },
    resets: { fade: 0.5 },
    labels: [["X-fade", 89, 13, "start"], ["1", 143, 37], ["2", 172, 37], ["1", 195, 17], ["2", 195, 35]],
    frames: [{ x: 86, y: 3, w: 94, h: 38 }],
    lines: ["M213 13H226V31H213M226 22H238"],
  },
  Panner: {
    title: "Pan",
    h: 45,
    // One stereo output here, where the manual has separate L and R jacks.
    ports: { PanMod: [97, 26], In: [206, 23], Out: [OUT_X, 23] },
    knobs: { PanModAtten: [119, 26, ATTEN], pan: [158, 22, SMALL] },
    resets: { pan: 0 },
    labels: [["Pan", 89, 12, "start"], ["L", 143, 37], ["R", 173, 37]],
    frames: [{ x: 86, y: 3, w: 94, h: 38 }],
    lines: ["M213 23H238"],
  },

  Fade1to2: {
    title: "1to2Fade",
    h: 30,
    ports: { In: [170, 14], Out1: [206, 14], Out2: [OUT_X, 14] },
    knobs: { fade: [118.5, 14, SMALL] },
    labels: [["1", 98, 24], ["2", 139, 24], ["1", 195, 18], ["2", 232, 18]],
    lines: ["M170 8V3H222.5V14M213 14H219M226 14H228"],
    fills: [...fadeSweep, "M219 5H226L222.5 11Z"],
  },
  Fade2to1: {
    title: "2to1Fade",
    h: 30,
    ports: { In1: [170, 14], In2: [206, 14], Out: [OUT_X, 14] },
    knobs: { fade: [118.5, 14, SMALL] },
    labels: [["1", 98, 24], ["2", 139, 24], ["1", 160, 18], ["2", 195, 18]],
    lines: ["M184 14V3H244V8M177 14H181M187 14H191"],
    fills: [...fadeSweep, "M180.5 10H187.5L184 4Z"],
  },
  LevMult: {
    title: "LevMult",
    h: 30,
    ports: { In: [206, 14], Out: [OUT_X, 14] },
    knobs: { gain: [146, 14, SMALL] },
    lcds: { gain: [162, 9, 28, 13] },
    buttons: [{ key: "unipolar", toggle: ["off", "on"], text: "Uni", x: 102, y: 8, w: 24, h: 13 }],
    lines: [inAmpOut(14), "M176 9V5H225V11"],
  },
  LevAdd: {
    title: "LevAdd",
    h: 30,
    ports: { In: [206, 14], Out: [OUT_X, 14] },
    knobs: { offset: [146, 14, SMALL] },
    lcds: { offset: [162, 8, 28, 13] },
    buttons: [{ key: "unipolar", toggle: ["off", "on"], text: "Uni", x: 102, y: 8, w: 24, h: 13 }],
    lines: ["M213 14H219.5A5 5 0 1 1 229.5 14A5 5 0 1 1 219.5 14M229.5 14H238M222 14H227M224.5 11.5V16.5M176 8V4H224.5V9"],
  },
  OnOff: {
    title: "OnOff",
    h: 30,
    ports: { In: [206, 14], Out: [OUT_X, 14] },
    buttons: [{ key: "on", toggle: ["off", "on"], text: "On", x: 160, y: 8, w: 22, h: 13 }],
    lines: ["M213 14H221L229 10M229 14H238M171 8V4H224.5V12"],
  },
  // The attenuators on both switches come before their jacks.
  Switch4to1: {
    title: "4-1Switch",
    h: 45,
    ports: { In1: [44, 32], In2: [95, 32], In3: [146, 32], In4: [197, 32], Out: [OUT_X, 32] },
    knobs: { level1: [23, 31, ATTEN], level2: [74, 31, ATTEN], level3: [125, 31, ATTEN], level4: [176, 31, ATTEN] },
    buttons: selectButtons(4),
    mute: [M_BESIDE_OUT, 32],
    labels: [["Input", 169, 15, "end"], ["1", 55, 36], ["2", 106, 36], ["3", 157, 36], ["4", 208, 36]],
    attenFirst: true,
  },
  Switch1to4: {
    title: "1-4Switch",
    h: 45,
    ports: { In: [127, 31], Out1: [184, 31], Out2: [204, 31], Out3: [224, 31], Out4: [OUT_X, 31] },
    knobs: { level: [105, 30, ATTEN] },
    buttons: selectButtons(8),
    mute: [165, 31],
    labels: [["Output", 168, 18, "end"]],
    attenFirst: true,
  },

  // ── Effects ──
  // No exact counterpart in the manual; the short Delay panel minus its mod input.
  Delay: {
    title: "Delay",
    h: 45,
    ports: { In: [206, 33], Out: [OUT_X, 33] },
    knobs: { time: [173, 24, SMALL] },
    lcds: { time: [114, 17, 45, 13] },
    labels: [["Time", 137, 13]],
    ...inBoxOut(33),
  },
  ShortDelay: {
    title: "ShortDelay",
    h: 45,
    ports: { TimeMod: [74, 28], In: [206, 33], Out: [OUT_X, 33] },
    knobs: { TimeModAtten: [96, 29, ATTEN], time: [173, 24, SMALL] },
    lcds: { time: [114, 17, 45, 13] },
    labels: [["Time", 137, 13]],
    ...inBoxOut(33),
  },
  Chorus: {
    title: "StereoChorus",
    ...BELOW_TITLE,
    h: 45,
    ports: { In: [206, 21], L: [OUT_X, 10], R: [OUT_X, 34] },
    knobs: { depth: [112, 26, SMALL], mix: [153, 26, SMALL] },
    buttons: [{ key: "bypass", toggle: ["off", "on"], text: "B", x: 222, y: 15, w: 14, h: 13 }],
    labels: [["Depth", 112, 13], ["Mix", 153, 13], ["L", 232, 13], ["R", 232, 38]],
    lines: ["M213 21H222M236 21H243M243 16V28"],
  },
  Shaper: {
    title: "Shaper",
    h: 30,
    ports: { In: [206, 14], Out: [OUT_X, 14] },
    buttons: ["log2", "log1", "linear", "exp1", "exp2"].map((value, i) => ({
      key: "shape", value, glyph: value, x: 86 + i * 22, y: 8, w: 22, h: 13,
    })),
    ...inBoxOut(14),
  },
  Clip: {
    ...transferPanel("Clip", "clip", "clip", "Clip", "ClipMod"),
    buttons: [{ key: "sym", toggle: ["off", "on"], text: "Sym", x: 31, y: 21, w: 24, h: 13 }],
  },
  Overdrive: transferPanel("Overdrive", "overdrive", "overdrive", "Overdrive", "DriveMod"),
  WaveWrapper: transferPanel("WaveWrapper", "wrap", "wrap", "Wrap", "WrapMod"),
  Quantizer: {
    title: "Quantizer",
    h: 30,
    ports: { In: [206, 14], Out: [OUT_X, 14] },
    lcds: { bits: [140, 9, 30, 13] },
    arrows: [{ key: "bits", dir: "v", x: 173, y: 6, w: 10, h: 20 }],
    labels: [["Bits", 135, 19, "end"]],
    ...inBoxOut(14),
  },
  Diode: {
    title: "Diode",
    h: 30,
    ports: { In: [206, 14], Out: [OUT_X, 14] },
    buttons: [["bypass", "sine"], ["half", "halfWave"], ["full", "fullWave"]].map(([value, glyph], i) => ({
      key: "mode", value, glyph, x: 105 + i * 25, y: 8, w: 25, h: 13,
    })),
    ...inBoxOut(14),
  },
  SampleHold: {
    title: "Sample&Hold",
    h: 30,
    ports: { Trig: [170, 14], In: [206, 14], Out: [OUT_X, 14] },
    edges: [[161, 14]],
    lines: ["M170 8V4.5H219.5V12M213 14H217L222 11.5M222 14H226M237 14H239"],
    frames: [{ x: 225, y: 9, w: 11, h: 11, solid: true }],
    labels: [["M", 230.5, 18]],
    ...BELOW_TITLE,
  },
  Phaser: {
    title: "Phaser",
    h: 105,
    ports: { FreqMod: [95, 89], SpreadMod: [215, 61], In: phaserEnd.ports.In, Out: phaserEnd.ports.Out },
    knobs: {
      speed: [28, 68, LARGE], depth: [66, 48, SMALL], frequency: [107, 54, LARGE], FreqModAtten: [117, 89, ATTEN],
      feedback: [159, 40, SMALL], spread: [194, 61, SMALL], SpreadModAtten: [236, 61, ATTEN], InAtten: [183, 90, ATTEN],
    },
    attenFirst: ["In"],
    resets: { feedback: 0 },
    lcds: { speed: [7, 35, 44, 13], frequency: [86, 21, 47, 13], peaks: [142, 79, 13, 13] },
    arrows: [{ key: "peaks", dir: "v", x: 158, y: 76, w: 10, h: 20 }],
    buttons: [{ key: "lfo", toggle: ["off", "on"], text: "LFO", x: 53, y: 79, w: 25, h: 13 }, phaserEnd.button],
    light: [OUT_X, 79],
    frames: [{ x: 5, y: 17, w: 77, h: 78 }, { x: 178, y: 39, w: 73, h: 36 }],
    labels: [["Rate", 29, 32], ["Depth", 66, 32], ["Center Freq", 110, 17], ["FeedBk", 159, 20], ["Peaks", 154, 71], ["Spread", 181, 48, "start"]],
    lines: ["M137.5 20V95", phaserEnd.line],
    graph: { kind: "phaser", x: 188, y: 3, w: 63, h: 34 },
  },
  Compressor: dynamicsPanel("Compressor", "compressor", {
    knobs: [["attack", "Attack", 20, 3, 36], ["release", "Release", 59, 43, 33], ["threshold", "Thresh.", 97, 80, 35], ["ratio", "Ratio", 132, 119, 28], ["reference", "Ref Lvl", 168, 151, 35], ["limiter", "Limiter", 210, 193, 35]],
    marks: [[30, 151], [24, 164], [18, 174], [15, 186], [12, 197], [9, 209], [6, 217], [4, 227], [2, 237], [1, 245]],
    light: ["Lim Active", 220],
  }),
  Expander: dynamicsPanel("Expander", "expander", {
    knobs: [["attack", "Attack", 20, 3, 36], ["release", "Release", 59, 43, 33], ["threshold", "Thresh.", 97, 80, 35], ["ratio", "Ratio", 132, 119, 28], ["gateLevel", "Gate", 172, 155, 35], ["gateHold", "Hold", 211, 194, 35]],
    marks: [[60, 151], [48, 163], [36, 175], [30, 187], [24, 199], [18, 210], [12, 221], [9, 232], [6, 240], [3, 247]],
    light: ["Gate active", 223],
  }),
  Digitizer: {
    title: "Digitizer",
    h: 45,
    ports: { RateMod: [134, 29], In: [206, 33], Out: [OUT_X, 33] },
    knobs: { RateModAtten: [156, 29, ATTEN], sampleRate: [185, 25, SMALL] },
    lcds: { bits: [36, 26, 31, 13], sampleRate: [120, 5, 54, 13] },
    arrows: [{ key: "bits", dir: "v", x: 70, y: 19, w: 10, h: 20 }],
    buttons: [
      { key: "quantOff", toggle: ["off", "on"], text: "Off", x: 8, y: 26, w: 24, h: 13 },
      { key: "sampleOff", toggle: ["off", "on"], text: "Off", x: 92, y: 20, w: 24, h: 13 },
    ],
    labels: [["Quant", 18, 24], ["Bits", 52, 24], ["Sample", 103, 12], ["Rate", 185, 12]],
    lines: inBoxOut(33).lines,
    frames: [...inBoxOut(33).frames, { x: 3, y: 15, w: 80, h: 27 }, { x: 86, y: 3, w: 112, h: 39 }],
  },
  InvLevShift: {
    title: "InvLevShift",
    h: 30,
    ports: { In: [206, 14], Out: [OUT_X, 14] },
    buttons: [
      { key: "inv", toggle: ["off", "on"], text: "Inv", x: 88, y: 7, w: 23, h: 13 },
      ...["bipolar", "negative", "positive"].map((value, i) => ({ key: "range", value, glyph: value, x: 119 + i * 25, y: 7, w: 25, h: 13 })),
    ],
    ...BELOW_TITLE,
    ...inBoxOut(14),
  },
  RingMod: {
    title: "RingMod",
    h: 45,
    ports: { DepthMod: [99, 28], Mod: [225, 10], In: [206, 33], Out: [OUT_X, 33] },
    knobs: { DepthModAtten: [121, 28, ATTEN], depth: [162, 28, SMALL] },
    resets: { depth: 0.5 },
    labels: [["Mod depth", 111, 16], ["AM", 162, 10], ["0", 146, 39], ["RM", 181, 39], ["Mod", 216, 14, "end"]],
    lines: ["M225 16V24M213 33H215M230 33H238M220 33A5 5 0 1 1 230 33A5 5 0 1 1 220 33M222.5 30.5L227.5 35.5M227.5 30.5L222.5 35.5"],
    fills: ["M222 23H228L225 28Z", "M215 30L220 33L215 36Z"],
  },

  // ── Control Modifiers ──
  Constant: {
    title: "Constant",
    h: 30,
    ports: { Out: [OUT_X, 14] },
    knobs: { offset: [194, 14, SMALL] },
    lcds: { offset: [141, 8, 39, 13] },
    buttons: [{ key: "unipolar", toggle: ["off", "on"], text: "Uni", x: 100, y: 8, w: 26, h: 13 }],
  },
  Smooth: {
    title: "Smooth",
    h: 30,
    ports: { In: [206, 14], Out: [OUT_X, 14] },
    knobs: { time: [169, 14, SMALL] },
    lcds: { time: [109, 8, 46, 13] },
    lines: ["M218.5 19V10.5H226.5V19"],
    glyphs: [{ glyph: "smooth", x: 217, y: 9, w: 16, h: 10, bare: true }],
  },
  PortamentoA: portamentoPanel("PortamentoA", "On", ["On", 174, 18, "end"]),
  PortamentoB: { ...portamentoPanel("PortamentoB", "Jmp", ["Jmp", 170, 18, "end"]), edges: [[174, 14]] },
  NoteScaler: {
    title: "NoteScaler",
    h: 30,
    ...BELOW_TITLE,
    ports: { In: [206, 14], Out: [OUT_X, 14] },
    knobs: { span: [168, 14, SMALL] },
    lcds: { span: [96, 8, 57, 13] },
    ...inBoxOut(14),
  },
  NoteQuant: {
    title: "NoteQuant",
    h: 30,
    ...BELOW_TITLE,
    ports: { In: [206, 14], Out: [OUT_X, 14] },
    knobs: { span: [134, 14, SMALL] },
    lcds: { span: [88, 13, 34, 13], grid: [156, 13, 24, 13] },
    arrows: [{ key: "grid", dir: "v", x: 182, y: 7, w: 10, h: 20 }],
    labels: [["Range", 105, 10], ["Notes", 167, 10]],
    ...inBoxOut(14),
  },
  KeyQuant: {
    title: "KeyQuant",
    h: 60,
    ports: { In: [206, 48], Out: [OUT_X, 48] },
    knobs: { span: [238, 13, SMALL] },
    lcds: { span: [192, 6, 34, 13] },
    buttons: [...quantKeys, { key: "cont", toggle: ["off", "on"], text: "Cont", x: 196, y: 23, w: 27, h: 13 }],
    labels: [["Range", 188, 16, "end"], ["0", 73, 56]],
    // E is 0: the signal goes down to its left and up to its right.
    lines: [inBoxOut(48).lines[0], "M51 53H54M57 53H67M60 50.5L57 53L60 55.5M79 53H88M85 50.5L88 53L85 55.5M90 53H94M92 51V55"],
    frames: inBoxOut(48).frames,
  },
  PartialGen: {
    title: "PartialGen",
    h: 30,
    ports: { In: [206, 14], Out: [OUT_X, 14] },
    knobs: { partialRange: [174, 14, SMALL] },
    lcds: { partialRange: [115, 8, 44, 13] },
    ...inBoxOut(14),
  },
  ControlMixer: {
    title: "ControlMixer",
    h: 30,
    ...BELOW_TITLE,
    ports: { In1: [139, 14], In2: [203, 14], Out: [OUT_X, 14] },
    knobs: { level1: [158, 14, ATTEN], level2: [221, 14, ATTEN] },
    buttons: [
      { key: "lin", toggle: ["off", "on"], text: "Lin", x: 84, y: 8, w: 19, h: 13 },
      { key: "inv1", toggle: ["off", "on"], text: "Inv", x: 111, y: 8, w: 19, h: 13 },
      { key: "inv2", toggle: ["off", "on"], text: "Inv", x: 175, y: 8, w: 19, h: 13 },
    ],
    lines: ["M107 3V26M171 3V26"],
  },
  NoteVelScal: {
    title: "NoteVelScal",
    h: 60,
    ...BELOW_TITLE,
    ports: { Vel: [11, 48], Note: [35, 48], Out: [OUT_X, 48] },
    knobs: { velSens: [64, 42, SMALL], lGain: [106, 42, SMALL], brkPnt: [141, 42, SMALL], rGain: [176, 42, SMALL] },
    lcds: { lGain: [90, 13, 31, 13], brkPnt: [125, 13, 31, 13], rGain: [160, 13, 31, 13] },
    labels: [["Vel", 10, 39], ["Note", 34, 39], ["Vel Sens", 61, 28], ["L Gain", 104, 10], ["Brk Pnt", 140, 10], ["R Gain", 175, 10]],
    graph: { kind: "velScale", x: 196, y: 3, w: 54, h: 29 },
  },

  // ── Logic ──
  PosEdgeDelay: timerPanel("PosEdgeDelay", "posEdgeDelay", "M221.5 19V9.5H225"),
  NegEdgeDelay: timerPanel("NegEdgeDelay", "negEdgeDelay", "M226.5 10V19.5H230"),
  Pulse: timerPanel("Pulse", "pulse", "M226 9.5H229.5V19"),
  LogicDelay: timerPanel("LogicDelay", "logicDelay", "M219.5 19V9.5H223.5V19"),
  LogicInv: {
    title: "LogicInv",
    h: 30,
    ports: { In: [206, 14], Out: [OUT_X, 14] },
    lines: ["M183 19.5H185.5V9.5H190.5V19.5H198M221 9.5H223.5V19.5H228.5V9.5H236"],
  },
  LogicProc: {
    title: "LogicProc",
    h: 30,
    ...BELOW_TITLE,
    ports: { In1: [186, 14], In2: [206, 14], Out: [OUT_X, 14] },
    buttons: ["and", "or", "xor"].map((value, i) => ({ key: "mode", value, text: value.toUpperCase(), x: 90 + i * 27, y: 8, w: 27, h: 13 })),
    lines: ["M186.5 8V5.5H221.5V11.5H225.5M206.5 21V23.5H216.5V17.5H225.5M225.5 9.5H229Q233 10 233 14.5T229 19.5H225.5ZM233 14.5H238"],
  },
  CompareLev: {
    title: "CompareLev",
    h: 30,
    ports: { A: [196, 14], Out: [OUT_X, 14] },
    knobs: { limit: [156, 14, SMALL] },
    lcds: { limit: [104, 8, 40, 13] },
    labels: [["A", 184, 18], ["A>=C", 236, 18, "end"]],
  },
  CompareAB: {
    title: "CompareAB",
    h: 30,
    ports: { A: [166, 14], B: [196, 14], Out: [OUT_X, 14] },
    labels: [["A", 153, 18], ["B", 184, 18], ["A>=B", 236, 18, "end"]],
  },
  ClkDiv: {
    title: "ClkDiv",
    h: 30,
    ports: { Clk: [119, 14], Rst: [160, 14], Out: [OUT_X, 14] },
    lcds: { divider: [180, 13, 26, 13] },
    arrows: [{ key: "divider", dir: "v", x: 213, y: 7, w: 10, h: 20 }],
    labels: [["Clock", 107, 18, "end"], ["Rst", 148, 18, "end"], ["Divider", 193, 10]],
    edges: [[110, 14, "both"], [151, 14]],
  },
  ClkDivFix: {
    title: "ClkDivFix",
    h: 30,
    ...BELOW_TITLE,
    ports: { Clk: [124, 14], Rst: [161, 14], Out8: [188, 14], OutT8: [217, 14], Out16: [OUT_X, 14] },
    labels: [["Midi cl", 112, 18, "end"], ["Rst", 149, 18, "end"], ["8", 178, 18], ["T8", 208, 18, "end"], ["16", 236, 18, "end"]],
    edges: [[115, 14], [152, 14]],
  },

  // ── I/O ──
  Keyboard: {
    title: "Keyboard",
    // The top 30 match the manual; the playable keys underneath are ours.
    h: 75,
    ports: { Note: [130, 14], Gate: [168, 14], Vel: [206, 14], RelVel: [OUT_X, 14] },
    lcds: { octave: [4, 42, 24, 13], bend: [227, 42, 24, 13] },
    arrows: [{ key: "octave", dir: "h", x: 6, y: 58, w: 20, h: 10 }, { key: "bend", dir: "h", x: 229, y: 58, w: 20, h: 10 }],
    labels: [["Note", 121, 18, "end"], ["Gate", 160, 18, "end"], ["Vel", 197, 18, "end"], ["Rel", 235, 13, "end"], ["vel", 235, 22, "end"], ["Oct", 16, 39], ["Bend", 239, 39]],
    piano: { x: 32, y: 30, w: 192, h: 40 },
  },
  KeyboardPatch: {
    title: "KeyboardPatch",
    h: 45,
    ports: { Note: [48, 33], Gate: [110, 33], Vel: [172, 33], RelVel: [234, 33] },
    labels: [["Latest note", 47, 24], ["Patch gate", 111, 24], ["Latest", 172, 13], ["vel on", 172, 24], ["Latest", 234, 13], ["rel vel", 234, 24]],
  },
  MIDIGlobal: {
    title: "MIDIGlobal",
    h: 30,
    ports: { Clock: [126, 14], Sync: [185, 14], Active: [OUT_X, 14] },
    labels: [["Clock", 117, 18, "end"], ["Sync", 175, 18, "end"], ["Active", 235, 18, "end"]],
  },
  NoteDetect: {
    title: "NoteDetect",
    h: 30,
    ports: { Gate: [188, 14], Vel: [216, 14], RelVel: [OUT_X, 14] },
    knobs: { note: [143, 14, SMALL] },
    lcds: { note: [99, 8, 30, 13] },
    labels: [["Gate", 179, 18, "end"], ["V", 207, 18, "end"], ["R", 235, 18, "end"]],
  },
  KeybSplit: {
    title: "KeybSplit",
    h: 45,
    ...BELOW_TITLE,
    ports: { NoteIn: [206, 8], GateIn: [206, 21], VelIn: [206, 34], Note: [OUT_X, 8], Gate: [OUT_X, 21], Vel: [OUT_X, 34] },
    knobs: { lower: [102, 25, SMALL], upper: [141, 25, SMALL] },
    lcds: { lower: [56, 19, 30, 13], upper: [158, 19, 30, 13] },
    labels: [["Lower", 102, 12], ["Upper", 142, 12], ["Note", 225, 12], ["Gate", 225, 25], ["Vel", 225, 38]],
  },
  AudioIn: {
    title: "AudioIn",
    h: 30,
    ports: { L: [228, 20], R: [OUT_X, 20] },
    levels: inputMeter(117),
    mic: true,
    labels: [["Left", 99, 11], ["Right", 99, 25], ["L", 228, 11], ["R", OUT_X, 11]],
  },
  PolyAreaIn: {
    title: "PolyAreaIn",
    h: 30,
    ports: { L: [229, 20], R: [OUT_X, 20] },
    levels: inputMeter(93),
    buttons: [{ key: "boost", toggle: ["off", "on"], text: "+6dB", x: 198, y: 13, w: 24, h: 13 }],
    labels: [["L", 86, 11], ["R", 86, 25], ["L", 229, 11], ["R", OUT_X, 11]],
    ...BELOW_TITLE,
  },
  Output1: {
    title: "1 output",
    h: 45,
    ports: { In: [206, 28] },
    knobs: { level: [234, 26, LARGE] },
    buttons: ["1", "2", "3", "4", "CVA L", "CVA R"].map((value, i) => ({ key: "dest", value, text: value.slice(-1), x: 33 + i * 22, y: 22, w: 22, h: 13 })),
    mute: [180, 28],
    frames: [{ x: 124, y: 12, w: 40, h: 10, solid: true }],
    labels: [["Dest", 17, 32], ["CVA", 144, 20], ["Mix", 206, 18], ["Level", 233, 10]],
  },
  Output4: {
    title: "4 outputs",
    h: 45,
    ports: { In1: [116, 27], In2: [146, 27], In3: [176, 27], In4: [206, 27] },
    knobs: { level: [234, 26, LARGE] },
    labels: [["1", 116, 17], ["2", 146, 17], ["3", 176, 17], ["4", 206, 17], ["Mix bus", 87, 31], ["Level", 233, 10]],
  },
  Output: {
    title: "Output",
    h: 45,
    ports: { InL: [179, 28], InR: [206, 28] },
    knobs: { level: [234, 26, LARGE] },
    buttons: ["1/2", "3/4", "CVA"].map((value, i) => ({ key: "dest", value, text: value, x: [59, 85, 110][i], y: 22, w: 25, h: 13 })),
    mute: [147, 28],
    labels: [["Destination", 30, 32], ["Mix Bus", 193, 17], ["L", 167, 32], ["R", 194, 32], ["Level", 233, 10]],
  },
};

// ─── Values ─────────────────────────────────────────────────────────────────

// How far a knob is turned, 0 to 1, and the value there. With a log taper equal
// turns are equal ratios, as the ear hears frequency. An envelope's times go by
// the original's table.
function knobPosition({ min, max, value, taper }) {
  if (taper === "envelope") return timePosition(value);
  if (taper === "ratio") return ratioKnob(value);
  const at = taper === "log" ? Math.log(value / min) / Math.log(max / min) : (value - min) / (max - min);
  return Math.max(0, Math.min(1, at));
}
function knobValue({ min, max, taper }, at) {
  if (taper === "envelope") return timeAt(at);
  if (taper === "ratio") return ratioAt(at);
  return taper === "log" ? min * Math.pow(max / min, at) : min + at * (max - min);
}

const valueOf = (params, key) => (params[key] ? params[key].value : 0);

// Coarse is in semitones, fine in cents.
const pitchRatio = (params) => Math.pow(2, (valueOf(params, "coarse") + valueOf(params, "fine") / 100) / 12);

// The pitch an oscillator sounds at with nothing patched in.
const resolvePitch = (params) => valueOf(params, "frequency") * pitchRatio(params);

// The value a param reads as on its panel, and the way back from a typed one.
// They differ for pitch (coarse and fine count) and for LevMult and LevAdd in
// Uni mode (same knob position, 0..max scale).
const readsUnipolar = (key, params) => (key === "gain" || key === "offset") && params.unipolar?.value === "on";

// An LFO's rate knob counts in positions (see lfoRates.js). It reads as a ratio
// to the master, in Hz, or below 0.2 Hz as the seconds a cycle takes.
function rateReading({ speed, range, unit }) {
  if (unit?.value === "ratio") return { format: "ratio", value: slaveRatio(speed.value) };
  const hz = masterRate(speed.value, range?.value || "lo");
  return hz < 0.2 ? { format: "longSeconds", value: 1 / hz } : { format: "hz", value: hz };
}
function ratePosition(shown, params) {
  if (!(shown > 0)) return params.speed.value;
  const { format } = rateReading(params);
  if (format === "ratio") return ratioPosition(shown);
  return positionOf(format === "hz" ? shown : 1 / shown, params.range?.value || "lo");
}

// Levels of an envelope are kept from 0 to 1 and read in units. Multi-Env's knobs
// go from -64 to 64 when it is bipolar.
const isLevel = (key) => key === "sustain" || /^l[1-4]$/.test(key);
const isBipolarLevel = (key, params) => key !== "sustain" && params.segments?.value === "bipolar";

// A slave's display counts all of its tuning, and so do those of OscSineBank.
const TUNE = /^tune(\d)$/;
const detuning = (params) => valueOf(params, "detune") + valueOf(params, "fine") / 100;
function tunedRatio(key, params) {
  if (key === "partials") return params.partials.value * Math.pow(2, detuning(params) / 12);
  return params[key].value * Math.pow(2, valueOf(params, `fine${key.match(TUNE)[1]}`) / 1200);
}
const isTuning = (key) => key === "partials" || TUNE.test(key);

// The params that make it read a ratio. As in the original, a slave's knobs turn to it.
function tuneTo(key, ratio) {
  if (key !== "partials") return { [key]: ratio, [`fine${key.match(TUNE)[1]}`]: 0 };
  const semitones = 12 * Math.log2(ratio);
  const detune = Math.max(-64, Math.min(64, Math.round(semitones)));
  return { partials: 1, detune, fine: Math.max(-50, Math.min(50, (semitones - detune) * 100)) };
}

function shownValue(key, params) {
  if (isTuning(key)) return tunedRatio(key, params);
  if (isLevel(key)) return isBipolarLevel(key, params) ? params[key].value * 128 - 64 : params[key].value * 64;
  if (key === "speed") return rateReading(params).value;
  if (key === "frequency") return resolvePitch(params);
  const { value, max } = params[key];
  return readsUnipolar(key, params) ? unipolarValue(value, max) : value;
}
function storedValue(key, shown, params) {
  if (isLevel(key)) return isBipolarLevel(key, params) ? (shown + 64) / 128 : shown / 64;
  if (key === "speed") return ratePosition(shown, params);
  if (key === "frequency") return shown / pitchRatio(params);
  return readsUnipolar(key, params) ? bipolarPosition(shown, params[key].max) : shown;
}

const MAX_RATIO = 32;

// Next whole-number ratio up or down: ... 1:3, 1:2, 1:1, 2:1, 3:1 ...
function stepRatio(value, dir) {
  const EPS = 1e-6;
  // Map the ladder onto integers: n:1 is n - 1, and 1:n is 1 - n.
  const rung = value >= 1 ? value - 1 : 1 - 1 / value;
  const next = dir > 0 ? Math.floor(rung + EPS) + 1 : Math.ceil(rung - EPS) - 1;
  const n = Math.max(1 - MAX_RATIO, Math.min(MAX_RATIO - 1, next));
  return n >= 0 ? n + 1 : 1 / (1 - n);
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "Bb", "B"];

const FORMATS = {
  millisOrSeconds: (v) => (v < 0.001 ? `${(v * 1000).toFixed(2)}ms` : v < 0.01 ? `${(v * 1000).toFixed(1)}ms` : v < 0.9995 ? `${Math.round(v * 1000)}ms` : `${v.toFixed(v < 9.995 ? 2 : 1)}s`),
  plain: (v) => (Math.abs(v) < 10 ? v.toFixed(2) : Math.abs(v) < 100 ? v.toFixed(1) : String(Math.round(v))),
  hz: (v) => (v < 10 ? `${v.toFixed(2)}Hz` : v < 1000 ? `${v.toFixed(1)}Hz` : `${(v / 1000).toFixed(2)}kHz`),
  seconds: (v) => (v < 0.01 ? `${(v * 1000).toFixed(1)}m` : v < 1 ? `${Math.round(v * 1000)}m` : `${v.toFixed(2)}s`),
  longSeconds: (v) => `${v.toFixed(v < 10 ? 2 : 1)}s`,
  millis: (v) => `${(v * 1000).toFixed(2)}ms`,
  ratio: (v) => {
    const down = 1 / v;
    if (Math.abs(v - Math.round(v)) < 0.005) return `${Math.round(v)}:1`;
    if (Math.abs(down - Math.round(down)) < 0.005) return `1:${Math.round(down)}`;
    return `x${v.toFixed(v < 1 ? 3 : 2)}`;
  },
  // A tuning is only called 2:1 when it is nearer to it than half a step of Fine.
  tuning: (v) => {
    const whole = v >= 1 ? Math.round(v) : 1 / Math.round(1 / v);
    if (Math.abs(12 * Math.log2(v / whole)) > 1 / 256) return `x${v.toFixed(3)}`;
    return whole >= 1 ? `${whole}:1` : `1:${Math.round(1 / whole)}`;
  },
  gain: (v) => `x${v.toFixed(2)}`,
  bpm: (v) => `${Math.round(v)} BPM`,
  whole: (v) => String(Math.round(v)),
  octaves: (v) => `${v > 0 ? "+" : ""}${Math.round(v)} Oct`,
  halves: (v) => String(Math.round(v * 2) / 2),
  span: (v) => `${v ? "±" : ""}${Math.round(v)}`,
  interval: (v) => {
    const name = { 0: " (Oct)", 7: " (5th)" }[Math.round(v) % 12] || "";
    return FORMATS.span(v) + name;
  },
  partialSpan: (v) => `${v ? "±" : ""}${v}${v > 32 ? "*" : ""}`, // * is past what can be played
  grid: (v) => (v ? String(Math.round(v)) : "Off"),
  stage: (v) => (Math.round(v) ? `L${Math.round(v)}` : "-"),
  fastest: (v) => (v < 0.00051 ? "Fast" : FORMATS.seconds(v)),
  noteName: (v) => `${NOTE_NAMES[Math.round(v) % 12]}${Math.floor(Math.round(v) / 12) - 1}`,
  wholeDB: (v) => `${Math.round(v)}dB`,
  bits: (v) => (v < QUANTIZER_OFF ? String(Math.round(v)) : "Off"),
  vowel: (v) => VOWELS[Math.round(v)].name,
  semitones: (v) => `${v > 0 ? "+" : ""}${v.toFixed(1)}`,
  dB: (v) => `${v.toFixed(1)}dB`,
  dBOrOff: (v) => (v >= THRESHOLD_OFF || v <= EXPANDER_OFF ? "Off" : FORMATS.wholeDB(v)),
  squash: (v) => `${v < 10 ? v.toFixed(1) : Math.round(v)}:1`,
  holdTime: (v) => (v ? `${Math.round(v)}ms` : "Off"),
  sampleHz: (v) => (v < 100 ? `${v.toFixed(2)}Hz` : v < 1000 ? `${v.toFixed(1)}Hz` : `${(v / 1000).toFixed(v < 10000 ? 3 : 2)}kHz`),
  octaveWidth: (v) => `${v.toFixed(2)}Oct`,
  tracking: (v) => (v < 0.005 ? "Off" : Math.abs(v - 1) < 0.005 ? "Key" : `x${v.toFixed(2)}`),
};

const DRUM_FORMATS = {
  masterPitch: "hz", slaveRatio: "ratio", masterDecay: "seconds", slaveDecay: "seconds", filterFreq: "hz",
  filterDecay: "seconds", bendDecay: "seconds",
};
const FORMAT_BY_KEY = {
  frequency: "hz", partials: "tuning", octShift: "octaves", bpm: "bpm", steps: "whole", syncEvery: "whole", pattern: "whole", bank: "whole", density: "whole", octave: "whole", bend: "whole",
  baseOctave: "whole", phase: "whole", gain: "whole", offset: "whole", limit: "whole", span: "span", partialRange: "partialSpan", grid: "grid", brkPnt: "noteName", note: "noteName", lower: "noteName", upper: "noteName", lGain: "wholeDB", rGain: "wholeDB", divider: "whole", bits: "bits", eqGain: "dB", bandwidth: "octaveWidth", vowel1: "vowel", vowel2: "vowel", vowel3: "vowel", shift: "semitones", attack: "seconds", hold: "seconds", decay: "seconds", release: "seconds", sustain: "halves", sustainAt: "stage",
  threshold: "dBOrOff", limiter: "dBOrOff", gateLevel: "dBOrOff", reference: "wholeDB", ratio: "squash", gateHold: "holdTime", peaks: "whole", sampleRate: "sampleHz", ...DRUM_FORMATS,
};

const TIMERS = ["PosEdgeDelay", "NegEdgeDelay", "Pulse", "LogicDelay", "Smooth", "PortamentoA", "PortamentoB"];

function formatName(type, key) {
  let format = FORMAT_BY_KEY[key] || "plain";
  if (TUNE.test(key)) format = "tuning";
  if (key === "resonance" && type !== "VocalFilter") format = "whole";
  if (key === "kbt" && ["FilterD", "FilterE", "FilterF", "OscA", "OscB"].includes(type)) format = "tracking";
  if (key === "rate") format = "hz";
  if (type === "MultiEnv" && /^l\d$/.test(key)) format = "halves";
  if (type === "MultiEnv" && /^t\d$/.test(key)) format = "seconds";
  if (["EnvFollower", "Compressor", "Expander"].includes(type) && key === "attack") format = "fastest";
  if (key === "time") format = type === "ShortDelay" ? "millis" : "seconds";
  if (key === "time" && TIMERS.includes(type)) format = "millisOrSeconds";
  if (type === "Constant" && key === "offset") format = "halves";
  if (type === "NoteScaler" && key === "span") format = "interval";
  if (type === "Amplifier" && key === "level") format = "gain";
  return format;
}

const formatParam = (type, key, value, params) => FORMATS[key === "speed" && params ? rateReading(params).format : formatName(type, key)](value);

// Shown without decimals, so a drag or a typed value must not leave a fraction.
const WHOLE = ["whole", "octaves", "bits", "vowel", "span", "grid", "noteName", "wholeDB", "stage", "dBOrOff"];
const isWholeParam = (key) => WHOLE.includes(FORMAT_BY_KEY[key]);
const PHASE_STEP = 360 / 128;
const HOLD_STEP = 4; // ms
function roundParam(key, v) {
  if (key === "phase") return Math.round(v / PHASE_STEP) * PHASE_STEP;
  if (key === "partialRange") return Math.round(v * 2) / 2;
  if (key === "gateHold") return Math.round(v / HOLD_STEP) * HOLD_STEP;
  if (key === "ratio") return nearestRatio(v);
  return isWholeParam(key) ? Math.round(v) : v;
}
const isTypedParam = (key) => !["vowel", "noteName", "stage"].includes(FORMAT_BY_KEY[key]); // these have names, not numbers

// ─── Knob arrows ────────────────────────────────────────────────────────────

const SEMITONE = Math.pow(2, 1 / 12);
const BY_RATIO = ["hz", "seconds", "fastest", "millisOrSeconds", "ratio", "tuning", "sampleHz"];
const DRAG_STEPS = 140; // a knob's travel in pixels

// Where one click on a knob's arrows takes it. Tuning moves by a semitone or a
// cent, times and frequencies by 1/128 of their range as the ear hears it (the
// manual's resolution), the rest by a round amount. Times and frequencies never
// move further than a pixel of dragging would.
function stepKnob(type, key, params, dir) {
  const { min, max, value, taper } = params[key];
  const span = max - min;
  const clamp = (v) => Math.max(min, Math.min(max, v));
  if (/^tune\d$/.test(key)) return clamp(value * Math.pow(SEMITONE, dir));
  if (key === "speed") return clamp(dir > 0 ? Math.floor(value + 1e-6) + 1 : Math.ceil(value - 1e-6) - 1);
  if (key === "phase") return clamp(value + dir * PHASE_STEP);
  if (taper === "envelope") return stepTime(value, dir);
  if (taper === "ratio") return stepRatioTable(value, dir);
  if (key === "gateHold") return clamp(value + dir * HOLD_STEP);
  if (BY_RATIO.includes(formatName(type, key))) {
    const next = value * Math.pow(max / min, dir / 127);
    if (taper === "log") return clamp(next);
    const limit = span / DRAG_STEPS;
    return clamp(value + Math.max(-limit, Math.min(limit, next - value)));
  }
  let perUnit = 1;
  if (key === "partialRange" || (type === "Constant" && readsUnipolar(key, params))) perUnit = 2;
  else if (isLevel(key)) perUnit = isBipolarLevel(key, params) ? 1 : 2;
  else if (isWholeParam(key)) perUnit = 1;
  else if (span < 0.1) perUnit = 127 / span;
  else if (span <= 10) perUnit = 100;
  else if (span <= 100 && !/^(coarse|detune|fine\d?)$/.test(key)) perUnit = 10;
  // Land on the grid: from 0.853 up is 0.86 and down is 0.85.
  const at = shownValue(key, params) * perUnit;
  const next = dir > 0 ? Math.floor(at + 1e-6) + 1 : Math.ceil(at - 1e-6) - 1;
  return clamp(storedValue(key, next / perUnit, params));
}

// ─── Glyphs ─────────────────────────────────────────────────────────────────
// Stroked paths centred on (0, 0), about 12 wide and 8 tall.

const GLYPHS = {
  posEdgeDelay: "M-8 5.5H0.5V-4.5H4.5V5.5H8",
  negEdgeDelay: "M-7 5.5H-4.5V-4.5H5.5V5.5H9",
  pulse: "M-7 5.5H-3.5V-4.5H0.5V5.5H9",
  logicDelay: "M-8 5.5H2.5V-4.5H6.5V5.5H8",
  smooth: "M-8 5.5H-5C-3 5.5 -3 -4.5 0.5 -4.5H1.5C3 -4.5 3 4 9 5.5",
  sine: "M-6 0C-4.5 -5.5 -1.5 -5.5 0 0S4.5 5.5 6 0",
  triangle: "M-6 3L0 -3L6 3",
  sawtooth: "M-6 3L5 -3V3",
  square: "M-6 3H-4V-3H1V3H5V-3",
  sawDown: "M-6 3V-3L6 3",
  randomSteps: "M-7 4H-5V2H-3V-2H-1V3H1V-1H3V-4H5V2H7V4",
  randomPulses: "M-8 5H-7V-5H-2V5H0V-5H3V5H7V-5M8 -5V5",
  random: "M-7 3L-5 0L-4 2L-2 -3L-1 3L1 -2L2 1L4 -5L5 1L7 3",
  noise: "M-7 1L-6 -3L-5 3L-4 -4L-3 4L-2 -3L-1 4L0 -4L1 3L2 -4L3 4L4 -3L5 3L6 -2L7 1",
  spectral: "M-6 5V-5L6 -1V5M-6 -5L-2 5V-4L2 5V-2.5L6 5",
  formant: "M-7 0H7M-5 2V-2M-3 4V-4M-1 1V-1M1 2V-2M3 5V-5M5 2V-2",
  perc: "M-7 3L-5 -5L-2 5L0 -2L2 2L4 -1L7 0",
  log: "M-5 4Q-3 -3 5 -3.5",
  lin: "M-5 4L5 -4",
  exp: "M-5 3.5Q3 3 5 -4",
  invert: "M-8 -3L-4 4L-1 1H4L8 -4",
  segments: "M-8 -2H-3M-5.5 -4.5V0.5M-2 4L0 1H3L7 -4",
  uniexp: "M-8 -2H-3M-5.5 -4.5V0.5M-3 4Q5 3.5 7 -4",
  unilin: "M-8 -2H-3M-5.5 -4.5V0.5M-3 4L7 -4",
  log2: "M-6 4H-4C1 4 -2 -4 3 -4H6",
  log1: "M-6 4C-1 3 0 -3 6 -4",
  linear: "M-6 4L6 -4",
  exp1: "M-6 4C-4 0 3 1 6 -4",
  exp2: "M-6 4C-6 -2 6 2 6 -4",
  unipolar: "M-6 0Q-3 -7 0 0T6 0M-6 4H6",
  halfWave: "M-6 0C-4.5 -5.5 -1.5 -5.5 0 0H6",
  fullWave: "M-6 2C-4.5 -4.5 -1.5 -4.5 0 2C1.5 -4.5 4.5 -4.5 6 2",
  bipolar: "M-6 0Q-3 -7 0 0T6 0M-6 0H6",
  negative: "M-6 0Q-3 -6 0 0T6 0M-6 -3.5H6",
  positive: "M-6 0Q-3 -6 0 0T6 0M-6 3.5H6",
};

export { ATTEN, GLYPHS, PANELS, SEQ_COLS, SEQ_STEP, formatParam, isTypedParam, isWholeParam, knobPosition, knobValue, isTuning, resolvePitch, roundParam, shownValue, stepKnob, stepRatio, storedValue, tuneTo };
