// The strip along the top: a tab per module group, and under the tabs an icon
// for each module of the chosen group, as in the manual (v3.0, pages 23 and 83).
// Click an icon to add its module, or drag it to a place on the canvas.

import { memo, useState } from "react";
import { MODULE_DEFS, TOOLBAR_GROUPS } from "./moduleDefs";
import { PANELS } from "./modulePanels";
import { MORPH_TOP } from "./morphs";
import { SvgKnob, startValueDrag } from "./PanelControls";
import { PORTA_TOP } from "./portamento";

const FONT = "'Pixel Operator', 'DM Mono', monospace";
const INK = "#111";
const BLUE = "#1414d2";
const RED = "#a80f1e";
const FACE = "#9a9a9a"; // the modules' own grey
const TOOLBAR_H = 64;

// ─── Icons ──────────────────────────────────────────────────────────────────
// Drawn in a 24 x 24 box around 0,0. Each mark is a line { d }, a filled shape
// { d, fill } or a text { t, x, y, s }; `color` is INK unless given. The In/Out,
// LFO, Filter and Audio icons follow the manual's pictures. It does not show the
// other groups, whose icons are ours, in the same manner.

const circle = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
const dot = (x, y, r = 1.5) => ({ d: circle(x, y, r), fill: true });
const box = (x, y, w, h) => `M${x} ${y}h${w}v${h}h${-w}z`;
const letter = (t, color) => [{ d: circle(0, 0, 9), color }, { t, x: 0, y: 5, s: 16, color }];
const slave = (d) => [{ d }, { t: "S", x: -6, y: 9, s: 11 }];
const blueSlave = (d) => [{ d, color: BLUE }, { t: "S", x: -6, y: 9, s: 11 }];
const lowpass = (t) => [{ d: "M-10 -6H1L4 -9L10 7" }, { t, x: -4, y: 7, s: 12 }];
const mixer = (t) => [{ t, x: -6, y: 5, s: 16 }, { d: "M-1 -8L6 0M-1 0H11M-1 8L6 0" }];
const amp = "M-6 -7V7L7 0Z";
const steps = (on, y) => on.map((lit, i) => ({ d: box(-10 + i * 5.2, y, 4, 4), fill: !!lit }));
const bars = (heights) => ({ d: heights.map((h, i) => box(-10 + i * 5.2, 8 - h, 4, h)).join(""), fill: true });
const notes = (ys, t) => [{ d: ys.map((y, i) => box(-11 + i * 3.8, y, 3.2, 2.4)).join(""), fill: true }, { t, x: 8, y: 9, s: 14 }];

const speaker = (t) => [{ d: "M-11 -3H-8L-4 -8V8L-8 3H-11Z", fill: true }, { d: "M-1.5 -4Q1 0 -1.5 4M1 -7Q5 0 1 7" }, { t, x: 8, y: 5, s: 16 }];
const keys = { d: [-9, -5, -1, 3, 7].map((y) => box(-11, y, 10, 2.4)).join(""), fill: true };

