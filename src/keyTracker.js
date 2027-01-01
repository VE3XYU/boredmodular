// Which keys are down, whoever pressed them: the computer keyboard ("keys"), the
// piano under a Keyboard ("piano:<id>:") or MIDI ("midi:<device>:<channel>:").
// Modules listen here and never ask where a key came from.
//
// Listeners hear:
//   on    a key goes down. `exact` notes are not moved by a Keyboard's Oct, and
//         `target` is the one Keyboard the key belongs to, if it is not for all.
//         `legato` says that another key was still down
//   up    the key goes up, `release` is how fast
//   off   the note ends: at the same time, or later when the pedal is lifted
//   bend  the pitch wheel moves, -1 to 1
//   wheel the mod wheel moves, 0 to 1

const KEY_VELOCITY = 0.8; // of keys that cannot tell
const RELEASE_VELOCITY = 64 / 127; // MIDI's stand-in for the same

function createKeyTracker() {
  const sounding = new Map(); // "source note" -> { source, note, down }
  const pedals = new Set(); // sources whose pedal is down
  const bends = new Map(); // source -> value, the last one moved at the end
  const wheels = new Set(); // sources whose mod wheel has moved
  const listeners = new Set();
  const tell = (event) => listeners.forEach((fn) => fn(event));
  const keyOf = (source, note) => `${source} ${note}`;

  const end = ({ source, note }) => {
    sounding.delete(keyOf(source, note));
    tell({ type: "off", source, note });
  };
  const endReleased = () => {
    if (!pedals.size) [...sounding.values()].filter((k) => !k.down).forEach(end);
  };
  const tracker = {
    get bendValue() {
      return [...bends.values()].pop() ?? 0;
    },
    listen(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    down(source, note, { velocity = KEY_VELOCITY, exact = false, target } = {}) {
      const own = keyOf(source, note);
      const legato = [...sounding].some(([key, { down }]) => down && key !== own);
      sounding.set(own, { source, note, down: true });
      tell({ type: "on", source, note, velocity, exact, target, legato });
    },
    up(source, note, release = RELEASE_VELOCITY) {
      const key = sounding.get(keyOf(source, note));
      if (!key?.down) return;
      key.down = false;
      tell({ type: "up", source, note, release });
      if (!pedals.size) end(key);
    },
    pedal(source, down) {
      if (down) pedals.add(source);
      else if (pedals.delete(source)) endReleased();
    },
    bend(source, value) {
      bends.delete(source);
      bends.set(source, value);
      tell({ type: "bend", value: tracker.bendValue });
    },
    // It stays where it was left, also when its device goes.
    wheel(source, value) {
      wheels.add(source);
      tell({ type: "wheel", value });
    },
    // Pedal, pitch wheel and mod wheel, as MIDI's controller 121 asks.
    reset(source) {
      tracker.pedal(source, false);
      tracker.bend(source, 0);
      if (wheels.has(source)) tracker.wheel(source, 0);
    },
    // Ends every note of the sources that start with `prefix`, whoever's pedal is
    // down, and lifts their own pedals.
    releaseAll(prefix) {
      const ours = (source) => source.startsWith(prefix);
      const notes = [...sounding.values()].filter((k) => ours(k.source));
      notes.filter((k) => k.down).forEach((k) => tracker.up(k.source, k.note));
      notes.filter((k) => sounding.has(keyOf(k.source, k.note))).forEach(end);
      [...pedals].filter(ours).forEach((source) => tracker.pedal(source, false));
    },
    // The same for sources that are gone, and their pitch wheels with them.
    forget(prefix) {
      tracker.releaseAll(prefix);
      const bent = [...bends.keys()].filter((source) => source.startsWith(prefix));
      bent.forEach((source) => bends.delete(source));
      if (bent.length) tell({ type: "bend", value: tracker.bendValue });
    },
  };
  return tracker;
}

export { createKeyTracker };
