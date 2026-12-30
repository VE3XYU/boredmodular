import { renderToStaticMarkup } from "react-dom/server";
import AudioEngine from "./AudioEngine";
import { MODULE_DEFS, getPortSignalType } from "./moduleDefs";
import { PanelFace, PanelGraph, lightColor } from "./PanelControls";
import { PANELS, formatParam, isWholeParam, knobPosition, resolvePitch, shownValue, stepKnob, stepRatio, storedValue } from "./modulePanels";
import {
  LABEL_FONT,
  LAYOUT_VERSION,
  MODULE_WIDTH,
  PORT_HIT_SIZE,
  TITLE_FONT,
  getEditBox,
  getKnobArrowBox,
  getModuleHeight,
  getModuleLayout,
  getPortPosition,
  migratePosition,
  sliderAsKnob,
} from "./moduleLayout";

// Layout depends on each module's real param keys, which only exist once the
// engine builds it. Stand in for Web Audio with nodes that accept any call.
// AudioParams must lack connect(): that is how _autoAddAttenuators tells an
// unwrapped param from a port that already runs through a GainNode.
const AUDIO_PARAMS = new Set(["frequency", "detune", "gain", "Q", "offset", "pan", "delayTime"]);

const stubParam = () => ({
  value: 0,
  setValueAtTime() {},
  setTargetAtTime() {},
  linearRampToValueAtTime() {},
  cancelScheduledValues() {},
});

function stubNode() {
  const props = { sampleRate: 8, currentTime: 0, parameters: { get: stubParam } };
  return new Proxy(function () {}, {
    get(_, key) {
      if (key === "then") return undefined;
      if (key === "getChannelData") return () => new Float32Array(8);
      if (!(key in props)) props[key] = AUDIO_PARAMS.has(key) ? stubParam() : stubNode();
      return props[key];
    },
    set(_, key, value) {
      props[key] = value;
      return true;
    },
    apply: () => stubNode(),
  });
}

const states = {};

beforeAll(async () => {
  global.AudioWorkletNode = function () {
    return stubNode();
  };
  const engine = new AudioEngine();
  engine.ctx = stubNode();
  for (const type of Object.keys(MODULE_DEFS)) {
    const mod = await engine.createModule(type, type);
    states[type] = { id: type, type, x: 100, y: 200, params: { ...mod.params } };
  }
});

const TYPES = Object.keys(MODULE_DEFS);
const inputsOf = (type) => [...MODULE_DEFS[type].inputs, ...MODULE_DEFS[type].modInputs];
const portsOf = (type) => [
  ...inputsOf(type).map((name) => ({ name, isOutput: false })),
  ...MODULE_DEFS[type].outputs.map((name) => ({ name, isOutput: true })),
];

const layoutOf = (type) => getModuleLayout(type, states[type].params);
const inside = (r, h) => r.x >= 0 && r.y >= 0 && r.x + r.w <= MODULE_WIDTH && r.y + r.h <= h;
const rectHitsCircle = (r, c, rad) =>
  Math.hypot(c.x - Math.max(r.x, Math.min(c.x, r.x + r.w)), c.y - Math.max(r.y, Math.min(c.y, r.y + r.h))) < rad;

test.each(TYPES)("%s has a panel whose height is a whole number of 15px units", (type) => {
  expect(PANELS[type]).toBeDefined();
  expect(PANELS[type].h % 15).toBe(0);
});

test.each(TYPES)("%s: the printed panel draws", (type) => {
  const svg = renderToStaticMarkup(<PanelFace layout={layoutOf(type)} color="#fff" />);
  expect(svg).toContain(`>${PANELS[type].title}<`);
  expect(svg).not.toMatch(/undefined|NaN/);
});