const ICONS = {
  Keyboard: [keys, { t: "V", x: 6, y: 5, s: 16 }],
  KeyboardPatch: [keys, { t: "P", x: 6, y: 5, s: 16 }],
  MIDIGlobal: [keys, { t: "G", x: 6, y: 5, s: 16 }],
  NoteDetect: [{ d: [-9, -5, 3, 7].map((y) => box(-11, y, 10, 2.4)).join(""), fill: true }, { d: box(-11, -1, 10, 2.4), fill: true, color: RED }, { d: "M10 0.2H2M5 -2.8L2 0.2L5 3.2", color: RED }],
  KeybSplit: [keys, { d: "M1 0.2H11", dash: true, color: BLUE }, { d: "M6 -2.5V-9M3.5 -6.5L6 -9L8.5 -6.5M6 3V9M3.5 6.5L6 9L8.5 6.5" }],
  AudioIn: [{ d: "M-10 0H0M-3.5 -3.5L0 0L-3.5 3.5", color: RED }, { d: circle(6, 0, 5) }, dot(6, 0)],
  PolyAreaIn: [{ d: "M-10 -4H0M-3.5 -7L0 -4L-3.5 -1M-10 4H0M-3.5 1L0 4L-3.5 7", color: RED }, { t: "P", x: 6, y: 5, s: 16 }],
  Output1: speaker("1"),
  Output: speaker("2"),
  Output4: speaker("4"),

  MasterOsc: letter("M", INK),
  OscA: letter("A", RED),
  OscB: letter("B", RED),
  OscC: letter("C", RED),
  SpectralOsc: [{ d: "M-10 8H10M-8 8V-8M-4 8V-5M0 8V-2M4 8V1M8 8V4" }],
  FormantOsc: [{ d: "M-10 7C-8 7 -8 -7 -5 -7S-3 5 -1 5S0 -2 2 -2S4 6 6 6S7 2 10 2" }],
  OscSlvA: slave("M-9 -5Q-6.5 -10 -4 -5T1 -5M3 -8H7V-3H10M1 6L5 -1L9 6"),
  OscSlvB: slave("M-9 -1V-8H-1V7H7V-8H10"),
  OscSlvC: slave("M-9 1L8 -8V7"),
  OscSlvD: slave("M-8 1L0 -8L9 7"),
  OscSlvE: slave("M-10 -1C-7 -11 -3 -11 0 0S7 10 10 -1"),
  OscSlvFM: [{ d: "M-10 -5C-7 -11 -5 -11 -3 -5S0 1 2 -5S4 -11 5.5 -5S7.5 1 9 -5" }, { t: "FM", x: 0, y: 9, s: 12 }],
  OscSineBank: [-7, -1, 5].map((y) => ({ d: `M-10 ${y + 1}Q-7.5 ${y - 4} -5 ${y + 1}T0 ${y + 1}T5 ${y + 1}T10 ${y + 1}` })),
  Noise: [{ d: "M-10 1L-8.5 -5L-7 5L-5.5 -8L-4 7L-2.5 -4L-1 9L0.5 -9L2 5L3.5 -6L5 8L6.5 -4L8 4L10 -1" }],
  PercOsc: [{ d: "M-10 8V-8C-7 4 -2 7 10 8" }, { d: "M-6 -5L-3 -9M-2 -1L2 -5M3 3L7 -1" }],
  DrumSynth: [{ d: "M-8 -1V5C-8 9 8 9 8 5V-1M-8 -1C-8 -5 8 -5 8 -1S-8 3 -8 -1M-9 -10L-2 -2M9 -10L2 -2" }],

  LFOA: letter("A", BLUE),
  LFOB: letter("B", BLUE),
  LFO: letter("C", BLUE),
  LFOSlvA: blueSlave("M-9 -5Q-6.5 -10 -4 -5T1 -5M3 -8H7V-3H10M1 6L5 -1L9 6"),
  LFOSlvB: blueSlave("M-9 1L8 -8V7"),
  LFOSlvC: blueSlave("M-10 -1C-7 -11 -3 -11 0 0S7 10 10 -1"),
  LFOSlvD: blueSlave("M-9 -1V-8H-1V7H7V-8H10"),
  LFOSlvE: blueSlave("M-8 1L0 -8L9 7"),
  ClkGen: [{ d: "M-3 -9H3L7 8H-7Z", fill: true, color: "#8fb4e6" }, { d: "M-3 -9H3L7 8H-7ZM-9 9H9M0 5L4 -6" }],
  ClkRndGen: [{ d: "M-10 2H-6V-3H-2V-8H2V0H6V-6H10" }, { d: "M-10 9H-7V5H-4V9H-1V5H2V9H5V5H8V9H10", color: BLUE }],
  RndStepGen: [{ d: "M-10 1H-6V-4H-2V-9H2V-1H6V-7H10" }, { t: "S", x: -6, y: 9, s: 11 }],
  RndPulsGen: [{ d: "M-11 7H-9V-7H-3V7H0V-7H2V7H6V-7H7V7H11" }],
  PatternGen: [bars([5, 13, 8, 16]), { d: "M-11 -10H11", color: BLUE, dash: true }],
  RandomGen: [{ d: "M-10 0C-8 -8 -6 -9 -4 -5S0 -3 2 -7S5 -9 6 -3S9 5 10 0" }, { t: "S", x: -6, y: 9, s: 11 }],

  ADSREnv: [{ d: "M-10 8L-6 -8L-2 -1H4L10 8" }, { d: "M-10 8H10" }],
  ADEnv: [{ d: "M-8 8L-4 -8C-2 4 3 8 10 8" }, { d: "M-10 8H10" }],
  ModEnv: [{ d: "M-10 4L-6 -9L-2 -3H4L10 4" }, ...[-7, 0, 7].map((x) => ({ d: `M${x} 11V6M${x - 2} 8L${x} 6L${x + 2} 8`, color: BLUE }))],
  AHDEnv: [{ d: "M-10 8L-7 -8H0C1 4 5 8 10 8" }, { d: "M-10 8H10" }],
  MultiEnv: [{ d: "M-10 8L-7 -8L-3 2L0 -3H5L10 8" }, ...[[-7, -8], [-3, 2], [0, -3], [5, -3]].map(([x, y]) => dot(x, y, 1.6))],
  EnvFollower: [{ d: "M-10 5L-8 -2L-6 6L-4 -7L-2 7L0 -5L2 6L4 -2L6 5L8 1L10 3" }, { d: "M-10 -3C-7 -5 -6 -10 -3 -10S5 -6 10 -1", color: BLUE }],

  FilterA: [{ d: "M-10 -7H-3L10 -2" }, { t: "s6", x: -3, y: 8, s: 12 }],
  FilterB: [{ d: "M10 -7H3L-10 -2" }, { t: "s6", x: 3, y: 8, s: 12 }],
  FilterC: lowpass("s12"),
  FilterD: lowpass("12"),
  FilterE: lowpass("24"),
  FilterF: lowpass("C"),
  VocalFilter: [{ d: "M-10 -8V8M10 -8V8" }, { t: "OE", x: 0, y: 5, s: 16 }],
  FilterBank: [bars([15, 9, 12, 6])],
  EqMid: [{ d: "M-10 -3H-6L-1 -9L4 -3H8" }, { t: "EQ", x: 2, y: 8, s: 12 }],
  EqShelving: [{ d: "M-10 -8L-2 -2H10M-10 -2H-2L7 -9" }, { t: "EQ", x: 2, y: 8, s: 12 }],

  Mixer3: mixer("3"),
  Mixer8: mixer("8"),
  GainControl: [{ d: amp }, { d: "M-11 0H-6M7 0H11M0 -11V-4M-2 -6L0 -4L2 -6" }],
  XFade: [{ d: "M-10 -7C0 -7 0 7 10 7M-10 7C0 7 0 -7 10 -7" }],
  Panner: [{ t: "L", x: -7, y: -1, s: 13 }, { t: "R", x: 7, y: -1, s: 13 }, { d: "M-9 5H9M-6 2L-9 5L-6 8M6 2L9 5L6 8" }],
  Fade1to2: [{ d: "M-10 0H-5L3 -6M-5 0L3 6" }, { t: "1", x: 7, y: -2, s: 12 }, { t: "2", x: 7, y: 10, s: 12 }],
  Fade2to1: [{ d: "M10 0H5L-3 -6M5 0L-3 6" }, { t: "1", x: -7, y: -2, s: 12 }, { t: "2", x: -7, y: 10, s: 12 }],
  LevMult: [{ d: circle(0, 0, 8) }, { d: "M-4 -4L4 4M-4 4L4 -4" }],
  LevAdd: [{ d: circle(0, 0, 8) }, { d: "M-5 0H5M0 -5V5" }],
  OnOff: [{ d: "M-11 3H-6M6 3H11M-5 2L5 -6" }, dot(-5, 3, 2), dot(5, 3, 2)],
  Switch4to1: [{ d: "M11 0H6L-4 -8" }, dot(6, 0, 2), ...[-8, -3, 3, 8].map((y) => dot(-6, y, 1.8))],
  Switch1to4: [{ d: "M-11 0H-6L4 -8" }, dot(-6, 0, 2), ...[-8, -3, 3, 8].map((y) => dot(6, y, 1.8))],
  Amplifier: [{ d: amp }, { d: "M-11 0H-6M7 0H11" }],

  Clip: [{ t: "CLIP", x: 0, y: 4, s: 12 }],
  Overdrive: [{ t: "OVER", x: 0, y: -1, s: 11 }, { t: "DRIVE", x: 0, y: 9, s: 10 }],
  WaveWrapper: [{ d: "M-11 -6Q-9 9 -6 5T-1 0Q1 -4 2 2T7 5Q9 5 11 -6" }],
  Quantizer: [{ d: "M-10 8H-5V2H0V-4H5V-9H10" }, { d: "M-10 9C-2 8 2 -9 10 -10", color: BLUE }],
  ShortDelay: [{ d: "M-10 7L-4 -7L2 7" }, { d: "M-3 7L3 -7L9 7", color: BLUE }],
  Delay: [{ d: "M-10 7V-8M-4 7V-3" }, { d: "M2 7V1M8 7V4", color: BLUE }, { d: "M-11 8H11" }],
  Diode: [{ d: "M-5 -6V6L4 0Z", fill: true }, { d: "M-11 0H11M4 -6V6" }],
  Chorus: [{ d: circle(0, 0, 9) }, dot(0, 0, 2), ...[0, 1, 2, 3, 4, 5].map((i) => dot(5.5 * Math.cos((i * Math.PI) / 3), 5.5 * Math.sin((i * Math.PI) / 3), 1.2))],
  InvLevShift: [{ d: "M-10 -1Q-7 -10 -5 0T0 1" }, { d: "M1 -7Q4 2 6 -7T11 -7" }, { d: "M-10 6H11M6 6V0M4 2L6 0L8 2", color: BLUE }],
  Shaper: [{ d: "M-10 8C-6 -3 5 4 10 -9", color: BLUE }, { d: "M-10 8L10 -9" }],
  SampleHold: [{ d: "M-10 6C-7 -9 -3 -9 0 0S7 9 10 -6", color: BLUE }, { d: "M-10 -2H-5V-7H0V0H5V5H10" }],
  Phaser: [{ d: "M-11 -5H-8L-6 7L-4 -5H-2L0 7L2 -5H4L6 7L8 -5H11" }],
  Compressor: [{ d: "M-9 8L0 -4L10 -6" }, { d: "M-9 8L6 -9", color: BLUE }],
  Expander: [{ d: "M-4 8L-1 0L8 -9" }, { d: "M-9 8L-1 0", color: BLUE }],
  Digitizer: [{ d: "M-10 0H-7V-6H-3V-8H1V0H4V7H8V2H11" }, { t: "01", x: -5, y: 9, s: 10, color: BLUE }],
  RingMod: [{ d: "M-10 -7V7C-3 7 0 3 3 0S7 -7 11 -7M-10 -7C-3 -7 0 -3 3 0S7 7 11 7" }],

  Constant: [{ d: "M-10 -4H10" }, { d: "M-10 7H10", color: BLUE, dash: true }],
  Smooth: [{ d: "M-5 7V-7H4V7", color: BLUE }, { d: "M-10 7H-5C-3 7 -3 -7 1 -7H4C6 -7 5 6 11 7" }],
  PortamentoA: [{ d: "M-10 8H-6C0 8 -2 -3 3 -3H10" }, { t: "A", x: -6, y: -1, s: 12 }],
  PortamentoB: [{ d: "M-10 8H-6C0 8 -2 -3 3 -3H10" }, { t: "B", x: -6, y: -1, s: 12 }],
  NoteScaler: [{ d: "M-9 -9V9M-11 -9H-7M-11 9H-7" }, { d: "M0 -4V4M-2 -4H2M-2 4H2", color: BLUE }, { d: "M7 5V-6L10 -4" }, dot(5, 5, 2.2)],
  NoteQuant: [{ d: "M-10 8H-6V3H-2V-2H2V-7H5" }, { d: "M9 7V-3" }, dot(7, 7, 2.2)],
  KeyQuant: [{ d: "M-10 -8H10V8H-10ZM-3.3 0V8M3.3 0V8" }, { d: "M-5.5 -8H-1.5V0H-5.5ZM1.5 -8H5.5V0H1.5Z", fill: true }],
  PartialGen: [{ d: "M-10 8H-7V0H-4V-3H-1V-5.5H2V-7H5V-8H10" }, { d: "M-10 8H10", color: BLUE }],
  ControlMixer: [{ d: "M-10 -6H-5L2 0M-10 6H-5L2 0H10", color: BLUE }, dot(2, 0, 2.5)],
  NoteVelScal: [{ d: "M-10 -7L0 3L10 -3" }, { d: "M0 -9V9", color: BLUE, dash: true }],

  PosEdgeDelay: [{ d: "M-6 7V-7H0", color: BLUE }, { d: "M-11 7H0V-7H6V7H11" }],
  NegEdgeDelay: [{ d: "M0 -7V7H6", color: BLUE }, { d: "M-11 7H-6V-7H6V7H11" }],
  Pulse: [{ d: "M0 -7H6V7", color: BLUE }, { d: "M-11 7H-6V-7H0V7H11" }],
  LogicDelay: [{ d: "M-8 7V-7H-3V7", color: BLUE }, { d: "M-11 7H2V-7H7V7H11" }],
  LogicInv: [{ d: "M-7 -7V7L5 0Z" }, { d: circle(7, 0, 2) }, { d: "M-11 0H-7M9 0H11" }],
  LogicProc: [{ d: "M-5 -7H0C9 -7 9 7 0 7H-5ZM-11 -4H-5M-11 4H-5M7 0H11" }],
  CompareLev: [{ d: "M-10 6C-6 6 -5 -8 0 -8S6 6 10 6" }, { d: "M-11 0H11", color: BLUE, dash: true }],
  CompareAB: [{ t: "A", x: -7, y: 5, s: 13 }, { d: "M-2 -5L3 -2L-2 1M-2 4H3" }, { t: "B", x: 8, y: 5, s: 13 }],
  ClkDiv: [{ d: "M-10 -3V-9H-6V-3H-2V-9H2V-3H6V-9H10V-3" }, { d: "M-10 8V2H-2V8H6V2H10", color: BLUE }],
  ClkDivFix: [{ t: "8", x: -7, y: -1, s: 12 }, { t: "T8", x: 5, y: -1, s: 12 }, { t: "16", x: 0, y: 10, s: 12 }],

  EventSeq: [...steps([1, 0, 1, 0], -6), ...steps([0, 1, 1, 0], 2)],
  CtrlSeq: [bars([6, 14, 9, 16])],
  NoteSeqA: notes([4, -1, -6, 1], "A"),
  NoteSeqB: notes([-6, 3, -2, -7], "B"),
};

