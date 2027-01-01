// ─── Panel controls ─────────────────────────────────────────────────────────
// The SVG parts a module panel is drawn from: knob, display, button, arrows,
// graph, jack, and the printed face behind them. Positions come from
// moduleLayout.js; nothing here knows about module types.

import { memo, useEffect, useState } from "react";
import { SIGNAL_TYPE_COLORS } from "./moduleDefs";
import { eqGainDb, ladderDb, phaserDb, resonanceDb } from "./filterCurves";
import { shapeAt, timePosition } from "./envelopeTimes";
import { compressorOut, expanderOut } from "./dynamics";
import { GLYPHS, knobPosition, knobValue } from "./modulePanels";
import { clipLine, overdriveLine, wrapLine } from "./shaping";
import { LABEL_FONT, MODULE_WIDTH, PORT_SIZE, STRIP_FONT, TITLE_FONT } from "./moduleLayout";

const FONT = "'Pixel Operator', 'DM Mono', monospace";
const INK = "#111";
const GROOVE = "#5c5c5c";

const stop = (e) => e.stopPropagation();

// Follows the mouse until its button is let go. Jacks keep mouse events to
// themselves, so this listens in the capture phase, before they can.
function trackDrag(onMove, onEnd) {
  const up = () => {
    window.removeEventListener("mousemove", onMove, true);
    window.removeEventListener("mouseup", up, true);
    if (onEnd) onEnd();
  };
  window.addEventListener("mousemove", onMove, true);
  window.addEventListener("mouseup", up, true);
}

// Vertical drag shared by knobs and displays; shift is fine mode.
// `travel` is how many pixels take a control from one end to the other.
function startValueDrag(e, { min, max, value, taper, travel = 140, onChange, onEnd }) {
  e.stopPropagation();
  if (e.button || e.ctrlKey) return; // opens the module's menu
  e.preventDefault();
  const range = max - min;
  const from = knobPosition({ min, max, value, taper });
  const roundVal = (val) => {
    if (taper) return Number(val.toPrecision(4));
    if (range > 100) return Math.round(val);
    if (range > 10) return Math.round(val * 10) / 10;
    return Math.round(val * 1000) / 1000;
  };
  const startClientY = e.clientY;
  const move = (me) => {
    const fine = me.shiftKey ? 0.2 : 1;
    const deltaRatio = ((startClientY - me.clientY) / travel) * fine;
    const next = taper ? knobValue({ min, max, taper }, from + deltaRatio) : value + deltaRatio * range;
    onChange(Math.max(min, Math.min(max, roundVal(Math.max(min, Math.min(max, next))))));
  };
  trackDrag(move, onEnd);
}

// ── Morph marks ─────────────────────────────────────────────────────────────
// What a control shows of the morph groups that move it (v3.0 manual, page 41):
// the group's colour, its range, and where the morph has the control now. `mark` is
// { value, ends: [{ group, to }] } from PolyEngine, in values of the param.
const MORPH_COLORS = ["#ff6b6b", "#5fd35f", "#6fa8ff", "#ffd24d"];
const colorOf = (mark) => MORPH_COLORS[mark.ends[0].group];
function placesOf(param, { value, ends }) {
  const place = (v) => knobPosition({ ...param, value: v });
  const from = place(param.value);
  const ranges = ends.map(({ group, to }) => ({ color: MORPH_COLORS[group], from, to: place(to) }));
  return { now: place(value), ranges: ranges.filter(({ to }) => to !== from) };
}

// The same along a line: up a slider, or along the bottom of a display. `at` gives
// the rectangle between two places.
function MorphBand({ param, mark, at }) {
  const { now, ranges } = placesOf(param, mark);
  return (
    <g pointerEvents="none">
      {ranges.map(({ color, from, to }) => (
        <rect key={color} data-morph-range={`${from} ${to}`} {...at(Math.min(from, to), Math.max(from, to))} fill={color} />
      ))}
      <rect data-morph-now={now} {...at(now, now)} fill="#fff" stroke={INK} strokeWidth={0.5} />
    </g>
  );
}

// 0° points up; sweep -135° (7 o'clock) clockwise through 0° to +135° (5 o'clock).
const MIN_ANGLE = -135;
const MAX_ANGLE = 135;
const angleAt = (place) => MIN_ANGLE + place * (MAX_ANGLE - MIN_ANGLE);

