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
  let stopped = false; // by Stop. A device that never said Start is not stopped
  let playing = false;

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
      // The first to send anything leads, until another starts its song.
      if (starts || leader === null || (status === 0xf2 && !playing)) {
        if (![0xf2, 0xf8, 0xfa, 0xfb, 0xfc].includes(status)) return;
        leader = device;
      }
      if (device !== leader) return;
      if (status === 0xf8) tell({ type: "clock", position: stopped ? null : position++ });
      else if (status === 0xf2) position = (high * 128 + low) * CLOCKS_PER_SIXTEENTH;
      else if (status === 0xfc) play(false);
      else if (starts) {
        if (status === 0xfa) position = 0;
        play(true);
      }
    },
    // A device is gone, or all of them.
    forget(device = leader) {
      if (device !== leader) return;
      leader = null;
      position = 0;
      play(false);
      stopped = false;
    },
  };
}

export { createMidiClock };
