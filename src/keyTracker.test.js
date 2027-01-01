import { createKeyTracker } from "./keyTracker";

let keys, events;
beforeEach(() => {
  keys = createKeyTracker();
  events = [];
  keys.listen((e) => events.push(e));
});
const heard = () => events.splice(0).map((e) => [e.type, e.source, e.note]);

test("a key says how hard it was hit, and how fast it was let go", () => {
  keys.down("midi:a:0", 60, { velocity: 0.5, exact: true });
  expect(events.splice(0)).toEqual([{ type: "on", source: "midi:a:0", note: 60, velocity: 0.5, exact: true, target: undefined, legato: false }]);
  keys.up("midi:a:0", 60, 0.25);
  expect(events).toEqual([{ type: "up", source: "midi:a:0", note: 60, release: 0.25 }, { type: "off", source: "midi:a:0", note: 60 }]);
});

test("keys that cannot tell use 0.8, and MIDI's 64 of 127 on release", () => {
  keys.down("keys", 60);
  expect(events[0]).toMatchObject({ velocity: 0.8, exact: false });
  keys.up("keys", 60);
  expect(events[1].release).toBeCloseTo(64 / 127);
});

test("letting go of a key that is not down does nothing", () => {
  keys.up("keys", 60);
  expect(events).toEqual([]);
});

test("the same note from two sources is two keys", () => {
  keys.down("keys", 60);
  keys.down("midi:a:0", 60);
  heard();
  keys.up("keys", 60);
  expect(heard()).toEqual([["up", "keys", 60], ["off", "keys", 60]]);
});

describe("the pedal", () => {
  test("holds a key until it is lifted, though the key itself goes up at once", () => {
    keys.down("midi:a:0", 60);
    keys.pedal("midi:a:0", true);
    heard();
    keys.up("midi:a:0", 60);
    expect(heard()).toEqual([["up", "midi:a:0", 60]]);
    keys.pedal("midi:a:0", false);
    expect(heard()).toEqual([["off", "midi:a:0", 60]]);
  });

  test("lets go only of keys that are up", () => {
    keys.pedal("midi:a:0", true);
    [60, 64].forEach((n) => keys.down("midi:a:0", n));
    keys.up("midi:a:0", 60);
    heard();
    keys.pedal("midi:a:0", false);
    expect(heard()).toEqual([["off", "midi:a:0", 60]]);
  });

  test("a held key played again is down again", () => {
    keys.pedal("midi:a:0", true);
    keys.down("midi:a:0", 60);
    keys.up("midi:a:0", 60);
    keys.down("midi:a:0", 60);
    heard();
    keys.pedal("midi:a:0", false);
    expect(heard()).toEqual([]);
  });

  test("two pedals: both have to be lifted", () => {
    keys.pedal("midi:a:0", true);
    keys.pedal("midi:b:0", true);
    keys.down("keys", 60);
    keys.up("keys", 60);
    heard();
    keys.pedal("midi:a:0", false);
    expect(heard()).toEqual([]);
    keys.pedal("midi:b:0", false);
    expect(heard()).toEqual([["off", "keys", 60]]);
  });
});

test("a device that goes away takes its keys, pedal and bend with it, and nobody else's", () => {
  keys.down("keys", 60);
  keys.down("midi:a:0", 64);
  keys.down("midi:a:3", 65);
  keys.down("midi:b:0", 67);
  keys.pedal("midi:a:0", true);
  keys.bend("midi:a:0", 1);
  events.length = 0;
  keys.forget("midi:a:");
  expect(events.filter((e) => e.type === "off").map((e) => e.note)).toEqual([64, 65]);
  expect(keys.bendValue).toBe(0);
  events.length = 0;
  keys.up("keys", 60);
  expect(heard()).toEqual([["up", "keys", 60], ["off", "keys", 60]]);
});

test("a device that goes away leaves another one's bend alone", () => {
  keys.bend("midi:a:0", 1);
  keys.bend("midi:b:0", 0.5);
  keys.forget("midi:a:");
  expect(keys.bendValue).toBe(0.5);
});

test("releaseAll ends its notes even under someone else's pedal, and leaves the wheel where it is", () => {
  keys.pedal("midi:b:0:", true);
  keys.bend("midi:a:0:", 1);
  keys.down("midi:a:0:", 60);
  keys.down("midi:a:0:", 64);
  keys.up("midi:a:0:", 64); // only the pedal holds this one
  keys.down("midi:b:0:", 67);
  heard();
  keys.releaseAll("midi:a:0:");
  expect(heard()).toEqual([["up", "midi:a:0:", 60], ["off", "midi:a:0:", 60], ["off", "midi:a:0:", 64]]);
  expect(keys.bendValue).toBe(1);
});

test("releaseAll lifts its pedal from other sources' keys", () => {
  keys.pedal("midi:a:0:", true);
  keys.down("keys", 60);
  keys.up("keys", 60);
  heard();
  keys.releaseAll("midi:a:0:");
  expect(heard()).toEqual([["off", "keys", 60]]);
});
