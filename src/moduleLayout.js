// ─── Module layout geometry ─────────────────────────────────────────────────
// Pure functions: where a module's controls and jacks sit, and how tall it is.
// Rendering, cable endpoints, port hit areas and drop-snap all read from here.
// The per-module coordinates live in modulePanels.js.

import { MODULE_DEFS } from "./moduleDefs";
import { ATTEN, PANELS } from "./modulePanels";

const MODULE_WIDTH = 255;
const PORT_SIZE = 6;
const PORT_HIT_SIZE = 6.5; // stacked jacks sit 13 apart

const TITLE_FONT = 13;
const LABEL_FONT = 11;
const STRIP_FONT = 10;
const CHAR_W = 7 / 16; // Pixel Operator's usual advance, per unit of font size

// Strip under the panel, for ports and params the panel does not place.
const STRIP_ROW_H = 20;
const STRIP_KNOB_R = 7;
const STRIP_GAP = 7;
const STRIP_SELECT_W = 40;

const MUTE_W = 13;
const MUTE_H = 12;

const textWidth = (text, size) => text.length * CHAR_W * size;

// Lay the leftovers out left to right, wrapping at the right edge.
function layoutStrip(def, params, panel, top) {
  const knobs = new Map();
  const jacks = new Map();
  const selects = new Map();
  const labels = [];
  const placedKeys = new Set([
    ...Object.keys(panel.knobs || {}),
    ...Object.keys(panel.lcds || {}),
    ...Object.keys(panel.scrolls || {}),
    ...Object.keys(panel.sliders || {}),
    ...(panel.buttons || []).map((b) => b.key),
    ...Object.values(panel.units || {}),
  ]);
  const placedPorts = panel.ports || {};
  let x = STRIP_GAP;
  let row = 0;

  const reserve = (w) => {
    if (x > STRIP_GAP && x + w > MODULE_WIDTH - 4) {
      x = STRIP_GAP;
      row += 1;
    }
    const at = x;
    x += w + STRIP_GAP;
    return { x: at, y: top + row * STRIP_ROW_H + STRIP_ROW_H / 2 };
  };
  const addKnob = (key, text, jack) => {
    const lead = jack ? 2 * PORT_HIT_SIZE + 3 : 0;
    const at = reserve(lead + 2 * STRIP_KNOB_R + 4 + textWidth(text, STRIP_FONT));
    if (jack) jacks.set(jack, { x: at.x + PORT_HIT_SIZE, y: at.y });
    if (key) knobs.set(key, { x: at.x + lead + STRIP_KNOB_R, y: at.y, r: STRIP_KNOB_R });
    labels.push({ text, x: at.x + lead + 2 * STRIP_KNOB_R + 4, y: at.y + 3.5 });
  };

  const isOutput = new Set(def.outputs || []);
  [...(def.inputs || []), ...(def.modInputs || []), ...isOutput].forEach((port) => {
    if (Object.prototype.hasOwnProperty.call(placedPorts, port)) return;
    const atten = `${port}Atten`;
    const hasAtten = !isOutput.has(port) && params[atten] && !placedKeys.has(atten);
    if (hasAtten) placedKeys.add(atten);
    addKnob(hasAtten ? atten : null, port, port);
  });
  Object.entries(params).forEach(([key, p]) => {
    if (placedKeys.has(key)) return;
    const text = p.label || key;
    if (!p.options) {
      addKnob(key, text);
      return;
    }
    const labelW = textWidth(text, STRIP_FONT);
    const at = reserve(labelW + 3 + STRIP_SELECT_W);
    labels.push({ text, x: at.x, y: at.y + 3.5 });
    selects.set(key, { x: at.x + labelW + 3, y: at.y - 7, w: STRIP_SELECT_W, h: 14 });
  });

  let mic = null; // the button; what it says goes beside it
  if (panel.mic) {
    const at = reserve(MODULE_WIDTH - 2 * STRIP_GAP);
    mic = { x: at.x, y: at.y - 7, w: 24, h: 14 };
  }

  const used = labels.length > 0 || mic;
  return { knobs, jacks, selects, labels, mic, h: used ? (row + 1) * STRIP_ROW_H : 0 };
}

