// Which keys are down, whoever pressed them: the computer keyboard ("keys"), the
// piano under a Keyboard ("piano:<id>") or MIDI ("midi:<device>:<channel>").
// Modules listen here and never ask where a key came from.
//
// Listeners hear:
//   on    a key goes down. `exact` notes are not moved by a Keyboard's Oct, and
//         `target` is the one Keyboard the key belongs to, if it is not for all
//   up    the key goes up, `release` is how fast
//   off   the note ends: at the same time, or later when the pedal is lifted
//   bend  the pitch wheel moves, -1 to 1

const KEY_VELOCITY = 0.8; // of keys that cannot tell
const RELEASE_VELOCITY = 64 / 127; // MIDI's stand-in for the same

function createKeyTracker() {
  const sounding = new Map(); // "source note" -> { source, note, down }
  const pedals = new Set(); // sources whose pedal is down
  const bends = new Map(); // source -> value, the last one moved at the end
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
      sounding.set(keyOf(source, note), { source, note, down: true });
      tell({ type: "on", source, note, velocity, exact, target });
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
    // Everything from sources that start with `prefix`.
    releaseAll(prefix) {
      const ours = (source) => source.startsWith(prefix);
      const lifted = [...pedals].filter(ours);
      lifted.forEach((source) => pedals.delete(source));
      [...sounding.values()].filter((k) => k.down && ours(k.source)).forEach((k) => tracker.up(k.source, k.note));
      if (lifted.length) endReleased();
      const bent = [...bends.keys()].filter(ours);
      bent.forEach((source) => bends.delete(source));
      if (bent.length) tell({ type: "bend", value: tracker.bendValue });
    },
  };
  return tracker;
}

export { createKeyTracker };
