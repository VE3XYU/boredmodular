// Which voice plays a key when several can (v3.0 manual, page 43). When all are
// in use the newest key takes the voice of the oldest note, but the lowest note
// stays. The manual says no more. Ours: a free voice is the one free longest,
// and a note that lost its voice does not come back.
function createVoiceAllocator() {
  let held = []; // { key, note, voice }, oldest first
  let freed = []; // voices whose key went up, longest ago first

  const freeVoice = (count) => {
    for (let v = 0; v < count; v += 1) {
      if (!freed.includes(v) && !held.some((h) => h.voice === v)) return v; // never used
    }
    return freed.find((v) => v < count);
  };
  const oldestToLose = (note) => {
    const lowest = Math.min(note, ...held.map((h) => h.note));
    const kept = held.find((h) => h.note === lowest);
    return held.find((h) => h !== kept) || held[0];
  };

  return {
    take(key, note, count) {
      const before = held.find((h) => h.key === key);
      const voice = before?.voice ?? freeVoice(count) ?? oldestToLose(note).voice;
      held = held.filter((h) => h.voice !== voice);
      freed = freed.filter((v) => v !== voice);
      held.push({ key, note, voice });
      return voice;
    },
    release(key) {
      const ended = held.find((h) => h.key === key);
      if (!ended) return;
      held = held.filter((h) => h !== ended);
      freed.push(ended.voice);
    },
    reset() {
      held = [];
      freed = [];
    },
  };
}

export { createVoiceAllocator };
