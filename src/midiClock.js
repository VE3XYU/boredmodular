// The clock of a MIDI device, and where it is in its song. Modules listen here.
//
// Listeners hear:
//   clock   one of the 24 in a quarter note. `position` counts them from the
//           start of the song, and is null while the song is stopped: a device
//           may go on sending clocks then
//   active  the song starts or stops, `on` says which

const CLOCKS_PER_SIXTEENTH = 6; // the song position counts in sixteenths

function createMidiClock() {
  const listeners = new Set();
  const tell = (event) => listeners.forEach((fn) => fn(event));
  let leader = null; // the one device whose clock counts; two would double it
  let position = 0; // of the next clock
  let stopped = false; // a device that never said anything but clocks is not
  let playing = false;
  // Other devices that are stopped, and where in their song.
  const places = new Map();

  const lead = (device) => {
    leader = device;
    stopped = places.has(device);
    position = places.get(device) ?? 0;
    places.delete(device);
  };
  const play = (on) => {
    stopped = !on;
    if (on === playing) return;
    playing = on;
    tell({ type: "active", on });
  };

  return {
    get playing() {
      return playing;
    },
    listen(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    receive(device, [status, low, high]) {
      const starts = status === 0xfa || status === 0xfb;
      // The first to send a clock leads, until another starts its song.
      if (device !== leader && (starts || (status === 0xf8 && leader === null))) lead(device);
      const leads = device === leader;
      if (starts) {
        if (status === 0xfa) position = 0;
        play(true);
      } else if (status === 0xf8) {
        if (leads) tell({ type: "clock", position: stopped ? null : position++ });
      } else if (status === 0xfc) {
        if (leads) play(false);
        else places.set(device, places.get(device) ?? 0);
      } else if (status === 0xf2) {
        const place = (high * 128 + low) * CLOCKS_PER_SIXTEENTH;
        if (!leads) places.set(device, place);
        else {
          position = place;
          stopped = !playing; // it waits there for Continue
        }
      }
    },
    // A device is gone, or all of them.
    forget(device) {
      if (device === undefined) places.clear();
      else places.delete(device);
      if (device !== undefined && device !== leader) return;
      play(false);
      leader = null;
    },
  };
}

export { createMidiClock };