const ModuleIcon = memo(function ModuleIcon({ type }) {
  return (
    <svg width={26} height={26} viewBox="-12 -12 24 24" aria-hidden="true" style={{ display: "block", pointerEvents: "none" }}>
      {(ICONS[type] || []).map((m, i) =>
        m.t ? (
          <text key={i} x={m.x} y={m.y} textAnchor="middle" fontSize={m.s} fontFamily={FONT} fill={m.color || INK}>
            {m.t}
          </text>
        ) : (
          <path
            key={i}
            d={m.d}
            fill={m.fill ? m.color || INK : "none"}
            stroke={m.fill && m.color ? "none" : m.color || INK}
            strokeWidth={m.fill ? 0.5 : 1.3}
            strokeDasharray={m.dash ? "2 2" : undefined}
          />
        )
      )}
    </svg>
  );
});

// ─── Toolbar ────────────────────────────────────────────────────────────────

// `status` comes from midiInput.js.
function midiReading({ state, devices }) {
  switch (state) {
    case "on": return devices.length > 1 ? `${devices.length} devices` : devices[0] || "no device";
    case "asking": return "waiting for permission";
    case "blocked": return "blocked";
    case "failed": return "could not start";
    case "unsupported": return "not in this browser";
    default: return "off";
  }
}
const MIDI_HELP = {
  off: "Click to play with a MIDI keyboard",
  asking: "Your browser is asking whether this page may use MIDI",
  blocked: "Allow MIDI for this page in your browser's settings, then click again",
  failed: "Click to try again",
  unsupported: "Chrome, Edge and Firefox on a computer have MIDI",
};

