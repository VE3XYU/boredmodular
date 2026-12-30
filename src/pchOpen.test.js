import { act } from "react";
import { createRoot } from "react-dom/client";
import AudioEngine from "./AudioEngine";
import BoredModularEmulator from "./BoredModularEmulator";
import { fakeContext } from "./testAudio";
import { noteFreq } from "./units";

// Opening a .pch file in the app: what is on the canvas, and what it says.
const FILE = `[Header]
Version=Modular patch 3.0
0 127 0 127 2 0 0 3 600 2 1 1 1 1 1 1 1 1 1 1 1 1 1
[/Header]
[ModuleDump]
1
1 97 0 0
2 12 0 3
3 108 1 0
[/ModuleDump]
[CurrentNoteDump]
52 41 64 48 0 0
[/CurrentNoteDump]
[CableDump]
1
3 2 0 0 1 0 1
[/CableDump]
[ParameterDump]
1
1 97 5 64 64 1 0 0
2 12 4 64 64 0 0
[/ParameterDump]
`;
let container, root, engine;
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)); });
const open = async (text, name) => {
  const input = container.querySelector('input[type="file"]');
  Object.defineProperty(input, "files", { configurable: true, value: [new File([text], name)] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await settle();
};
const click = async (label) => {
  const el = [...container.querySelectorAll("div, button")].find((d) => !d.children.length && d.textContent.trim() === label);
  await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await settle();
};
const message = () => container.querySelector("[data-import-report]");
const types = () => [...engine.modules.values()].map((m) => m.type);
const slaveHz = () => [...engine.modules.values()].find((m) => m.type === "OscSlvD").node.frequency.level();

beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  jest.spyOn(window, "requestAnimationFrame").mockReturnValue(0);
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(AudioEngine.prototype, "init").mockImplementation(function () {
    engine = this;
    if (this.ctx) return;
    this.ctx = fakeContext();
    this.masterGain = this.ctx.createGain();
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<BoredModularEmulator />));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  jest.restoreAllMocks();
});

test("the file picker offers both kinds", () => {
  expect(container.querySelector('input[type="file"]').accept).toBe(".json,.pch");
});

test("a .pch file opens, sounds its first saved note, and says what differs until closed", async () => {
  await open(FILE, "drone.pch");
  expect(types()).toEqual(["MasterOsc", "OscSlvD"]);
  expect(slaveHz()).toBeCloseTo(noteFreq(52), 2);
  expect(message().textContent).toContain("drone.pch");
  expect(message().textContent).toContain("2 modules");
  expect(message().textContent).toContain("1 cable");
  expect(message().textContent).toContain("Vocoder");
  expect(message().textContent).toContain("3 voices");
  await click("Close");
  expect(message()).toBeNull();
});

test("the note is still there after saving and loading", async () => {
  await open(FILE, "drone.pch");
  await click("Save");
  await click("Load");
  expect(slaveHz()).toBeCloseTo(noteFreq(52), 2);
  expect(message()).toBeNull(); // it was about the file, not about this
});

test.each([["a file that cannot be read", FILE.replace("1 97 0 0", "1 97 zero 0")], ["an empty one", "[Header]\n[/Header]\n"]])("%s leaves the open patch alone", async (_, text) => {
  await open(FILE, "drone.pch");
  await open(text, "bad.pch");
  expect(types()).toEqual(["MasterOsc", "OscSlvD"]);
  expect(container.textContent).toContain("Load failed");
  expect(container.textContent).not.toContain("Imported!");
});

test("a patch of ours still opens, without the message or the note", async () => {
  await open(FILE, "drone.pch");
  const ours = { layoutVersion: 2, pitchVersion: 2, signalVersion: 7, modules: [{ id: "mod_1", type: "OscSlvD", x: 0, y: 0, params: {} }, { id: "mod_2", type: "MasterOsc", x: 0, y: 90, params: {} }], connections: [{ fromId: "mod_2", fromPort: "Slv", toId: "mod_1", toPort: "Mst" }] };
  await open(JSON.stringify(ours), "ours.json");
  expect(message()).toBeNull();
  expect(slaveHz()).toBeCloseTo(noteFreq(64), 2);
});
