import { useState, useRef, useCallback, useEffect, useLayoutEffect, useMemo, memo } from "react";
import { createPortal } from "react-dom";
import PolyEngine from "./PolyEngine";
import { createMidiInput } from "./midiInput";
import ImportReport from "./ImportReport";
import { isPch, placeModules, readPch } from "./pchImport";
import { PITCH_VERSION, SIGNAL_VERSION, migrateClocks, migrateEnvelopes, migrateFilter, migrateFreqMod, migrateLfos, migratePitch, migrateResonance, migrateSignals, migrateStereo, migrateTracking, migrateTriggers, migrateTypeTwo } from "./patchMigration";
import featuredDemo from "./demos/polyphonic-drift.json";
import vowelDemo from "./demos/vowel-glide.json";
import { MAX_ZOOM, MIN_ZOOM, keepInView, scaleOf, stepZoom, toCanvas, zoomAt } from "./canvasView";
import { MODULE_DEFS, SEQ_TYPES, SIGNAL_TYPE_COLORS, getPortSignalType } from "./moduleDefs";
import { moduleName, numberFor, numberModules } from "./moduleNames";
import { applyDropSnap, resolveDropSnap } from "./dropSnap";
import { SEQ_COLS, SEQ_STEP, formatParam, isTuning, isTypedParam, roundParam, shownValue, stepKnob, stepRatio, storedValue, tuneTo } from "./modulePanels";
import {
  LAYOUT_VERSION,
  MODULE_WIDTH,
  PORT_HIT_SIZE,
  getEditBox,
  getKnobArrowBox,
  getModuleHeight,
  getModuleLayout,
  getPortPosition,
  migratePosition,
  sliderAsKnob,
} from "./moduleLayout";
import { GrabbedOverlay, ItemMenu, ModuleMenu, PlacingOverlay } from "./ModuleMenu";
import { ModuleToolbar, TOOLBAR_H } from "./ModuleToolbar";
import {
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
  RateLight,
  Port,
  ResetMark,
  SvgKnob,
  ValueBubble,
  startValueDrag,
  trackDrag,
} from "./PanelControls";

// ─── Helpers ────────────────────────────────────────────────────────────────

let _idCounter = 0;
const genId = () => `mod_${++_idCounter}`;

// Shared empty Set for modules with no connections — a stable identity so
// ModuleNode's memo doesn't break on unrelated connection changes.
const EMPTY_PORT_SET = new Set();

// Keyboard note mapping: computer keys -> MIDI notes (relative to C4=60)
const KEY_NOTE_MAP = {
  a: 60, w: 61, s: 62, e: 63, d: 64, f: 65, t: 66, g: 67, y: 68, h: 69, u: 70, j: 71, k: 72,
};

// Piano key layout for the clickable keyboard
const PIANO_KEYS = [
  { note: 60, label: "C", black: false },
  { note: 61, label: "C#", black: true },
  { note: 62, label: "D", black: false },
  { note: 63, label: "D#", black: true },
  { note: 64, label: "E", black: false },
  { note: 65, label: "F", black: false },
  { note: 66, label: "F#", black: true },
  { note: 67, label: "G", black: false },
  { note: 68, label: "G#", black: true },
  { note: 69, label: "A", black: false },
  { note: 70, label: "A#", black: true },
  { note: 71, label: "B", black: false },
  { note: 72, label: "C", black: false },
];

// ─── Components ─────────────────────────────────────────────────────────────

const SAFARI_ADVISORY_KEY = "bm-safari-latency-advisory-dismissed";

function detectSafari() {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  return /Safari/.test(ua) && !/Chrome|Chromium|Edg|OPR|Brave/.test(ua);
}

function SafariAdvisoryBanner() {
  const [dismissed, setDismissed] = useState(() => {
    if (typeof window === "undefined") return true;
    try {
      if (window.localStorage.getItem(SAFARI_ADVISORY_KEY) === "1") return true;
    } catch (_) {}
    return !detectSafari();
  });

  if (dismissed) return null;

  const dismiss = () => {
    try { window.localStorage.setItem(SAFARI_ADVISORY_KEY, "1"); } catch (_) {}
    setDismissed(true);
  };

  return (
    <div
      role="status"
      style={{
        position: "fixed",
        top: TOOLBAR_H + 8,
        left: "50%",
        transform: "translateX(-50%)",
        background: "#241c12",
        border: "1px solid #5a3d1f",
        color: "#e0c890",
        padding: "8px 38px 8px 14px",
        borderRadius: 4,
        fontSize: 14,
        lineHeight: 1.45,
        maxWidth: 560,
        zIndex: 1000,
        boxShadow: "0 2px 10px rgba(0,0,0,0.5)",
      }}
    >
      Safari uses a larger Web Audio output buffer than Chromium browsers, which adds noticeable latency to keypress-to-sound. For tighter monitoring, try Chrome, Edge, or Brave.
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss advisory"
        style={{
          position: "absolute",
          top: 4,
          right: 6,
          background: "transparent",
          border: "none",
          color: "#a08560",
          cursor: "pointer",
          fontSize: 19,
          lineHeight: 1,
          padding: "2px 8px",
        }}
      >
        ×
      </button>
    </div>
  );
}

