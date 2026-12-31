// MIDI from the browser to the key tracker (keyTracker.js) and the clock tracker
// (midiClock.js). Every device and every channel plays.
//
// onStatus hears { state, devices }: "off", "asking" (the browser's permission
// question is open), "on" with the names of the devices, "blocked", "failed", or
// "unsupported" when the browser has no MIDI.

const WHEEL = 1;
const PEDAL = 64;
const RESET = 121; // all controllers
const ALL_OFF = new Set([120, 123]);

function receive({ keys, clock }, deviceId, data) {
  const [status, a, b] = data;
  if (status >= 0xf0) return clock.receive(deviceId, data); // for no channel
  const source = `midi:${deviceId}:${status & 0x0f}:`; // the last colon tells channel 1 from 10
  switch (status & 0xf0) {
    case 0x90:
      if (b > 0) keys.down(source, a, { velocity: b / 127, exact: true });
      else keys.up(source, a); // a note-off with no velocity of its own
      break;
    case 0x80: keys.up(source, a, b / 127); break;
    case 0xb0:
      if (a === PEDAL) keys.pedal(source, b >= 64);
      else if (a === WHEEL) keys.wheel(source, b / 127);
      else if (a === RESET) keys.reset(source);
      else if (ALL_OFF.has(a)) keys.releaseAll(source);
      break;
    case 0xe0: {
      // 0 to 16383 with the middle at 8192, so there is one step less above it.
      const steps = b * 128 + a - 8192;
      keys.bend(source, steps / (steps > 0 ? 8191 : 8192));
      break;
    }
    default:
  }
}

function createMidiInput({ keys, clock }, onStatus, nav = navigator) {
  let access = null;
  let attempt = 0; // stop() during the question makes its answer out of date
  const say = (state, devices = []) => onStatus({ state, devices });

  const attach = () => {
    const connected = [...access.inputs.values()].filter((i) => i.state !== "disconnected");
    connected.forEach((device) => {
      device.onmidimessage = (e) => receive({ keys, clock }, device.id, e.data);
    });
    say("on", connected.map((i) => i.name || "MIDI device"));
  };

  return {
    async start() {
      if (!nav.requestMIDIAccess) return say("unsupported");
      const mine = ++attempt;
      say("asking");
      try {
        const granted = await nav.requestMIDIAccess();
        if (mine !== attempt) return;
        access = granted;
        access.onstatechange = ({ port }) => {
          if (port.type !== "input") return;
          if (port.state === "disconnected") {
            keys.forget(`midi:${port.id}:`);
            clock.forget(port.id);
          }
          attach();
        };
        attach();
      } catch (e) {
        if (mine === attempt) say(e.name === "NotAllowedError" || e.name === "SecurityError" ? "blocked" : "failed");
      }
    },
    stop() {
      attempt++;
      if (access) {
        access.onstatechange = null;
        access.inputs.forEach((device) => {
          device.onmidimessage = null;
          device.close();
        });
        access = null;
      }
      keys.forget("midi:");
      clock.forget();
      say("off");
    },
  };
}

export { createMidiInput };