// `face` colours the whole knob, as the original does with the morph groups and
// with the knobs they move.
function SvgKnob({ x, y, r, name, param, mark, face = mark && colorOf(mark), color = face, ...handlers }) {
  const angle = angleAt(knobPosition(param));
  const at = (deg, radius) => {
    const rad = (deg * Math.PI) / 180;
    return [x + Math.sin(rad) * radius, y - Math.cos(rad) * radius];
  };
  const arc = (from, to, radius) => {
    const [x0, y0] = at(from, radius);
    const [x1, y1] = at(to, radius);
    return `${x0} ${y0}A${radius} ${radius} 0 ${Math.abs(to - from) > 180 ? 1 : 0} ${to > from ? 1 : 0} ${x1} ${y1}`;
  };
  const arcR = r - 0.5;
  const faceR = r - 2;
  const pointer = (deg) => ({ x1: x, y1: y - 2, x2: x, y2: y - r + 3.5, transform: `rotate(${deg} ${x} ${y})`, strokeWidth: 1.75, strokeLinecap: "round" });
  const morph = mark && placesOf(param, mark);

  return (
    <g
      data-knob={name}
      {...handlers}
      style={{ cursor: "ns-resize" }}
    >
      <circle cx={x} cy={y} r={r + 2} fill="transparent" />
      <circle cx={x} cy={y} r={faceR} fill="#2a2a2e" stroke="#161618" strokeWidth={1} />
      {face && <circle cx={x} cy={y} r={faceR} fill={face} fillOpacity={0.45} />}
      {morph?.ranges.map((range) => (
        <path key={range.color} data-morph-range={`${range.from} ${range.to}`} d={`M${x} ${y}L${arc(angleAt(range.from), angleAt(range.to), faceR)}Z`} fill={range.color} />
      ))}
      <path d={`M${arc(MIN_ANGLE, MAX_ANGLE, arcR)}`} stroke="#333" strokeWidth={1.5} fill="none" />
      <path d={`M${arc(MIN_ANGLE, angle, arcR)}`} stroke={mark ? face : color} strokeWidth={1.5} fill="none" />
      {morph && <line data-morph-now={morph.now} {...pointer(angleAt(morph.now))} stroke={INK} />}
      <line data-setting {...pointer(angle)} stroke="#eee" />
    </g>
  );
}

const THUMB_H = 5;

function PanelSlider({ x, y, w, h, name, param, mark, color, ...handlers }) {
  const topAt = (place) => y + (h - THUMB_H) * (1 - place);
  const top = topAt(knobPosition(param));
  const fill = mark ? colorOf(mark) : color;
  return (
    <g data-slider={name} {...handlers} style={{ cursor: "ns-resize" }}>
      <rect x={x} y={y} width={w} height={h} fill="#1a1a1e" stroke={mark ? fill : "#333"} strokeWidth={mark ? 1 : 0.5} />
      <rect x={x + 1} y={top + THUMB_H} width={w - 2} height={Math.max(0, y + h - top - THUMB_H - 0.5)} fill={fill} opacity={0.35} />
      <rect x={x + 0.5} y={top} width={w - 1} height={THUMB_H} fill="#c4c4c4" stroke="#444" strokeWidth={0.5} />
      <path d={`M${x + 1.5} ${top + THUMB_H / 2}h${w - 3}`} stroke={INK} strokeWidth={1} />
      {mark && (
        <MorphBand param={param} mark={mark} at={(low, high) => ({ x: x + w / 2 - 1.5, width: 3, y: topAt(high) + THUMB_H / 2 - 1, height: topAt(low) - topAt(high) + 2 })} />
      )}
    </g>
  );
}

// Green triangle above a knob: lit at the preset value, click to go back to it.
function ResetMark({ x, y, atPreset, onReset }) {
  return (
    <g onMouseDown={stop} onClick={onReset} style={{ cursor: "pointer" }}>
      <title>Reset to preset value</title>
      <rect x={x - 5} y={y - 3} width={10} height={6} fill="transparent" />
      <path d={`M${x - 3.5} ${y - 2}H${x + 3.5}L${x} ${y + 2}Z`} fill={atPreset ? "#3f2" : "#1d6b14"} pointerEvents="none" />
    </g>
  );
}

// With `param` and `mark`: the display of a control that has no knob.
function LcdDisplay({ x, y, w, h, text, param, mark, onMouseDown, onDoubleClick }) {
  return (
    <g style={{ cursor: onMouseDown ? "ns-resize" : "default" }} onMouseDown={onMouseDown} onDoubleClick={onDoubleClick}>
      <rect x={x} y={y} width={w} height={h} fill="#1a3a6a" stroke={mark ? colorOf(mark) : "#0a1f3a"} strokeWidth={mark ? 1 : 0.5} />
      <text x={x + w / 2} y={y + h - 3} textAnchor="middle" fill="#a8e0f5" fontSize={12} fontFamily={FONT} pointerEvents="none">
        {text}
      </text>
      {mark && (
        <MorphBand param={param} mark={mark} at={(low, high) => ({ x: x + low * (w - 2), width: (high - low) * (w - 2) + 2, y: y + h - 2, height: 2 })} />
      )}
    </g>
  );
}

