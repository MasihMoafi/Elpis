/** Feed MPEG frames to the media buffer as they arrive. A plain media URL waits for the complete response in Chromium. */
export async function playStreamingAudio(
  audio: HTMLAudioElement, url: string, signal: AbortSignal, prefetched?: Promise<Response>,
  shouldPlay = () => true, next?: (complete?: Blob) => Promise<Response | undefined>,
) {
  if (!MediaSource.isTypeSupported("audio/mpeg")) throw new Error("This browser cannot play the streaming voice.");
  const media = new MediaSource(), address = URL.createObjectURL(media);
  const transfer = new AbortController(), combined = AbortSignal.any([signal, transfer.signal]);
  let failure: Error | null = null;
  const speed = audio.playbackRate;
  const aborted = () => { audio.pause(); audio.removeAttribute("src"); audio.load(); };
  combined.addEventListener("abort", aborted, { once: true });
  const event = (target: EventTarget, name: string) => new Promise<void>((resolve, reject) => {
    const clean = () => { target.removeEventListener(name, done); combined.removeEventListener("abort", cancel); };
    const done = () => { clean(); resolve(); };
    const cancel = () => { clean(); reject(failure ?? new DOMException("Reading stopped", "AbortError")); };
    target.addEventListener(name, done, { once: true });
    combined.addEventListener("abort", cancel, { once: true });
    if (combined.aborted) cancel();
  });
  audio.onerror = () => { failure = new Error("The speech stream could not be played."); transfer.abort(); };
  const ended = event(audio, "ended");
  ended.catch(() => {});
  try {
    const opened = event(media, "sourceopen");
    audio.src = address;
    audio.playbackRate = speed;
    audio.preservesPitch = true;
    if (shouldPlay()) void audio.play().catch(error => {
      if (error?.name === "AbortError" && !combined.aborted) return;
      failure = error; transfer.abort();
    });
    await opened;
    const buffer = media.addSourceBuffer("audio/mpeg");
    const failed = () => { failure = new Error("The speech stream is invalid."); transfer.abort(); };
    buffer.addEventListener("error", failed);
    try {
      const append = async (response: Response) => {
        if (!response.ok || !response.body) throw new Error("The reader could not start this passage.");
        const reader = response.body.getReader();
        // Reuse the bytes already delivered to the player. A replay must not
        // hold up the first frame or retain an unbounded or interrupted stream.
        let replay: ArrayBuffer[] | null = [];
        let bytes = 0;
        const cancelRead = () => { void reader.cancel().catch(() => {}); };
        combined.addEventListener("abort", cancelRead, { once: true });
        if (combined.aborted) cancelRead();
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            const updated = event(buffer, "updateend");
            updated.catch(() => {});
            const part = new Uint8Array(value).buffer;
            buffer.appendBuffer(part);
            await updated;
            bytes += part.byteLength;
            if (bytes > 4 * 1024 * 1024) replay = null;
            else replay?.push(part);
          }
        } finally { combined.removeEventListener("abort", cancelRead); await reader.cancel().catch(() => {}); }
        if (!bytes) throw new Error("The reader returned no audio.");
        return replay ? new Blob(replay, { type: "audio/mpeg" }) : undefined;
      };
      let recorded = await append(await (prefetched ?? fetch(url, { signal: combined })));
      while (next && !combined.aborted) {
        // Bound the lookahead even while paused. Keep playing as data arrives.
        while (buffer.buffered.length && buffer.buffered.end(buffer.buffered.length - 1) - audio.currentTime > 12)
          await event(audio, "timeupdate");
        const response = await next(recorded);
        if (!response) break;
        if (buffer.buffered.length && audio.currentTime - buffer.buffered.start(0) > 30) {
          const removed = event(buffer, "updateend");
          removed.catch(() => {});
          buffer.remove(0, audio.currentTime - 5);
          await removed;
        }
        recorded = await append(response);
      }
      if (media.readyState === "open") media.endOfStream();
      await ended;
      if (!combined.aborted) return recorded;
    } finally { buffer.removeEventListener("error", failed); }
  } finally {
    transfer.abort();
    combined.removeEventListener("abort", aborted);
    audio.onerror = null;
    URL.revokeObjectURL(address);
  }
}
