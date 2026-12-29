// Patches saved without a pitchVersion come from when a note replaced an
// oscillator's pitch instead of adding to it, and when new oscillators started
// lower than E4. A played oscillator moves to E4, where notes sound as written;
// its coarse and fine settings are kept and now count.

export const PITCH_VERSION = 2;

const E4_FREQ = 440 * Math.pow(2, -5 / 12);
const OLD_DEFAULTS = new Map([
  ["OscA", 220], ["OscB", 220], ["OscC", 220], ["SpectralOsc", 220], ["MasterOsc", 220], ["FormantOsc", 150],
]);
const NOTE_SOURCES = new Set(["Keyboard", "NoteSeqA", "NoteSeqB"]);

// OscC has one pitch input. The others have two, once called PitchMod1 and 2.
const isPitchInput = (type, port) => (type === "OscC" ? port === "PitchMod" : /^Pitch(Mod)?[12]$/.test(port));

// The Chorus had one output, Out, before it had the manual's L and R.
export function migrateStereo(patch) {
  const choruses = new Set(patch.modules.filter((m) => m.type === "Chorus").map((m) => m.id));
  return {
    ...patch,
    connections: (patch.connections || []).map((c) => (
      choruses.has(c.fromId) && c.fromPort === "Out" ? { ...c, fromPort: c.toPort === "InR" ? "R" : "L" } : c
    )),
  };
}

export function migratePitch(patch) {
  if (patch.pitchVersion >= PITCH_VERSION) return patch;
  const types = new Map(patch.modules.map((m) => [m.id, m.type]));
  const played = new Set((patch.connections || [])
    .filter((c) => NOTE_SOURCES.has(types.get(c.fromId)) && c.fromPort === "Note" && isPitchInput(types.get(c.toId), c.toPort))
    .map((c) => c.toId));
  return {
    ...patch,
    modules: patch.modules.map((m) => (!OLD_DEFAULTS.has(m.type) ? m : {
      ...m,
      params: { frequency: OLD_DEFAULTS.get(m.type), ...m.params, ...(played.has(m.id) ? { frequency: E4_FREQ } : {}) },
    })),
  };
}
