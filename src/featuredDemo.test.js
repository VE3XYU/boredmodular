import { act } from "react";
import { createRoot } from "react-dom/client";
import AudioEngine from "./AudioEngine";
import BoredModularEmulator from "./BoredModularEmulator";
import { PITCH_VERSION, SIGNAL_VERSION } from "./patchMigration";
import demo from "./demos/polyphonic-drift.json";
import vowelDemo from "./demos/vowel-glide.json";
import gatesDemo from "./demos/open-gates.json";

// Stand in for Web Audio with nodes that accept any call. AudioParams must lack
// connect(), and be instances of AudioParam so their inputs get a knob.
const AUDIO_PARAMS = new Set(["frequency", "detune", "gain", "Q", "offset", "pan", "delayTime"]);

class StubParam {
  value = 0;
  setValueAtTime() {}
  setTargetAtTime() {}
  linearRampToValueAtTime() {}
  cancelScheduledValues() {}
}

function stubNode() {
  const props = { sampleRate: 8, currentTime: 0, state: "running", parameters: { get: () => new StubParam() } };
  return new Proxy(function () {}, {
    get(_, key) {
      if (key === "then") return undefined;
      if (!(key in props)) props[key] = AUDIO_PARAMS.has(key) ? new StubParam() : stubNode();
      return props[key];
    },
    set(_, key, value) {
      props[key] = value;
      return true;
    },
    apply: () => stubNode(),
  });
}

let container, root, connect;

beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  global.AudioParam = StubParam;
  global.AudioWorkletNode = function () { return stubNode(); };
  window.AudioContext = function () { return stubNode(); };
  jest.spyOn(console, "info").mockImplementation(() => {});
  // jsdom has no canvas, so keep the scope from drawing.
  jest.spyOn(window, "requestAnimationFrame").mockReturnValue(0);
  connect = jest.spyOn(AudioEngine.prototype, "connect");
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() => root.render(<BoredModularEmulator />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  jest.restoreAllMocks();
});

const demoLink = () => container.querySelector('[data-testid="featured-demo"]');

test("an empty canvas offers the featured demo, and nothing plays until it is clicked", () => {
  expect(demoLink().textContent).toContain("Polyphonic Drift");
  expect(connect).not.toHaveBeenCalled();
});

test("clicking the featured demo loads every module, makes every cable and starts the clock", async () => {
  await act(async () => {
    demoLink().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

  const engine = connect.mock.contexts?.[0] ?? connect.mock.instances[0];
  expect([...engine.modules.values()].map((m) => m.type)).toEqual(demo.modules.map((m) => m.type));
  expect(connect.mock.results.map((r) => r.value)).toEqual(demo.connections.map(() => true));
  expect([...engine.modules.values()].find((m) => m.type === "ClkGen").params.active.value).toBe("on");
  expect(demoLink()).toBeNull();
});

test.each([["Vowel Glide", "vowel-demo", vowelDemo], ["Open Gates", "gates-demo", gatesDemo]])("another link loads %s, and the links go once a patch is on the canvas", async (name, testId, patch) => {
  const link = () => container.querySelector(`[data-testid="${testId}"]`);
  expect(link().textContent).toContain(name);
  await act(async () => {
    link().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

  const engine = connect.mock.contexts?.[0] ?? connect.mock.instances[0];
  expect([...engine.modules.values()].map((m) => m.type)).toEqual(patch.modules.map((m) => m.type));
  expect(connect.mock.results.map((r) => r.value)).toEqual(patch.connections.map(() => true));
  expect([demoLink(), link()]).toEqual([null, null]);
});

test("a double-click loads the featured demo once", async () => {
  await act(async () => {
    demoLink().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    demoLink().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  expect(connect).toHaveBeenCalledTimes(demo.connections.length);
});

test("a saved patch is marked as having notes that add to the tuning", () => {
  const save = [...container.querySelectorAll("div")].find((d) => !d.children.length && d.textContent === "Save");
  act(() => { save.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  expect(JSON.parse(localStorage.getItem("bored-patch-1"))).toMatchObject({ pitchVersion: PITCH_VERSION, signalVersion: SIGNAL_VERSION });
});

test.each([["Polyphonic Drift", demo], ["Vowel Glide", vowelDemo], ["Open Gates", gatesDemo]])("every setting saved in %s is one the module has", async (_, patch) => {
  const engine = new AudioEngine();
  engine.ctx = stubNode();
  for (const { id, type, params } of patch.modules) {
    const mod = await engine.createModule(id, type);
    expect([type, Object.keys(params).filter((k) => !(k in mod.params))]).toEqual([type, []]);
  }
});

test("the featured demo's bass oscillator sits an octave below its sequence", async () => {
  await act(async () => {
    demoLink().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const bass = demo.modules.filter((m) => m.type === "OscB").findIndex((m) => m.params.waveform === "sawtooth");
  const engine = connect.mock.contexts?.[0] ?? connect.mock.instances[0];
  const oscB = [...engine.modules.values()].filter((m) => m.type === "OscB");
  expect(oscB.map((m) => m.params.coarse.value)).toEqual(oscB.map((_, i) => (i === bass ? -12 : 0)));
});
