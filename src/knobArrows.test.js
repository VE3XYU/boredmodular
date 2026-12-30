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
  // One OscB, added from the toolbar.
  const osc = [...container.querySelectorAll('[role="tab"]')].find((t) => t.textContent === "Osc");
  await act(async () => { osc.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await act(async () => { container.querySelector('[data-tool="OscB"]').dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  jest.restoreAllMocks();
});

const knob = (key) => container.querySelector(`[data-knob="${key}"]`);
const arrow = (dir) => container.querySelector(`[data-knob-arrows] [data-step="${dir}"]`);
// The pointer leaves one element for another; React works out enter and leave.
const point = (from, to, buttons = 0) => act(() => {
  from.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: to, buttons }));
  to.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: from, buttons }));
});
const click = (el) => act(() => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });

test("arrows show only while the pointer is on a knob or on its arrows", () => {
  expect(arrow(1)).toBeNull();
  point(container, knob("coarse"));
  expect(arrow(1)).not.toBeNull();
  const down = arrow(-1);
  point(knob("coarse"), down);
  expect(arrow(-1)).toBe(down);
  point(down, container);
  expect(arrow(-1)).toBeNull();
});

test("each click moves the hovered knob one step", () => {
  point(container, knob("coarse"));
  click(arrow(-1));
  click(arrow(-1));
  click(arrow(1));
  expect(setParam.mock.calls.map(([, key, v]) => [key, v])).toEqual([["coarse", -1], ["coarse", -2], ["coarse", -1]]);
});

test("the arrows are still there after turning the knob, until the pointer leaves", () => {
  point(container, knob("coarse"));
  act(() => { knob("coarse").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientY: 100, buttons: 1 })); });
  act(() => { window.dispatchEvent(new MouseEvent("mousemove", { clientY: 90, buttons: 1 })); });
  act(() => { window.dispatchEvent(new MouseEvent("mouseup")); });
  expect(arrow(1)).not.toBeNull();
  point(knob("coarse"), container);
  expect(arrow(1)).toBeNull();
});

test("a turn that ends off the knob takes the arrows away", () => {
  point(container, knob("coarse"));
  act(() => { knob("coarse").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientY: 100, buttons: 1 })); });
  point(knob("coarse"), container, 1);
  expect(arrow(1)).not.toBeNull();
  act(() => { window.dispatchEvent(new MouseEvent("mouseup")); });
  expect(arrow(1)).toBeNull();
});

test("once hovered, the knob turns from above the cables", () => {
  point(container, knob("coarse"));
  const standIn = container.querySelector("[data-knob-arrows] > circle");
  point(knob("coarse"), standIn);
  act(() => { standIn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientY: 100, buttons: 1 })); });
  act(() => { window.dispatchEvent(new MouseEvent("mousemove", { clientY: 30, buttons: 1 })); });
  act(() => { window.dispatchEvent(new MouseEvent("mouseup")); });
  expect(setParam).toHaveBeenLastCalledWith(expect.anything(), "coarse", 60);
  expect(arrow(1)).not.toBeNull();
});

// The jacks' hit areas lie on top of everything and keep mouse events to
// themselves, so a drag has to end there too.
describe("letting go over a jack", () => {
  const mouse = (el, type, clientY = 0) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientY })); });
  const jack = () => container.querySelector("[data-port]");

  test("stops turning the knob", () => {
    mouse(knob("coarse"), "mousedown", 100);
    mouse(jack(), "mousemove", 90);
    expect(setParam).toHaveBeenCalled();
    mouse(jack(), "mouseup", 90);
    setParam.mockClear();
    mouse(container, "mousemove", 50);
    expect(setParam).not.toHaveBeenCalled();
  });

  test("stops moving the module", () => {
    const module = () => container.querySelector("[data-knob=coarse]").closest("g[transform]");
    const place = () => module().getAttribute("transform");
    const svg = jack().closest("svg");
    const face = [...module().querySelectorAll("text")].find((t) => /^OscB/.test(t.textContent));
    mouse(face, "mousedown", 100);
    const start = place();
    mouse(svg, "mousemove", 160);
    const moved = place();
    expect(moved).not.toBe(start);
    mouse(jack(), "mouseup", 160);
    mouse(svg, "mousemove", 260);
    expect(place()).toBe(moved);
  });
});
