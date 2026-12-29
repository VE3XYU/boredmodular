// ─── The signal scale ───────────────────────────────────────────────────────
// Every cable carries the same scale: 1 is 64 units in the manual. At a pitch
// input one unit is a semitone, counted from E4 (v3.0 manual, page 28).

const noteFreq = (midi) => 440 * Math.pow(2, (midi - 69) / 12);
const E4_NOTE = 64;
const E4_FREQ = noteFreq(E4_NOTE);
const noteSignal = (midi) => (midi - E4_NOTE) / 64;

export { E4_FREQ, E4_NOTE, noteFreq, noteSignal };