const Scope = memo(function Scope({ engine }) {
  const canvasRef = useRef(null);
  const animRef = useRef(null);

  useEffect(() => {
    // ~30fps cap: shadowBlur on the waveform stroke is expensive, and 30fps
    // is plenty for an oscilloscope readout. Halves per-frame canvas work.
    const FRAME_MS = 33;
    let lastPaint = 0;

    const draw = (now) => {
      animRef.current = requestAnimationFrame(draw);
      if (document.hidden) return;
      if (now - lastPaint < FRAME_MS) return;
      lastPaint = now;

      const canvas = canvasRef.current;
      if (!canvas || !engine.current) return;
      const ctx = canvas.getContext("2d");
      const w = canvas.clientWidth || canvas.width;
      const h = canvas.height;
      if (canvas.width !== w) canvas.width = w; // follows the side panel; this also clears it
      const data = engine.current.getScopeData();

      ctx.fillStyle = "#0a0a0a";
      ctx.fillRect(0, 0, w, h);

      // Grid
      ctx.strokeStyle = "#1a2a1a";
      ctx.lineWidth = 0.5;
      for (let i = 0; i < 5; i++) {
        const y = (h / 4) * i;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      for (let i = 0; i < 9; i++) {
        const x = (w / 8) * i;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
      }

      // Waveform
      ctx.strokeStyle = "#0f8";
      ctx.lineWidth = 2;
      ctx.shadowColor = "#0f8";
      ctx.shadowBlur = 6;
      ctx.beginPath();
      const sliceWidth = w / data.length;
      for (let i = 0; i < data.length; i++) {
        const x = i * sliceWidth;
        const y = (1 - data[i]) * h * 0.5;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.shadowBlur = 0;
    };

    const onVisible = () => { lastPaint = 0; };
    document.addEventListener("visibilitychange", onVisible);
    animRef.current = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(animRef.current);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [engine]);

  return <canvas ref={canvasRef} width={200} height={90} style={{ display: "block", width: "100%", height: 90, boxSizing: "border-box", borderRadius: 4, border: "1px solid #1a2a1a" }} />;
});

// Pitch classes rendered as black keys (piano roll row shading); mirrors the
// `black` flags in PIANO_KEYS.
const BLACK_KEY_PCS = new Set([1, 3, 6, 8, 10]);

const seqColumns = Array.from({ length: SEQ_COLS }, (_, i) => i);

// Step lights above the columns, shared by all four sequencers.
function StepLights({ step, seq }) {
  return (
    <g pointerEvents="none">
      {seqColumns.map((i) => (
        <circle key={i} cx={seq.x + seq.w / 2 + i * SEQ_STEP} cy={seq.ledY} r={2.75}
          fill={i === step ? "#ff0" : "#1f5a1a"} stroke="#222" strokeWidth={0.75} />
      ))}
    </g>
  );
}

// One row of sixteen on/off cells (event triggers, note gates).
function StepButtons({ seq, y, h, pattern, onColor, onToggle }) {
  return (
    <g>
      {seqColumns.map((i) => (
        <PanelButton key={i} x={seq.x + i * SEQ_STEP} y={y} w={seq.w} h={h} text=""
          on={!!pattern?.[i]} onColor={onColor} onClick={() => onToggle(i)} />
      ))}
    </g>
  );
}

// Sixteen vertical sliders. `perPx` is how far one pixel of drag moves a value.
function StepSliders({ seq, values, min, max, perPx, fallback, color, onChange }) {
  return (
    <g>
      {seqColumns.map((i) => {
        const value = values?.[i] ?? fallback;
        const y = seq.y + (seq.h - 3) * (1 - (value - min) / (max - min));
        const x = seq.x + i * SEQ_STEP;
        return (
          <g
            key={i}
            style={{ cursor: "ns-resize" }}
            onMouseDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              const startY = e.clientY;
              trackDrag((me) => onChange(i, Math.max(min, Math.min(max, Math.round(value + (startY - me.clientY) * perPx)))));
            }}
          >
            <rect x={x} y={seq.y} width={seq.w} height={seq.h} fill="#1a1a1e" stroke="#333" strokeWidth={0.5} />
            <rect x={x + 1} y={y + 1.5} width={seq.w - 2} height={Math.max(0, seq.y + seq.h - y - 2)} fill={color} opacity={0.35} />
            <rect x={x + 0.5} y={y} width={seq.w - 1} height={3} fill={color} />
          </g>
        );
      })}
    </g>
  );
}

// NoteSeqB piano roll, memoized: 384 grid cells (each with a closure and a
// style object) make this the heaviest module subtree by far. Its props only
// change when the step actually advances (quarter-note rate), the base octave
// shifts, or an edit lands. Pattern arrays live on the engine module and are
// read live.
const NOTE_ROWS = 24; // 2 octaves
const NoteSeqBGrid = memo(function NoteSeqBGrid({
  mod,
  seq,
  step,
  baseMidi,
  onToggle,
  onNudge,
  paramsRev, // unread: edits replace the params snapshot, breaking the memo
}) {
  const rowH = seq.h / NOTE_ROWS;
  return (
    <g>
      <StepLights step={step} seq={seq} />
      {/* Grid */}
      {[...Array(NOTE_ROWS)].map((_, row) => {
        const midi = baseMidi + (NOTE_ROWS - 1 - row);
        const isBlack = BLACK_KEY_PCS.has(midi % 12);
        return seqColumns.map((col) => {
          const isActive = mod?._pitchValues[col] === midi && mod?._gatePattern[col];
          return (
            <rect key={`cell-${row}-${col}`}
              x={seq.x + col * SEQ_STEP} y={seq.y + row * rowH}
              width={seq.w} height={rowH}
              fill={isActive ? "#fc0" : isBlack ? "#181818" : "#26262a"}
              stroke="#333" strokeWidth={0.25}
              style={{ cursor: "pointer" }}
              onMouseDown={(e) => {
                e.stopPropagation();
                onToggle(col, midi);
              }} />
          );
        });
      })}
      {seqColumns.map((col) => (
        <ArrowPair key={col} dir="v" x={seq.x + col * SEQ_STEP + 0.5} y={seq.stepY} w={10} h={seq.stepH}
          onStep={(d) => onNudge(col, d)} />
      ))}
    </g>
  );
});

// Vertical scroll bar: end arrows step, dragging the thumb scrolls.
function PanelScroll({ x, y, w, h, param, onChange }) {
  const { min, max, value } = param;
  const btn = 9;
  const thumb = 10;
  const set = (v) => onChange(Math.max(min, Math.min(max, Math.round(v))));
  const thumbY = y + btn + (h - 2 * btn - thumb) * (1 - (value - min) / (max - min));
  const end = (atY, dir, d) => (
    <g onMouseDown={(e) => e.stopPropagation()} onClick={() => set(value + dir)} style={{ cursor: "pointer" }}>
      <rect x={x} y={atY} width={w} height={btn} fill="#c4c4c4" stroke="#444" strokeWidth={0.5} />
      <path d={d} transform={`translate(${x + w / 2} ${atY + btn / 2})`} fill="#111" pointerEvents="none" />
    </g>
  );
  return (
    <g>
      <title>{`Lowest octave: ${Math.round(value)}`}</title>
      <rect x={x} y={y} width={w} height={h} fill="#7a7a7a" stroke="#444" strokeWidth={0.5} />
      <rect x={x} y={thumbY} width={w} height={thumb} fill="#d0d0d0" stroke="#444" strokeWidth={0.5} style={{ cursor: "ns-resize" }}
        onMouseDown={(e) => startValueDrag(e, { min, max, value, onChange: set })} />
      {end(y, 1, "M0 -2L-3 2H3Z")}
      {end(y + h - btn, -1, "M0 2L-3 -2H3Z")}
    </g>
  );
}

// Playable octave under the Keyboard panel.
const WHITE_KEYS = PIANO_KEYS.filter((k) => !k.black);
function PianoKeys({ piano, onPlay, onRelease }) {
  const ww = piano.w / WHITE_KEYS.length;
  let whites = 0;
  const keys = PIANO_KEYS.map((k) => ({ ...k, at: k.black ? whites * ww - ww * 0.3 : whites++ * ww }));
  const key = (k) => (
    <rect
      key={k.note}
      x={piano.x + k.at}
      y={piano.y}
      width={k.black ? ww * 0.6 : ww - 1}
      height={k.black ? piano.h * 0.62 : piano.h}
      fill={k.black ? "#222" : "#ddd"}
      stroke={k.black ? "#000" : "#999"}
      strokeWidth={0.5}
      style={{ cursor: "pointer" }}
      onMouseDown={(e) => { e.stopPropagation(); if (e.button === 0) onPlay(k.note); }}
      onMouseUp={(e) => { e.stopPropagation(); onRelease(k.note); }}
      onMouseLeave={() => onRelease(k.note)}
    />
  );
  return <g>{keys.filter((k) => !k.black).map(key)}{keys.filter((k) => k.black).map(key)}</g>;
}

const clampTo = (p, v) => Math.max(p.min, Math.min(p.max, v));

const NO_REDUCTION = { dB: 0, active: false };
const NO_LEVELS = [0, 0];

const ModuleNode = memo(function ModuleNode({
  moduleState,
  engine,
  onDragStart,
  connectedPorts,
  onParamChange,
  onMuteToggle,
  morphs, // what to draw on the controls that a morph group moves, by param
  overlay, // <g> above the cables, for the hovered knob and its arrows
}) {
  const [editingParam, setEditingParam] = useState(null);
  const [hotParam, setHotParam] = useState(null); // knob whose value and arrows are on show
  const overRef = useRef(null); // knob the pointer is on, its arrows included
  const turningRef = useRef(null); // knob being dragged, wherever the pointer is
  const def = MODULE_DEFS[moduleState.type];
  const params = moduleState.params || {};

  // Sequencer step tick, self-contained: poll this module's engine
  // _currentStep at ~15fps and re-render only when the step actually
  // advanced. Local state keeps the re-render scoped to this one memoized
  // module, and the step gate means a stopped clock costs nothing — the
  // old parent-level seqFrame counter re-rendered every sequencer's whole
  // subtree at tick rate regardless.
  const isSeq = SEQ_TYPES.has(moduleState.type);
  const [, bumpSeqStep] = useState(0);
  useEffect(() => {
    if (!isSeq) return;
    let last = engine.current?.modules?.get(moduleState.id)?._currentStep ?? -1;
    const id = setInterval(() => {
      const step = engine.current?.modules?.get(moduleState.id)?._currentStep ?? -1;
      if (step !== last) {
        last = step;
        bumpSeqStep((n) => n + 1);
      }
    }, 66);
    return () => clearInterval(id);
  }, [isSeq, engine, moduleState.id]);

  // NoteSeqB cell toggle. Depends on moduleState.id, not moduleState: during
  // a drag the module object is replaced per mousemove, and a fresh handler
  // identity would defeat NoteSeqBGrid's memo on exactly the subtree it
  // exists to protect. The same-value "steps" write's real job is to mint a
  // new params snapshot so paramsRev busts the grid memo — the engine's
  // value is identical to React's copy.
  const onNoteSeqBToggle = useCallback(
    (col, midi) => {
      const mod = engine.current?.modules?.get(moduleState.id);
      if (!mod) return;
      const edit = (list, value) => engine.current.editPattern(moduleState.id, list, col, value);
      if (mod._pitchValues[col] === midi && mod._gatePattern[col]) {
        edit("_gatePattern", false);
      } else {
        edit("_pitchValues", midi);
        edit("_gatePattern", true);
      }
      onParamChange(moduleState.id, "steps", mod.params.steps.value);
    },
    [engine, moduleState.id, onParamChange]
  );

  const onNoteSeqBNudge = useCallback(
    (col, d) => {
      const mod = engine.current?.modules?.get(moduleState.id);
      if (!mod) return;
      engine.current.editPattern(moduleState.id, "_pitchValues", col, Math.max(24, Math.min(107, mod._pitchValues[col] + d)));
      onParamChange(moduleState.id, "steps", mod.params.steps.value);
    },
    [engine, moduleState.id, onParamChange]
  );

  const layout = getModuleLayout(moduleState.type, params);
  const { panel } = layout;
  const { type, id } = moduleState;

  const setParam = (key, v) => onParamChange(id, key, roundParam(key, v));
  const readout = (key) => formatParam(type, key, shownValue(key, params), params);
  const tune = (key, ratio) => Object.entries(tuneTo(key, ratio)).forEach(([k, v]) => setParam(k, clampTo(params[k], v)));
  const commitEdit = (key, v) => {
    if (isTuning(key)) {
      if (v > 0) tune(key, v);
    } else setParam(key, clampTo(params[key], storedValue(key, v, params)));
    setEditingParam(null);
  };
  const showHot = () => setHotParam(turningRef.current || overRef.current);
  const knobHover = (key) => ({
    onMouseEnter: (e) => {
      if (e.buttons && turningRef.current !== key) return; // something else is being dragged past
      overRef.current = key;
      showHot();
    },
    onMouseLeave: () => {
      overRef.current = null;
      showHot();
    },
  });
  const knobTurn = (key) => ({
    onMouseDown: (e) => {
      const turning = (on) => {
        turningRef.current = on ? key : null;
        showHot();
      };
      overRef.current = key;
      turning(true);
      startValueDrag(e, { ...params[key], travel: layout.sliders.get(key)?.h, onChange: (v) => setParam(key, v), onEnd: () => turning(false) });
    },
    onDoubleClick: (e) => {
      e.stopPropagation();
      setEditingParam({ key, box: getEditBox(layout, key) });
    },
  });
  const onArrow = (key) => (d) => {
    if (isTuning(key)) tune(key, stepRatio(shownValue(key, params), d));
    else setParam(key, clampTo(params[key], Math.round(params[key].value) + d));
  };

  // Sequencer patterns live on the engine module; re-writing "steps" mints a
  // new params snapshot so the edit shows and is saved.
  const { seq } = panel;
  const liveMod = seq ? engine.current?.modules?.get(id) : null;
  const step = liveMod?._currentStep || 0;
  const editPattern = (arr, i, v) => {
    if (!liveMod) return;
    engine.current.editPattern(id, arr, i, v);
    setParam("steps", params.steps.value);
  };
  const toggleStep = (arr) => (i) => editPattern(arr, i, !liveMod?.[arr][i]);

  const hotSlider = layout.sliders.get(hotParam);
  const hotKnob = layout.knobs.get(hotParam) || (hotSlider && sliderAsKnob(hotSlider));
  const readLevel = useCallback(() => engine.current?.modules?.get(id)?.peakLevel?.() || 0, [engine, id]);

  const readReduction = useCallback(() => engine.current?.modules?.get(id)?.reduction?.() || NO_REDUCTION, [engine, id]);
  const readLevels = useCallback(() => engine.current?.modules?.get(id)?.peakLevels?.() || NO_LEVELS, [engine, id]);
  const toggleMic = (on) => {
    engine.current.resumeIfNeeded();
    if (on) engine.current.mic.start();
    else engine.current.mic.stop();
  };
  const readHigh = useCallback(() => !!engine.current?.modules?.get(id)?.isHigh?.(), [engine, id]);

  const ports = [
    ...(def.inputs || []).map((port) => ({ port, kind: "input" })),
    ...(def.modInputs || []).map((port) => ({ port, kind: "modInput" })),
    ...(def.outputs || []).map((port) => ({ port, kind: "output" })),
  ];

  return (
    <g
      data-module={id}
      transform={`translate(${moduleState.x}, ${moduleState.y})`}
      onMouseDown={(e) => {
        if (e.target.dataset?.port === "1" || e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
        onDragStart(e, id);
      }}
      style={{ cursor: "grab" }}
    >
      <PanelFace layout={layout} color={def.color} name={moduleName(moduleState)} />
      {panel.graph && <PanelGraph {...panel.graph} params={params} />}

      <PanelButton
        {...layout.mute}
        text="M"
        on={!!moduleState.mute}
        onColor="#e04848"
        title={moduleState.mute ? "Unmute module" : "Mute module"}
        onClick={() => onMuteToggle(id)}
      />

      {panel.buttons.map((b) => {
        const value = params[b.key]?.value;
        const on = b.toggle ? value === b.toggle[1] : value === b.value;
        return (
          <PanelButton
            key={`${b.key}-${b.value || "toggle"}`}
            x={b.x}
            y={b.y}
            w={b.w}
            h={b.h}
            text={b.text}
            glyph={b.glyph}
            title={`${params[b.key]?.label || b.key}: ${b.toggle ? value : b.value}`}
            on={on}
            toggle={!!b.toggle}
            value={b.toggle ? b.toggle[1] : b.value}
            param={params[b.key]}
            mark={morphs?.[b.key]}
            onClick={() => setParam(b.key, b.toggle ? b.toggle[on ? 0 : 1] : b.value)}
          />
        );
      })}
      {panel.arrows.map(({ key, ...at }) => params[key] && <ArrowPair key={key} {...at} onStep={onArrow(key)} />)}
      {[...layout.selects].map(([key, at]) => (
        <PanelSelect key={key} {...at} param={params[key]} mark={morphs?.[key]} onChange={(v) => setParam(key, v)} />
      ))}

      {[...layout.lcds].map(([key, at]) => {
        const p = params[key];
        if (!p) return null;
        if (panel.scrolls?.[key]) {
          return <PanelScroll key={key} {...at} param={p} onChange={(v) => setParam(key, v)} />;
        }
        return (
          <LcdDisplay
            key={key}
            {...at}
            text={readout(key)}
            param={p}
            mark={layout.knobs.has(key) || layout.sliders.has(key) ? undefined : morphs?.[key]}
            onMouseDown={(e) => {
              const unit = panel.units?.[key];
              let turned = false;
              const turns = key === "partials" ? "detune" : key;
              startValueDrag(e, {
                ...params[turns],
                onChange: (v) => { turned = turned || v !== p.value; setParam(turns, v); },
                onEnd: () => { // a click that turned nothing switches the unit
                  if (unit && !turned) setParam(unit, params[unit].options.find((o) => o !== params[unit].value));
                },
              });
            }}
            onDoubleClick={(e) => { e.stopPropagation(); if (isTypedParam(key)) setEditingParam({ key, box: { ...at } }); }}
          />
        );
      })}
      {[...layout.knobs].map(([key, at]) => {
        const p = params[key];
        if (!p) return null;
        const preset = panel.resets?.[key];
        return (
          <g key={key}>
            <SvgKnob
              {...at}
              name={key}
              param={p}
              mark={morphs?.[key]}
              color={def.color}
              {...knobHover(key)}
              {...knobTurn(key)}
            />
            {preset !== undefined && (
              <ResetMark x={at.x} y={at.y - at.r - 4} atPreset={p.value === preset} onReset={() => setParam(key, preset)} />
            )}
          </g>
        );
      })}

      {[...layout.sliders].map(([key, at]) => params[key] && (
        <PanelSlider key={key} {...at} name={key} param={params[key]} mark={morphs?.[key]} color={def.color} {...knobHover(key)} {...knobTurn(key)} />
      ))}
      {panel.presets.map(({ text, values, ...at }) => (
        <PanelButton key={text} {...at} text={text} title={`${text}: set every slider`}
          onClick={() => Object.entries(values).forEach(([key, v]) => setParam(key, v))} />
      ))}
      {panel.light && <LevelLight x={panel.light[0]} y={panel.light[1]} readLevel={readLevel} />}
      {panel.meter && <GainMeter {...panel.meter} read={readReduction} />}
      {panel.levels && <LevelMeters {...panel.levels} read={readLevels} />}
      {layout.mic && <MicButton {...layout.mic} mic={engine.current.mic} onToggle={toggleMic} />}
      {panel.gateLight && <RateLight x={panel.gateLight[0]} y={panel.gateLight[1]} readHigh={readHigh} />}
      {panel.trigEdge && params[panel.trigEdge.key]?.value === panel.trigEdge.value && <EdgeArrow x={panel.trigEdge.at[0]} y={panel.trigEdge.at[1]} />}
      {panel.rateLight && <RateLight x={panel.rateLight[0]} y={panel.rateLight[1]} readHigh={readHigh} />}

      {panel.piano && (
        <PianoKeys piano={panel.piano} onPlay={(n) => engine.current.keys.down(`piano:${id}:`, n, { target: id })} onRelease={(n) => engine.current.keys.up(`piano:${id}:`, n)} />
      )}
      {seq && type !== "NoteSeqB" && <StepLights step={step} seq={seq} />}
      {type === "EventSeq" && (
        <>
          <StepButtons seq={seq} y={seq.y} h={seq.rowH} pattern={liveMod?._triggers1} onColor="#f84" onToggle={toggleStep("_triggers1")} />
          <StepButtons seq={seq} y={seq.y + seq.rowStep} h={seq.rowH} pattern={liveMod?._triggers2} onColor="#4cf" onToggle={toggleStep("_triggers2")} />
        </>
      )}
      {type === "CtrlSeq" && (
        <StepSliders seq={seq} values={liveMod?._values} min={-64} max={64} perPx={1} fallback={0} color="#4cf"
          onChange={(i, v) => editPattern("_values", i, v)} />
      )}
      {type === "NoteSeqA" && (
        <>
          <StepSliders seq={seq} values={liveMod?._pitchValues} min={36} max={84} perPx={0.5} fallback={60} color="#fc0"
            onChange={(i, v) => editPattern("_pitchValues", i, v)} />
          <StepButtons seq={seq} y={seq.gateY} h={seq.gateH} pattern={liveMod?._gatePattern} onColor="#4f4" onToggle={toggleStep("_gatePattern")} />
        </>
      )}
      {type === "NoteSeqB" && (
        <NoteSeqBGrid
          mod={liveMod}
          seq={seq}
          step={step}
          baseMidi={(Math.round(params.baseOctave?.value ?? 3) + 1) * 12} // octave 3 = MIDI 48
          onToggle={onNoteSeqBToggle}
          onNudge={onNoteSeqBNudge}
          paramsRev={params}
        />
      )}

      {ports.map(({ port, kind }) => {
        const at = layout.ports.get(port);
        const isOutput = kind === "output";
        return (
          <Port
            key={`${kind}-${port}`}
            x={at.x}
            y={at.y}
            isOutput={isOutput}
            signalType={getPortSignalType(port, kind, type)}
            isConnected={connectedPorts.has(`${isOutput ? "out" : "in"}:${port}`)}
          />
        );
      })}

      {hotKnob && !editingParam && params[hotParam] && (
        <>
          <ValueBubble knob={hotKnob} text={readout(hotParam)} />
          {overlay && createPortal(
            <g data-knob-arrows transform={`translate(${moduleState.x}, ${moduleState.y})`} {...knobHover(hotParam)}>
              {/* Stands in for the knob, so a cable across it does not end the hover */}
              {hotSlider ? (
                <rect x={hotSlider.x} y={hotSlider.y} width={hotSlider.w} height={hotSlider.h} fill="transparent" style={{ cursor: "ns-resize" }} {...knobTurn(hotParam)} />
              ) : (
                <circle cx={hotKnob.x} cy={hotKnob.y} r={hotKnob.r} fill="transparent" style={{ cursor: "ns-resize" }} {...knobTurn(hotParam)} />
              )}
              <ArrowPair {...getKnobArrowBox(hotKnob)} dir="knob"
                onStep={(d) => setParam(hotParam, stepKnob(type, hotParam, params, d))} />
            </g>,
            overlay
          )}
        </>
      )}
      {editingParam && (
        <ParamNumericInput
          {...editingParam.box}
          value={shownValue(editingParam.key, params)}
          color={def.color}
          onCommit={(v) => commitEdit(editingParam.key, v)}
          onCancel={() => setEditingParam(null)}
        />
      )}
    </g>
  );
});

function cablePathD(x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const sag = Math.min(dist * 0.3, 80);
  const cp1x = x1 + dx * 0.25;
  const cp1y = y1 + dy * 0.25 + sag;
  const cp2x = x1 + dx * 0.75;
  const cp2y = y1 + dy * 0.75 + sag;
  return `M ${x1} ${y1} C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${x2} ${y2}`;
}

const CableSVG = memo(function CableSVG({ x1, y1, x2, y2, color }) {
  const d = cablePathD(x1, y1, x2, y2);
  return (
    <g>
      <path
        d={d}
        stroke="rgba(0,0,0,0.5)"
        strokeWidth={5}
        fill="none"
        strokeLinecap="round"
      />
      <path
        d={d}
        stroke={color || "#f55"}
        strokeWidth={3}
        fill="none"
        strokeLinecap="round"
        style={{ filter: `drop-shadow(0 0 3px ${color || "#f55"})` }}
      />
    </g>
  );
});

// One patch cable, memoized: setModules during a drag replaces only the
// dragged module's object, so cables not touching it keep both endpoint
// identities and skip re-render entirely — only affected cables recompute.
const PatchCable = memo(function PatchCable({ conn, fromMod, toMod, onRemove }) {
  const p1 = getPortPosition(fromMod, conn.fromPort, true);
  const p2 = getPortPosition(toMod, conn.toPort, false);
  return (
    <g onDoubleClick={() => onRemove(conn)} style={{ cursor: "pointer" }} pointerEvents="visibleStroke">
      <CableSVG x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} color={conn.color} />
    </g>
  );
});

// Per-module transparent port hit shapes, memoized for the same reason:
// a drag mousemove rebuilds one module's hit shapes, not every port closure
// on the canvas.
const PortHitModule = memo(function PortHitModule({ m, onPortDragStart, onPortDragEnd }) {
  const def = MODULE_DEFS[m.type];
  const allInputs = [...(def.inputs || []), ...(def.modInputs || [])];
  const allOutputs = def.outputs || [];
  return (
    <g>
      {allOutputs.map((port) => {
        const pos = getPortPosition(m, port, true);
        return (
          <rect
            key={`oh-${port}`}
            x={pos.x - PORT_HIT_SIZE} y={pos.y - PORT_HIT_SIZE}
            width={PORT_HIT_SIZE * 2} height={PORT_HIT_SIZE * 2}
            fill="transparent"
            data-port="1"
            style={{ cursor: "pointer" }}
            onMouseDown={(e) => { e.stopPropagation(); e.preventDefault(); onPortDragStart(e, m.id, port, true); }}
            onMouseUp={(e) => { e.stopPropagation(); onPortDragEnd(e, m.id, port, true); }}
          >
            <title>{port}</title>
          </rect>
        );
      })}
      {allInputs.map((port) => {
        const pos = getPortPosition(m, port, false);
        return (
          <circle
            key={`ih-${port}`}
            cx={pos.x} cy={pos.y} r={PORT_HIT_SIZE}
            fill="transparent"
            data-port="1"
            style={{ cursor: "pointer" }}
            onMouseDown={(e) => { e.stopPropagation(); e.preventDefault(); onPortDragStart(e, m.id, port, false); }}
            onMouseUp={(e) => { e.stopPropagation(); onPortDragEnd(e, m.id, port, false); }}
          >
            <title>{port}</title>
          </circle>
        );
      })}
    </g>
  );
});

// Drag-preview cable: refs onto the SVG paths and a RAF loop that reads the
// shared mousePosRef directly. Skips React reconciliation per mousemove,
// which would otherwise re-render the entire app while a cable is being dragged.
function CableDragPreview({ cableDrag, mousePosRef, view }) {
  const backRef = useRef(null);
  const frontRef = useRef(null);

  useEffect(() => {
    if (!cableDrag) return undefined;
    let raf = 0;
    const tick = () => {
      const end = toCanvas(mousePosRef.current, view);
      const d = cablePathD(
        cableDrag.startX,
        cableDrag.startY,
        end.x,
        end.y,
      );
      if (backRef.current) backRef.current.setAttribute("d", d);
      if (frontRef.current) frontRef.current.setAttribute("d", d);
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [cableDrag, mousePosRef, view]);

  if (!cableDrag) return null;
  return (
    <g data-cable-preview pointerEvents="none">
      <path ref={backRef} stroke="rgba(0,0,0,0.5)" strokeWidth={5} fill="none" strokeLinecap="round" />
      <path
        ref={frontRef}
        stroke="#fff"
        strokeWidth={3}
        fill="none"
        strokeLinecap="round"
        style={{ filter: "drop-shadow(0 0 3px #fff)" }}
      />
    </g>
  );
}

// ─── Main App ───────────────────────────────────────────────────────────────

export default function BoredModularEmulator() {
  const engineRef = useRef(new PolyEngine());
  const svgRef = useRef(null);
  const [modules, setModules] = useState([]);
  const [connections, setConnections] = useState([]);
  const [dragging, setDragging] = useState(null);
  const [cableDrag, setCableDrag] = useState(null);
  const [overlay, setOverlay] = useState(null); // topmost <g> on the canvas
  // mousePos is read only by the cable drag preview, which now consumes it
  // imperatively via RAF -- keep it as a ref so mousemove doesn't re-render.
  const mousePosRef = useRef({ x: 0, y: 0 });
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 }); // see canvasView.js
  const [isPanning, setIsPanning] = useState(false);
  const [menuAt, setMenuAt] = useState(null); // window position of the right-click menu
  const [placing, setPlacing] = useState(null); // type chosen there, waiting for its place
  const [moduleMenu, setModuleMenu] = useState(null); // { id, x, y }: right-clicked module, and where in the window
  const panStart = useRef({ x: 0, y: 0, ox: 0, oy: 0 });
  const [audioStarted, setAudioStarted] = useState(false);
  const [keyHeld, setKeyHeld] = useState(false);

  // Latest-value refs, synced after every commit. Gesture handlers passed to
  // memoized children read live values through these instead of closing over
  // state — a handler whose identity changed per render would defeat
  // React.memo on every ModuleNode. Handlers only fire on user events (always
  // after a commit), so the refs are never stale when read.
  const modulesRef = useRef(modules);
  const viewRef = useRef(view);
  const cableDragRef = useRef(cableDrag);
  useLayoutEffect(() => {
    modulesRef.current = modules;
    viewRef.current = view;
    cableDragRef.current = cableDrag;
  });

  // Reading the svg's bounding rect on every mousemove forces synchronous
  // layout right after each drag commit dirties the SVG, so cache it and
  // refresh once per gesture: a capture-phase mousedown on the svg runs
  // before any child handler, so every drag/pan/cable gesture starts with a
  // fresh rect. (Layout CAN shift without a resize event — e.g. the browser
  // auto-scrolling the overflow:hidden root to reveal a focused numeric
  // input — so per-gesture refresh, not a one-time measure, is load-bearing.)
  // Resize still invalidates so a lazy mid-gesture re-read is also correct.
  const svgRectRef = useRef(null);
  const refreshSvgRect = useCallback(() => {
    const svg = svgRef.current;
    if (svg) svgRectRef.current = svg.getBoundingClientRect();
    return svgRectRef.current;
  }, []);
  useEffect(() => {
    const invalidate = () => { svgRectRef.current = null; };
    window.addEventListener("resize", invalidate);
    return () => window.removeEventListener("resize", invalidate);
  }, []);

  const [voices, setVoices] = useState(() => engineRef.current.voiceCount);
  useEffect(() => {
    const engine = engineRef.current;
    engine.onVoices = setVoices;
    return () => { engine.onVoices = null; };
  }, []);

  // The four morph groups in the top bar, and what they do to each module's controls.
  const [morphs, setMorphs] = useState(() => engineRef.current.morphGroups);
  const [morphMarks, setMorphMarks] = useState(() => new Map());
  const moveMorph = useCallback((group, at) => engineRef.current.moveMorph(group, at), []);

  const initAudio = useCallback(() => {
    if (!audioStarted) {
      engineRef.current.init();
      setAudioStarted(true);
    } else {
      // Already started: every subsequent gesture is a chance to recover audio
      // if the context suspended (mobile/Safari backgrounding, screen lock).
      engineRef.current.resumeIfNeeded();
    }
  }, [audioStarted]);

  // MIDI keyboards play through the same key tracker as the computer's keys. A
  // device's clock goes to MIDIGlobal.
  const [midi, setMidi] = useState({ state: "off", devices: [] });
  const midiRef = useRef(null);
  useEffect(() => {
    midiRef.current = createMidiInput({ keys: engineRef.current.keys, clock: engineRef.current.midiClock }, setMidi);
    return () => midiRef.current.stop();
  }, []);
  const toggleMidi = useCallback(() => {
    initAudio(); // notes from MIDI cannot start the sound, only a click can
    if (midi.state === "on" || midi.state === "asking") midiRef.current.stop();
    else midiRef.current.start();
  }, [midi.state, initAudio]);

  const changeVoices = useCallback((count) => {
    initAudio();
    engineRef.current.setVoices(count);
  }, [initAudio]);

  const addModuleAt = useCallback(
    async (type, x, y) => {
      initAudio();
      const id = genId();
      const eng = engineRef.current;
      const audioMod = await eng.createModule(id, type);
      if (!audioMod) return;

      const params = {};
      Object.entries(audioMod.params).forEach(([k, v]) => {
        params[k] = { ...v };
      });

      setModules((prev) => {
        const snapped = resolveDropSnap({ x, y, type, params, ignoreId: id, modules: prev });
        const pos = snapped || { x, y };
        const next = snapped ? applyDropSnap(prev, id, snapped) : prev;
        return [...next, { id, type, num: numberFor(type, prev), x: pos.x, y: pos.y, params }];
      });
    },
    [initAudio]
  );

  const addModule = useCallback(
    async (type) => {
      initAudio();
      const id = genId();
      const eng = engineRef.current;
      const audioMod = await eng.createModule(id, type);
      if (!audioMod) return;

      const params = {};
      Object.entries(audioMod.params).forEach(([k, v]) => {
        params[k] = { ...v };
      });

      const spot = toCanvas({ x: 80 + Math.random() * 200, y: 80 + Math.random() * 150 }, viewRef.current);
      setModules((prev) => {
        const pos = { ...spot };
        let attempts = 0;
        while (
          attempts < 20 &&
          prev.some(
            (m) => Math.abs(m.x - pos.x) < MODULE_WIDTH + 20 && Math.abs(m.y - pos.y) < 120
          )
        ) {
          pos.x += 25;
          pos.y += 25;
          attempts++;
        }
        return [...prev, { id, type, num: numberFor(type, prev), x: pos.x, y: pos.y, params }];
      });
    },
    [initAudio]
  );

  const removeModule = useCallback(
    (id) => {
      engineRef.current.removeModule(id);
      setModules((prev) => prev.filter((m) => m.id !== id));
      setConnections((prev) => prev.filter((c) => c.fromId !== id && c.toId !== id));
    },
    []
  );

  const showParam = useCallback((moduleId, paramName, value) => {
    setModules((prev) =>
      prev.map((m) => {
        if (m.id !== moduleId) return m;
        return {
          ...m,
          params: {
            ...m.params,
            [paramName]: { ...m.params[paramName], value },
          },
        };
      })
    );
  }, []);

  const handleParamChange = useCallback((moduleId, paramName, value) => {
    engineRef.current.setParam(moduleId, paramName, value);
    showParam(moduleId, paramName, value);
  }, [showParam]);

  useEffect(() => {
    const engine = engineRef.current;
    engine.onMorphs = setMorphs;
    engine.onMorphed = setMorphMarks;
    engine.onTurn = showParam; // the mod wheel
    return () => { engine.onMorphs = engine.onMorphed = engine.onTurn = null; };
  }, [showParam]);

  const handleMuteToggle = useCallback((moduleId) => {
    setModules((prev) =>
      prev.map((m) => {
        if (m.id !== moduleId) return m;
        const next = !m.mute;
        engineRef.current.setMute(moduleId, next);
        return { ...m, mute: next };
      })
    );
  }, []);

  const fileInputRef = useRef(null);
  const [patchMsg, setPatchMsg] = useState(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [report, setReport] = useState(null); // on the .pch file that is open

  const clearPatch = useCallback(() => {
    engineRef.current.clear();
    setModules([]);
    setConnections([]);
    setConfirmClear(false);
    setReport(null);
    setPatchMsg("Cleared");
    setTimeout(() => setPatchMsg(null), 1500);
  }, []);

  // Escape closes the clear-confirm dialog while it's open.
  useEffect(() => {
    if (!confirmClear) return;
    const onKey = (e) => {
      if (e.key === "Escape") setConfirmClear(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmClear]);

  const loadPatchData = useCallback(
    // `arrange` moves modules once their heights are known.
    async (savedPatch, arrange) => {
      let patch = savedPatch;
      // Malformed-patch guard: validate shape BEFORE any engine teardown so a
      // bad import (e.g. a {}-shaped JSON) can't destroy the live graph and
      // white-screen the canvas. Surface a brief on-screen note and bail.
      if (!patch || typeof patch !== "object" || !Array.isArray(patch.modules)) {
        console.error("loadPatchData: malformed patch (expected { modules: [...] })", patch);
        setPatchMsg("Invalid patch file");
        setTimeout(() => setPatchMsg(null), 2500);
        return;
      }

      patch = migrateTypeTwo(migrateFreqMod(migrateResonance(migrateTracking(migrateEnvelopes(migrateLfos(migrateClocks(migrateTriggers(migrateSignals(migrateFilter(migrateStereo(migratePitch(patch))))))))))));

      // Clear existing
      engineRef.current.clear();
      setReport(null);
      initAudio();

      // Legacy Amplifier migration: the pre-split impl was a VCA with a GainMod
      // mod input. If a saved Amplifier still has a GainMod connection, retype
      // it to the new GainControl (carrying the saved level value forward).
      // Without any GainMod connection, it stays as the new fixed-gain Amplifier
      // and its saved level is clamped into the new [0.25, 4.0] range.
      const amplifierRetypes = new Map();
      patch.modules.forEach((m) => {
        if (m.type !== "Amplifier") return;
        const hasGainMod = (patch.connections || []).some(
          (c) => c.toId === m.id && c.toPort === "GainMod"
        );
        if (hasGainMod) amplifierRetypes.set(m.id, "GainControl");
      });

      // Rebuild modules — start from the engine's param shape (with min/max/etc),
      // overlay the patch's values. Patches may store params as raw values
      // ({freq: 220}) or as full objects ({freq: {value: 220, ...}}); both work.
      const rebuilt = [];
      for (const m of patch.modules) {
        // Legacy alias: pre-rename patches store "Mixer2" — canonicalise to "Mixer3"
        // so both the engine and the renderer (which keys MODULE_DEFS by type) agree.
        let type = m.type === "Mixer2" ? "Mixer3" : m.type;
        if (amplifierRetypes.has(m.id)) type = amplifierRetypes.get(m.id);
        const audioMod = await engineRef.current.createModule(m.id, type, { common: !!m.common });
        // Unknown-type skip: a type the engine/UI doesn't know would otherwise
        // push a phantom module that white-screens the canvas on next render.
        if (!audioMod || !MODULE_DEFS[type]) {
          console.warn("Skipping unknown module type", type);
          continue;
        }
        const params = {};
        if (audioMod) {
          Object.entries(audioMod.params).forEach(([k, v]) => {
            params[k] = { ...v };
          });
        }
        Object.entries(m.params || {}).forEach(([rawKey, v]) => {
          // Pitch port rename (2026-05-25): PitchMod1Atten / PitchMod2Atten
          // params from pre-rename patches map onto the new Pitch1Atten /
          // Pitch2Atten attenuator params created by _autoAddAttenuators.
          const k = rawKey === "PitchMod1Atten" ? "Pitch1Atten"
            : rawKey === "PitchMod2Atten" ? "Pitch2Atten"
            : rawKey;
          let value = v && typeof v === "object" && "value" in v ? v.value : v;
          // Own-property guard: a hostile patch key like "__proto__" or
          // "toString" resolves through the prototype chain on a bare lookup,
          // and the `.value` write below would then land on Object.prototype
          // or a shared built-in. Only own keys are real params.
          const def = Object.prototype.hasOwnProperty.call(params, k) ? params[k] : undefined;
          // Param clamp on restore: for numeric params, coerce with Number() and
          // clamp into the engine def's [min,max]. A non-finite/garbage saved value
          // keeps the engine default. Enum/string params (no numeric def) pass through.
          if (def && typeof def.value === "number" && typeof value !== "string") {
            const num = Number(value);
            if (Number.isFinite(num)) {
              let clamped = num;
              if (typeof def.min === "number") clamped = Math.max(def.min, clamped);
              if (typeof def.max === "number") clamped = Math.min(def.max, clamped);
              value = clamped;
            } else {
              value = def.value; // keep engine default when the saved value is garbage
            }
          }
          // Amplifier kept as fixed-gain: clamp pre-split level values into [0.25, 4.0].
          if (m.type === "Amplifier" && type === "Amplifier" && k === "level") {
            value = Math.max(0.25, value);
          }
          if (def) def.value = value;
          engineRef.current.setParam(m.id, k, value);
        });
        // Restore mute before reconnection so the lazy mute-gain (created on the
        // first connect from each port) starts at the right gain value.
        if (m.mute) engineRef.current.setMute(m.id, true);
        rebuilt.push({ id: m.id, type, num: m.num, ...migratePosition(m, patch.layoutVersion), params, ...(m.mute ? { mute: true } : {}), ...(m.common ? { common: true } : {}), ...(arrange ? { area: m.area } : {}) });
      }
      // Update _idCounter
      const maxId = Math.max(...patch.modules.map((m) => parseInt(m.id.split("_")[1]) || 0), 0);
      if (maxId >= _idCounter) _idCounter = maxId;
      // Reconnect — for Amplifier→GainControl retypes, rename GainMod port to Ctrl
      // so both engine connections and rendered cables target the new module shape.
      // Backfill `color` from the source-port signal type when missing, so patches
      // saved before the colour-by-signal-type system (and hand-authored patches
      // that skip the field) still render with the correct cable colours.
      const fromModType = (id) => rebuilt.find((m) => m.id === id)?.type;
      const migratedConnections = (patch.connections || []).map((c) => {
        let next = c;
        if (amplifierRetypes.has(c.toId) && c.toPort === "GainMod") {
          next = { ...next, toPort: "Ctrl" };
        }
        // Pitch port rename (2026-05-25): PitchMod1/PitchMod2 → Pitch1/Pitch2
        // on the oscillators that carried numbered pitch mods (OscA, OscB,
        // MasterOsc, FormantOsc, SpectralOsc). Other modules' connections
        // pass through unchanged.
        if (next.toPort === "PitchMod1") next = { ...next, toPort: "Pitch1" };
        else if (next.toPort === "PitchMod2") next = { ...next, toPort: "Pitch2" };
        if (!next.color) {
          next = { ...next, color: SIGNAL_TYPE_COLORS[getPortSignalType(next.fromPort, "output", fromModType(next.fromId))] };
        }
        return next;
      });
      engineRef.current.holdClocks();
      // Only commit connections the engine actually made. A tuple connect()
      // rejects (unknown/hostile port name, duplicate, missing module) would
      // otherwise render a phantom cable with no audio behind it AND round-trip
      // back into every future save/export of the patch.
      const appliedConnections = migratedConnections.filter((c) =>
        engineRef.current.connect(c.fromId, c.fromPort, c.toId, c.toPort)
      );
      // Restore per-module internal state (sequencer steps, etc.) after
      // connections are in place, and only then let the clocks go.
      for (const m of patch.modules) {
        if (!m.internalState) continue;
        engineRef.current.restoreInternalState(m.id, m.internalState);
      }
      // Patches saved before there were voices have one restNote.
      const restNotes = Array.isArray(patch.restNotes) ? patch.restNotes : [patch.restNote];
      const inMidi = (n) => Number.isInteger(n) && n >= 0 && n <= 127;
      if (restNotes.length && restNotes.every(inMidi)) {
        const velocities = Array.isArray(patch.restVelocities) && patch.restVelocities.every(inMidi) ? patch.restVelocities : [];
        engineRef.current.restOn(restNotes, velocities);
      }
      engineRef.current.setMorphs(patch.morphs);
      await engineRef.current.setVoices(Number.isInteger(patch.voices) ? patch.voices : 1);
      engineRef.current.startClocks();
      setModules(numberModules(arrange ? arrange(rebuilt) : rebuilt));
      setConnections(appliedConnections);
    },
    [initAudio]
  );

  const buildPatch = useCallback(() => {
    const engine = engineRef.current;
    return {
      layoutVersion: LAYOUT_VERSION,
      pitchVersion: PITCH_VERSION,
      signalVersion: SIGNAL_VERSION,
      ...(voices.requested > 1 ? { voices: voices.requested } : {}),
      ...engine?.savedNotes(),
      ...engine?.savedMorphs(),
      modules: modules.map((m) => {
        const audioMod = engine ? engine.modules.get(m.id) : null;
        const internalState = engine ? engine.extractInternalState(audioMod) : null;
        return internalState ? { ...m, internalState } : { ...m };
      }),
      connections,
    };
  }, [modules, connections, voices.requested]);

  const savePatch = useCallback(() => {
    const patch = JSON.stringify(buildPatch());
    localStorage.setItem("bored-patch-1", patch);
    setPatchMsg("Saved!");
    setTimeout(() => setPatchMsg(null), 1500);
  }, [buildPatch]);

  const loadPatch = useCallback(async () => {
    const raw = localStorage.getItem("bored-patch-1");
    if (!raw) {
      setPatchMsg("No saved patch");
      setTimeout(() => setPatchMsg(null), 1500);
      return;
    }
    // Await so async failures inside loadPatchData surface here instead of
    // escaping as an unhandled rejection.
    try {
      await loadPatchData(JSON.parse(raw));
      setPatchMsg("Loaded!");
      setTimeout(() => setPatchMsg(null), 1500);
    } catch (e) {
      console.error("Load error:", e);
      setPatchMsg("Load failed");
      setTimeout(() => setPatchMsg(null), 2500);
    }
  }, [loadPatchData]);

  // The link stays on screen until the patch has loaded, so a double-click
  // would otherwise build every module twice.
  const demoLoadingRef = useRef(false);
  const loadDemo = useCallback(async (demo) => {
    if (demoLoadingRef.current) return;
    demoLoadingRef.current = true;
    try {
      await loadPatchData(demo);
    } catch (e) {
      console.error("Demo load error:", e);
      setPatchMsg("Load failed");
      setTimeout(() => setPatchMsg(null), 2500);
    } finally {
      demoLoadingRef.current = false;
    }
  }, [loadPatchData]);

  const exportPatch = useCallback(() => {
    const blob = new Blob([JSON.stringify(buildPatch(), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "bored-patch.json";
    a.click();
    URL.revokeObjectURL(url);
  }, [buildPatch]);

  const importPatch = useCallback(
    (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      // Await so async failures inside loadPatchData surface here instead of
      // escaping as an unhandled rejection.
      reader.onload = async (ev) => {
        try {
          const text = ev.target.result;
          if (isPch(text)) {
            const { patch, report: found } = readPch(text); // throws before anything is touched
            await loadPatchData(patch, placeModules);
            setReport({ name: file.name, ...found });
          } else await loadPatchData(JSON.parse(text));
          setPatchMsg("Imported!");
          setTimeout(() => setPatchMsg(null), 1500);
        } catch (err) {
          console.error("Import error:", err);
          setPatchMsg("Load failed");
          setTimeout(() => setPatchMsg(null), 2500);
        }
      };
      reader.readAsText(file);
      e.target.value = "";
    },
    [loadPatchData]
  );

  // Drag modules
  const handleDragStart = useCallback(
    (e, id) => {
      if (e.button === 1 || e.button === 2) return;
      if (e.shiftKey || e.altKey) return; // pans the canvas, see handleSvgMouseDown
      // Fresh via the svg's capture-phase mousedown refresh.
      const rect = svgRectRef.current || refreshSvgRect();
      if (!rect) return;
      const mod = modulesRef.current.find((m) => m.id === id);
      if (!mod) return;
      const at = toCanvas({ x: e.clientX - rect.left, y: e.clientY - rect.top }, viewRef.current);
      setDragging({ id, offsetX: at.x - mod.x, offsetY: at.y - mod.y, from: { x: mod.x, y: mod.y } });
    },
    [refreshSvgRect]
  );

  const handlePortDragEnd = useCallback(
    (e, moduleId, portName, isOutput) => {
      const cableDrag = cableDragRef.current;
      if (!cableDrag) return;
      // Releasing on the same port that started the cable — leave it pending
      // so the user can click a target next (click-then-click mode).
      if (cableDrag.fromId === moduleId && cableDrag.fromPort === portName) return;
      // Normalize: one side must be output, the other input
      let outId, outPort, inId, inPort;
      if (cableDrag.isOutput && !isOutput) {
        // Output → input (normal)
        outId = cableDrag.fromId; outPort = cableDrag.fromPort;
        inId = moduleId; inPort = portName;
      } else if (!cableDrag.isOutput && isOutput) {
        // Input → output (reverse)
        outId = moduleId; outPort = portName;
        inId = cableDrag.fromId; inPort = cableDrag.fromPort;
      } else {
        // Same type (output→output or input→input) — can't connect
        setCableDrag(null);
        return;
      }
      const success = engineRef.current.connect(outId, outPort, inId, inPort);
      if (success) {
        // Pass the source module's type so PORT_SIGNAL_TYPE_OVERRIDES apply —
        // without it, LFO/RandomGen/CtrlSeq-style control outputs coloured as
        // audio (red) when patched live, while the same patch re-imported
        // coloured them correctly.
        const outType = modulesRef.current.find((m) => m.id === outId)?.type;
        setConnections((prev) => [
          ...prev,
          {
            fromId: outId,
            fromPort: outPort,
            toId: inId,
            toPort: inPort,
            color: SIGNAL_TYPE_COLORS[getPortSignalType(outPort, "output", outType)],
          },
        ]);
      }
      setCableDrag(null);
    },
    []
  );

  const handlePortDragStart = useCallback(
    (e, moduleId, portName, isOutput) => {
      e.preventDefault();
      if (e.button || e.ctrlKey) return; // opens the module's menu
      // If a cable is already pending, treat this click as the drop target.
      if (cableDragRef.current) {
        handlePortDragEnd(e, moduleId, portName, isOutput);
        return;
      }
      initAudio();
      const mod = modulesRef.current.find((m) => m.id === moduleId);
      if (!mod) return;
      const pos = getPortPosition(mod, portName, isOutput);
      setCableDrag({
        fromId: moduleId,
        fromPort: portName,
        isOutput,
        startX: pos.x,
        startY: pos.y,
      });
    },
    [initAudio, handlePortDragEnd]
  );

  // Remove by connection-object identity, not list index: the connection a
  // memoized PatchCable closed over stays valid however the list has been
  // reordered or filtered since.
  const removeCable = useCallback((conn) => {
    setConnections((prev) => {
      if (!prev.includes(conn)) return prev;
      engineRef.current.disconnect(conn.fromId, conn.fromPort, conn.toId, conn.toPort);
      return prev.filter((c) => c !== conn);
    });
  }, []);

  const handleModuleDrop = useCallback(
    (e) => {
      const type = e.dataTransfer.getData("application/x-bored-modular");
      if (!type || !MODULE_DEFS[type]) return;
      e.preventDefault();
      // A drop has no preceding svg mousedown, so refresh rather than trust
      // the cache.
      const rect = refreshSvgRect();
      if (!rect) return;
      const at = toCanvas({ x: e.clientX - rect.left, y: e.clientY - rect.top }, view);
      addModuleAt(type, at.x, at.y);
    },
    [view, addModuleAt, refreshSvgRect]
  );

  // Mouse move
  const handleMouseMove = useCallback(
    (e) => {
      const rect = svgRectRef.current || refreshSvgRect();
      if (!rect) return;
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      mousePosRef.current.x = mx;
      mousePosRef.current.y = my;

      if (dragging) {
        const at = toCanvas({ x: mx, y: my }, view);
        setModules((prev) =>
          prev.map((m) => {
            if (m.id !== dragging.id) return m;
            return {
              ...m,
              x: at.x - dragging.offsetX,
              y: at.y - dragging.offsetY,
            };
          })
        );
      }
      if (isPanning) {
        const x = panStart.current.ox + (e.clientX - panStart.current.x);
        const y = panStart.current.oy + (e.clientY - panStart.current.y);
        setView((v) => ({ ...v, x, y }));
      }
    },
    [dragging, isPanning, view, refreshSvgRect]
  );

  // The buttons zoom around the middle of the window, then bring the patch
  // back in if that pushed it out.
  const zoomTo = (zoom) => {
    const size = refreshSvgRect();
    if (!size) return;
    const bounds = modules.length ? {
      left: Math.min(...modules.map((m) => m.x)),
      top: Math.min(...modules.map((m) => m.y)),
      right: Math.max(...modules.map((m) => m.x + MODULE_WIDTH)),
      bottom: Math.max(...modules.map((m) => m.y + getModuleHeight(m.type, m.params))),
    } : null;
    setView((v) => keepInView(zoomAt(v, { x: size.width / 2, y: size.height / 2 }, zoom), bounds, size));
  };

  // Ctrl/Cmd+wheel zooms at the pointer. Browsers report a trackpad pinch as
  // Ctrl+wheel. React's own wheel listener is passive and could not keep the
  // browser from zooming the whole page as well.
  useEffect(() => {
    const svg = svgRef.current;
    const onWheel = (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (e.buttons) return; // mid-drag
      const rect = refreshSvgRect();
      const at = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      // A mouse wheel notch is about 100, a pinch step 1 to 10. At most 5% each.
      const delta = Math.max(-5, Math.min(5, e.deltaMode ? e.deltaY * 5 : e.deltaY));
      setView((v) => zoomAt(v, at, v.zoom * Math.exp(-delta * 0.01)));
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [refreshSvgRect]);

  // Lets go of the dragged module, or of the canvas.
  const handleMouseUp = useCallback(() => {
    if (dragging) {
      const { id: draggedId, from } = dragging;
      setModules((prev) => {
        const drag = prev.find((m) => m.id === draggedId);
        if (!drag) return prev;
        // A click is no drop. The margin is for rounding: a pixel is far more.
        if (Math.hypot(drag.x - from.x, drag.y - from.y) < 1e-6) return prev;
        const snapped = resolveDropSnap({
          x: drag.x,
          y: drag.y,
          type: drag.type,
          params: drag.params,
          ignoreId: draggedId,
          modules: prev,
        });
        if (!snapped) return prev;
        return applyDropSnap(prev, draggedId, snapped);
      });
    }
    setDragging(null);
    setIsPanning(false);
  }, [dragging]);

  // A drag or pan can end anywhere: over the side panel, off the window, or over a
  // jack, which keeps mouse events to itself. So listen on the window, and in
  // the capture phase, before anything can stop the event.
  useEffect(() => {
    if ((!dragging || dragging.grabbed) && !isPanning) return;
    window.addEventListener("mouseup", handleMouseUp, true);
    return () => window.removeEventListener("mouseup", handleMouseUp, true);
  }, [dragging, isPanning, handleMouseUp]);

  // Audio-context recovery: refocusing the window or revealing the tab is a
  // chance to resume after the context suspended (backgrounding, screen lock).
  useEffect(() => {
    const recover = () => engineRef.current.resumeIfNeeded();
    const onVisibility = () => { if (!document.hidden) recover(); };
    window.addEventListener("focus", recover);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", recover);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // The module at a mouse event. A jack or a hovered knob is drawn apart from its
  // module, and so is a cable across it: there, go by position. The last one is on top.
  const moduleAt = useCallback((e) => {
    const id = e.target.closest("[data-module]")?.dataset.module;
    if (id) return modulesRef.current.find((m) => m.id === id);
    const rect = refreshSvgRect();
    const at = toCanvas({ x: e.clientX - rect.left, y: e.clientY - rect.top }, viewRef.current);
    return [...modulesRef.current].reverse().find((m) => (
      at.x >= m.x && at.x <= m.x + MODULE_WIDTH && at.y >= m.y && at.y <= m.y + getModuleHeight(m.type, m.params)
    ));
  }, [refreshSvgRect]);

  // Right-click on the background or a module. On a Mac, a Ctrl-click has already
  // begun a pan or a drag by now, and its mouseup may never come.
  const grabbed = dragging?.grabbed;
  const handleContextMenu = useCallback((e) => {
    if (e.target.closest("input, select")) return; // the browser's own
    if (grabbed) {
      e.preventDefault();
      return;
    }
    const mod = e.target.closest("[data-canvas]") ? moduleAt(e) : null;
    if (!mod && e.target.closest("[data-canvas]")) return;
    e.preventDefault();
    setIsPanning(false);
    setDragging(null);
    setPlacing(null);
    setCableDrag(null);
    setMenuAt(mod ? null : { x: e.clientX, y: e.clientY });
    setModuleMenu(mod ? { id: mod.id, x: e.clientX, y: e.clientY } : null);
  }, [grabbed, moduleAt]);
  const closeMenu = useCallback(() => {
    setMenuAt(null);
    setModuleMenu(null);
  }, []);

  // Grab: the module hangs from the pointer, by the point that was right-clicked,
  // until the next click.
  const grabModule = (e) => {
    const { id, x, y } = moduleMenu;
    setModuleMenu(null);
    const mod = modules.find((m) => m.id === id);
    if (!mod) return;
    const rect = refreshSvgRect();
    const held = toCanvas({ x: x - rect.left, y: y - rect.top }, view);
    const now = toCanvas({ x: e.clientX - rect.left, y: e.clientY - rect.top }, view);
    const [offsetX, offsetY] = [held.x - mod.x, held.y - mod.y];
    setModules((prev) => prev.map((m) => (m.id === id ? { ...m, x: now.x - offsetX, y: now.y - offsetY } : m)));
    setDragging({ id, offsetX, offsetY, grabbed: true, from: { x: mod.x, y: mod.y } });
  };
  // Escape puts it back. A click outside the canvas puts it down where it is.
  useEffect(() => {
    if (!grabbed) return;
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      setModules((prev) => prev.map((m) => (m.id === dragging.id ? { ...m, ...dragging.from } : m)));
      setDragging(null);
    };
    const onDown = (e) => { if (!svgRef.current.contains(e.target)) handleMouseUp(); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown, true);
    };
  }, [grabbed, dragging, handleMouseUp]);

  // The outline starts where the menu was clicked: the canvas has not seen the
  // pointer move since the menu covered it.
  const handleMenuPick = (type, e) => {
    const rect = refreshSvgRect();
    mousePosRef.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    setMenuAt(null);
    setPlacing(type);
  };
  const placeModule = (e) => {
    const rect = refreshSvgRect();
    const at = toCanvas({ x: e.clientX - rect.left, y: e.clientY - rect.top }, view);
    setPlacing(null);
    addModuleAt(placing, at.x, at.y);
  };

  // Escape, or a press anywhere but on the canvas, calls the placement off.
  useEffect(() => {
    if (!placing && !menuAt && !moduleMenu) return;
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      closeMenu();
      setPlacing(null);
    };
    const onDown = (e) => { if (!svgRef.current.contains(e.target)) setPlacing(null); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown, true);
    };
  }, [placing, menuAt, moduleMenu, closeMenu]);

  const handleSvgMouseDown = useCallback(
    (e) => {
      if (e.target === svgRef.current || e.target.tagName === "rect") {
        if (cableDrag) {
          setCableDrag(null);
          return;
        }
        // The background is whatever lies outside the canvas <g>. With Shift or
        // Alt, a module can be grabbed to pan as well.
        const onBackground = !e.target.closest("[data-canvas]");
        if (e.button === 0 && (onBackground || e.shiftKey || e.altKey)) {
          setIsPanning(true);
          panStart.current = { x: e.clientX, y: e.clientY, ox: view.x, oy: view.y };
        }
      }
    },
    [view, cableDrag]
  );

  // Keyboard trigger + musical keyboard
  useEffect(() => {
    const heldNotes = new Set();
    const down = (e) => {
      if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
      if (e.key === "Escape" && cableDrag) {
        e.preventDefault();
        setCableDrag(null);
        return;
      }
      if (e.key === " " && !keyHeld) {
        e.preventDefault();
        setKeyHeld(true);
        initAudio();
        engineRef.current.triggerEnvelopes();
        return;
      }
      // Octave shift: Z down, X up. Ignore when modifiers are held so
      // Cmd/Ctrl+Z still reaches the browser. Shifts every Keyboard module
      // on the canvas in lock-step so the musical keyboard stays consistent.
      const k = e.key.toLowerCase();
      if ((k === "z" || k === "x") && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const delta = k === "z" ? -1 : 1;
        let shifted = false;
        engineRef.current.modules.forEach((mod, id) => {
          if (mod.type !== "Keyboard") return;
          const p = mod.params && mod.params.octave;
          if (!p) return;
          const min = p.min ?? -2;
          const max = p.max ?? 4;
          const next = Math.max(min, Math.min(max, (p.value ?? 0) + delta));
          if (next !== p.value) {
            handleParamChange(id, "octave", next);
            shifted = true;
          }
        });
        if (shifted) e.preventDefault();
        return;
      }
      // Musical keyboard: the engine passes it to all Keyboard modules
      const note = KEY_NOTE_MAP[e.key.toLowerCase()];
      if (note !== undefined && !e.repeat && !heldNotes.has(note)) {
        e.preventDefault();
        heldNotes.add(note);
        initAudio();
        engineRef.current.keys.down("keys", note);
      }
    };
    const up = (e) => {
      if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
      if (e.key === " ") {
        setKeyHeld(false);
        engineRef.current.releaseEnvelopes();
        return;
      }
      const note = KEY_NOTE_MAP[e.key.toLowerCase()];
      if (note !== undefined) {
        heldNotes.delete(note);
        engineRef.current.keys.up("keys", note);
      }
    };
    // Stuck-notes panic: when the window loses focus or the tab is hidden
    // (Alt-Tab, screen lock), keyup events can be lost — leaving notes/gates
    // held forever. Release everything and clear local held state.
    const panic = () => {
      engineRef.current.keys.releaseAll("keys");
      heldNotes.clear();
      setKeyHeld(false);
      engineRef.current.releaseEnvelopes();
    };
    const onVisibility = () => { if (document.hidden) panic(); };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", panic);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", panic);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [keyHeld, initAudio, handleParamChange, cableDrag]);

  // Per-module connected-port sets, one Set per patched module. ModuleNode
  // receives its own Set (or the shared empty one), so its memo only sees a
  // prop change when the connection list itself changes.
  const connectedPortsByModule = useMemo(() => {
    const map = new Map();
    connections.forEach((c) => {
      let from = map.get(c.fromId);
      if (!from) map.set(c.fromId, (from = new Set()));
      from.add(`out:${c.fromPort}`);
      let to = map.get(c.toId);
      if (!to) map.set(c.toId, (to = new Set()));
      to.add(`in:${c.toPort}`);
    });
    return map;
  }, [connections]);

  // Port hit overlay: one memoized PortHitModule per module, so a drag
  // mousemove (which replaces only the dragged module's object) rebuilds one
  // module's hit shapes rather than every port closure on the canvas.
  const portHitOverlay = modules.map((m) => (
    <PortHitModule
      key={`ports-${m.id}`}
      m={m}
      onPortDragStart={handlePortDragStart}
      onPortDragEnd={handlePortDragEnd}
    />
  ));

  // Render cables. view is not a dependency: cables live inside the panned
  // and zoomed <g>, so their geometry does not depend on it. Keyed by connection
  // tuple (engine connect() rejects duplicate tuples, so tuples are unique)
  // so removing one cable doesn't re-key the rest.
  const cableElements = useMemo(() => {
    const byId = new Map(modules.map((m) => [m.id, m]));
    return connections.map((c) => {
      const fromMod = byId.get(c.fromId);
      const toMod = byId.get(c.toId);
      if (!fromMod || !toMod) return null;
      return (
        <PatchCable
          key={`${c.fromId}:${c.fromPort}->${c.toId}:${c.toPort}`}
          conn={c}
          fromMod={fromMod}
          toMod={toMod}
          onRemove={removeCable}
        />
      );
    });
  }, [connections, modules, removeCable]);

  return (
    <div
      style={{
        width: "100vw",
        height: "100vh",
        background: "#0e0e10",
        display: "flex",
        flexDirection: "column",
        fontFamily: "'Pixel Operator', 'DM Mono', monospace",
        color: "#ccc",
        overflow: "hidden",
        userSelect: "none",
        WebkitUserSelect: "none", // Safari ignores the unprefixed one
      }}
    >
      <link href="https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&display=swap" rel="stylesheet" />

      <SafariAdvisoryBanner />

      <ModuleToolbar onAdd={addModule} midi={midi} onMidi={toggleMidi} voices={voices} onVoices={changeVoices} morphs={morphs} onMorph={moveMorph} />

      <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
      {/* Side panel */}
      <div
        style={{
          width: 220,
          background: "#141416",
          borderRight: "1px solid #222",
          display: "flex",
          flexDirection: "column",
          overflow: "auto",
          flexShrink: 0,
        }}
      >
        {/* Logo */}
        <div
          style={{
            padding: "14px 12px 8px",
            borderBottom: "1px solid #222",
          }}
        >
          <div style={{ fontSize: 17, letterSpacing: 3, color: "#bbb", textTransform: "uppercase" }}>bored</div>
          <div style={{ fontSize: 25, fontWeight: 500, color: "#f55", letterSpacing: 1 }}>modular</div>
          <div style={{ fontSize: 15, color: "#bbb", marginTop: 2 }}>v0.1</div>
        </div>

        {/* Keeps the rest at the bottom */}
        <div style={{ flex: 1 }} />

        {/* Patches */}
        <div style={{ padding: "8px 10px", borderTop: "1px solid #222" }}>
          <div style={{ fontSize: 17, color: "#bbb", textTransform: "uppercase", letterSpacing: 2, marginBottom: 6 }}>
            Patches
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
            {[
              { label: "Save", action: savePatch },
              { label: "Load", action: loadPatch },
              { label: "Export", action: exportPatch },
              { label: "Import", action: () => fileInputRef.current?.click() },
              // Nothing to lose on an empty canvas, so skip the dialog there.
              { label: "Clear", action: () => { if (modules.length) setConfirmClear(true); }, span2: true },
            ].map((btn) => (
              <div
                key={btn.label}
                onClick={btn.action}
                style={{
                  padding: "5px 0",
                  textAlign: "center",
                  background: "#222",
                  borderRadius: 3,
                  cursor: "pointer",
                  fontSize: 15,
                  color: "#ddd",
                  border: "1px solid #333",
                  ...(btn.span2 ? { gridColumn: "1 / -1" } : {}),
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = "#2a2a2e"; e.currentTarget.style.color = "#fff"; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = "#222"; e.currentTarget.style.color = "#ddd"; }}
              >
                {btn.label}
              </div>
            ))}
          </div>
          <input ref={fileInputRef} type="file" accept=".json,.pch" style={{ display: "none" }} onChange={importPatch} />
          {patchMsg && (
            <div style={{ fontSize: 15, color: "#6c6", textAlign: "center", marginTop: 4 }}>{patchMsg}</div>
          )}
        </div>

        {/* Scope & controls */}
        <div style={{ padding: "8px 10px 12px", borderTop: "1px solid #222" }}>
          <div style={{ fontSize: 17, color: "#bbb", textTransform: "uppercase", letterSpacing: 2, marginBottom: 4 }}>
            Scope
          </div>
          <Scope engine={engineRef} />
          <div style={{ marginTop: 8 }}>
            <div
              onMouseDown={(e) => {
                e.preventDefault();
                initAudio();
                setKeyHeld(true);
                engineRef.current.triggerEnvelopes();
              }}
              onMouseUp={() => {
                setKeyHeld(false);
                engineRef.current.releaseEnvelopes();
              }}
              onMouseLeave={() => {
                if (keyHeld) {
                  setKeyHeld(false);
                  engineRef.current.releaseEnvelopes();
                }
              }}
              style={{
                padding: "8px 0",
                textAlign: "center",
                background: keyHeld ? "#e33" : "#222",
                color: keyHeld ? "#fff" : "#ddd",
                borderRadius: 4,
                cursor: "pointer",
                fontSize: 15,
                transition: "all 0.1s",
                border: "1px solid #333",
              }}
            >
              {keyHeld ? "▶ GATE ON" : "GATE (Space / Click)"}
            </div>
          </div>
          <div style={{ marginTop: 8, fontSize: 15, color: "#bbb", lineHeight: 1.5 }}>
            Drag from output (red) to input (blue/yellow) to patch.
            <br />
            Double-click cable to remove.
            <br />
            Shift+drag slider for fine control.
            <br />
            Double-click value to type exact number.
            <br />
            Drag the background to pan.
            <br />
            Right-click a module to grab or delete it.
            <br />
            Pinch or Ctrl+scroll canvas to zoom.
            <br />
            Z / X to shift Keyboard octave.
          </div>
        </div>
      </div>

      {/* Canvas */}
      <svg
        ref={svgRef}
        style={{ flex: 1, cursor: isPanning ? "grabbing" : "default" }}
        onMouseMove={handleMouseMove}
        onMouseDownCapture={refreshSvgRect}
        onMouseDown={handleSvgMouseDown}
        onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; }}
        onDrop={handleModuleDrop}
        onContextMenu={handleContextMenu}
      >
        {/* Grid pattern */}
        <defs>
          <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse" patternTransform={`translate(${view.x} ${view.y}) scale(${scaleOf(view)})`}>
            <circle cx="20" cy="20" r="0.8" fill="#1a1a1e" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#grid)" style={{ cursor: isPanning ? "grabbing" : cableDrag ? "default" : "grab" }} />

        <g data-canvas transform={`translate(${view.x}, ${view.y}) scale(${scaleOf(view)})`}>
          {/* Modules (rendered first, behind cables) */}
          {modules.map((m) => (
            <ModuleNode
              key={m.id}
              moduleState={m}
              engine={engineRef}
              connectedPorts={connectedPortsByModule.get(m.id) || EMPTY_PORT_SET}
              onDragStart={handleDragStart}
              onParamChange={handleParamChange}
              onMuteToggle={handleMuteToggle}
              morphs={morphMarks.get(m.id)}
              overlay={overlay}
            />
          ))}

          {/* Cables (rendered after modules, so they appear in front) */}
          <g pointerEvents="none">
            {cableElements}
          </g>

          {/* Dragging cable */}
          <CableDragPreview cableDrag={cableDrag} mousePosRef={mousePosRef} view={view} />

          {/* Port hit overlay — rendered last so ports are always interactive on top of cables */}
          {portHitOverlay}

          {/* The hovered knob's hit area and arrows (see ModuleNode). React's focus
              listeners make a portal's <g> focusable in Chrome: no focus ring. */}
          <g ref={setOverlay} tabIndex={-1} style={{ outline: "none" }} />
        </g>

        {grabbed && <GrabbedOverlay onDrop={handleMouseUp} />}

        {/* Empty state */}
        {modules.length === 0 && (
          <g textAnchor="middle" fontSize={17} fontFamily="'Pixel Operator', 'DM Mono', monospace">
            <text x="50%" y="50%" fill="#ccc">
              Click a module above to begin patching
            </text>
            <text x="50%" y="50%" dy={32} fill="#fff" style={{ cursor: "pointer" }} data-testid="featured-demo" onClick={() => loadDemo(featuredDemo)}>
              ▶ Play the featured demo: Polyphonic Drift
            </text>
            <text x="50%" y="50%" dy={64} fill="#fff" style={{ cursor: "pointer" }} data-testid="vowel-demo" onClick={() => loadDemo(vowelDemo)}>
              ▶ Try the new filters: Vowel Glide
            </text>
          </g>
        )}

        {placing && <PlacingOverlay type={placing} mousePosRef={mousePosRef} scale={scaleOf(view)} onPlace={placeModule} />}
      </svg>

      </div>

      {moduleMenu && (
        <ItemMenu
          key={`${moduleMenu.id},${moduleMenu.x},${moduleMenu.y}`}
          at={moduleMenu}
          label="Module"
          items={[
            { text: "Grab", onPick: grabModule },
            { text: "Delete", onPick: () => { setModuleMenu(null); removeModule(moduleMenu.id); } },
          ]}
          onClose={closeMenu}
        />
      )}
      {menuAt && <ModuleMenu key={`${menuAt.x},${menuAt.y}`} at={menuAt} onPick={handleMenuPick} onClose={closeMenu} />}

      {report && <ImportReport report={report} onClose={() => setReport(null)} />}

      {/* Zoom the canvas */}
      <div
        style={{
          position: "fixed",
          right: 14,
          bottom: 14,
          display: "flex",
          background: "#222",
          border: "1px solid #444",
          borderRadius: 4,
        }}
      >
        {[
          { name: "Zoom out", text: "−", zoom: stepZoom(view.zoom, -1), off: view.zoom <= MIN_ZOOM },
          { name: "Reset zoom to 100%", text: `${Math.round(view.zoom * 100)}%`, zoom: 1, wide: true },
          { name: "Zoom in", text: "+", zoom: stepZoom(view.zoom, 1), off: view.zoom >= MAX_ZOOM },
        ].map((b) => (
          <button
            key={b.name}
            type="button"
            aria-label={b.name}
            title={b.name}
            disabled={b.off}
            onMouseDown={(e) => e.preventDefault()} // keep Space on the gate
            onClick={() => zoomTo(b.zoom)}
            style={{
              width: b.wide ? 64 : 40,
              height: 36,
              padding: 0,
              background: "transparent",
              border: "none",
              color: b.off ? "#555" : "#ddd",
              cursor: b.off ? "default" : "pointer",
              fontFamily: "inherit",
              fontSize: b.wide ? 17 : 25,
            }}
          >
            {b.text}
          </button>
        ))}
      </div>

      {/* Clear-canvas confirmation — backdrop click or Escape cancels */}
      {confirmClear && (
        <div
          onMouseDown={() => setConfirmClear(false)}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.6)",
            zIndex: 1001,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <div
            role="alertdialog"
            aria-label="Clear the canvas?"
            onMouseDown={(e) => e.stopPropagation()}
            style={{
              background: "#141416",
              border: "1px solid #333",
              borderRadius: 6,
              padding: "18px 22px",
              width: 300,
              boxShadow: "0 4px 24px rgba(0,0,0,0.6)",
            }}
          >
            <div style={{ fontSize: 17, color: "#ddd", marginBottom: 6 }}>Clear the canvas?</div>
            <div style={{ fontSize: 15, color: "#888", lineHeight: 1.5, marginBottom: 14 }}>
              This removes every module and cable. Are you sure?
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
              <div
                onClick={() => setConfirmClear(false)}
                style={{
                  padding: "6px 0",
                  textAlign: "center",
                  background: "#222",
                  border: "1px solid #333",
                  borderRadius: 3,
                  cursor: "pointer",
                  fontSize: 15,
                  color: "#999",
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = "#2a2a2e"; e.currentTarget.style.color = "#ddd"; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = "#222"; e.currentTarget.style.color = "#999"; }}
              >
                Cancel
              </div>
              <div
                onClick={clearPatch}
                style={{
                  padding: "6px 0",
                  textAlign: "center",
                  background: "#5a1a1a",
                  border: "1px solid #833",
                  borderRadius: 3,
                  cursor: "pointer",
                  fontSize: 15,
                  color: "#e88",
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = "#7a2020"; e.currentTarget.style.color = "#fbb"; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = "#5a1a1a"; e.currentTarget.style.color = "#e88"; }}
              >
                Clear
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