test.each(TYPES)("%s: the panel names only real ports and params", (type) => {
  const { ports = {}, knobs = {}, lcds = {}, sliders = {}, buttons = [], arrows = [], presets = [] } = PANELS[type];
  const real = new Set(portsOf(type).map((p) => p.name));
  Object.keys(ports).forEach((p) => expect([p, real.has(p)]).toEqual([p, true]));
  const keys = [...Object.keys(knobs), ...Object.keys(lcds), ...Object.keys(sliders), ...buttons.map((b) => b.key), ...arrows.map((a) => a.key), ...presets.flatMap((p) => Object.keys(p.values))];
  keys.forEach((k) => expect([k, k in states[type].params]).toEqual([k, true]));
  buttons.forEach((b) => {
    const { options } = states[type].params[b.key];
    (b.toggle || [b.value]).forEach((v) => expect(options).toContain(v));
  });
});

test.each(TYPES)("%s: every param can be reached and every option chosen", (type) => {
  const l = layoutOf(type);
  Object.entries(states[type].params).forEach(([key, p]) => {
    if (!p.options) {
      expect([key, l.knobs.has(key) || l.lcds.has(key) || l.sliders.has(key)]).toEqual([key, true]);
      return;
    }
    if (l.selects.has(key) || Object.values(l.panel.units || {}).includes(key)) return; // a display switches its unit
    const offered = l.panel.buttons.filter((b) => b.key === key).flatMap((b) => b.toggle || [b.value]);
    expect([key, [...offered].sort()]).toEqual([key, [...p.options].sort()]);
  });
});

test.each(TYPES)("%s: jacks, knobs and buttons stay on the module and never overlap", (type) => {
  const m = states[type];
  const l = layoutOf(type);
  const jacks = portsOf(type).map(({ name, isOutput }) => {
    const p = getPortPosition(m, name, isOutput);
    return { name, x: p.x - m.x, y: p.y - m.y };
  });
  const knobs = [...l.knobs].map(([key, k]) => ({ key, ...k }));
  const rects = [
    ...l.panel.buttons.map((b) => ({ name: b.value || b.key, ...b })),
    ...l.panel.arrows.map((a) => ({ name: `arrows ${a.key}`, ...a })),
    ...[...l.lcds].map(([key, r]) => ({ name: `lcd ${key}`, ...r })),
    ...[...l.selects].map(([key, r]) => ({ name: `select ${key}`, ...r })),
    ...[...l.sliders].map(([key, r]) => ({ name: `slider ${key}`, ...r })),
    ...l.panel.presets.map((p) => ({ name: `preset ${p.text}`, ...p })),
    ...[l.panel.light, l.panel.rateLight, l.panel.gateLight].filter(Boolean).map(([x, y]) => ({ name: "light", x: x - 3, y: y - 3, w: 6, h: 6 })),
    { name: "mute", ...l.mute },
    { name: "close", ...l.close },
  ];
  jacks.forEach((a, i) => {
    expect(inside({ x: a.x - PORT_HIT_SIZE, y: a.y - PORT_HIT_SIZE, w: PORT_HIT_SIZE * 2, h: PORT_HIT_SIZE * 2 }, l.h)).toBe(true);
    jacks.slice(i + 1).forEach((b) => {
      const clear = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) >= PORT_HIT_SIZE * 2;
      expect([a.name, b.name, clear]).toEqual([a.name, b.name, true]);
    });
    knobs.forEach((k) => {
      const clear = Math.hypot(a.x - k.x, a.y - k.y) >= PORT_HIT_SIZE + k.r + 2;
      expect([a.name, k.key, clear]).toEqual([a.name, k.key, true]);
    });
    rects.forEach((r) => expect([a.name, r.name, rectHitsCircle(r, a, PORT_HIT_SIZE - 0.5)]).toEqual([a.name, r.name, false]));
  });
  knobs.forEach((k, i) => {
    expect(inside({ x: k.x - k.r, y: k.y - k.r, w: k.r * 2, h: k.r * 2 }, l.h)).toBe(true);
    knobs.slice(i + 1).forEach((o) => {
      expect([k.key, o.key, Math.hypot(k.x - o.x, k.y - o.y) >= k.r + o.r + 2]).toEqual([k.key, o.key, true]);
    });
    rects.forEach((r) => expect([k.key, r.name, rectHitsCircle(r, k, k.r)]).toEqual([k.key, r.name, false]));
  });
  rects.forEach((r, i) => {
    expect([r.name, inside(r, l.h)]).toEqual([r.name, true]);
    rects.slice(i + 1).forEach((o) => {
      const hit = r.x < o.x + o.w && o.x < r.x + r.w && r.y < o.y + o.h && o.y < r.y + r.h;
      expect([r.name, o.name, hit]).toEqual([r.name, o.name, false]);
    });
  });
});

