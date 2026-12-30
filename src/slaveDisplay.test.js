import { act } from "react";
import { createRoot } from "react-dom/client";
import AudioEngine from "./AudioEngine";
import BoredModularEmulator from "./BoredModularEmulator";

// Stand in for Web Audio with nodes that accept any call.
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

let container, root, setParam;

beforeEach(async () => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  global.AudioParam = StubParam;
  global.AudioWorkletNode = function () { return stubNode(); };
  window.AudioContext = function () { return stubNode(); };
  jest.spyOn(console, "info").mockImplementation(() => {});
  jest.spyOn(window, "requestAnimationFrame").mockReturnValue(0); // jsdom has no canvas for the scope
  setParam = jest.spyOn(AudioEngine.prototype, "setParam");
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() => root.render(<BoredModularEmulator />));
  // One OscSlvD, added from the toolbar.
  const osc = [...container.querySelectorAll('[role="tab"]')].find((t) => t.textContent === "Osc");
  await act(async () => { osc.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await act(async () => { container.querySelector('[data-tool="OscSlvD"]').dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  jest.restoreAllMocks();
});

const text = () => container.querySelector("[data-module]").textContent;
const click = (el) => act(() => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
const partials = (dir) => [...container.querySelectorAll(`[data-step="${dir}"]`)].find((el) => !el.closest("[data-knob-arrows]"));
const fineUp = () => click(container.querySelector('[data-knob-arrows] [data-step="1"]'));

test("the display follows Fine, and the Partials arrows turn Detune and Fine to a whole ratio", () => {
  expect(text()).toContain("1:1");
  const fine = container.querySelector('[data-knob="fine"]');
  act(() => {
    container.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: fine }));
    fine.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: container }));
  });
  [1, 2, 3].forEach(fineUp); // cents
  expect(text()).toContain("x1.002");
  click(partials(1));
  expect(text()).toContain("2:1");
  click(partials(1));
  expect(text()).toContain("3:1");
  const last = Object.fromEntries(setParam.mock.calls.map(([, key, v]) => [key, v]));
  expect(last).toEqual({ partials: 1, detune: 19, fine: expect.closeTo(1.955, 3) });
  click(partials(-1));
  click(partials(-1));
  click(partials(-1));
  expect(text()).toContain("1:2");
});
