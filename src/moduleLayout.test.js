import AudioEngine from "./AudioEngine";
import { MODULE_DEFS } from "./moduleDefs";
import {
  HEADER_H,
  MODULE_WIDTH,
  PORT_HIT_SIZE,
  buildParamLayout,
  getKnobCentre,
  getModuleHeight,
  getPortControl,
  getPortPosition,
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

const KNOB_HIT_R = 14;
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

test.each([
  ["OscA", "Pitch1", "Pitch1Atten"],
  ["OscA", "FmMod", "fmDepth"],
  ["OscA", "PWMod", "pwModDepth"],
  ["OscC", "FMA", "fmDepth"],
  ["OscSlvA", "FMA", "fmDepth"],
  ["OscSlvB", "PwMod", "PwModAtten"],
  ["OscSlvFM", "FMB", "fmDepth"],
  ["OscSineBank", "AM3", "level3"],
  ["Filter", "FreqMod", "FreqModAtten"],
  ["Mixer3", "In2", "level2"],
  ["Mixer8", "In8", "level8"],
  ["OscA", "Sync", null],
  ["OscC", "AM", null],
  ["Filter", "In", null],
  ["ADSREnv", "Gate", null],
])("%s.%s belongs to control %s", (type, port, control) => {
  expect(getPortControl(MODULE_DEFS[type], port, states[type].params)).toBe(control);
});

test("every attenuator param has its jack inline", () => {
  for (const type of TYPES) {
    for (const key of Object.keys(states[type].params)) {
      if (!key.endsWith("Atten")) continue;
      expect([type, getPortControl(MODULE_DEFS[type], key.slice(0, -5), states[type].params)]).toEqual([type, key]);
    }
  }
});

test("every portControls entry names a real input and a real knob", () => {
  for (const type of TYPES) {
    for (const [port, key] of Object.entries(MODULE_DEFS[type].portControls || {})) {
      expect([type, port, inputsOf(type).includes(port)]).toEqual([type, port, true]);
      expect([type, port, getPortControl(MODULE_DEFS[type], port, states[type].params)]).toEqual([type, port, key]);
    }
  }
});

test.each(TYPES)("%s: a jack with a control sits directly left of its knob", (type) => {
  const m = states[type];
  for (const port of inputsOf(type)) {
    const control = getPortControl(MODULE_DEFS[type], port, m.params);
    if (!control) continue;
    const jack = getPortPosition(m, port, false);
    const knob = getKnobCentre(MODULE_DEFS[type], m.params, control);
    expect(jack.y - m.y).toBe(HEADER_H + knob.y);
    expect(jack.x - m.x).toBeLessThan(knob.x);
  }
});

test.each(TYPES)("%s: ports without a control sit in the bottom strip", (type) => {
  const m = states[type];
  const stripTop = HEADER_H + buildParamLayout(MODULE_DEFS[type], m.params).totalH
    + (MODULE_DEFS[type].customUIHeight || 0);
  for (const { name, isOutput } of portsOf(type)) {
    if (!isOutput && getPortControl(MODULE_DEFS[type], name, m.params)) continue;
    expect(getPortPosition(m, name, isOutput).y - m.y).toBeGreaterThan(stripTop);
  }
});

test.each(TYPES)("%s: jacks stay on the module and never overlap a jack or knob", (type) => {
  const m = states[type];
  const def = MODULE_DEFS[type];
  const height = getModuleHeight(type, m.params);
  const spots = portsOf(type).map(({ name, isOutput }) => {
    const p = getPortPosition(m, name, isOutput);
    return { name, x: p.x - m.x, y: p.y - m.y };
  });
  spots.forEach((a, i) => {
    expect(a.x).toBeGreaterThan(4);
    expect(a.x).toBeLessThan(MODULE_WIDTH - 4);
    expect(a.y).toBeLessThan(height - 4);
    spots.slice(i + 1).forEach((b) => {
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(PORT_HIT_SIZE * 2);
    });
    Object.entries(m.params).forEach(([key, p]) => {
      if (p.options) return;
      const k = getKnobCentre(def, m.params, key);
      expect(Math.hypot(a.x - k.x, a.y - HEADER_H - k.y)).toBeGreaterThanOrEqual(PORT_HIT_SIZE + KNOB_HIT_R);
    });
  });
});

test("an unknown port still anchors to the module", () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  const m = states.Filter;
  const p = getPortPosition(m, "Gone", false);
  expect(p.x).toBe(m.x + MODULE_WIDTH / 2);
  expect(p.y).toBeLessThan(m.y + getModuleHeight("Filter", m.params));
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
});
