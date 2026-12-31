// ─── Several voices ─────────────────────────────────────────────────────────
// Each voice is a full copy of the patch, as in the original (v3.0 manual, pages
// 43 and 211): an AudioEngine of its own. The first one, the lead, also holds
// what they share, such as the audio context and the volume. The canvas shows
// every module once, so what is done to one goes to its copy in each voice.

import AudioEngine from "./AudioEngine";
import { E4_NOTE } from "./units";
import { createVoiceAllocator } from "./voiceAllocator";

const MAX_VOICES = 32;
// The most copies of modules at once, which bounds the load on the processor. On
// an Apple M2 this many take 45 to 60% of what one core can do in time.
const MODULE_COPIES = 200;

const UNPLAYED = { note: E4_NOTE, velocity: 0 };
const midi = (v) => Math.max(0, Math.min(127, Math.round(v)));

class PolyEngine {
  constructor() {
    this.lead = new AudioEngine({ hearsKeys: false });
    this.voices = [this.lead];
    this.onVoices = null; // told { requested, current } when they change
    this._requested = 1;
    this._shown = 0; // the voice whose lights and steps the canvas shows
    this._rest = []; // { note, velocity } of each voice, in MIDI's numbers; see restOn
    this._common = new Set(); // modules that belong in the common area
    this._allocator = createVoiceAllocator();
    this._work = Promise.resolve();
    this.keys.listen((event) => this._onKey(event));
  }

  get ctx() { return this.lead.ctx; }
  get masterGain() { return this.lead.masterGain; }
  get keys() { return this.lead.keys; }
  get midiClock() { return this.lead.midiClock; }
  get mic() { return this.lead.mic; }
  get connections() { return this.lead.connections; }
  get modules() { return this.voices[this._shown].modules; } // to read, not to change
  get voiceCount() { return { requested: this._requested, current: this.voices.length }; }

  init() { this.lead.init(); }
  resumeIfNeeded() { this.lead.resumeIfNeeded(); }
  getScopeData() { return this.lead.getScopeData(); }
  extractInternalState(mod) { return this.lead.extractInternalState(mod); }

  // ── What the canvas does, in every voice ─────────────────────────────────

  async createModule(id, type, { common = false } = {}) {
    return this._inTurn(async () => {
      const mod = await this.lead.createModule(id, type);
      if (!mod) return null;
      if (common) this._common.add(id);
      for (const voice of this._others()) await voice.createModule(id, type);
      await this._fit();
      return mod;
    });
  }

  removeModule(id) {
    this._each((voice) => voice.removeModule(id));
    this._common.delete(id);
    this._inTurn(() => this._fit());
  }

  connect(...cable) {
    if (!this.lead.connect(...cable)) return false;
    this._others().forEach((voice) => voice.connect(...cable));
    return true;
  }

  disconnect(...cable) { this._each((voice) => voice.disconnect(...cable)); }
  setParam(...param) { this._each((voice) => voice.setParam(...param)); }
  setMute(id, muted) { this._each((voice) => voice.setMute(id, muted)); }
  triggerEnvelopes() { this._each((voice) => voice.triggerEnvelopes()); }
  releaseEnvelopes() { this._each((voice) => voice.releaseEnvelopes()); }
  holdClocks() { this._each((voice) => voice.holdClocks()); }
  startClocks() { this._each((voice) => voice.startClocks()); }

  // Sequences live on the engine's modules. Setting `steps` sends an edit on.
  editPattern(id, list, index, value) {
    this._each((voice) => {
      const mod = voice.modules.get(id);
      if (mod) mod[list][index] = value;
    });
  }

  restoreInternalState(id, state) {
    this._each((voice) => voice.restoreInternalState(voice.modules.get(id), state));
  }

  // The notes a patch was saved on, one for each voice. A voice without one rests
  // on E4, as in the original's files.
  restOn(notes, velocities = []) {
    this._rest = notes.map((note, i) => ({ note, velocity: velocities[i] ?? 0 }));
    this.voices.forEach((voice, i) => this._rested(voice, i));
  }

  _rested(voice, i) {
    if (!this._rest.length) return;
    const { note, velocity } = this._rest[i] ?? UNPLAYED;
    voice.restOn(note, velocity / 127);
  }

  // What to save for restOn: the last note of each voice, or the one it came with.
  // The original did this when a patch was stored in the synth (page 67).
  savedNotes() {
    const rest = Array.from(this._rest.slice(0, this._requested), (r) => r ?? UNPLAYED);
    if (!rest.length) return {};
    return { restNotes: rest.map((r) => r.note), restVelocities: rest.map((r) => r.velocity) };
  }

  // Before another patch opens, which starts with one voice.
  clear() {
    this._requested = 1;
    this._trim(1);
    this.lead.clear();
    this._rest = [];
    this._common.clear();
    this._allocator.reset();
    this._tell();
  }

  // ── The number of voices ─────────────────────────────────────────────────

  // Asks for `count` voices. There can be fewer; see _allowed.
  setVoices(count) {
    this._requested = Math.max(1, Math.min(MAX_VOICES, Math.round(count) || 1));
    this._tell();
    return this._inTurn(() => this._fit());
  }

  // Once everything asked for so far is done.
  settled() { return this._work; }

  // As many as were asked for, or as many as fit. The common area is not here
  // yet: a copy of it for every voice would be wrong, so then there is one.
  _allowed() {
    const { modules } = this.lead;
    const common = [...modules.values()].some((mod) => mod.type === "PolyAreaIn" || this._common.has(mod.id));
    if (common) return 1;
    return Math.max(1, Math.min(this._requested, Math.floor(MODULE_COPIES / Math.max(1, modules.size))));
  }

  async _fit() {
    const count = this._allowed();
    if (count === this.voices.length) return;
    this._trim(count);
    let added = false;
    while (this.voices.length < this._allowed()) {
      const voice = new AudioEngine({ lead: this.lead });
      await voice.copyLead();
      this._rested(voice, this.voices.length);
      this.voices.push(voice);
      added = true;
    }
    this._allocator.reset();
    if (added) {
      this.holdClocks();
      this.startClocks(); // on one beat
    }
    this._tell();
  }

  _trim(count) {
    const gone = this.voices.splice(count);
    if (this._shown >= this.voices.length) this._shown = 0;
    gone.forEach((voice) => voice.dispose());
  }

  _tell() { this.onVoices?.(this.voiceCount); }

  // One at a time: building takes a while, and must not run into other changes.
  _inTurn(job) {
    const done = this._work.then(job);
    this._work = done.catch(() => {});
    return done;
  }

  _others() { return this.voices.slice(1); }
  _each(fn) { this.voices.forEach(fn); }

  // ── Keys ─────────────────────────────────────────────────────────────────

  // A key goes down in one voice. When it goes up all are told, since only the
  // one that still plays it does anything.
  _onKey(event) {
    const key = `${event.source} ${event.note}`;
    if (event.type === "on") {
      const note = this.lead.heardNote(event);
      if (this.voices.length > 1) this._shown = this._allocator.take(key, note, this.voices.length);
      this._rest[this._shown] = { note: midi(note), velocity: midi(event.velocity * 127) };
    }
    if (event.type === "off") this._allocator.release(key);
    this.voices.forEach((voice, i) => voice.onKey(event, event.type !== "on" || i === this._shown));
  }
}

export { MAX_VOICES, MODULE_COPIES };
export default PolyEngine;
