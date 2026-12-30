import { createAudioInput } from "./audioInput";

// The browser's microphone, behind a permission question the test answers.
let asked, status, opened, input;
const track = (label = "Built-in Microphone") => ({ label, onended: null, stopped: false, stop() { this.stopped = true; } });
const streamOf = (t) => ({ getTracks: () => [t], getAudioTracks: () => [t] });
const nav = { mediaDevices: { getUserMedia: (wanted) => new Promise((yes, no) => { asked.push({ wanted, yes, no }); }) } };
const settle = () => new Promise((done) => setTimeout(done));
const failure = (name) => Object.assign(new Error(name), { name });

beforeEach(() => {
  asked = [];
  opened = [];
  status = [];
  input = createAudioInput((stream) => {
    const source = { stream, disconnected: false, disconnect() { this.disconnected = true; } };
    opened.push(source);
    return source;
  }, nav);
  input.listen((s) => status.push(s));
});

test("asks for nothing until it is started", () => {
  expect([asked.length, status]).toEqual([0, [{ state: "off", name: "" }]]);
});

test("takes the sound as it is, and names the input once it is allowed", async () => {
  const mic = track();
  input.start();
  expect(asked[0].wanted).toEqual({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } } });
  asked[0].yes(streamOf(mic));
  await settle();
  expect(status.map((s) => s.state)).toEqual(["off", "asking", "on"]);
  expect(input.status()).toEqual({ state: "on", name: "Built-in Microphone" });
  expect(opened).toHaveLength(1);
});

test("off lets go of the microphone", async () => {
  const mic = track();
  input.start();
  asked[0].yes(streamOf(mic));
  await settle();
  input.stop();
  expect([mic.stopped, opened[0].disconnected, input.status().state]).toEqual([true, true, "off"]);
});

test("an answer that comes after it was turned off turns nothing on", async () => {
  const mic = track();
  input.start();
  input.stop();
  asked[0].yes(streamOf(mic));
  await settle();
  expect([mic.stopped, opened.length, input.status().state]).toEqual([true, 0, "off"]);
});

test("a second start while it is asking or on does not open a second one", async () => {
  input.start();
  input.start();
  expect(asked).toHaveLength(1);
  asked[0].yes(streamOf(track()));
  await settle();
  input.start();
  expect(asked).toHaveLength(1);
});

test.each([
  ["NotAllowedError", "blocked"],
  ["SecurityError", "blocked"],
  ["NotFoundError", "missing"],
  ["NotReadableError", "failed"],
])("%s is shown as %s, and another click asks again", async (name, state) => {
  input.start();
  asked[0].no(failure(name));
  await settle();
  expect(input.status().state).toBe(state);
  input.start();
  expect(asked).toHaveLength(2);
});

test("a refusal that comes after it was turned off is not shown", async () => {
  input.start();
  input.stop();
  asked[0].no(failure("NotAllowedError"));
  await settle();
  expect(input.status().state).toBe("off");
});

test("an unplugged microphone is shown", async () => {
  const mic = track();
  input.start();
  asked[0].yes(streamOf(mic));
  await settle();
  mic.onended();
  expect([input.status().state, opened[0].disconnected]).toEqual(["lost", true]);
});

test("a microphone the sound engine cannot open is let go", async () => {
  const mic = track();
  input = createAudioInput(() => { throw failure("NotSupportedError"); }, nav);
  input.start();
  asked[0].yes(streamOf(mic));
  await settle();
  expect([mic.stopped, input.status().state]).toEqual([true, "failed"]);
});

test("a browser without microphones says so", () => {
  input = createAudioInput(() => {}, {});
  input.start();
  expect(input.status().state).toBe("unsupported");
});

test("a listener can leave", () => {
  const heard = [];
  const leave = input.listen((s) => heard.push(s.state));
  leave();
  input.start();
  expect(heard).toEqual(["off"]);
});