test.each(TYPES)("%s: a two-digit number, mute and remove leave the printed labels clear", (type) => {
  const l = layoutOf(type);
  const labels = l.panel.labels.map(([text, x, y, anchor = "middle"]) => {
    const w = text.length * LABEL_FONT * (7 / 16);
    return { name: text, x: anchor === "middle" ? x - w / 2 : anchor === "end" ? x - w : x, y: y - 7, w, h: 7 };
  });
  const title = { name: "title", x: 4, y: 3, w: (l.panel.title.length + 2) * TITLE_FONT * (7 / 16), h: 9 };
  // The × itself, smaller than the area that takes the click.
  const cross = { name: "close", x: l.close.x + l.close.w / 2 - 3, y: l.close.y + 2, w: 6, h: 7 };
  [title, { name: "mute", ...l.mute }, cross].forEach((r) => {
    labels.forEach((o) => {
      const hit = r.x < o.x + o.w && o.x < r.x + r.w && r.y < o.y + o.h && o.y < r.y + r.h;
      expect([r.name, o.name, hit]).toEqual([r.name, o.name, false]);
    });
  });
  expect(title.x + title.w).toBeLessThanOrEqual(Math.min(...[l.mute, l.close].filter((r) => r.y < 8).map((r) => r.x), MODULE_WIDTH));
});

// Jack hit areas are drawn above everything, so one over the box would take the click.
test.each(TYPES)("%s: the typed-value box is clear of every jack", (type) => {
  const m = states[type];
  const l = layoutOf(type);
  [...l.knobs.keys(), ...l.lcds.keys(), ...l.sliders.keys()].forEach((key) => {
    const box = getEditBox(l, key);
    expect([key, inside(box, l.h)]).toEqual([key, true]);
    portsOf(type).forEach(({ name, isOutput }) => {
      const p = getPortPosition(m, name, isOutput);
      const hit = rectHitsCircle(box, { x: p.x - m.x, y: p.y - m.y }, PORT_HIT_SIZE);
      expect([key, name, hit]).toEqual([key, name, false]);
    });
  });
});

test.each([
  ["OscA", "Pitch1", "Pitch1Atten"],
  ["OscA", "FmMod", "fmDepth"],
  ["OscA", "PWMod", "pwModDepth"],
  ["OscSlvB", "PwMod", "PwModAtten"],
  ["OscSlvFM", "FMB", "fmDepth"],
  ["OscSineBank", "AM3", "level3"],
  ["FilterC", "FreqMod", "FreqModAtten"],
  ["FilterE", "ResMod", "ResModAtten"],
  ["LFO", "RateMod", "RateModAtten"],
  ["LFOA", "RateMod", "RateModAtten"],
  ["LFOB", "PwMod", "PwModAtten"],
  ["Mixer3", "In2", "level2"],
  ["Clip", "ClipMod", "ClipModAtten"],
  ["FilterD", "FreqMod", "FreqModAtten"],
  ["FilterF", "FreqMod2", "FreqMod2Atten"],
  ["VocalFilter", "VowelMod", "VowelModAtten"],
  ["RingMod", "DepthMod", "DepthModAtten"],
  ["ModEnv", "ReleaseMod", "ReleaseModAtten"],
  ["AHDEnv", "HoldMod", "HoldModAtten"],
])("%s.%s sits just left of its %s knob", (type, port, key) => {
  const m = states[type];
  const jack = getPortPosition(m, port, false);
  const knob = layoutOf(type).knobs.get(key);
  expect(knob.x - (jack.x - m.x)).toBeGreaterThan(0);
  expect(knob.x - (jack.x - m.x)).toBeLessThanOrEqual(24);
  expect(Math.abs(knob.y - (jack.y - m.y))).toBeLessThanOrEqual(3);
});

