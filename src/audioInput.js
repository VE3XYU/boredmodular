// The computer's microphone or audio interface, for the AudioIn modules. One
// input serves them all, and only a click turns it on.
//
// `open` puts a stream into the sound engine and returns the node it made.
// Listeners hear { state, name }: "off", "asking" (the browser's permission
// question is open), "on" with the name of the input, "blocked", "missing",
// "failed", "lost" when it was unplugged, or "unsupported".

// What helps a phone call spoils music. A mono input still comes as one channel.
const WANTED = { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } } };
const REASONS = { NotAllowedError: "blocked", SecurityError: "blocked", NotFoundError: "missing" };

const end = (stream) => stream.getTracks().forEach((t) => t.stop());

function createAudioInput(open, nav = navigator) {
  let status = { state: "off", name: "" };
  let live = null; // { stream, source }
  let attempt = 0; // stop() during the question makes its answer out of date
  const listeners = new Set();
  const say = (state, name = "") => {
    status = { state, name };
    listeners.forEach((listen) => listen(status));
  };
  const letGo = () => {
    if (!live) return;
    live.source.disconnect();
    end(live.stream);
    live = null;
  };

  return {
    status: () => status,
    listen(listener) {
      listeners.add(listener);
      listener(status);
      return () => { listeners.delete(listener); };
    },
    async start() {
      if (status.state === "asking" || status.state === "on") return;
      if (!nav.mediaDevices?.getUserMedia) {
        say("unsupported");
        return;
      }
      const mine = ++attempt;
      say("asking");
      let stream = null;
      try {
        stream = await nav.mediaDevices.getUserMedia(WANTED);
        if (mine !== attempt) {
          end(stream);
          return;
        }
        live = { stream, source: open(stream) };
        const [track] = stream.getAudioTracks();
        track.onended = () => { // unplugged, or taken back in the browser's settings
          if (mine !== attempt) return;
          letGo();
          say("lost");
        };
        say("on", track.label);
      } catch (e) {
        if (stream) end(stream);
        if (mine === attempt) say(REASONS[e.name] || "failed");
      }
    },
    stop() {
      attempt += 1;
      letGo();
      if (status.state !== "off") say("off");
    },
  };
}

export { createAudioInput };