// Value readout shown beside a knob while it is hovered or turned.
function ValueBubble({ knob, text }) {
  const w = text.length * 5.5 + 6;
  const right = knob.x + knob.r + 4;
  const x = right + w <= MODULE_WIDTH ? right : knob.x - knob.r - 4 - w;
  return (
    <g pointerEvents="none">
      <LcdDisplay x={x} y={knob.y - 6.5} w={w} h={13} text={text} />
    </g>
  );
}

// A selector's button also takes its `value` and `param`, for the marks of a morph: those
// in its range have the group's colour, and the one it is on now is lit in it. A `toggle`,
// which is on or off, is lit in it while the morph has it the other way.
function buttonMarks({ value, toggle, param, mark }) {
  if (!mark) return {};
  const { options } = param;
  const place = (v) => options.indexOf(v);
  const reached = [param.value, ...mark.ends.map(({ to }) => to)].map(place);
  const inRange = place(value) >= Math.min(...reached) && place(value) <= Math.max(...reached);
  const moved = mark.value !== param.value && (toggle || mark.value === value);
  return { frame: inRange ? colorOf(mark) : undefined, lit: moved ? colorOf(mark) : undefined };
}
function PanelButton({ x, y, w, h, on, text, glyph, title, onColor = "#d3ecf6", toggle, value, param, mark, onClick }) {
  const { frame, lit } = buttonMarks({ value, toggle, param, mark });
  return (
    <g onMouseDown={stop} onClick={onClick} style={{ cursor: "pointer" }}>
      {title && <title>{title}</title>}
      <rect x={x + 0.5} y={y + 0.5} width={w - 1} height={h - 1} fill={lit || (on ? onColor : "#7f8583")} stroke={frame || "#2a2a2a"} strokeWidth={frame ? 2 : 1} />
      <path
        d={`M${x + 1.5} ${y + h - 1.5}V${y + 1.5}H${x + w - 1.5}`}
        stroke={on ? "#000" : "#fff"}
        strokeOpacity={0.35}
        fill="none"
        pointerEvents="none"
      />
      {glyph ? (
        <path d={GLYPHS[glyph]} transform={`translate(${x + w / 2} ${y + h / 2})`} stroke={INK} strokeWidth={1.2} fill="none" pointerEvents="none" />
      ) : (
        <text x={x + w / 2} y={y + h / 2 + 3.5} textAnchor="middle" fill={INK} fontSize={LABEL_FONT} fontFamily={FONT} pointerEvents="none">
          {text}
        </text>
      )}
    </g>
  );
}

const UP = "M0 -2L-3 2H3Z";
const DOWN = "M0 2L-3 -2H3Z";

// A pair of arrow buttons. Up and right step forward. `dir` is how the pair is
// laid out: "v" stacked, "h" side by side, "knob" side by side but down and up.
function ArrowPair({ x, y, w, h, dir, onStep }) {
  const across = dir !== "v";
  const cw = across ? w / 2 : w;
  const ch = across ? h : h / 2;
  const cells = {
    h: [{ step: -1, x, y, d: "M2 0L-2 -3V3Z", flip: true }, { step: 1, x: x + cw, y, d: "M2 0L-2 -3V3Z" }],
    v: [{ step: 1, x, y, d: UP }, { step: -1, x, y: y + ch, d: DOWN }],
    knob: [{ step: -1, x, y, d: DOWN }, { step: 1, x: x + cw, y, d: UP }],
  }[dir];
  return (
    <g onMouseDown={stop} style={{ cursor: "pointer" }}>
      {cells.map((c) => (
        <g key={c.step} data-step={c.step} onClick={() => onStep(c.step)}>
          <rect x={c.x + 0.25} y={c.y + 0.25} width={cw - 0.5} height={ch - 0.5} fill="#c4c4c4" stroke="#444" strokeWidth={0.5} />
          <path d={c.d} transform={`translate(${c.x + cw / 2} ${c.y + ch / 2})${c.flip ? " scale(-1 1)" : ""}`} fill={INK} pointerEvents="none" />
        </g>
      ))}
    </g>
  );
}