// Red in the manual's pictures even though they are modulation inputs.
test.each([
  ["FilterE", "FreqMod1"],
  ["FilterE", "FreqMod2"],
  ["FilterE", "ResMod"],
  ["GainControl", "Ctrl"],
  ["XFade", "FadeMod"],
  ["Panner", "PanMod"],
  ["Clip", "ClipMod"],
  ["WaveWrapper", "WrapMod"],
  ["RingMod", "DepthMod"],
])("%s.%s is an audio-coloured jack", (type, port) => {
  expect(getPortSignalType(port, "modInput", type)).toBe("audio");
});

test("Overdrive's modulation jack is the blue one", () => {
  expect(getPortSignalType("DriveMod", "modInput", "Overdrive")).toBe("control");
});

test("a jack is linked to the attenuator beside it", () => {
  expect(layoutOf("OscA").links).toHaveLength(4); // Pitch, Pitch, FMA, PWidth
  expect(layoutOf("Mixer3").links).toHaveLength(3);
  expect(layoutOf("Mixer8").links).toHaveLength(0);
  expect(layoutOf("Switch4to1").links).toHaveLength(4);
  expect(layoutOf("Switch1to4").links).toHaveLength(1);
});

test("controls the reference panel lacks go in a strip below it", () => {
  const l = layoutOf("OscA");
  expect(l.h).toBeGreaterThan(PANELS.OscA.h);
  expect(l.knobs.get("level").y).toBeGreaterThan(PANELS.OscA.h);
  expect(getModuleHeight("Mixer3", states.Mixer3.params)).toBe(PANELS.Mixer3.h);
});

test("the pitch display includes coarse and fine", () => {
  const p = { frequency: { value: 220 }, coarse: { value: 12 }, fine: { value: 0 } };
  expect(resolvePitch(p)).toBeCloseTo(440);
  expect(resolvePitch({ ...p, coarse: { value: 0 }, fine: { value: 100 } })).toBeCloseTo(233.08, 1);
});

// The manual pictures LevMult at 64 and LevAdd at 32, both with Uni pressed and
// the knob at 12 o'clock.
test.each([
  ["LevMult", "gain", "64", "1"],
  ["LevAdd", "offset", "32", "0"],
])("%s reads its knob on the scale Uni selects", (type, key, uni, bipolar) => {
  const { params } = states[type];
  const read = (p) => formatParam(type, key, shownValue(key, p));
  expect(read(params)).toBe(uni);
  expect(read({ ...params, unipolar: { ...params.unipolar, value: "off" } })).toBe(bipolar);
  const typed = { ...params, [key]: { ...params[key], value: storedValue(key, 10, params) } };
  expect(read(typed)).toBe("10");
});

test.each([
  [1, 1, 2],
  [1, -1, 0.5],
  [0.5, 1, 1],
  [0.5, -1, 1 / 3],
  [1.5, 1, 2],
  [1.5, -1, 1],
  [32, 1, 32],
  [1 / 32, -1, 1 / 32],
])("partials step from %s by %s to %s", (from, dir, to) => {
  expect(stepRatio(from, dir)).toBeCloseTo(to);
});

test("params shown as whole numbers are held as whole numbers", () => {
  ["steps", "octave", "baseOctave", "octShift"].forEach((k) => expect([k, isWholeParam(k)]).toEqual([k, true]));
  ["fine", "level", "frequency", "partials"].forEach((k) => expect([k, isWholeParam(k)]).toEqual([k, false]));
});

test("turning a knob does not rebuild the layout", () => {
  const { params } = states.OscA;
  const turned = { ...params, fine: { ...params.fine, value: 20 } };
  expect(getModuleLayout("OscA", turned)).toBe(getModuleLayout("OscA", params));
});

