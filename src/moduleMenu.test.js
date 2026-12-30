import { act } from "react";
import { createRoot } from "react-dom/client";
import BoredModularEmulator from "./BoredModularEmulator";
import { placeMenus } from "./ModuleMenu";
import { TOOLBAR_GROUPS } from "./moduleDefs";
import { PANELS } from "./modulePanels";

describe("where the menus open", () => {
  const win = { width: 1000, height: 700 };

  test("at the pointer, with the group's modules to the right", () => {
    const { menu, sub } = placeMenus({ x: 100, y: 100 }, 1, win);
    expect(menu).toMatchObject({ left: 100, top: 100 });
    expect(sub.left).toBeGreaterThan(menu.left);
  });

  test("no menu leaves the window, wherever it is opened", () => {
    [[0, 0], [999, 0], [0, 699], [999, 699], [500, 350]].forEach(([x, y]) =>
      TOOLBAR_GROUPS.forEach((_, i) => {
        const { menu, sub } = placeMenus({ x, y }, i, win);
        [menu, sub].forEach((m) => {
          expect(m.left).toBeGreaterThanOrEqual(0);
          expect(m.top).toBeGreaterThanOrEqual(0);
          expect(m.left + m.width).toBeLessThanOrEqual(win.width);
          expect(m.top + m.height).toBeLessThanOrEqual(win.height);
        });
        expect(sub.left >= menu.left + menu.width - 3 || sub.left + sub.width <= menu.left + 3).toBe(true);
      })
    );
  });
});

describe("in the app", () => {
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

  let container, root;
  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    global.AudioParam = StubParam;
    global.AudioWorkletNode = function () { return stubNode(); };
    window.AudioContext = function () { return stubNode(); };
    jest.spyOn(console, "info").mockImplementation(() => {});
    jest.spyOn(window, "requestAnimationFrame").mockReturnValue(0);
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
    act(() => root.render(<BoredModularEmulator />));
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    jest.restoreAllMocks();
  });

  const fire = async (el, type, init) => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
    await act(async () => { el.dispatchEvent(e); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return e;
  };
  const press = (key) => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
  const svg = () => container.querySelector("[data-canvas]").ownerSVGElement;
  const background = () => [...svg().children].find((el) => el.tagName === "rect");
  const menus = () => [...container.querySelectorAll('[role="menu"]')];
  const items = (menu) => [...menu.querySelectorAll('[role="menuitem"]')];
  const placing = () => container.querySelector("[data-placing]");
  const modules = () => [...container.querySelectorAll("[data-module]")];
  // Where the first module's top left corner is on the page.
  const place = () => {
    const [x, y, scale] = svg().querySelector("[data-canvas]").getAttribute("transform").match(/-?[\d.]+/g).map(Number);
    return modules()[0].getAttribute("transform").match(/-?[\d.]+/g).map((v, i) => Math.round((i ? y : x) + v * scale));
  };
  const rightClick = (init) => fire(background(), "contextmenu", { button: 2, clientX: 300, clientY: 200, ...init });
  const choose = async (group, title) => {
    await rightClick();
    await fire(items(menus()[0]).find((i) => i.textContent.startsWith(group)), "mouseover");
    await fire(items(menus()[1]).find((i) => i.textContent === title), "click");
  };

  test("right-clicking the background lists the toolbar's groups", async () => {
    expect(menus()).toHaveLength(0);
    const e = await rightClick();
    expect(e.defaultPrevented).toBe(true);
    expect(menus()).toHaveLength(1);
    expect(items(menus()[0]).map((i) => i.textContent.replace("▸", ""))).toEqual(TOOLBAR_GROUPS.map((g) => g.label));
  });

  test("pointing at a group lists its modules", async () => {
    await rightClick();
    const lfo = TOOLBAR_GROUPS.find((g) => g.key === "lfo");
    await fire(items(menus()[0]).find((i) => i.textContent.startsWith("LFO")), "mouseover");
    expect(items(menus()[1]).map((i) => i.textContent)).toEqual(lfo.sets.flat().map((t) => PANELS[t].title));
  });

  test("a chosen module is placed by the next click, where the click is", async () => {
    await choose("Audio", "RingMod");
    expect(menus()).toHaveLength(0);
    expect(modules()).toHaveLength(0);
    expect(placing().style.cursor).toBe("copy");
    await fire(placing(), "mousedown", { clientX: 420, clientY: 310 });
    expect(modules()).toHaveLength(1);
    expect(modules()[0].textContent).toContain(PANELS.RingMod.title);
    expect(place()).toEqual([420, 310]);
    expect(placing()).toBeNull();
  });

  test("Escape closes the menu, and calls off a placement", async () => {
    await rightClick();
    await press("Escape");
    expect(menus()).toHaveLength(0);
    await choose("Audio", "RingMod");
    await press("Escape");
    expect(placing()).toBeNull();
    expect(modules()).toHaveLength(0);
  });

  test("clicking anywhere else closes the menu", async () => {
    await rightClick();
    await fire(background(), "mousedown", { button: 0 });
    expect(menus()).toHaveLength(0);
  });

  test("clicking outside the canvas calls off a placement", async () => {
    await choose("Audio", "RingMod");
    await fire(container.querySelector('[role="tab"]'), "mousedown", { button: 0 });
    expect(placing()).toBeNull();
    expect(modules()).toHaveLength(0);
  });

  test("a Ctrl-click that opens the menu does not leave the canvas panning", async () => {
    await fire(background(), "mousedown", { button: 0, ctrlKey: true });
    await rightClick({ button: 0, ctrlKey: true });
    const at = svg().querySelector("[data-canvas]").getAttribute("transform");
    await fire(svg(), "mousemove", { clientX: 500, clientY: 500 });
    expect(svg().querySelector("[data-canvas]").getAttribute("transform")).toBe(at);
  });

  test("right-clicking a module opens nothing", async () => {
    await choose("Audio", "RingMod");
    await fire(placing(), "mousedown", { clientX: 420, clientY: 310 });
    const e = await fire(modules()[0].querySelector("rect"), "contextmenu", { button: 2 });
    expect(menus()).toHaveLength(0);
    expect(e.defaultPrevented).toBe(false);
  });
});
