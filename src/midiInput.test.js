import { createKeyTracker } from "./keyTracker";
import { createMidiClock } from "./midiClock";
import { createMidiInput } from "./midiInput";

const input = (id, state = "connected") => ({ id, name: `Device ${id}`, type: "input", state, onmidimessage: null, close: jest.fn() });
const accessTo = (...inputs) => ({ inputs: new Map(inputs.map((i) => [i.id, i])), onstatechange: null });
const allow = (access) => ({ requestMIDIAccess: jest.fn(async () => access) });

let events, statuses, keys, clock;
const start = async (nav) => {
  keys = createKeyTracker();
  clock = createMidiClock();
  events = [];
  statuses = [];
  keys.listen((e) => events.push(e));
  const midi = createMidiInput({ keys, clock }, (s) => statuses.push(s), nav);
  await midi.start();
  return midi;
};
const send = (device, ...bytes) => device.onmidimessage({ data: Uint8Array.from(bytes) });
const last = (list) => list[list.length - 1];

describe("messages", () => {
  let device;
  beforeEach(async () => {
    device = input("a");
    await start(allow(accessTo(device)));
  });

  test("a note plays at its own pitch, with its velocity, on any channel", () => {
    send(device, 0x93, 72, 127);
    expect(events).toEqual([expect.objectContaining({ type: "on", source: "midi:a:3:", note: 72, velocity: 1, exact: true })]);
    send(device, 0x83, 72, 32);
    expect(events[1].release).toBeCloseTo(32 / 127);
    expect(events[2].type).toBe("off");
  });

  test("a note-on with velocity 0 lets the key go, with the stand-in release velocity", () => {
    send(device, 0x90, 60, 100);
    send(device, 0x90, 60, 0);
    expect(events.map((e) => e.type)).toEqual(["on", "up", "off"]);
    expect(events[1].release).toBeCloseTo(64 / 127);
  });

  test("the pedal is down from 64", () => {
    send(device, 0xb0, 64, 64);
    send(device, 0x90, 60, 100);
    send(device, 0x80, 60, 0);
    expect(last(events).type).toBe("up");
    send(device, 0xb0, 64, 63);
    expect(last(events).type).toBe("off");
  });

  test.each([[0, 0, -1], [0, 64, 0], [127, 127, 1]])("bend bytes %s %s give %s", (lsb, msb, value) => {
    send(device, 0xe0, lsb, msb);
    expect(keys.bendValue).toBeCloseTo(value, 10);
  });

  test.each([120, 123])("controller %s lets everything on its channel go", (cc) => {
    send(device, 0x90, 60, 100);
    send(device, 0x91, 64, 100);
    send(device, 0xb0, 64, 127);
    send(device, 0xb0, cc, 0);
    expect(events.filter((e) => e.type === "off").map((e) => e.note)).toEqual([60]);
  });

  test("letting go of channel 2 leaves channel 11 alone", () => {
    send(device, 0x9a, 60, 100);
    send(device, 0xb1, 123, 0);
    expect(events.map((e) => e.type)).toEqual(["on"]);
  });

  test("controller 121 lifts the pedal and centres the wheel", () => {
    send(device, 0xe0, 127, 127);
    send(device, 0xb0, 64, 127);
    send(device, 0x90, 60, 100);
    send(device, 0x80, 60, 0);
    send(device, 0xb0, 121, 0);
    expect(events.filter((e) => e.type === "off")).toHaveLength(1);
    expect(keys.bendValue).toBe(0);
  });

  test("controller 1 is the mod wheel", () => {
    send(device, 0xb2, 1, 127);
    send(device, 0xb2, 1, 0);
    expect(events).toEqual([{ type: "wheel", value: 1 }, { type: "wheel", value: 0 }]);
  });

  test("controller 121 puts the mod wheel down, if it was ever moved", () => {
    send(device, 0xb0, 121, 0);
    expect(events.filter((e) => e.type === "wheel")).toEqual([]);
    send(device, 0xb0, 1, 90);
    send(device, 0xb0, 121, 0);
    expect(last(events.filter((e) => e.type === "wheel")).value).toBe(0);
  });

  test("clocks go to the clock tracker, from any device", () => {
    const heard = [];
    clock.listen((e) => heard.push(e));
    send(device, 0xfa);
    send(device, 0xf8);
    expect(heard).toEqual([{ type: "active", on: true }, { type: "clock", position: 0 }]);
  });

  test("clocks, other controllers and aftertouch do nothing", () => {
    [[0xf8], [0xfe], [0xb0, 2, 90], [0xd0, 50], [0xa0, 60, 50], [0xc0, 5]].forEach((m) => send(device, ...m));
    expect(events).toEqual([]);
  });
});

describe("devices", () => {
  test.each([
    ["unplugged", (midi, access, device) => {
      device.state = "disconnected";
      access.onstatechange({ port: device });
    }],
    ["turned off", (midi) => midi.stop()],
  ])("a playing song ends when its device is %s", async (_, end) => {
    const device = input("a");
    const access = accessTo(device);
    const midi = await start(allow(access));
    send(device, 0xfa);
    expect(clock.playing).toBe(true);
    end(midi, access, device);
    expect(clock.playing).toBe(false);
  });

  test("one plugged in later works too; one unplugged lets its notes and pedal go", async () => {
    const access = accessTo();
    await start(allow(access));
    expect(last(statuses)).toEqual({ state: "on", devices: [] });
    const device = input("a");
    access.inputs.set("a", device);
    access.onstatechange({ port: device });
    expect(last(statuses)).toEqual({ state: "on", devices: ["Device a"] });
    send(device, 0xb0, 64, 127);
    send(device, 0x90, 60, 100);
    send(device, 0xe0, 127, 127);
    device.state = "disconnected";
    access.onstatechange({ port: device });
    expect(events.filter((e) => e.type === "off")).toMatchObject([{ note: 60 }]);
    expect(keys.bendValue).toBe(0);
    expect(last(statuses)).toEqual({ state: "on", devices: [] });
  });

  test("turning off lets everything go and stops listening", async () => {
    const device = input("a");
    const access = accessTo(device);
    const midi = await start(allow(access));
    send(device, 0x90, 60, 100);
    midi.stop();
    expect(last(events).type).toBe("off");
    expect(last(statuses)).toEqual({ state: "off", devices: [] });
    expect([device.onmidimessage, access.onstatechange]).toEqual([null, null]);
  });

  test("turned off while the question is open, it stays off", async () => {
    let answer;
    const device = input("a");
    const nav = { requestMIDIAccess: () => new Promise((r) => { answer = r; }) };
    statuses = [];
    const midi = createMidiInput({ keys: createKeyTracker(), clock: createMidiClock() }, (s) => statuses.push(s), nav);
    const started = midi.start();
    expect(last(statuses).state).toBe("asking");
    midi.stop();
    answer(accessTo(device));
    await started;
    expect(last(statuses).state).toBe("off");
    expect(device.onmidimessage).toBeNull();
  });

  test.each([["NotAllowedError", "blocked"], ["SecurityError", "blocked"], ["InvalidStateError", "failed"]])("%s reads as %s", async (name, state) => {
    await start({ requestMIDIAccess: () => Promise.reject(Object.assign(new Error(), { name })) });
    expect(last(statuses).state).toBe(state);
  });

  test("a browser without MIDI says so", async () => {
    await start({});
    expect(last(statuses).state).toBe("unsupported");
  });
});
