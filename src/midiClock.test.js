import { createMidiClock } from "./midiClock";

const CLOCK = 0xf8, START = 0xfa, CONTINUE = 0xfb, STOP = 0xfc, POSITION = 0xf2;
let clock, events;
const send = (device, ...bytes) => clock.receive(device, bytes);
const ticks = (count, device = "a") => { for (let i = 0; i < count; i++) send(device, CLOCK); };
const positions = () => events.filter((e) => e.type === "clock").map((e) => e.position);
const active = () => events.filter((e) => e.type === "active").map((e) => e.on);

beforeEach(() => {
  clock = createMidiClock();
  events = [];
  clock.listen((e) => events.push(e));
});

test("counts from Start, and the first clock after it is the beat", () => {
  ticks(5);
  send("a", START);
  ticks(3);
  expect(positions()).toEqual([0, 1, 2, 3, 4, 0, 1, 2]);
});

test("Start and Continue are active until Stop", () => {
  expect(clock.playing).toBe(false);
  send("a", START);
  expect(clock.playing).toBe(true);
  send("a", START);
  send("a", STOP);
  send("a", CONTINUE);
  expect(active()).toEqual([true, false, true]);
});

test("a stopped device may go on sending clocks, but the song stands still", () => {
  send("a", START);
  ticks(2);
  send("a", STOP);
  ticks(2);
  send("a", CONTINUE);
  ticks(1);
  expect(positions()).toEqual([0, 1, null, null, 2]);
});

test("the song position counts in sixteenths, of 6 clocks each", () => {
  send("a", START);
  send("a", STOP);
  send("a", POSITION, 3, 1); // 131
  send("a", CONTINUE);
  ticks(1);
  expect(positions()).toEqual([131 * 6]);
});

test("two devices do not double the clock: the first leads until another one starts", () => {
  ticks(1, "a");
  ticks(1, "b");
  send("b", STOP);
  ticks(1, "a");
  expect(positions()).toEqual([0, 1]);
  send("b", START);
  ticks(1, "a");
  ticks(2, "b");
  expect(positions()).toEqual([0, 1, 0, 1]);
});

test("a device that is stopped can be sent to its place before it takes the lead", () => {
  ticks(1, "a");
  send("b", POSITION, 4, 0);
  send("b", CONTINUE);
  ticks(1, "b");
  expect(positions()).toEqual([0, 24]);
});

test("clocks between a song position and Continue do not move the song", () => {
  send("a", POSITION, 16, 0);
  ticks(3);
  send("a", CONTINUE);
  ticks(2);
  expect(positions()).toEqual([null, null, null, 96, 97]);
});

test("a Stop or a song position alone does not take the lead", () => {
  send("b", STOP);
  send("c", POSITION, 1, 0);
  ticks(2, "a");
  expect(positions()).toEqual([0, 1]);
});

test("a device that said Stop before it led is stopped when it does", () => {
  send("a", STOP);
  ticks(2, "a");
  expect(positions()).toEqual([null, null]);
});

test("a device takes the lead at its own place, not at the other one's", () => {
  send("a", START);
  ticks(3, "a");
  send("b", POSITION, 16, 0);
  send("b", CONTINUE);
  ticks(2, "b");
  expect(positions()).toEqual([0, 1, 2, 96, 97]);
});

test("the leader's song is not moved by another device", () => {
  send("a", START);
  send("b", POSITION, 4, 0);
  ticks(1, "a");
  expect(positions()).toEqual([0]);
});

test("when the leader goes, Active drops and the next device can lead", () => {
  send("a", START);
  ticks(3);
  clock.forget("b");
  expect(active()).toEqual([true]);
  clock.forget("a");
  expect(active()).toEqual([true, false]);
  ticks(1, "b");
  expect(positions()).toEqual([0, 1, 2, 0]);
});

test("forgetting everything stops whoever leads", () => {
  send("a", START);
  clock.forget();
  expect(clock.playing).toBe(false);
});

test("other system messages do nothing", () => {
  [[0xfe], [0xff], [0xf1, 3], [0xf3, 1], [0xf6], [0xf0, 1, 0xf7]].forEach((m) => send("a", ...m));
  ticks(1, "b");
  expect(events).toEqual([{ type: "clock", position: 0 }]);
});