// How many voices the patch asks for (R) and has (C), as in the manual (v3.0,
// pages 42 and 82).
function Voices({ requested, current, onChange }) {
  const arrow = (label, d, step) => (
    <div
      role="button"
      aria-label={label}
      onClick={() => onChange(requested + step)}
      style={{ width: 17, height: 19, background: "#a4a4a4", boxShadow: "inset 1px 1px 0 rgba(255,255,255,0.5), inset -1px -1px 0 rgba(0,0,0,0.35)", cursor: "pointer" }}
    >
      <svg width={17} height={19} style={{ display: "block" }}><path d={d} fill={INK} /></svg>
    </div>
  );
  const count = (letter, which, value) => (
    <>
      <span style={{ marginLeft: 7, marginRight: 3 }}>{letter}</span>
      <span data-voices={which} style={{ width: 22, height: 17, lineHeight: "17px", textAlign: "center", background: "#1f1fff", color: "#fff", border: "1px solid #444" }}>{value}</span>
    </>
  );
  const fewer = current < requested;
  return (
    <div
      role="group"
      aria-label="Voices"
      title={fewer ? `${requested} voices requested, ${current} playing: the patch is too heavy for more, or has a common area` : "How many notes can sound at once: R is requested, C is current"}
      style={{ display: "flex", alignItems: "center", alignSelf: "center", marginLeft: "auto", paddingLeft: 12, flexShrink: 0, color: INK, fontSize: 15, whiteSpace: "nowrap" }}
    >
      <span style={{ marginRight: 6 }}>Voices</span>
      {arrow("Fewer voices", "M11 5V14L5 9.5Z", -1)}
      {arrow("More voices", "M6 5V14L12 9.5Z", 1)}
      {count("R", "requested", requested)}
      {count("C", "current", current)}
    </div>
  );
}

