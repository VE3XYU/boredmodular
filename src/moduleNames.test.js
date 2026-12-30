import { act } from "react";
import { createRoot } from "react-dom/client";
import BoredModularEmulator from "./BoredModularEmulator";
import { TOOLBAR_GROUPS } from "./moduleDefs";
import { moduleName, numberFor, numberModules } from "./moduleNames";

const named = (list) => list.map(moduleName);

describe("numbering", () => {
  test("a new module takes the lowest number its name has free", () => {
    expect(numberFor("OscA", [])).toBe(1);
    expect(numberFor("OscA", [{ type: "OscA", num: 1 }, { type: "OscB", num: 2 }])).toBe(2);
    expect(numberFor("OscA", [{ type: "OscA", num: 3 }, { type: "OscA", num: 1 }])).toBe(2);
  });

  test("the two mixers share a name, so they share its numbers", () => {
    const three = { type: "Mixer3", num: 1 };
    const eight = { type: "Mixer8", num: numberFor("Mixer8", [three]) };
    expect(named([three, eight])).toEqual(["Mixer1", "Mixer2"]);
  });

  test("a patch saved before numbers is numbered in the order of its modules", () => {
    const old = ["OscA", "LFO", "OscA", "Mixer8", "Mixer3"].map((type) => ({ type }));
    expect(named(numberModules(old))).toEqual(["OscA1", "LFOC1", "OscA2", "Mixer1", "Mixer2"]);
  });

  test("saved numbers are kept; missing, repeated and impossible ones are replaced", () => {
    const nums = [2, 2, undefined, "x", -1, 1.5, 7, 1e9];
    const list = numberModules(nums.map((num) => ({ type: "OscA", num })));
    expect(list.map((m) => m.num)).toEqual([2, 1, 3, 4, 5, 6, 7, 8]);
  });

  test("everything else about a module is untouched", () => {
    expect(numberModules([{ type: "Clip", id: "mod_4", x: 3 }])).toEqual([{ type: "Clip", id: "mod_4", x: 3, num: 1 }]);
  });
});

describe("on the canvas", () => {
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
    localStorage.clear();
    global.IS_REACT_ACT_ENVIRONMENT = true;
    global.AudioParam = StubParam;
    global.AudioWorkletNode = function () { return stubNode(); };
    window.AudioContext = function () { return stubNode(); };
    jest.spyOn(console, "info").mockImplementation(() => {});
    jest.spyOn(window, "requestAnimationFrame").mockReturnValue(0); // jsdom has no canvas for the scope
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
    act(() => root.render(<BoredModularEmulator />));
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    jest.restoreAllMocks();
  });

  const click = async (el) => {
    await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };
  const button = (text) => [...container.querySelectorAll("div")].filter((d) => !d.children.length && d.textContent === text).pop();
  const add = async (type) => {
    const group = TOOLBAR_GROUPS.find((g) => g.sets.flat().includes(type));
    await click(button(group.label));
    await click(container.querySelector(`[data-tool="${type}"]`));
  };
  const removeFirst = async () => {
    const face = container.querySelector("[data-module] rect");
    await act(async () => { face.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })); });
    await click([...container.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent === "Delete"));
  };
  const titles = () => [...container.querySelectorAll("[data-module]")].map((m) => m.querySelector("text").textContent);

  test("each module dropped shows its number, and a freed number is used again", async () => {
    await add("OscA");
    await add("OscA");
    await add("Clip");
    expect(titles()).toEqual(["OscA1", "OscA2", "Clip1"]);
    await removeFirst();
    expect(titles()).toEqual(["OscA2", "Clip1"]);
    await add("OscA");
    expect(titles()).toEqual(["OscA2", "Clip1", "OscA1"]);
  });

  test("numbers survive saving and loading", async () => {
    await add("OscA");
    await add("OscA");
    await removeFirst();
    await click(button("Save"));
    await add("OscA");
    await click(button("Load"));
    expect(titles()).toEqual(["OscA2"]);
  });

  test("an older patch gets numbers when it loads", async () => {
    const at = { x: 0, y: 0, params: {} };
    localStorage.setItem("bored-patch-1", JSON.stringify({
      modules: [{ id: "mod_1", type: "OscB", ...at }, { id: "mod_2", type: "Mixer2", ...at }, { id: "mod_3", type: "OscB", ...at }], connections: [],
    }));
    await click(button("Load"));
    expect(titles()).toEqual(["OscB1", "Mixer1", "OscB2"]);
  });
});