// Module heights before the panels, when patches carried no layoutVersion.
const OLD_WIDTH = 220;
const OLD_HEIGHTS = {
  OscA: 348,
  OscB: 282,
  OscC: 256,
  Noise: 98,
  DrumSynth: 488,
  FormantOsc: 266,
  MasterOsc: 190,
  OscSlvA: 216,
  OscSlvB: 216,
  OscSlvC: 192,
  OscSlvD: 192,
  OscSlvE: 192,
  OscSlvFM: 216,
  OscSineBank: 432,
  SpectralOsc: 314,
  PercOsc: 240,
  FilterC: 200,
  FilterE: 272,
  ADSREnv: 200,
  LFO: 122,
  LFOA: 216,
  ClkGen: 98,
  RandomGen: 122,
  PortamentoA: 120,
  EventSeq: 166,
  CtrlSeq: 176,
  NoteSeqA: 196,
  NoteSeqB: 240,
  Amplifier: 96,
  GainControl: 120,
  Mixer3: 122,
  Mixer8: 162,
  XFade: 96,
  Panner: 120,
  Delay: 128,
  ShortDelay: 152,
  Chorus: 128,
  Shaper: 152,
  Keyboard: 129,
  Output: 96,
};

test("modules that did not overlap in an old patch do not overlap after migration", () => {
  for (const type of Object.keys(OLD_HEIGHTS)) {
    const top = migratePosition({ x: 0, y: 0 }, undefined);
    const below = migratePosition({ x: 0, y: OLD_HEIGHTS[type] }, undefined);
    expect([type, below.y - top.y >= getModuleHeight(type, states[type].params)]).toEqual([type, true]);
  }
  expect(migratePosition({ x: OLD_WIDTH, y: 0 }, undefined).x).toBeGreaterThanOrEqual(MODULE_WIDTH);
});

test("a patch saved with the current layout keeps its positions", () => {
  expect(migratePosition({ x: 270, y: 90 }, LAYOUT_VERSION)).toEqual({ x: 270, y: 90 });
});

test("an unknown port still anchors to the module", () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  const m = states.FilterE;
  const p = getPortPosition(m, "Gone", false);
  expect(p.x).toBe(m.x + MODULE_WIDTH / 2);
  expect(p.y).toBeLessThan(m.y + getModuleHeight("FilterE", m.params));
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
});

test("a Quantizer reads Off above 12 bits", () => {
  expect(formatParam("Quantizer", "bits", states.Quantizer.params.bits.value)).toBe("Off");
  expect([12, 7, 1].map((v) => formatParam("Quantizer", "bits", v))).toEqual(["12", "7", "1"]);
  expect([states.Quantizer.params.bits.min, isWholeParam("bits")]).toEqual([1, true]);
});

// ─── Transfer graphs ────────────────────────────────────────────────────────

// The graph's line in units: input -1..1 across, output -1..1 up.
function graphPoints(type, values) {
  const params = { ...states[type].params };
  Object.entries(values).forEach(([key, value]) => (params[key] = { ...params[key], value }));
  const { graph } = PANELS[type];
  const svg = renderToStaticMarkup(<PanelGraph {...graph} params={params} />);
  const line = svg.match(/<path d="M([^"]*)" stroke="#8df59a"/)[1];
  return line.split("L").map((pt) => {
    const [px, py] = pt.split(" ").map(Number);
    return [((px - graph.x - 1) / (graph.w - 2)) * 2 - 1, 1 - ((py - graph.y - 1) / (graph.h - 2)) * 2];
  });
}
const heightAt = (points, x) => {
  const i = Math.max(1, points.findIndex((p) => p[0] >= x - 1e-9));
  const [[x0, y0], [x1, y1]] = [points[i - 1], points[i]];
  return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
};

test.each([
  ["Clip", { clip: 0.5 }, [[-1, -1], [-0.5, -0.5], [0.25, 0.25], [0.5, 0.5], [1, 0.5]]],
  ["Clip", { clip: 0.5, sym: "on" }, [[-1, -0.5], [-0.25, -0.25], [1, 0.5]]],
  ["Overdrive", { overdrive: 0 }, [[-1, -1], [0.5, 0.5], [1, 1]]],
  ["Overdrive", { overdrive: 1 }, [[-1, -1], [-0.2, -1], [0, 0], [0.2, 1]]],
  ["WaveWrapper", { wrap: 0 }, [[-1, -1], [0.5, 0.5], [1, 1]]],
  ["WaveWrapper", { wrap: 0.5 }, [[-1, -1], [-1 / 9, -1], [0, 0], [1 / 9, 1], [3 / 9, -1], [1, 1]]],
])("%s with %j draws its transfer curve", (type, values, expected) => {
  const points = graphPoints(type, values);
  expect(points[0][0]).toBeCloseTo(-1, 1);
  expect(points[points.length - 1][0]).toBeCloseTo(1, 1);
  expected.forEach(([x, y]) => expect([x, Math.abs(heightAt(points, x) - y) < 0.06]).toEqual([x, true]));
});

