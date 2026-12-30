import { act } from "react";
import { createRoot } from "react-dom/client";
import AudioEngine from "./AudioEngine";
import BoredModularEmulator from "./BoredModularEmulator";
import { FULL_SIZE } from "./canvasView";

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

const RECT = { left: 220, top: 0, width: 1000, height: 600, right: 1220, bottom: 600, x: 220, y: 0 };
let container, root;

beforeEach(async () => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  global.AudioParam = StubParam;
  global.AudioWorkletNode = function () { return stubNode(); };
  window.AudioContext = function () { return stubNode(); };
  jest.spyOn(console, "info").mockImplementation(() => {});
  jest.spyOn(window, "requestAnimationFrame").mockReturnValue(0); // jsdom has no canvas for the scope
  jest.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(RECT);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() => root.render(<BoredModularEmulator />));
  await drop("OscB", 420, 100);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  jest.restoreAllMocks();
});

const svg = () => container.querySelector("[data-canvas]").ownerSVGElement;
const button = (name) => container.querySelector(`button[aria-label^="${name}"]`);
const click = (el) => act(() => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
const mouse = (el, type, clientX, clientY, more) => act(() => {
  el.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, clientY, ...more }));
});
const numbers = (el) => el.getAttribute("transform").match(/-?[\d.]+(e-?\d+)?/g).map(Number);
const view = () => { const [x, y, zoom] = numbers(container.querySelector("[data-canvas]")); return { x, y, zoom: Number((zoom / FULL_SIZE).toFixed(9)) }; };
const modules = () => [...container.querySelectorAll("[data-module]")];
// Where a module's top left corner is on the page.
const corner = (m) => {
  const [x, y] = numbers(m);
  const v = view();
  return { x: RECT.left + v.x + x * v.zoom * FULL_SIZE, y: RECT.top + v.y + y * v.zoom * FULL_SIZE };
};
async function drop(type, clientX, clientY) {
  const e = new MouseEvent("drop", { bubbles: true, cancelable: true, clientX, clientY });
  e.dataTransfer = { getData: () => type };
  await act(async () => { svg().dispatchEvent(e); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
const wheel = (deltaY, more) => {
  const e = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY, clientX: 500, clientY: 200, ...more });
  act(() => { svg().dispatchEvent(e); });
  return e;
};

test("the buttons shrink the canvas in steps too, down to 25%", () => {
  click(button("Zoom out"));
  expect(view().zoom).toBe(0.95);
  expect(button("Reset zoom").textContent).toBe("95%");
  for (let i = 0; i < 20; i++) click(button("Zoom out"));
  expect(view().zoom).toBe(0.25);
  expect(button("Zoom out").disabled).toBe(true);
  click(button("Reset zoom"));
  expect(view().zoom).toBe(1);
});

test("the buttons magnify the canvas in steps, and the number goes back to 100%", () => {
  expect(view()).toEqual({ x: 0, y: 0, zoom: 1 });
  click(button("Zoom in"));
  expect(view().zoom).toBe(1.05);
  expect(button("Reset zoom").textContent).toBe("105%");
  click(button("Zoom out"));
  expect(view().zoom).toBe(1);
  for (let i = 0; i < 40; i++) click(button("Zoom in"));
  expect(view().zoom).toBe(3);
  expect(button("Zoom in").disabled).toBe(true);
  // The only module is still on screen, not pushed off the left or top.
  const c = corner(modules()[0]);
  expect(c.x).toBeGreaterThanOrEqual(RECT.left);
  expect(c.y).toBeGreaterThanOrEqual(RECT.top);
  click(button("Reset zoom"));
  expect(view().zoom).toBe(1);
});

test("100% draws modules a little larger than their own size", () => {
  expect(FULL_SIZE).toBe(1.05);
  expect(container.querySelector("[data-canvas]").getAttribute("transform")).toContain("scale(1.05)");
  expect(button("Reset zoom").textContent).toBe("100%");
});

test("Ctrl or Cmd with the wheel (or a trackpad pinch) zooms at the pointer; a plain wheel does not", () => {
  expect(wheel(-20).defaultPrevented).toBe(false);
  expect(view().zoom).toBe(1);
  const spot = () => { const v = view(); return [(500 - RECT.left - v.x) / v.zoom, (200 - v.y) / v.zoom]; };
  const before = spot();
  expect(wheel(-20, { ctrlKey: true }).defaultPrevented).toBe(true);
  expect(view().zoom).toBeGreaterThan(1);
  expect(spot()[0]).toBeCloseTo(before[0]);
  expect(spot()[1]).toBeCloseTo(before[1]);
  const z = view().zoom;
  wheel(-20, { metaKey: true });
  expect(view().zoom).toBeGreaterThan(z);
});

test("one notch of a mouse wheel zooms by about 5%", () => {
  wheel(-120, { ctrlKey: true });
  const first = view().zoom;
  expect(first).toBeCloseTo(1.05, 2);
  wheel(-3, { ctrlKey: true, deltaMode: 1 }); // Firefox counts lines
  expect(view().zoom / first).toBeCloseTo(1.05, 2);
});

test("a module follows the pointer when dragged on a magnified canvas", () => {
  for (let i = 0; i < 20; i++) click(button("Zoom in"));
  const m = modules()[0];
  const before = corner(m);
  mouse(m.querySelector("rect"), "mousedown", before.x + 30, before.y + 10);
  mouse(svg(), "mousemove", before.x + 130, before.y + 70);
  mouse(svg(), "mouseup", before.x + 130, before.y + 70);
  const after = corner(modules()[0]);
  expect(after.x - before.x).toBeCloseTo(100);
  expect(after.y - before.y).toBeCloseTo(60);
});

test("a module dropped from the toolbar lands under the pointer on a magnified canvas", async () => {
  for (let i = 0; i < 20; i++) click(button("Zoom in"));
  await drop("LFO", 1100, 560);
  const c = corner(modules()[1]);
  expect(c.x).toBeCloseTo(1100);
  expect(c.y).toBeCloseTo(560);
});

test("a click on a module moves nothing; a drag of one pixel is enough to snap", async () => {
  jest.spyOn(Math, "random").mockReturnValue(0);
  const tool = (sel) => act(async () => { sel.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await tool([...container.querySelectorAll('[role="tab"]')].find((t) => t.textContent === "LFO"));
  await tool(container.querySelector('[data-tool="LFO"]'));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const places = () => modules().map((m) => m.getAttribute("transform"));
  // First to a spot under the other one, just too far from it to snap.
  const start = corner(modules()[1]);
  const top = corner(modules()[0]);
  const bottom = top.y + Number(modules()[0].querySelector("rect").getAttribute("height")) * FULL_SIZE;
  mouse(modules()[1].querySelector("rect"), "mousedown", start.x + 130, start.y + 4);
  mouse(svg(), "mousemove", top.x + 140, bottom + 8.6 * FULL_SIZE + 4);
  mouse(window, "mouseup", top.x + 140, bottom + 8.6 * FULL_SIZE + 4);
  const before = places();
  const { x, y } = corner(modules()[1]);
  expect(x).toBeCloseTo(top.x + 10);
  expect(y).toBeCloseTo(bottom + 8.6 * FULL_SIZE);
  const press = () => mouse(modules()[1].querySelector("rect"), "mousedown", x + 130, y + 4);

  press();
  mouse(window, "mouseup", x + 130, y + 4);
  expect(places()).toEqual(before);
  press();
  mouse(svg(), "mousemove", x + 130, y + 4); // browsers send this without any movement
  mouse(window, "mouseup", x + 130, y + 4);
  expect(places()).toEqual(before);

  press();
  mouse(svg(), "mousemove", x + 130, y + 3);
  mouse(window, "mouseup", x + 130, y + 3);
  const [first, second] = modules().map(corner);
  expect(second.x).toBeCloseTo(first.x);
  expect(places()).not.toEqual(before);
});

test("shift+drag over a module pans the canvas and leaves the module where it is", () => {
  for (let i = 0; i < 20; i++) click(button("Zoom in"));
  const m = modules()[0];
  const place = m.getAttribute("transform");
  const v = view();
  const face = m.querySelector("rect");
  mouse(face, "mousedown", 500, 200, { shiftKey: true });
  mouse(svg(), "mousemove", 540, 210, { shiftKey: true });
  mouse(svg(), "mousemove", 560, 230, { shiftKey: true });
  mouse(svg(), "mouseup", 560, 230, { shiftKey: true });
  expect(modules()[0].getAttribute("transform")).toBe(place);
  expect(view().x - v.x).toBeCloseTo(60);
  expect(view().y - v.y).toBeCloseTo(30);
});

const background = () => [...svg().children].find((el) => el.tagName === "rect");

test.each([0.5, 1, 2])("dragging the background pans the canvas by as much as the pointer moves, at zoom %s", (zoom) => {
  const steps = Math.round(Math.abs(zoom - 1) * 20);
  for (let i = 0; i < steps; i++) click(button(zoom < 1 ? "Zoom out" : "Zoom in"));
  expect(view().zoom).toBe(zoom);
  const v = view();
  const place = modules()[0].getAttribute("transform");
  mouse(background(), "mousedown", 900, 400);
  mouse(svg(), "mousemove", 850, 420);
  mouse(svg(), "mousemove", 800, 430);
  mouse(window, "mouseup", 100, 430); // let go over the side panel
  mouse(svg(), "mousemove", 700, 500);
  expect(view().x - v.x).toBeCloseTo(-100);
  expect(view().y - v.y).toBeCloseTo(30);
  expect(modules()[0].getAttribute("transform")).toBe(place);
});

test("dragging a module does not pan, and the right button does not either", () => {
  const v = view();
  const { x, y } = corner(modules()[0]);
  mouse(modules()[0].querySelector("rect"), "mousedown", x + 30, y + 10);
  mouse(svg(), "mousemove", x + 90, y + 50);
  mouse(svg(), "mouseup", x + 90, y + 50);
  mouse(background(), "mousedown", 900, 400, { button: 2 });
  mouse(svg(), "mousemove", 800, 430);
  mouse(svg(), "mouseup", 800, 430);
  expect(view()).toEqual(v);
});
