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

// Opening a patch turns the microphone off, whatever happened before.
const init = AudioEngine.prototype.init;
let container, root, engine, track;
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 10)); });
const click = async (el) => {
  await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await settle();
};
const button = (label) => [...container.querySelectorAll("div")].find((d) => !d.children.length && d.textContent.trim() === label);
const load = async (...modules) => {
  localStorage.setItem("bored-patch-1", JSON.stringify({ layoutVersion: 2, pitchVersion: 2, signalVersion: 6, modules, connections: [] }));
  await click(button("Load"));
};
const mod = (id, type) => ({ id, type, x: 0, y: 0, params: {} });
const DAMAGED = mod(7, "Mixer3"); // an id that is no text stops the load halfway
const micOn = () => click(container.querySelector("[data-mic] > g"));

beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  global.AudioParam = StubParam;
  global.AudioWorkletNode = function () { return stubNode(); };
  window.AudioContext = function () { return stubNode(); };
  jest.spyOn(window, "requestAnimationFrame").mockReturnValue(0);
  jest.spyOn(console, "info").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(AudioEngine.prototype, "init").mockImplementation(function () {
    engine = this;
    return init.call(this);
  });
  track = { label: "Mic", stopped: false, stop() { this.stopped = true; } };
  navigator.mediaDevices = { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) };
  container = document.body.appendChild(document.createElement("div"));
  act(() => {
    root = createRoot(container);
    root.render(<BoredModularEmulator />);
  });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  delete navigator.mediaDevices;
  jest.restoreAllMocks();
});

test.each([
  ["a good patch", async () => { await load(mod("mod_1", "AudioIn")); }],
  ["a damaged one with an AudioIn, then a good one", async () => {
    await load(mod("mod_9", "AudioIn"), DAMAGED);
    await load(mod("mod_1", "AudioIn"));
  }],
  ["a good patch, then a damaged one", async () => {
    await load(mod("mod_1", "AudioIn"));
    await load(DAMAGED);
  }],
])("after %s, the next patch opens with the microphone off", async (_, before) => {
  await before();
  await micOn();
  expect([engine.mic.status().state, track.stopped]).toEqual(["on", false]);
  await load(mod("mod_2", "AudioIn"));
  expect([engine.mic.status().state, track.stopped]).toEqual(["off", true]);
  expect([...engine.modules.keys()]).toEqual(["mod_2"]);
});