// ─── Envelope graphs ────────────────────────────────────────────────────────

const drawn = (type, values = {}) => {
  const params = { ...states[type].params };
  Object.entries(values).forEach(([key, value]) => (params[key] = { ...params[key], value }));
  return renderToStaticMarkup(<PanelGraph {...PANELS[type].graph} params={params} />);
};

test.each(["ADSREnv", "ADEnv", "ModEnv", "AHDEnv", "MultiEnv"])("%s draws its curve inside the graph", (type) => {
  const { x, y, w, h } = PANELS[type].graph;
  [{}, { attack: 45, hold: 45, decay: 45, release: 45, t1: 45, t2: 45, t3: 45, t4: 45, t5: 45 }].forEach((values) => {
    const real = Object.fromEntries(Object.entries(values).filter(([key]) => key in states[type].params));
    const points = drawn(type, real).match(/M([^"]*)" stroke="#8df59a"/)[1].split("L").map((p) => p.split(" ").map(Number));
    points.forEach(([px, py]) => {
      expect(px >= x && px <= x + w).toBe(true);
      expect(py >= y && py <= y + h).toBe(true);
    });
    expect(points[points.length - 1][0]).toBeCloseTo(x + w - 1, 0);
  });
});

test("only the part that waits for the gate is drawn in yellow", () => {
  const yellow = (svg) => svg.includes("data-held");
  expect(["ADSREnv", "ModEnv", "MultiEnv", "ADEnv", "AHDEnv"].map((t) => yellow(drawn(t)))).toEqual([true, true, true, false, false]);
  expect(yellow(drawn("MultiEnv", { sustainAt: 0 }))).toBe(false);
});

test("an inverted envelope is drawn upside down", () => {
  const top = (svg) => Number(svg.match(/data-held="true" d="M\S+ ([\d.]+)/)[1]);
  const { y, h } = PANELS.ADSREnv.graph;
  expect(top(drawn("ADSREnv")) + top(drawn("ADSREnv", { invert: "on" }))).toBeCloseTo(2 * y + h, 0);
});

// ─── Arrows under a hovered knob (manual v3.0, page 27) ─────────────────────

test.each(TYPES)("%s: the arrows under a knob touch it and cover no jack or other knob", (type) => {
  const { knobs, ports } = layoutOf(type);
  knobs.forEach((k, key) => {
    const box = getKnobArrowBox(k);
    expect(box.y).toBeGreaterThan(k.y);
    expect(box.y).toBeLessThan(k.y + k.r);
    const hit = [
      ...[...ports].filter(([, j]) => rectHitsCircle(box, j, PORT_HIT_SIZE)).map(([name]) => name),
      ...[...knobs].filter(([other, o]) => other !== key && rectHitsCircle(box, o, o.r - 1)).map(([other]) => other),
    ];
    expect([key, hit]).toEqual([key, []]);
  });
});

test.each(TYPES)("%s: an arrow click moves every knob, by about a hundredth of its travel at most", (type) => {
  const { params } = states[type];
  layoutOf(type).knobs.forEach((_, key) => {
    const { min, max } = params[key];
    // These count in semitones, cents or whole numbers, however wide the range.
    const byUnit = /^(coarse|detune|fine\d?|tune\d|gain|offset|span|partialRange|[lr]Gain)$/.test(key);
    [0.1, 0.5, 0.9].forEach((at) => {
      const { taper } = params[key];
      const value = min + (max - min) * at;
      const travel = (v) => knobPosition({ min, max, taper, value: v });
      const from = { ...params, [key]: { ...params[key], value } };
      const up = stepKnob(type, key, from, 1);
      const down = stepKnob(type, key, from, -1);
      expect([key, up > value, down < value]).toEqual([key, true, true]);
      if (!byUnit) expect(Math.max(travel(up) - travel(value), travel(value) - travel(down))).toBeLessThanOrEqual(1 / 98 + 1e-9);
    });
  });
});

test("arrow steps are the units a control counts in", () => {
  const step = (type, key, value, dir, extra) =>
    stepKnob(type, key, { ...states[type].params, [key]: { ...states[type].params[key], value }, ...extra }, dir);
  expect(step("OscB", "coarse", 0, -1)).toBe(-1); // a semitone
  expect(step("OscB", "coarse", -11.6, 1)).toBe(-11);
  expect(step("OscA", "fine", 0, 1)).toBe(1); // a cent
  expect(step("OscA", "level", 0.56, 1)).toBe(0.57);
  expect(step("OscA", "level", 0.853, -1)).toBe(0.85);
  expect(step("FilterE", "frequency", 440, 1)).toBeCloseTo(466.2, 0); // a semitone
  expect(step("FilterE", "frequency", 10000, 1) - 10000).toBeCloseTo((15800 - 10) / 140); // no more than a pixel of dragging
  expect(step("OscSineBank", "tune1", 1, 1)).toBeCloseTo(Math.pow(2, 1 / 12)); // a semitone
  // Uni mode reads 0..127 over the same travel: one step is one of those.
  const uni = { unipolar: { value: "on" } };
  const next = step("LevMult", "gain", 1, 1, uni);
  expect(shownValue("gain", { gain: { ...states.LevMult.params.gain, value: next }, ...uni })).toBeCloseTo(65);
});

test("arrow steps stop at the ends of the range", () => {
  TYPES.forEach((type) => {
    const { params } = states[type];
    layoutOf(type).knobs.forEach((_, key) => {
      const { min, max } = params[key];
      const at = (value) => ({ ...params, [key]: { ...params[key], value } });
      expect([type, key, stepKnob(type, key, at(max), 1), stepKnob(type, key, at(min), -1)]).toEqual([type, key, max, min]);
    });
  });
});

// ─── The Filter group's own controls ────────────────────────────────────────

test("the equalizers' input knob sits left of its jack and is linked to it", () => {
  ["EqMid", "EqShelving"].forEach((type) => expect(layoutOf(type).links).toHaveLength(1));
});

test("VocalFilter's jacks are linked to their knobs on whichever side those are", () => {
  expect(layoutOf("VocalFilter").links).toHaveLength(3);
});

test("a vowel is shown by name and FilterF's resonance in units", () => {
  expect([0, 6, 8].map((v) => formatParam("VocalFilter", "vowel1", v))).toEqual(["A", "AA", "OE"]);
  expect(isWholeParam("vowel1")).toBe(true);
  expect(formatParam("FilterF", "resonance", 127)).toBe("127");
});

test("FilterD's keyboard tracking reads Off, Key or a factor", () => {
  expect([0, 1, 1.5].map((v) => formatParam("FilterD", "kbt", v))).toEqual(["Off", "Key", "x1.50"]);
});

test("an equalizer's displays read in dB and octaves", () => {
  expect(formatParam("EqMid", "eqGain", -18)).toBe("-18.0dB");
  expect(formatParam("EqMid", "bandwidth", 1)).toBe("1.00Oct");
});

test("a slider's arrows touch it and cover no jack or button", () => {
  const l = layoutOf("FilterBank");
  expect(l.sliders.size).toBe(14);
  l.sliders.forEach((s) => {
    const box = getKnobArrowBox(sliderAsKnob(s));
    expect(box.y).toBeLessThan(s.y + s.h);
    expect(box.y + box.h).toBeLessThan(Math.min(...[...l.panel.buttons, ...l.panel.presets].map((b) => b.y)));
    l.ports.forEach((j) => expect(rectHitsCircle(box, j, PORT_HIT_SIZE)).toBe(false));
  });
});

test("the output light is green, yellow near the headroom and red past it", () => {
  const [normal, near, over] = [1, 3, 4.1].map(lightColor);
  expect(new Set([normal, near, over]).size).toBe(3);
  expect(lightColor(0)).toBe(normal);
});
