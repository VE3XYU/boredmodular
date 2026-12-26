// ─── Module layout geometry ─────────────────────────────────────────────────
// Pure functions: where a module's knobs and jacks sit, and how tall it is.
// Rendering, cable endpoints, port hit areas and drop-snap all read from here.

import { MODULE_DEFS } from "./moduleDefs";

const PORT_SIZE = 4;
const PORT_HIT_SIZE = 8;
const MODULE_WIDTH = 220;
const HEADER_H = 22;
const PARAM_ROW_H = 24;
const PARAMS_PAD_BOTTOM = 6;
const PORTS_H_WITH = 44;
const PORTS_H_OUTPUTS_ONLY = 22;
const PORTS_H_NONE = 6;
const PORT_OUTPUT_OFFSET = 10;
const PORT_INPUT_OFFSET = 30;
const PARAM_STRIP_H = 56;
const PARAM_STRIP_LABEL_BAND_H = 12;
const PARAM_STRIP_LABELED_H = PARAM_STRIP_H + PARAM_STRIP_LABEL_BAND_H;

// Knob centres, relative to the top of their row / strip item.
const SINGLE_KNOB_X = 104;
const SINGLE_KNOB_DY = 11;
const STRIP_KNOB_DY = 26;
// Inline jacks. The strip offset is exactly the jack's hit radius plus the
// knob's (8 + 14), the closest the two can sit without stealing clicks.
const SINGLE_JACK_X = 12;
const STRIP_JACK_DX = 22;

// The param whose knob scales this input, or null when it has none.
function getPortControl(def, portName, params) {
  const key = def.portControls?.[portName] || `${portName}Atten`;
  return params && Object.prototype.hasOwnProperty.call(params, key) ? key : null;
}

// Layout geometry depends only on the def and the param KEY SET, both fixed
// for a given params snapshot (a snapshot belongs to exactly one module, whose
// type never changes; edits replace the snapshot object). Cache by snapshot
// identity: this function runs per port per module per render (ports, hit
// overlay, module height, cables), so items deliberately hold param KEYS, not
// param objects — values are read live by the renderer.
//
// Returned coordinates are relative to the bottom of the header:
//   items       rows to render, top to bottom
//   knobs       paramKey → { x, y } knob centre
//   jacks       portName → { x, y, placement } for inputs beside their knob
//   rowJackKnobs paramKeys of strip knobs that have a jack beside them
//   stripInputs inputs with no knob, which stay in the bottom strip
const _paramLayoutCache = new WeakMap();

function buildParamLayout(def, params) {
  const cached = _paramLayoutCache.get(params);
  if (cached) return cached;

  const allInputs = [...(def.inputs || []), ...(def.modInputs || [])];
  const portByControl = new Map();
  const stripInputs = [];
  allInputs.forEach((port) => {
    const control = getPortControl(def, port, params);
    if (control) portByControl.set(control, port);
    else stripInputs.push(port);
  });

  const items = [];
  const knobs = new Map();
  const jacks = new Map();
  const rowJackKnobs = new Set();
  const paramRowMap = new Map();
  (def.paramRows || []).forEach((r) => r.knobs.forEach((k) => paramRowMap.set(k, r)));

  const seen = new Set();
  let y = 4;
  Object.keys(params || {}).forEach((key) => {
    if (seen.has(key)) return;
    if (paramRowMap.has(key)) {
      const row = paramRowMap.get(key);
      const labeled = !!row.label;
      items.push({ kind: "row", row, y, labeled });
      const slot = MODULE_WIDTH / row.knobs.length;
      const knobY = y + STRIP_KNOB_DY + (labeled ? PARAM_STRIP_LABEL_BAND_H : 0);
      row.knobs.forEach((k, i) => {
        seen.add(k);
        const x = i * slot + slot / 2;
        knobs.set(k, { x, y: knobY });
        const port = portByControl.get(k);
        if (port) {
          jacks.set(port, { x: x - STRIP_JACK_DX, y: knobY, placement: "row" });
          rowJackKnobs.add(k);
        }
      });
      y += labeled ? PARAM_STRIP_LABELED_H : PARAM_STRIP_H;
    } else {
      const port = portByControl.get(key);
      const knobY = y + SINGLE_KNOB_DY;
      items.push({ kind: "single", key, y, hasJack: !!port });
      knobs.set(key, { x: SINGLE_KNOB_X, y: knobY });
      if (port) jacks.set(port, { x: SINGLE_JACK_X, y: knobY, placement: "single" });
      seen.add(key);
      y += PARAM_ROW_H;
    }
  });
  const totalH = y - 4 + PARAMS_PAD_BOTTOM;
  const layout = { items, totalH, knobs, jacks, rowJackKnobs, stripInputs };
  if (params) _paramLayoutCache.set(params, layout);
  return layout;
}

// Knob centre relative to the bottom of the header.
function getKnobCentre(def, params, key) {
  return buildParamLayout(def, params).knobs.get(key);
}

// Jack centre in canvas space.
function getPortPosition(moduleState, portName, isOutput) {
  const def = MODULE_DEFS[moduleState.type];
  const layout = buildParamLayout(def, moduleState.params);

  const jack = isOutput ? null : layout.jacks.get(portName);
  if (jack) return { x: moduleState.x + jack.x, y: moduleState.y + HEADER_H + jack.y };

  const list = isOutput ? def.outputs || [] : layout.stripInputs;
  const idx = list.indexOf(portName);
  const customH = def.customUIHeight || 0;
  const baseY = HEADER_H + layout.totalH + customH;
  // With no strip inputs the strip is one row tall, so nothing may sit lower.
  const inputOffset = layout.stripInputs.length ? PORT_INPUT_OFFSET : PORT_OUTPUT_OFFSET;
  const y = moduleState.y + baseY + (isOutput ? PORT_OUTPUT_OFFSET : inputOffset);

  // Port not in MODULE_DEFS — engine may have accepted it via a legacy input
  // alias that doesn't exist in modInputs, leaving the cable rendered to
  // canvas (0,0) and pinned to the top-left. Anchor to the module's port
  // row centre so the cable at least visibly attaches to the right module,
  // and warn so a stale connection is debuggable.
  if (idx === -1) {
    if (typeof console !== "undefined" && console.warn) {
      console.warn(`getPortPosition: ${moduleState.type}.${portName} (${isOutput ? "output" : "input"}) not in MODULE_DEFS; cable will anchor to module centre.`);
    }
    return { x: moduleState.x + MODULE_WIDTH / 2, y };
  }

  const spacing = MODULE_WIDTH / (list.length + 1);
  return { x: moduleState.x + spacing * (idx + 1), y };
}

function getModuleHeight(type, params) {
  const def = MODULE_DEFS[type];
  const layout = buildParamLayout(def, params);
  let portsH = PORTS_H_NONE;
  if (layout.stripInputs.length) portsH = PORTS_H_WITH;
  else if ((def.outputs || []).length) portsH = PORTS_H_OUTPUTS_ONLY;
  return HEADER_H + layout.totalH + (def.customUIHeight || 0) + portsH;
}

export {
  HEADER_H,
  MODULE_WIDTH,
  PARAM_ROW_H,
  PARAM_STRIP_LABELED_H,
  PARAM_STRIP_LABEL_BAND_H,
  PARAMS_PAD_BOTTOM,
  PORT_HIT_SIZE,
  PORT_SIZE,
  buildParamLayout,
  getKnobCentre,
  getModuleHeight,
  getPortControl,
  getPortPosition,
};
