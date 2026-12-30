import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import AudioEngine from "./AudioEngine";
import BoredModularEmulator from "./BoredModularEmulator";
import { ModuleIcon } from "./ModuleToolbar";
import { MODULE_DEFS, TOOLBAR_GROUPS } from "./moduleDefs";
import { PANELS } from "./modulePanels";

const TYPES = Object.keys(MODULE_DEFS);
const typesOf = (group) => group.sets.flat();

test("every module is in one group of the toolbar, once", () => {
  expect(TOOLBAR_GROUPS.flatMap(typesOf).sort()).toEqual([...TYPES].sort());
});

test("the groups follow the manual's order", () => {
  expect(TOOLBAR_GROUPS.map((g) => g.label)).toEqual(["In/Out", "Osc", "LFO", "Env", "Filter", "Mixer", "Audio", "Ctrl", "Logic", "Seq"]);
  TOOLBAR_GROUPS.forEach((g) => g.sets.forEach((set) => expect(set.length).toBeGreaterThan(0)));
});

test("every module has an icon of its own", () => {
  const icons = TYPES.map((type) => renderToStaticMarkup(<ModuleIcon type={type} />));
  icons.forEach((svg, i) => {
    expect([TYPES[i], /<(path|text)/.test(svg)]).toEqual([TYPES[i], true]);
    expect(svg).not.toMatch(/undefined|NaN/);
  });
  expect(new Set(icons).size).toBe(TYPES.length);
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

  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const fire = async (el, type, more) => {
    const e = Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true }), more);
    await act(async () => { el.dispatchEvent(e); });
    await settle();
  };
  const tab = (label) => [...container.querySelectorAll('[role="tab"]')].find((t) => t.textContent === label);
  const icons = () => [...container.querySelectorAll("[data-tool]")];
  const icon = (type) => icons().find((i) => i.dataset.tool === type);
  const onCanvas = () => [...container.querySelectorAll("[data-module]")].map((m) => m.querySelector("text").textContent);

  test("a tab shows the icons of its group", async () => {
    expect(tab("In/Out").getAttribute("aria-selected")).toBe("true");
    expect(icons().map((i) => i.dataset.tool)).toEqual(["Keyboard", "KeyboardPatch", "MIDIGlobal", "AudioIn", "PolyAreaIn", "Output1", "Output", "Output4", "NoteDetect", "KeybSplit"]);
    await fire(tab("LFO"), "click");
    expect(tab("In/Out").getAttribute("aria-selected")).toBe("false");
    expect(tab("LFO").getAttribute("aria-selected")).toBe("true");
    expect(icons().map((i) => i.dataset.tool)).toEqual(TOOLBAR_GROUPS.find((g) => g.key === "lfo").sets.flat());
  });

  test("modules are listed in the toolbar only; the side panel keeps the scope and buttons", () => {
    const draggable = [...container.querySelectorAll("[draggable]")];
    expect(draggable.filter((el) => !el.dataset.tool)).toHaveLength(0);
    ["Save", "Load", "Export", "Import", "Clear", "Scope", "GATE (Space / Click)"].forEach((label) => {
      expect([...container.querySelectorAll("div")].some((d) => !d.children.length && d.textContent.trim() === label)).toBe(true);
    });
  });

  test("clicking an icon adds its module", async () => {
    await fire(tab("Audio"), "click");
    await fire(icon("RingMod"), "click");
    expect(onCanvas()).toHaveLength(1);
    expect(onCanvas()[0]).toContain(PANELS.RingMod.title);
  });

  test("an icon can be dragged onto the canvas", async () => {
    await fire(tab("Seq"), "click");
    const data = {};
    const dataTransfer = { setData: (k, v) => { data[k] = v; }, getData: (k) => data[k] };
    expect(icon("EventSeq").getAttribute("draggable")).toBe("true");
    await fire(icon("EventSeq"), "dragstart", { dataTransfer });
    await fire(container.querySelector("[data-canvas]").ownerSVGElement, "drop", { dataTransfer });
    expect(onCanvas()[0]).toContain(PANELS.EventSeq.title);
  });

  test("pointing at an icon names the module and says what it does", async () => {
    const hint = () => container.querySelector('[role="tooltip"]');
    expect(hint()).toBeNull();
    await fire(icon("Keyboard"), "mouseover");
    expect(hint().textContent).toContain(PANELS.Keyboard.title);
    expect(hint().textContent).toContain(MODULE_DEFS.Keyboard.description);
    await fire(icon("Keyboard"), "mouseout");
    expect(hint()).toBeNull();
  });

  describe("keys", () => {
    let heard;
    beforeEach(async () => {
      heard = jest.spyOn(AudioEngine.prototype, "onKey");
      await fire(icon("Keyboard"), "click");
    });
    const events = () => heard.mock.calls.splice(0).map(([e]) => [e.type, e.source, e.note]);
    const press = (type, key) => act(() => { window.dispatchEvent(new KeyboardEvent(type, { key })); });

    test("the computer keyboard plays through the key tracker, once per press", () => {
      press("keydown", "a");
      press("keydown", "a");
      expect(events()).toEqual([["on", "keys", 60]]);
      press("keyup", "a");
      expect(events()).toEqual([["up", "keys", 60], ["off", "keys", 60]]);
    });

    test("leaving the window lets the computer's keys go", () => {
      press("keydown", "a");
      events();
      act(() => { window.dispatchEvent(new Event("blur")); });
      expect(events()).toEqual([["up", "keys", 60], ["off", "keys", 60]]);
    });

    test("the piano plays its own Keyboard only", async () => {
      const key = [...container.querySelectorAll("[data-module] rect")].find((r) => r.getAttribute("fill") === "#ddd" && r.style.cursor === "pointer");
      await fire(key, "mousedown");
      const [on] = heard.mock.calls.splice(0).map(([e]) => e);
      expect(on).toMatchObject({ type: "on", note: 60 });
      expect(on.source).toBe(`piano:${on.target}:`);
      await fire(key, "mouseup");
      expect(events().map(([type]) => type)).toEqual(["up", "off"]);
    });
  });

  describe("the MIDI button", () => {
    const button = () => container.querySelector("[data-midi]");
    afterEach(() => { delete navigator.requestMIDIAccess; });

    test("turns MIDI on, shows what is connected, and turns it off", async () => {
      const device = { id: "a", name: "Tiny Keys", state: "connected", close() {} };
      navigator.requestMIDIAccess = async () => ({ inputs: new Map([["a", device]]) });
      expect(button().textContent).toBe("MIDI: off");
      await fire(button(), "click");
      expect(button().textContent).toBe("MIDI: Tiny Keys");
      expect(button().getAttribute("aria-pressed")).toBe("true");
      const heard = jest.spyOn(AudioEngine.prototype, "onKey");
      act(() => device.onmidimessage({ data: Uint8Array.of(0x90, 64, 127) }));
      expect(heard).toHaveBeenCalledWith(expect.objectContaining({ type: "on", note: 64, velocity: 1 }), true);
      await fire(button(), "click");
      expect(button().textContent).toBe("MIDI: off");
      expect(heard).toHaveBeenLastCalledWith(expect.objectContaining({ type: "off", note: 64 }), true);
    });

    test.each([
      ["with no device", async () => ({ inputs: new Map() }), "MIDI: no device"],
      ["when blocked", async () => { throw Object.assign(new Error(), { name: "NotAllowedError" }); }, "MIDI: blocked"],
      ["without MIDI in the browser", undefined, "MIDI: not in this browser"],
    ])("says so %s", async (_, request, text) => {
      if (request) navigator.requestMIDIAccess = request;
      await fire(button(), "click");
      expect(button().textContent).toBe(text);
    });
  });
});