// The patch's own portamento (v3.0, pages 58 and 84): the box, its arrows, and Auto.
const raised = "inset 1px 1px 0 rgba(255,255,255,0.5), inset -1px -1px 0 rgba(0,0,0,0.35)";
function Porta({ time, auto, poly, onChange }) {
  const arrow = (label, d, step) => (
    <div
      role="button"
      aria-label={label}
      onClick={() => onChange({ time: time + step })}
      style={{ width: 13, height: 9, background: "#a4a4a4", boxShadow: raised, cursor: "pointer" }}
    >
      <svg width={13} height={9} style={{ display: "block" }}><path d={d} fill={INK} /></svg>
    </div>
  );
  return (
    <div
      role="group"
      aria-label="Portamento"
      title={poly ? "Portamento works with one voice only" : "How long a note takes to slide to the next. 0 is off. Auto slides only when you play legato"}
      style={{ display: "flex", alignItems: "center", alignSelf: "center", marginLeft: 14, flexShrink: 0, color: INK, fontSize: 15, whiteSpace: "nowrap", opacity: poly ? 0.5 : 1 }}
    >
      <span style={{ marginRight: 5 }}>Porta</span>
      <span
        data-porta
        onMouseDown={(e) => startValueDrag(e, { min: 0, max: PORTA_TOP, value: time, onChange: (value) => onChange({ time: value }) })}
        style={{ width: 26, height: 17, lineHeight: "17px", textAlign: "center", background: "#1f1fff", color: "#fff", border: "1px solid #444", cursor: "ns-resize" }}
      >
        {time}
      </span>
      <div style={{ marginLeft: 1 }}>
        {arrow("Longer portamento", "M3 6.5H10L6.5 2.5Z", 1)}
        {arrow("Shorter portamento", "M3 2.5H10L6.5 6.5Z", -1)}
      </div>
      <div
        role="button"
        aria-label="Auto portamento"
        aria-pressed={auto}
        onClick={() => onChange({ auto: !auto })}
        style={{ marginLeft: 4, padding: "0 6px", height: 19, lineHeight: "19px", background: auto ? "#dff1ff" : "#a4a4a4", boxShadow: raised, cursor: "pointer" }}
      >
        Auto
      </div>
    </div>
  );
}