function PanelSelect({ x, y, w, h, param, mark, onChange }) {
  return (
    <foreignObject x={x} y={y} width={w} height={h}>
      <select
        title={mark && `Morph ${mark.ends[0].group + 1} has it at ${mark.value}`}
        style={{
          display: "block",
          width: "100%",
          height: "100%",
          background: INK,
          color: "#ddd",
          border: mark ? `1px solid ${colorOf(mark)}` : "none",
          boxSizing: "border-box",
          borderRadius: 0,
          fontSize: LABEL_FONT,
          fontFamily: FONT,
          padding: 0,
          outline: "none",
        }}
        value={param.value}
        onChange={(e) => onChange(e.target.value)}
        onMouseDown={stop}
      >
        {param.options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </foreignObject>
  );
}

function ParamNumericInput({ x, y, w, h, value, color, onCommit, onCancel }) {
  const fmt = (v) => (Math.abs(v) < 0.1 && v !== 0 ? String(Number(v.toPrecision(3))) : Math.abs(v) < 10 ? v.toFixed(2) : Math.abs(v) < 100 ? v.toFixed(1) : Math.round(v));
  const tryCommit = (raw) => {
    const v = parseFloat(raw);
    if (!isNaN(v)) onCommit(v);
    else onCancel();
  };
  return (
    <foreignObject x={x} y={y} width={w} height={h}>
      <input
        type="text"
        defaultValue={fmt(value)}
        autoFocus
        style={{
          display: "block",
          width: "100%",
          height: "100%",
          background: INK,
          color: "#fff",
          border: `1px solid ${color}`,
          fontSize: 12,
          fontFamily: FONT,
          padding: "0 2px",
          outline: "none",
          boxSizing: "border-box",
          userSelect: "text",
          WebkitUserSelect: "text", // the app root turns selection off
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") tryCommit(e.target.value);
          else if (e.key === "Escape") onCancel();
        }}
        onBlur={(e) => tryCommit(e.target.value)}
        onFocus={(e) => e.target.select()}
        onMouseDown={stop}
      />
    </foreignObject>
  );
}

// ─── Graphs ─────────────────────────────────────────────────────────────────
// Each returns [x, y] points in a unit box, y up.

const GRAPH_STEPS = 48;
const sample = (fn, steps = GRAPH_STEPS) => Array.from({ length: steps + 1 }, (_, i) => [i / steps, fn(i / steps)]);
const inBox = (v) => Math.max(0, Math.min(1, v));

// Envelopes. As in the manual's pictures every stage has an equal share of the
// width, and its time knob says how much of that it fills. `held` is the part
// that lasts as long as the gate does, drawn in yellow.
const STAGE_STEPS = 12;
const stageWidth = (time, share) => timePosition(time.value) * share;
function drawStages(stages, start = 0) {
  let [x, y] = [0, start];
  const line = [[x, y]];
  let held;
  stages.forEach(({ to = y, w, curve = "exp", holds }) => {
    const [x0, y0] = [x, y];
    if (holds) held = [[x0, y0], [x0 + w, y0]];
    for (let i = 1; i <= STAGE_STEPS; i++) line.push([x0 + (w * i) / STAGE_STEPS, shapeAt(curve, y0, to, i / STAGE_STEPS)]);
    [x, y] = [x0 + w, to];
  });
  if (x < 1) line.push([1, y]);
  return { line, held };
}

function envelopeCurve({ attack, decay, sustain, release, attackCurve, decayCurve, releaseCurve, invert }) {
  const [a, d, r] = [attack, decay, release].map((p) => stageWidth(p, 0.25));
  const { line, held } = drawStages([
    { to: 1, w: a, curve: attackCurve?.value || "lin" },
    { to: sustain.value, w: d, curve: decayCurve?.value },
    { w: 1 - a - d - r, holds: true },
    { to: 0, w: r, curve: releaseCurve?.value },
  ]);
  const turn = (points) => (invert.value === "on" ? points.map(([x, y]) => [x, 1 - y]) : points);
  return { line: turn(line), held: turn(held) };
}
const adCurve = ({ attack, decay }) => drawStages([
  { to: 1, w: stageWidth(attack, 0.5), curve: "lin" },
  { to: 0, w: stageWidth(decay, 0.5) },
]);
const ahdCurve = ({ attack, hold, decay }) => drawStages([
  { to: 1, w: stageWidth(attack, 1 / 3), curve: "lin" },
  { w: stageWidth(hold, 1 / 3) },
  { to: 0, w: stageWidth(decay, 1 / 3) },
]);
function multiCurve({ l1, l2, l3, l4, t1, t2, t3, t4, t5, sustainAt, segments }) {
  const bipolar = segments.value === "bipolar"; // then 0 is halfway up
  const zero = bipolar ? 0.5 : 0;
  const widths = [t1, t2, t3, t4, t5].map((t) => stageWidth(t, 1 / 6));
  const rest = 1 - widths.reduce((sum, w) => sum + w, 0);
  let from = zero;
  const stages = [l1.value, l2.value, l3.value, l4.value, zero].flatMap((to, i) => {
    const curve = bipolar || (to > from && segments.value === "unilin") ? "lin" : "exp";
    from = to;
    return [{ to, w: widths[i], curve }, ...(sustainAt.value === i + 1 ? [{ w: rest, holds: true }] : [])];
  });
  return { ...drawStages(stages, zero), zero: bipolar };
}

function filterCurve({ frequency, resonance, filterType, slope }) {
  const poles = slope && slope.value === "24dB" ? 2 : 1;
  const q = Math.pow(10, resonanceDb(resonance.value, poles) / 20);
  return sample((t) => {
    const w = (20 * Math.pow(1000, t)) / frequency.value;
    const w2 = w * w;
    const denom = Math.sqrt((1 - w2) ** 2 + (w / q) ** 2) || 1e-6;
    const top = { lowpass: 1, highpass: w2, bandpass: w / q, notch: Math.abs(1 - w2) }[filterType.value];
    const db = 20 * poles * Math.log10(Math.max(1e-6, top / denom));
    return Math.max(0, Math.min(1, (db + 36) / 72));
  });
}

// 0 dB runs across the middle.
function eqCurve(params) {
  const values = valuesOf(params);
  return sample((t) => 0.5 + eqGainDb(values, 20 * Math.pow(1000, t)) / 40);
}

function ladderCurve({ frequency, resonance, slope }) {
  const values = { frequency: frequency.value, resonance: resonance.value, slope: slope.value };
  return sample((t) => Math.max(0, Math.min(1, 0.5 + ladderDb(values, 20 * Math.pow(1000, t)) / 72)));
}

const valuesOf = (params) => Object.fromEntries(Object.entries(params).map(([key, p]) => [key, p.value]));

// From 100 Hz to 16 kHz, where the center can go. 0 dB runs across the middle.
function phaserCurve(params) {
  const values = valuesOf(params);
  return sample((t) => inBox(0.5 + phaserDb(values, 100 * Math.pow(160, t)) / 72), 240);
}

// Level out against level in, both in dB. The grey lines are 1:1 and, for the
// Compressor, a cross at the reference level.
const levelCurve = (curve, low, high) => (params) => {
  const place = (dB) => inBox((dB - low) / (high - low));
  const values = valuesOf(params);
  const guides = [[[0, 0], [1, 1]]];
  if ("reference" in values) {
    const at = place(values.reference);
    guides.push([[at, 0], [at, 1]], [[0, at], [1, at]]);
  }
  return { line: sample((t) => place(curve(low + t * (high - low), values)), 2 * (high - low)), guides };
};

// NoteVelScal: level over the notes C-1 to G9. The manual's picture shows 12 dB
// per octave as 12 pixels over 64 notes, so about 78 dB from the middle to an edge.
const velScaleCurve = ({ lGain, brkPnt, rGain }) =>
  Array.from({ length: 128 }, (_, note) => {
    const octaves = (note - brkPnt.value) / 12;
    const dB = octaves < 0 ? -octaves * lGain.value : octaves * rGain.value;
    return [note / 127, Math.max(0, Math.min(1, 0.5 + dB / 156))];
  });

const WAVES = {
  sine: (t) => 0.5 + 0.5 * Math.sin(2 * Math.PI * t),
  triangle: (t) => 1 - Math.abs(((t + 0.25) % 1) * 2 - 1),
  sawtooth: (t) => t,
  sawDown: (t) => 1 - t,
  square: (t, width = 0.5) => (t < width ? 1 : 0),
};
const lfoCurve = ({ waveform, phase, pulseWidth }) =>
  sample((t) => 0.1 + 0.8 * (WAVES[waveform ? waveform.value : "square"] || WAVES.sine)((t + phase.value / 360 + 1) % 1, pulseWidth?.value));

// Output against input, both from -1 to 1.
const TRANSFERS = {
  clip: ({ clip, sym }) => clipLine(clip.value, sym.value === "on"),
  overdrive: ({ overdrive }) => overdriveLine(overdrive.value),
  wrap: ({ wrap }) => wrapLine(wrap.value),
};
const transferCurve = (kind) => (params) => TRANSFERS[kind](params).map(([x, y]) => [(x + 1) / 2, (y + 1) / 2]);

const CURVES = {
  envelope: envelopeCurve, adEnvelope: adCurve, ahdEnvelope: ahdCurve, multiEnvelope: multiCurve, filter: filterCurve, eq: eqCurve, ladder: ladderCurve, lfo: lfoCurve, velScale: velScaleCurve,
  phaser: phaserCurve, compressor: levelCurve(compressorOut, -30, 12), expander: levelCurve(expanderOut, -84, 0),
  ...Object.fromEntries(Object.keys(TRANSFERS).map((kind) => [kind, transferCurve(kind)])),
};

function PanelGraph({ kind, x, y, w, h, params }) {
  const drawn = CURVES[kind](params);
  const { line, held, zero, guides = [] } = Array.isArray(drawn) ? { line: drawn } : drawn;
  const place = (points) => points.map(([px, py]) => `${(x + 1 + px * (w - 2)).toFixed(1)} ${(y + h - 1 - py * (h - 2)).toFixed(1)}`);
  const pts = place(line);
  return (
    <g pointerEvents="none">
      <rect x={x} y={y} width={w} height={h} fill="#0b5a3c" stroke="#063" strokeWidth={0.5} />
      {TRANSFERS[kind] && <path d={`M${x} ${y + h / 2}h${w}M${x + w / 2} ${y}v${h}`} stroke="#a9bdb3" strokeWidth={1} fill="none" />}
      {["eq", "ladder", "velScale", "phaser"].includes(kind) && <path d={`M${x} ${y + h / 2}h${w}`} stroke="#a9bdb3" strokeWidth={1} fill="none" />}
      {["filter", "eq", "ladder", "phaser"].includes(kind) && <path d={`M${pts.join("L")}V${y + h - 1}H${x + 1}Z`} fill="#8fdc9a" fillOpacity={0.45} />}
      {zero && <path d={`M${x} ${y + h / 2}h${w}`} stroke="#a9bdb3" strokeWidth={1} strokeDasharray="3 2" fill="none" />}
      {guides.length > 0 && <path d={guides.map((points) => `M${place(points).join("L")}`).join("")} stroke="#a9bdb3" strokeWidth={0.75} fill="none" />}
      <path d={`M${pts.join("L")}`} stroke="#8df59a" strokeWidth={1} fill="none" />
      {held && <path data-held d={`M${place(held).join("L")}`} stroke="#f5e04a" strokeWidth={1} fill="none" />}
    </g>
  );
}

// ─── Output light ───────────────────────────────────────────────────────────

// The original holds four sources at full level before it distorts (manual
// v3.0, page 29). Green up to half of that, yellow close to it, red beyond.
const HEADROOM = 4;
const lightColor = (peak) => (peak > HEADROOM ? "#f22" : peak >= HEADROOM / 2 ? "#fd0" : "#1c1");

function LevelLight({ x, y, readLevel }) {
  const [color, setColor] = useState(lightColor(0));
  useEffect(() => {
    const id = setInterval(() => setColor(lightColor(readLevel())), 66);
    return () => clearInterval(id);
  }, [readLevel]);
  return <circle data-light cx={x} cy={y} r={3} fill={color} stroke="#222" strokeWidth={0.75} pointerEvents="none" />;
}

// Lit while an LFO, or the gate of an envelope, is above 0. It shows a rate as far
// as the eye can follow.
function RateLight({ x, y, readHigh }) {
  const [high, setHigh] = useState(false);
  useEffect(() => {
    const id = setInterval(() => setHigh(readHigh()), 50);
    return () => clearInterval(id);
  }, [readHigh]);
  return <circle data-rate-light cx={x} cy={y} r={3} fill={high ? "#3f2" : "#174d10"} stroke="#222" strokeWidth={0.75} pointerEvents="none" />;
}

// Compressor and Expander: a bar that fills from the right, along the numbers
// printed under it, by as many dB as the sound is turned down.
function reductionWidth({ x, w, marks }, dB) {
  const right = x + w;
  const points = [[0, right], ...[...marks].reverse()];
  const next = points.findIndex(([level]) => level >= dB);
  if (next === 0) return 0;
  if (next < 0) return w;
  const [[low, from], [high, to]] = [points[next - 1], points[next]];
  return Math.min(w, right - (from + ((to - from) * (dB - low)) / (high - low)));
}

function GainMeter({ x, y, w, h, marks, light, read }) {
  const [{ dB, active }, setState] = useState({ dB: 0, active: false });
  useEffect(() => {
    const id = setInterval(() => setState(read()), 66);
    return () => clearInterval(id);
  }, [read]);
  const width = reductionWidth({ x, w, marks }, dB);
  return (
    <g pointerEvents="none">
      <rect x={x} y={y} width={w} height={h} fill="#174d10" stroke="#222" strokeWidth={0.5} />
      <rect data-meter x={x + w - width} y={y} width={width} height={h} fill="#3f2" />
      <circle data-meter-light cx={light[0]} cy={light[1]} r={3} fill={active ? "#3f2" : "#174d10"} stroke="#222" strokeWidth={0.75} />
    </g>
  );
}

// AudioIn and PolyAreaIn: how far a level reaches along the numbers, which are
// dB below the headroom. Under 30 dB it falls to nothing over 10 more, and above
// 0 dB the bar is full.
function levelWidth({ x, w, marks }, peak) {
  if (peak > HEADROOM) return w;
  const dB = -20 * Math.log10(peak / HEADROOM);
  const points = [[40, x], ...marks];
  if (!(dB < 40)) return 0;
  const next = Math.max(1, points.findIndex(([level]) => level <= dB));
  const [[low, from], [high, to]] = [points[next - 1], points[next]];
  return from + ((to - from) * (low - dB)) / (low - high) - x;
}

// Where along the bar each colour begins, unlit and lit.
const LEVEL_ZONES = [[0, "#174d10", "#3f2"], [60, "#4a4a10", "#fd0"], [89, "#4d1010", "#f22"]];

function LevelMeters({ read, ...meter }) {
  const { x, w, h, ys, numbersY, marks } = meter;
  const [peaks, setPeaks] = useState([0, 0]);
  useEffect(() => {
    const id = setInterval(() => setPeaks((was) => {
      const now = read();
      return now.every((v, i) => v === was[i]) ? was : now;
    }), 66);
    return () => clearInterval(id);
  }, [read]);
  return (
    <g pointerEvents="none">
      {ys.map((y, side) => {
        const reach = levelWidth(meter, peaks[side]);
        return (
          <g key={y}>
            {LEVEL_ZONES.map(([from, unlit, lit], i) => {
              const width = (LEVEL_ZONES[i + 1]?.[0] ?? w) - from;
              return (
                <g key={from}>
                  <rect x={x + from} y={y} width={width} height={h} fill={unlit} />
                  <rect data-level={side} x={x + from} y={y} width={Math.max(0, Math.min(width, reach - from))} height={h} fill={lit} />
                </g>
              );
            })}
            <rect x={x} y={y} width={w} height={h} fill="none" stroke="#222" strokeWidth={0.5} />
          </g>
        );
      })}
      {marks.map(([dB, at]) => (
        <text key={dB} x={at} y={numbersY} textAnchor="middle" fill={INK} fontSize={LABEL_FONT} fontFamily={FONT}>{dB}</text>
      ))}
    </g>
  );
}

// AudioIn: the button that turns the microphone on, and what became of it.
const MIC_ROOM = 46; // characters beside the button
const MIC_TEXT = {
  off: "Microphone off",
  asking: "Waiting for your permission",
  blocked: "Blocked. Allow it in the browser's settings",
  missing: "No microphone found",
  failed: "The microphone did not start",
  lost: "The microphone was disconnected",
  unsupported: "This browser has no microphone input",
};
const micText = ({ state, name }) => {
  const text = MIC_TEXT[state] || name || "Microphone on";
  return text.length > MIC_ROOM ? `${text.slice(0, MIC_ROOM - 2)}..` : text;
};

function MicButton({ x, y, w, h, mic, onToggle }) {
  const [status, setStatus] = useState(mic.status);
  useEffect(() => mic.listen(setStatus), [mic]);
  const on = status.state === "on" || status.state === "asking";
  return (
    <g data-mic={status.state}>
      <PanelButton x={x} y={y} w={w} h={h} on={on} text="On" title={on ? "Turn the microphone off" : "Turn the microphone on"} onClick={() => onToggle(!on)} />
      <text x={x + w + 6} y={y + h / 2 + 3.5} fill={INK} fontSize={STRIP_FONT} fontFamily={FONT} pointerEvents="none">{micText(status)}</text>
    </g>
  );
}

// ─── Jacks ──────────────────────────────────────────────────────────────────

function Port({ x, y, isOutput, signalType, isConnected }) {
  const color = SIGNAL_TYPE_COLORS[signalType] || SIGNAL_TYPE_COLORS.audio;
  const body = {
    fill: color,
    stroke: "#222",
    strokeWidth: 1,
    style: { filter: isConnected ? `drop-shadow(0 0 3px ${color})` : "none" },
  };
  // Interaction lives on the hit shapes above the cables (see PortHitModule).
  return (
    <g pointerEvents="none">
      {isOutput ? (
        <rect x={x - PORT_SIZE} y={y - PORT_SIZE} width={PORT_SIZE * 2} height={PORT_SIZE * 2} {...body} />
      ) : (
        <circle cx={x} cy={y} r={PORT_SIZE} {...body} />
      )}
      <circle cx={x} cy={y} r={2.75} fill="#111" />
    </g>
  );
}

const EdgeArrow = ({ x, y, both }) => (
  <path d={`M${x} ${y + 5}V${y - 4}M${x - 1.5} ${y - 2}L${x} ${y - 4}L${x + 1.5} ${y - 2}${both ? `M${x - 1.5} ${y + 3}L${x} ${y + 5}L${x + 1.5} ${y + 3}` : ""}`} stroke={INK} strokeWidth={1} fill="none" pointerEvents="none" />
);

// ─── Printed face ───────────────────────────────────────────────────────────
// Everything on a panel that never changes: body, title, frames, connecting
// lines, icons and text. Memoized: a module keeps one layout object for life.

const PanelFace = memo(function PanelFace({ layout, color, name }) {
  const { panel, h, stripY, stripH, stripLabels, links } = layout;
  return (
    <g pointerEvents="none">
      <rect x={0} y={0} width={MODULE_WIDTH} height={h} fill="#9a9a9a" pointerEvents="auto" />
      <path d={`M1.5 ${h - 1}V1.5H${MODULE_WIDTH - 1}`} stroke="#fff" strokeOpacity={0.45} fill="none" />
      {stripH > 0 && (
        <>
          <rect x={1} y={stripY} width={MODULE_WIDTH - 2} height={stripH - 1} fill="#8b8b8b" />
          <path d={`M1 ${stripY}H${MODULE_WIDTH - 1}`} stroke={GROOVE} strokeWidth={0.75} />
        </>
      )}
      <rect x={0.5} y={0.5} width={MODULE_WIDTH - 1} height={h - 1} fill="none" stroke={color} />
      {panel.frames.map((f) => (
        <rect
          key={`${f.x},${f.y}`}
          x={f.x + 0.5}
          y={f.y + 0.5}
          width={f.w - 1}
          height={f.h - 1}
          rx={f.solid ? 0 : 3}
          fill={f.solid ? "#c8c8c8" : "#a4a4a4"}
          stroke={GROOVE}
        />
      ))}
      {panel.lines.map((d) => (
        <path key={d} d={d} stroke={GROOVE} strokeWidth={1} fill="none" />
      ))}
      {panel.fills.map((d) => (
        <path key={d} d={d} fill={GROOVE} />
      ))}
      {links.map((l) => (
        <rect key={`${l.x},${l.y}`} x={l.x} y={l.y - 1.25} width={l.w} height={2.5} fill={GROOVE} />
      ))}
      {panel.glyphs.map((g) => (
        <g key={g.glyph}>
          {!g.bare && <rect x={g.x} y={g.y} width={g.w} height={g.h} rx={4} fill="#b8b8b8" stroke={GROOVE} strokeWidth={0.75} />}
          <path d={GLYPHS[g.glyph]} transform={`translate(${g.x + g.w / 2} ${g.y + g.h / 2})`} stroke={INK} strokeWidth={1.1} fill="none" />
        </g>
      ))}
      {/* Small arrow beside inputs that act on a rising edge, or on both */}
      {panel.edges.map(([x, y, both]) => <EdgeArrow key={`${x},${y}`} x={x} y={y} both={both} />)}
      <text x={4} y={11} fill={INK} fontSize={TITLE_FONT} fontFamily={FONT}>
        {name ?? panel.title}
      </text>
      <g fill={INK} fontSize={LABEL_FONT} fontFamily={FONT}>
        {panel.labels.map(([text, x, y, anchor = "middle"]) => (
          <text key={`${text},${x},${y}`} x={x} y={y} textAnchor={anchor}>
            {text}
          </text>
        ))}
      </g>
      <g fill={INK} fontSize={STRIP_FONT} fontFamily={FONT}>
        {stripLabels.map((l) => (
          <text key={`${l.text},${l.x}`} x={l.x} y={l.y}>
            {l.text}
          </text>
        ))}
      </g>
    </g>
  );
});

export {
  MORPH_COLORS,
  ArrowPair,
  EdgeArrow,
  FONT,
  GainMeter,
  LcdDisplay,
  LevelLight,
  LevelMeters,
  MicButton,
  PanelButton,
  PanelFace,
  PanelGraph,
  PanelSelect,
  PanelSlider,
  ParamNumericInput,
  Port,
  RateLight,
  ResetMark,
  SvgKnob,
  ValueBubble,
  levelWidth,
  lightColor,
  micText,
  reductionWidth,
  startValueDrag,
  trackDrag,
};