const EMPTY_PANEL = { title: "", h: 30 };

// A module's layout depends only on its type and its param KEYS, never on the
// values, so every edit of a module shares one layout object. Look-ups run per
// port per module per render (ports, hit overlay, module height, cables), so
// they go by params snapshot identity first; a snapshot belongs to one module.
//
// Returned coordinates are relative to the module's top left corner:
//   h        full height, strip included
//   ports    portName -> { x, y }
//   knobs    paramKey -> { x, y, r }
//   lcds, selects, sliders   paramKey -> { x, y, w, h }
//   mic      the microphone's button, or null
//   links    bars drawn between a jack and its attenuator
const _bySnapshot = new WeakMap();
const _byShape = new Map();

function getModuleLayout(type, params) {
  const known = params && _bySnapshot.get(params);
  if (known) return known;
  const shape = `${type}|${Object.keys(params || {}).join()}`;
  let layout = _byShape.get(shape);
  if (!layout) {
    layout = buildLayout(type, params || {});
    _byShape.set(shape, layout);
  }
  if (params) _bySnapshot.set(params, layout);
  return layout;
}

function buildLayout(type, params) {
  const def = MODULE_DEFS[type];
  const source = PANELS[type] || EMPTY_PANEL;
  const panel = { buttons: [], arrows: [], labels: [], frames: [], lines: [], fills: [], glyphs: [], edges: [], presets: [], ...source };
  const strip = layoutStrip(def, params, panel, panel.h);

  const ports = new Map(strip.jacks);
  Object.entries(panel.ports || {}).forEach(([name, [x, y]]) => ports.set(name, { x, y }));
  const knobs = new Map(strip.knobs);
  Object.entries(panel.knobs || {}).forEach(([key, [x, y, r]]) => knobs.set(key, { x, y, r }));
  const lcds = new Map();
  Object.entries({ ...panel.lcds, ...panel.scrolls }).forEach(([key, [x, y, w, h]]) => lcds.set(key, { x, y, w, h }));
  const sliders = new Map(Object.entries(panel.sliders || {}).map(([key, [x, y, w, h]]) => [key, { x, y, w, h }]));

  // The manual joins a jack to its attenuator with a short bar.
  const links = [];
  Object.entries(panel.ports || {}).forEach(([port, [jx, jy]]) => {
    const attenFirst = Array.isArray(panel.attenFirst) ? panel.attenFirst.includes(port) : panel.attenFirst;
    Object.values(panel.knobs || {}).forEach(([kx, ky, r]) => {
      const apart = attenFirst ? jx - kx : kx - jx;
      if (r === ATTEN && apart > 0 && apart < 24 && Math.abs(ky - jy) <= 3) {
        links.push({ x: attenFirst ? kx + r : jx + PORT_SIZE, y: jy, w: apart - r - PORT_SIZE });
      }
    });
  });

  // Our own mute button follows the title, except where the panel has an M button
  // of its own. The room is for a number up to 99.
  const mute = panel.mute
    ? { x: panel.mute[0] - MUTE_W / 2, y: panel.mute[1] - MUTE_H / 2, w: MUTE_W, h: MUTE_H }
    : { x: 4 + textWidth(`${panel.title}00`, TITLE_FONT) + 4, y: 2, w: MUTE_W, h: 11 };

  return {
    panel, h: panel.h + strip.h, stripY: panel.h, stripH: strip.h, stripLabels: strip.labels,
    ports, knobs, lcds, sliders, links, selects: strip.selects, mic: strip.mic, mute,
  };
}

const getModuleHeight = (type, params) => getModuleLayout(type, params).h;

