/** Plays a peer's incoming audio; a track arriving after the call was replaced is stopped. */
export function playRemoteAudio(
  peer: RTCPeerConnection,
  isCurrent: () => boolean,
  started: (track: MediaStreamTrack) => void,
) {
  const audio = new Audio();
  audio.autoplay = true;
  peer.ontrack = event => {
    if (!isCurrent()) {
      event.track.stop();
      return;
    }
    audio.srcObject = new MediaStream([event.track]);
    started(event.track);
  };
  return audio;
}

// A live MediaStream ignores playbackRate. Keep normal playback on the peer, and
// use the browser's pitch-preserving decoder for any rate the peer cannot supply.
const speechFormat = "audio/webm;codecs=opus";

function bufferedSpeech(stream: MediaStream, initial: number, fail: (message: string) => void) {
  if (!MediaSource.isTypeSupported(speechFormat) || !MediaRecorder.isTypeSupported(speechFormat))
    throw new Error("This window cannot change live speech speed.");
  const recorder = new MediaRecorder(stream, { mimeType: speechFormat, audioBitsPerSecond: 64000 });
  const output = new Audio(), media = new MediaSource(), url = URL.createObjectURL(media);
  const done = Promise.withResolvers<void>();
  const queue: Blob[] = [];
  let buffer: SourceBuffer | undefined;
  let closed = false, reading = false, finished = false;
  function close() {
    if (closed) return;
    closed = true;
    if (recorder.state !== "inactive") recorder.stop();
    queue.length = 0;
    output.pause();
    output.removeAttribute("src");
    output.load();
    URL.revokeObjectURL(url);
    done.resolve();
  }
  function failed() {
    if (closed) return;
    close();
    fail("Could not play at the selected speed. Choose 1× and try again.");
  }
  function pump() {
    if (closed || reading || !buffer || buffer.updating || media.readyState !== "open") return;
    try {
      // Bound the already played portion without discarding slower, unheard speech.
      if (buffer.buffered.length && output.currentTime - buffer.buffered.start(0) > 30) {
        buffer.remove(0, output.currentTime - 5);
        return;
      }
      const next = queue.shift();
      if (next) {
        reading = true;
        void next.arrayBuffer().then(bytes => {
          reading = false;
          if (!closed) buffer?.appendBuffer(bytes);
        }).catch(failed);
      } else if (finished) {
        if (!buffer.buffered.length) return failed();
        media.endOfStream();
      }
    } catch { failed(); }
  }
  function setRate(rate: number) {
    output.defaultPlaybackRate = output.playbackRate = rate;
  }
  media.addEventListener("sourceopen", () => {
    if (closed || buffer) return;
    try {
      buffer = media.addSourceBuffer(speechFormat);
      buffer.addEventListener("updateend", pump);
      buffer.addEventListener("error", failed);
      pump();
    } catch { failed(); }
  });
  recorder.ondataavailable = ({ data }) => {
    if (closed || !data.size) return;
    queue.push(data);
    pump();
  };
  recorder.onerror = failed;
  output.onerror = failed;
  recorder.onstop = () => { finished = true; pump(); };
  output.onended = close;
  try {
    output.src = url;
    output.preservesPitch = true;
    setRate(initial);
    // Let the decoder play the first decodable packet. Keep appending in
    // parallel, including after an underrun. Never pause to fill a quota.
    recorder.start(60);
    void output.play().catch(failed);
  } catch (error) {
    close();
    throw error;
  }
  return {
    close, setRate,
    finish() {
      if (recorder.state === "recording") recorder.stop();
      return done.promise;
    },
  };
}

type SessionEvent = {
  type?: string;
  session?: { audio?: { output?: { speed?: number } } };
  error?: { event_id?: string };
};

/** One connection can read several replies. Only a confirmed service rate
 * counts towards the requested speed. A change during speech stays local. */
export function speechTempo(
  audio: HTMLAudioElement, events: RTCDataChannel, signal: AbortSignal, fail: (message: string) => void,
) {
  let target = 1, source = 1, adjustable = false, active = false;
  let pending: string | undefined;
  let player: ReturnType<typeof bufferedSpeech> | undefined;
  function apply() {
    if (signal.aborted || !(audio.srcObject instanceof MediaStream)) return;
    const rate = target / source;
    if (player) return player.setRate(rate);
    if (!active) return;
    if (rate === 1) {
      audio.muted = false;
      return;
    }
    try {
      audio.muted = true;
      player = bufferedSpeech(audio.srcObject, rate, fail);
    } catch { fail("This window cannot play at the selected speed. Choose 1× and try again."); }
  }
  signal.addEventListener("abort", () => {
    player?.close();
  }, { once: true });
  return {
    attach: apply,
    set(value: number) { target = value; apply(); },
    receive(event: SessionEvent) {
      const rate = event.session?.audio?.output?.speed;
      if (event.type === "error" && pending && event.error?.event_id === pending) {
        adjustable = false;
        pending = undefined;
        return true;
      }
      if (event.type !== "session.started" && event.type !== "session.updated") return false;
      if (typeof rate === "number" && rate >= 0.5 && rate <= 1.5) {
        adjustable = true;
        source = rate;
        apply();
      }
      if (event.type === "session.updated" && rate !== undefined) pending = undefined;
      return false;
    },
    begin(value: number) {
      if (signal.aborted) return;
      target = value;
      // Request the service rate before the next utterance. Local playback
      // covers the difference until the sender confirms its effective rate.
      const speed = Math.min(value, 1.5);
      if (adjustable && source !== speed && events.readyState === "open") {
        pending = crypto.randomUUID();
        try {
          events.send(JSON.stringify({ type: "session.update", event_id: pending, session: { audio: { output: { speed } } } }));
        } catch { adjustable = false; pending = undefined; }
      }
      active = true;
      apply();
    },
    async finish() {
      active = false;
      await player?.finish();
      player = undefined;
      audio.muted = true;
    },
  };
}