// A knob for each morph group that moves something (v3.0, page 84). The box under
// the original's names what is linked to it, which here can be the mod wheel.
const MORPH_COLORS = ["#ff6b6b", "#5fd35f", "#6fa8ff", "#ffd24d"];
function MorphKnobs({ morphs, onMove }) {
  if (!morphs.length) return null;
  return (
    <div role="group" aria-label="Morph groups" style={{ display: "flex", flexShrink: 0, marginLeft: "auto", padding: "0 6px 0 12px", color: INK, fontSize: 15, lineHeight: "15px", whiteSpace: "nowrap" }}>
      {morphs.map(({ group, at, wheel, moves }) => {
        const name = `Morph ${group + 1}`;
        const param = { min: 0, max: MORPH_TOP, value: at };
        return (
          <div
            key={group}
            data-morph={group}
            title={`${name} moves ${moves} ${moves === 1 ? "control" : "controls"}. Drag the knob up or down${wheel ? ", or use the mod wheel of a MIDI keyboard" : ""}`}
            style={{ display: "flex", alignItems: "center", marginLeft: 10 }}
          >
            <svg width={32} height={32} role="slider" aria-label={name} aria-valuemin={0} aria-valuemax={MORPH_TOP} aria-valuenow={Math.round(at)} style={{ display: "block", marginRight: 4 }}>
              <SvgKnob
                x={16} y={16} r={13} name={name} param={param} color={MORPH_COLORS[group]}
                onMouseDown={(e) => startValueDrag(e, { ...param, onChange: (value) => onMove(group, value) })}
              />
            </svg>
            <div>
              <div>{name}</div>
              <div style={{ minWidth: 30, padding: "0 4px", textAlign: "center", background: "#1f1fff", color: "#fff" }}>{`${wheel ? "Wheel " : ""}${Math.round(at)}`}</div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function MidiButton({ status, onClick }) {
  const on = status.state === "on";
  return (
    <div
      data-midi
      role="button"
      aria-pressed={on}
      title={on ? `${status.devices.join(", ") || "Plug in a MIDI keyboard"}. Click to turn off` : MIDI_HELP[status.state]}
      onClick={onClick}
      style={{
        marginLeft: 12,
        alignSelf: "center",
        maxWidth: 260,
        padding: "0 9px",
        height: 19,
        lineHeight: "19px",
        flexShrink: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        background: on && status.devices.length ? "#9fd08a" : "#a4a4a4",
        color: INK,
        fontSize: 15,
        boxShadow: "inset 1px 1px 0 rgba(255,255,255,0.5), inset -1px -1px 0 rgba(0,0,0,0.35)",
        cursor: "pointer",
      }}
    >
      {`MIDI: ${midiReading(status)}`}
    </div>
  );
}

const ModuleToolbar = memo(function ModuleToolbar({ onAdd, midi, onMidi, voices, onVoices, portamento, onPortamento, morphs, onMorph }) {
  const [chosen, setChosen] = useState(TOOLBAR_GROUPS[0].key);
  const [hint, setHint] = useState(null); // { type, x } while the pointer is on an icon
  const group = TOOLBAR_GROUPS.find((g) => g.key === chosen);

  return (
    // Plain divs, not buttons: a focused button would take the space bar, which
    // is the gate.
    <div style={{ position: "relative", zIndex: 10, height: TOOLBAR_H, flexShrink: 0, background: "#6e6e6e", borderBottom: "1px solid #000", fontFamily: FONT }}>
      <div role="tablist" aria-label="Module groups" style={{ display: "flex", alignItems: "flex-end", height: 25, padding: "0 6px" }}>
        {TOOLBAR_GROUPS.map((g) => {
          const on = g.key === chosen;
          return (
            <div
              key={g.key}
              role="tab"
              aria-selected={on}
              onClick={() => { setChosen(g.key); setHint(null); }}
              style={{
                height: on ? 23 : 20,
                lineHeight: on ? "22px" : "20px",
                padding: "0 11px",
                marginRight: 1,
                background: on ? FACE : "#838383",
                color: INK,
                fontSize: 16,
                borderRadius: "4px 4px 0 0",
                boxShadow: "inset 1px 1px 0 rgba(255,255,255,0.45), inset -1px 0 0 rgba(0,0,0,0.45)",
                cursor: "pointer",
              }}
            >
              {g.label}
            </div>
          );
        })}
        <Voices {...voices} onChange={onVoices} />
        <Porta {...portamento} poly={voices.requested > 1} onChange={onPortamento} />
        <MidiButton status={midi} onClick={onMidi} />
      </div>
      <div style={{ display: "flex", alignItems: "center", height: TOOLBAR_H - 26, background: FACE }}>
      <div role="tabpanel" aria-label={group.label} style={{ display: "flex", height: TOOLBAR_H - 26, padding: "3px 6px", boxSizing: "border-box" }}>
        {group.sets.map((set, i) => (
          <div key={set[0]} style={{ display: "flex", ...(i ? { marginLeft: 5, paddingLeft: 5, borderLeft: "1px solid #5c5c5c" } : {}) }}>
            {set.map((type) => (
              <div
                key={type}
                data-tool={type}
                role="button"
                aria-label={PANELS[type].title}
                draggable
                onClick={() => onAdd(type)}
                onDragStart={(e) => {
                  e.dataTransfer.setData("application/x-bored-modular", type);
                  e.dataTransfer.effectAllowed = "copy";
                  setHint(null);
                }}
                onMouseEnter={(e) => setHint({ type, x: e.currentTarget.offsetLeft })}
                onMouseLeave={() => setHint(null)}
                style={{
                  padding: "3px 4px",
                  marginRight: 1,
                  height: 32,
                  boxSizing: "border-box",
                  background: hint?.type === type ? "#b9b9b9" : "#a4a4a4",
                  boxShadow: "inset 1px 1px 0 rgba(255,255,255,0.5), inset -1px -1px 0 rgba(0,0,0,0.35)",
                  cursor: "grab",
                }}
              >
                <ModuleIcon type={type} />
              </div>
            ))}
          </div>
        ))}
      </div>
      <MorphKnobs morphs={morphs} onMove={onMorph} />
      </div>
      {hint && (
        <div
          role="tooltip"
          style={{
            position: "absolute",
            top: TOOLBAR_H + 2,
            left: hint.x,
            padding: "3px 7px",
            background: "#ffffe1",
            border: "1px solid #000",
            color: INK,
            fontSize: 15,
            whiteSpace: "nowrap",
            pointerEvents: "none",
          }}
        >
          <b>{PANELS[hint.type].title}</b> {MODULE_DEFS[hint.type].description}
        </div>
      )}
    </div>
  );
});

export { ModuleIcon, ModuleToolbar, TOOLBAR_H };