// Jack centre in canvas space.
function getPortPosition(moduleState, portName, isOutput) {
  const layout = getModuleLayout(moduleState.type, moduleState.params);
  const def = MODULE_DEFS[moduleState.type];
  const list = isOutput ? def.outputs || [] : [...(def.inputs || []), ...(def.modInputs || [])];
  const at = list.includes(portName) && layout.ports.get(portName);
  if (at) return { x: moduleState.x + at.x, y: moduleState.y + at.y };

  // Port not in MODULE_DEFS: the engine may have accepted it via a legacy
  // input alias. Anchor to the module so the cable at least visibly attaches
  // to the right one, and warn so a stale connection is debuggable.
  if (typeof console !== "undefined" && console.warn) {
    console.warn(`getPortPosition: ${moduleState.type}.${portName} (${isOutput ? "output" : "input"}) not in MODULE_DEFS; cable will anchor to module centre.`);
  }
  return { x: moduleState.x + MODULE_WIDTH / 2, y: moduleState.y + layout.h / 2 };
}

// A knob standing at the foot of a slider: where its arrows go.
const sliderAsKnob = ({ x, y, w, h }) => ({ x: x + w / 2, y: y + h - w / 2, r: w / 2 });

const EDIT_WIDTHS = [36, 30, 27]; // the first that fits
const EDIT_H = 15;

// Where to open the typed-value box for a param. Jack hit areas are drawn above
// every module, so a box under one would lose the click: take the first spot
// around the control that is on the module and clear of every jack.
function getEditBox(layout, key) {
  const lcd = !layout.panel.scrolls?.[key] && layout.lcds.get(key);
  if (lcd) return { ...lcd };
  const k = layout.knobs.get(key) || layout.lcds.get(key) || sliderAsKnob(layout.sliders.get(key));
  const jacks = [...layout.ports.values()];
  const clear = (b) =>
    b.x >= 1 && b.y >= 1 && b.x + b.w <= MODULE_WIDTH - 1 && b.y + b.h <= layout.h - 1 &&
    jacks.every((j) => Math.hypot(j.x - Math.max(b.x, Math.min(j.x, b.x + b.w)), j.y - Math.max(b.y, Math.min(j.y, b.y + b.h))) >= PORT_HIT_SIZE);
  const spots = [];
  for (const dy of [0, -8, 8, -16, 16, -24, 24]) {
    for (const w of EDIT_WIDTHS) {
      for (const dx of [0, 3, -3, 6, -6, 12, -12, 18, -18]) {
        spots.push({ x: k.x - w / 2 + dx, y: k.y - EDIT_H / 2 + dy, w, h: EDIT_H });
      }
    }
  }
  return spots.find(clear) || spots[0];
}

// The arrow buttons under a hovered knob: as wide as the knob and overlapping
// its lower edge, as pictured in the manual (v3.0, page 27).
const KNOB_ARROW_H = 8;
function getKnobArrowBox({ x, y, r }) {
  const w = Math.max(18, 2 * r);
  return { x: x - w / 2, y: y + r - Math.min(4, 0.4 * r), w, h: KNOB_ARROW_H };
}

// ─── Positions in saved patches ─────────────────────────────────────────────
// Before the panels (no layoutVersion) modules were 220 wide and much taller.
// Spread old patches sideways so columns do not overlap, and close them up
// vertically by as much as is safe for every module type.

const LAYOUT_VERSION = 2;
const OLD_X_SCALE = MODULE_WIDTH / 220;
const OLD_Y_SCALE = 0.68;

function migratePosition({ x, y }, version) {
  if (version >= LAYOUT_VERSION) return { x, y };
  return { x: Math.round(x * OLD_X_SCALE), y: Math.round(y * OLD_Y_SCALE) };
}

export {
  LABEL_FONT,
  LAYOUT_VERSION,
  MODULE_WIDTH,
  PORT_HIT_SIZE,
  PORT_SIZE,
  STRIP_FONT,
  TITLE_FONT,
  getEditBox,
  getKnobArrowBox,
  getModuleHeight,
  getModuleLayout,
  getPortPosition,
  migratePosition,
  sliderAsKnob,
};
