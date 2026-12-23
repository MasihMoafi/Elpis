"use client";

import { KEEP_OPEN_MS, VOICED_AHEAD, replayBuffer, spokenPieces, selectedPieces, useReadAloudSource } from "./read-aloud-text.ts";
import type { Playback, LiveSpeech, Speech } from "./read-aloud-text.ts";
export { spokenPieces, selectedPieces } from "./read-aloud-text.ts";
export type { LiveSpeech } from "./read-aloud-text.ts";
import { playRemoteAudio, speechTempo } from "@/lib/remote-audio";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api, expiredReading, sessionReady } from "@/lib/api";
import { READ_ALOUD_AUDIO } from "@/lib/love-spot-audio";
import { errorText } from "@/lib/error-text.mts";
import { playStreamingAudio } from "@/lib/streaming-audio";
import { useMatildaSpeech } from "@/lib/matilda-speech";
import { appStorage } from "@/lib/projects";
const SpeechContext = createContext<Speech | null>(null);
export const useReadAloud = () => useContext(SpeechContext);
// A pinned reply can arrive before its reader. Keep it queued until the initial status resolves.
const ReaderPending = createContext(false);
export const useReadAloudPending = () => useContext(ReaderPending);

/** One player with generated silence as input. Closing its request also retires its native session. */
export function ReadAloud({
  threadId,
  enabled,
  available = READ_ALOUD_AUDIO.available,
  unavailableReason,
  children,
}: {
  threadId?: string;
  enabled: boolean;
  available?: boolean;
  unavailableReason?: string | undefined;
  children: ReactNode;
}) {
  const [active, setActive] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const [error, setError] = useState<Speech["error"]>(null);
  const source = useReadAloudSource();
  const speedKey = "elpis-read-aloud-speed";
  const [chosenSpeed, updateSpeed] = useState<number | null>(() => {
    try {
      const value = Number(appStorage().getItem(speedKey) ?? localStorage.getItem(speedKey));
      return value >= 0.5 && value <= 2 ? value : null;
    } catch { return null; }
  });
  const speed = chosenSpeed ?? source.preferredSpeed ?? 1;
  const speedRef = useRef(speed);
  speedRef.current = speed;
  function applySpeed(value: number) {
    if (!Number.isFinite(value) || value < 0.5 || value > 2) return;
    speedRef.current = value;
    updateSpeed(value);
    if (local.current) {
      const { audio, generatedSpeed } = local.current;
      audio.defaultPlaybackRate = audio.playbackRate = value / generatedSpeed;
    }
    call.current?.tempo?.set(value);
  }
  useEffect(() => {
    const changed = () => {
      try {
        const value = Number(appStorage().getItem(speedKey));
        if (value !== speedRef.current) applySpeed(value);
      } catch { /* Keep this window's selection. */ }
    };
    const off = window.elpisDesktop?.storage?.onChange?.(key => { if (key === speedKey) changed(); });
    window.addEventListener(speedKey, changed);
    window.addEventListener("storage", changed);
    return () => {
      off?.();
      window.removeEventListener(speedKey, changed);
      window.removeEventListener("storage", changed);
    };
  }, []);
  function setSpeed(value: number) {
    if (!Number.isFinite(value) || value < 0.5 || value > 2) return;
    applySpeed(value);
    try { appStorage().setItem(speedKey, String(value)); } catch { /* Applies for this session. */ }
    window.dispatchEvent?.(new Event(speedKey));
  }
  const call = useRef<Playback | null>(null);
  const voice = useMatildaSpeech(!!call.current?.automatic);
  useEffect(() => {
    if (call.current?.automatic && voice.muted && !voice.pending) stop();
  }, [voice]);
  const [replay] = useState(replayBuffer);
  const local = useRef<{
    controller: AbortController;
    audio: HTMLAudioElement;
    generatedSpeed: number;
    revision: string | undefined;
    threadId: string | undefined;
  } | null>(null);
  /** One live reading: text may keep arriving while earlier pieces play; the next pieces are voiced ahead of playback. */
  function openLive(id: string, literal = false): LiveSpeech {
    stop();
    setError(null);
    const controller = new AbortController(),
      audio = new Audio(),
      mine = { controller, audio, generatedSpeed: 1, threadId, revision: source.revision };
    local.current = mine;
    setActive(id);
    audio.preservesPitch = true;
    audio.playbackRate = speedRef.current;
    type Clip = { key: string; url: string; speed: number; stream?: Promise<Response>; file?: Blob };
    const voice = async (piece: string): Promise<Clip> => {
      const generatedSpeed = source.streaming && source.nativeTempo ? speedRef.current : 1;
      const key = JSON.stringify([threadId, source.revision, generatedSpeed, piece]);
      const request = { text: piece, ...(source.revision ? { revision: source.revision } : {}) };
      const cached = replay.get(key);
      if (cached) return { key, url: URL.createObjectURL(cached), speed: generatedSpeed };
      if (source.streaming) {
        const result = await api<{ url: string }>("/read-aloud/prepare", {
          ...request, ...(source.nativeTempo ? { speed: generatedSpeed } : {}),
        }, controller.signal);
        if (!/^\/api\/read-aloud\/audio\/[a-f0-9-]{36}$/.test(result.url)) throw new Error("The local reader returned an invalid audio address.");
        const stream = fetch(result.url, { signal: controller.signal });
        stream.catch(() => {});
        return { key, url: result.url, speed: generatedSpeed, stream };
      }
      return fetch("/api/read-aloud", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
        signal: controller.signal,
      }).then(async response => {
        if (!response.ok) {
          const result = await response.json().catch(() => ({}));
          throw new Error(typeof result?.error === "string" ? result.error : "Read aloud could not voice this reply.");
        }
        const file = await response.blob();
        return { key, url: URL.createObjectURL(file), speed: 1, file };
      });
    };
    const pieces: string[] = [],
      voiced: Promise<Clip>[] = [];
    let played = 0,
      ended = false,
      wake = () => {};
    const prepare = () => {
      while (played + voiced.length < pieces.length && voiced.length < VOICED_AHEAD) {
        const piece = pieces[played + voiced.length]!;
        // The installed reader has a single queue. Start the next job once the previous
        // request has reached the reader, without waiting for its audio to finish.
        const previous = source.streaming && voiced.at(-1);
        const next = previous ? previous.then(async clip => {
          const response = await clip.stream;
          if (response && !response.ok) throw new Error("The reader could not start this passage.");
          controller.signal.throwIfAborted();
          return voice(piece);
        }) : voice(piece);
        next.catch(() => {});
        voiced.push(next);
      }
    };
    controller.signal.addEventListener("abort", () => wake(), { once: true });
    const done = (async () => {
      try {
        while (local.current === mine) {
          if (played >= pieces.length) {
            if (ended) break;
            await new Promise<void>(resolve => {
              wake = resolve;
            });
            continue;
          }
          prepare();
          const clip = await voiced[0]!;
          if (controller.signal.aborted || local.current !== mine) break;
          const { key, url, stream, file } = clip;
          mine.generatedSpeed = clip.speed;
          audio.defaultPlaybackRate = audio.playbackRate = speedRef.current / mine.generatedSpeed;
          if (stream) {
            let currentKey = key;
            const complete = await playStreamingAudio(audio, url, controller.signal, stream, () => !pausedRef.current, async received => {
              // Keep one decoder across consecutive passages. A failed next job must
              // leave the current audio free to finish before its error is shown.
              const next = await voiced[1]?.catch(() => undefined);
              if (!next?.stream || next.speed !== clip.speed) return;
              const response = await next.stream.catch(() => undefined);
              if (!response?.ok || !response.body || controller.signal.aborted) return;
              if (received) replay.remember(currentKey, received);
              currentKey = next.key;
              void voiced.shift();
              played++;
              prepare();
              return response;
            });
            if (complete && !controller.signal.aborted) replay.remember(currentKey, complete);
          } else {
            audio.src = url;
            audio.playbackRate = speedRef.current / mine.generatedSpeed;
            await new Promise<void>((resolve, reject) => {
              const finish = () => {
                controller.signal.removeEventListener("abort", finish);
                resolve();
              };
              audio.onended = finish;
              audio.onerror = () => reject(new Error("This reply could not be played."));
              controller.signal.addEventListener("abort", finish, { once: true });
              if (!pausedRef.current) void audio.play().catch(error => {
                if (error?.name !== "AbortError") reject(error instanceof Error ? error : new Error("This reply could not be played."));
              });
            });
            if (file && !controller.signal.aborted) replay.remember(key, file);
            URL.revokeObjectURL(url);
          }
          audio.removeAttribute("src");
          // The head was already awaited above. Keep it queued until playback finishes for cleanup on abort.
          void voiced.shift();
          played++;
        }
      } catch (cause) {
        if (local.current === mine && !controller.signal.aborted)
          setError({ id, message: errorText(cause, "Read aloud could not voice this reply.") });
      } finally {
        controller.abort();
        for (const unused of voiced) void unused.then(({ url, stream }) => {
          if (!stream) URL.revokeObjectURL(url);
          else {
            void stream.then(response => response.body?.cancel().catch(() => {}), () => {});
            void fetch(url, { method: "DELETE" }).catch(() => {});
          }
        }, () => {});
        if (local.current === mine) {
          local.current = null;
          setActive(null);
        }
      }
    })();
    return {
      done,
      feed: value => {
        if (ended || controller.signal.aborted) return;
        pieces.push(...(literal ? selectedPieces(value) : spokenPieces(value)));
        prepare();
        wake();
      },
      end: () => {
        ended = true;
        wake();
      },
    };
  }
  function speakFile(id: string, text: string, literal = false) {
    const reading = openLive(id, literal);
    reading.feed(text);
    reading.end();
    return reading.done;
  }
  const warming = useRef<{ chatId: string; at: number } | null>(null);
  function warm(chatId = threadId) {
    if (!enabled || !chatId || chatId === "love-spot" || !source.available || source.source !== "chatgpt") return;
    if (call.current || unavailableReason) return;
    if (warming.current?.chatId === chatId && performance.now() - warming.current.at < KEEP_OPEN_MS) return;
    // Prepare the private thread only. No text, microphone or live call until playback.
    const pending = { chatId, at: performance.now() };
    warming.current = pending;
    void api("/voice/read-aloud/warm", { threadId: chatId }).catch(() => {
      if (warming.current === pending) warming.current = null;
    });
  }
  function stop() {
    pausedRef.current = false;
    setPaused(false);
    const spoken = local.current;
    local.current = null;
    if (spoken) {
      spoken.controller.abort();
      spoken.audio.pause();
      spoken.audio.removeAttribute("src");
    }
    const current = call.current;
    call.current = null;
    if (current) {
      if (current.audio) {
        current.audio.muted = true;
        current.audio.pause();
        current.audio.srcObject = null;
      }
      if (current.peer) {
        current.peer.ontrack = null;
        current.peer.onconnectionstatechange = null;
        current.peer.close();
      }
      void current.silence?.close().catch(() => {});
      current.controller.abort();
      current.settled?.();
      if (current.timer) clearTimeout(current.timer);
      if (current.monitor) clearInterval(current.monitor);
      if (current.soundTimeout) clearTimeout(current.soundTimeout);
    }
    setActive(null);
  }
  function pause() {
    if (!local.current) return;
    pausedRef.current = true;
    setPaused(true);
    local.current.audio.pause();
  }
  function resume() {
    const reading = local.current;
    if (!reading) return;
    pausedRef.current = false;
    setPaused(false);
    if (reading.audio.getAttribute("src")) void reading.audio.play().catch(cause => {
      if (cause?.name === "AbortError" || local.current !== reading) return;
      const id = active;
      stop();
      if (id) setError({ id, message: errorText(cause, "Read aloud could not resume.") });
    });
  }
  useEffect(() => {
    const close = () => stop();
    window.addEventListener("pagehide", close);
    return () => {
      window.removeEventListener("pagehide", close);
      stop();
    };
  }, []);
  useEffect(() => {
    setError(null);
    // A user-started reading follows the window. An idle connection stays with its original chat.
    if (call.current?.idle) stop();
  }, [threadId]);
  useEffect(() => {
    if ((!enabled || unavailableReason) && call.current?.automatic) stop();
  }, [enabled, unavailableReason]);

  const chatReader = source.source === "chatgpt" ? source.voice : null;
  useEffect(() => {
    warming.current = null;
    if ((call.current && call.current.chatReader !== chatReader) || (local.current && local.current.revision !== source.revision)) stop();
  }, [source.revision, chatReader]);

  // A growing reply can outpace connection setup. Serialize its remaining sentences
  // behind the session acknowledgement, and retire late writes with that session.
  function openSubscription(id: string, chatId: string): LiveSpeech {
    const session = Promise.withResolvers<Playback | null>();
    const finished = Promise.withResolvers<void>();
    let started = false, ended = false;
    let queue = session.promise;
    function append(text?: string) {
      queue = queue.then(async current => {
        if (!current || call.current !== current) return null;
        try {
          await api("/voice/read-aloud/more", { id: current.session, ...(text ? { text } : { done: true }) },
            current.controller.signal, { deduplicate: true });
          return current;
        } catch (cause) {
          if (call.current === current) {
            stop();
            setError({ id, message: errorText(cause, "Read aloud stopped.") });
          }
          return null;
        }
      });
    }
    return {
      done: finished.promise,
      feed(text) {
        if (ended || !text.trim()) return;
        if (started) return append(text);
        started = true;
        let attached = false;
        void play(id, text, true, chatId, current => {
          attached = true;
          current.settled = finished.resolve;
          session.resolve(current);
        }).finally(() => {
          if (attached) return;
          session.resolve(null);
          finished.resolve();
        });
      },
      end() {
        if (ended) return;
        ended = true;
        if (started) append();
        else finished.resolve();
      },
    };
  }
  async function play(id: string, text: string, literal = false, chatId = threadId, onSession?: (current: Playback) => void) {
    if (unavailableReason) return;
    if (!source.available) {
      setError({ id, message: source.reason || "The selected read aloud source is unavailable. Check Settings → Voice." });
      return;
    }
    if (!chatReader) return speakFile(id, text, literal);
    const requestedAt = performance.now();
    const open = call.current;
    // A growing reply and a fixed passage use different end markers. Never cross chats, modes or voices.
    if (open?.idle && open.automatic === !!onSession && open.threadId === chatId &&
        open.chatReader === chatReader && open.session && enabled && chatId) {
      if (open.timer) clearTimeout(open.timer);
      Object.assign(open, { idle: false, complete: false, audible: false, draining: false, timer: null, reply: id, requestedAt });
      setError(null);
      setActive(id);
      try {
        open.tempo?.begin(speedRef.current);
        if (call.current !== open) return;
        await api("/voice/read-aloud/more", { id: open.session, text }, open.controller.signal, { deduplicate: true });
        if (call.current === open) onSession?.(open);
        return;
      } catch (cause) {
        if (call.current !== open) return;
        // Only a confirmed expired session is safe to repeat. A lost acknowledgement can follow delivery.
        if (!expiredReading(cause)) {
          stop();
          setError({ id, message: errorText(cause, "Read aloud stopped.") });
          return;
        }
      }
    }
    stop();
    setError(null);
    if (!enabled || !chatId) {
      setError({ id, message: "Reconnect to Elpis before using Read aloud." });
      return;
    }
    // A keyboard shortcut or touch can skip hover. Prepare the thread while the browser gathers its offer.
    warm(chatId);
    warming.current = null;
    const current: Playback = {
      chatReader,
      threadId: chatId,
      automatic: !!onSession,
      requestedAt,
      controller: new AbortController(),
      peer: null,
      audio: null,
      silence: null,
      timer: null,
      monitor: null,
      soundTimeout: null,
      audible: false,
      draining: false,
      ready: false,
      complete: false,
      reply: id,
    };
    call.current = current;
    setActive(id);
    // A call kept open after its reply ends quietly, as when another call takes the speaker.
    const fail = (message: string) => {
      if (call.current === current) {
        stop();
        if (!current.idle) setError({ id: current.reply, message });
      }
    };
    const finish = () => {
      if (!current.complete || !current.audible || current.draining) return;
      current.draining = true;
      const drain = async () => {
        if (call.current !== current) return;
        await current.tempo?.finish();
        if (call.current !== current) return;
        current.settled?.();
        current.settled = undefined;
        current.idle = true;
        setActive(null);
        current.timer = setTimeout(() => {
          if (call.current === current) stop();
        }, KEEP_OPEN_MS);
      };
      current.timer = setTimeout(() => {
        void drain().catch(cause => fail(errorText(cause, "Read aloud could not finish.")));
      }, 1500);
    };
    let requests = 0, accepted = 0, speaking = 0, prompted = 0;
    let prompt: ReturnType<typeof setTimeout> | undefined;
    let promptAt = 0;
    const cancelPrompt = () => {
      if (prompt) clearTimeout(prompt);
      prompt = undefined;
    };
    let handoffTimeout: ReturnType<typeof setTimeout> | undefined;
    const clearHandoff = () => {
      clearTimeout(handoffTimeout);
      handoffTimeout = undefined;
    };
    current.controller.signal.addEventListener("abort", clearHandoff, { once: true });
    const heard = () => {
      clearHandoff();
      speaking = Math.max(speaking, accepted, requests);
      cancelPrompt();
    };
    // Chromium can report zero RTP energy throughout real speech. Sample the decoded
    // remote track without routing it to another speaker or back into the playback cue.
    let meter: AnalyserNode | undefined;
    const samples = new Float32Array(8192);
    const detectSpeech = () => {
      if (call.current !== current || !meter || !current.audio || current.audio.paused || current.audio.currentTime <= 0)
        return false;
      meter.getFloatTimeDomainData(samples);
      if (!samples.some(sample => Math.abs(sample) > 0.003)) return false;
      heard();
      if (current.audible) return true;
      current.audible = true;
      const name = current.automatic ? "Matilda first audio" : "Read aloud first audio";
      performance.clearMeasures(name);
      performance.measure(name, { start: current.requestedAt });
      if (current.monitor) clearInterval(current.monitor);
      current.monitor = null;
      if (current.soundTimeout) clearTimeout(current.soundTimeout);
      current.soundTimeout = null;
      finish();
      return true;
    };
    const watchPlayback = () => {
      if (current.audible || current.monitor) return;
      current.soundTimeout = setTimeout(() => fail("Voice returned no audible audio. Stop and try again."), 15000);
      current.monitor = setInterval(detectSpeech, 100);
    };
    let sessionStarted = false;
    const ready = () => {
      if (
        call.current !== current ||
        current.ready ||
        !current.session ||
        !sessionStarted ||
        current.peer?.connectionState !== "connected"
      )
        return;
      current.ready = true;
      if (current.timer) clearTimeout(current.timer);
      current.timer = null;
      current.tempo?.begin(speedRef.current);
      if (call.current !== current) return;
      void api("/voice/read-aloud/ready", { id: current.session }, current.controller.signal)
        .catch(cause => fail(errorText(cause, "Read aloud could not start.")));
    };
    current.timer = setTimeout(() => fail("Read aloud connection timed out. Try again."), 35000);
    try {
      if (typeof RTCPeerConnection === "undefined") throw new Error("Read aloud is unavailable in this window.");
      const peer = new RTCPeerConnection();
      current.peer = peer;
      // Generated input, never the microphone. A local cue asks the speech-driven model to read each supplied chunk.
      const silence = new AudioContext();
      current.silence = silence;
      const quiet = silence.createGain();
      quiet.gain.value = 0;
      const oscillator = silence.createOscillator(),
        sink = silence.createMediaStreamDestination();
      oscillator.connect(quiet).connect(sink);
      oscillator.start();
      // The cue loads while the call is set up; it is first needed once the call is connected.
      const cueBuffer = fetch("/read-aloud-cue.ogg", { signal: current.controller.signal }).then(async response => {
        if (!response.ok) throw new Error("The voice playback cue could not load.");
        return silence.decodeAudioData(await response.arrayBuffer());
      });
      cueBuffer.catch(() => {});
      void silence.resume().catch(() => {});
      // The service can begin reading without any cue. Sending one over its first
      // words starts a second turn and can cut off the reply.
      current.controller.signal.addEventListener("abort", cancelPrompt, { once: true });
      const cue = (sequence: number) =>
        void cueBuffer
          .then(buffer => {
            // Sound can start after the last sample, including while the cue is decoding.
            if (call.current !== current || current.complete || sequence !== requests ||
                sequence <= speaking || sequence <= prompted || detectSpeech()) return;
            prompted = sequence;
            const trigger = silence.createBufferSource();
            trigger.buffer = buffer;
            trigger.connect(sink);
            // The recording pauses after “Please read”. The service waits for
            // the end of our input, so omit the rest of the 2.4-second request.
            trigger.start(0, 0, 0.56);
          })
          .catch(cause => fail(errorText(cause, "The voice playback cue could not load.")));
      const promptIfQuiet = () => {
        if (current.complete || requests <= speaking || requests <= prompted) return;
        // The bridge confirms delivery on its own stream. A separate data-channel
        // acknowledgement can shorten the wait, but its absence must not silence playback.
        const sequence = requests;
        const delay = !current.audible && accepted >= sequence ? 400 : 1100;
        const deadline = performance.now() + delay;
        if (prompt && promptAt <= deadline) return;
        cancelPrompt();
        promptAt = deadline;
        prompt = setTimeout(() => {
          prompt = undefined;
          cue(sequence);
        }, delay);
      };
      const track = sink.stream.getAudioTracks()[0];
      if (!track) throw new Error("Read aloud could not create its audio track.");
      peer.addTransceiver(track, { direction: "sendrecv" });
      const events = peer.createDataChannel("oai-events");
      events.onmessage = message => {
        if (call.current !== current) return;
        try {
          const event = JSON.parse(String(message.data)) as { type?: string; item?: { text?: string } };
          if (current.tempo?.receive(event)) return;
          // Both events confirm an active session, even if the data channel opened late.
          if (event.type === "session.started" || event.type === "session.updated") {
            sessionStarted = true;
            ready();
          }
          if (event.type === "session.context.appended") {
            accepted++;
            promptIfQuiet();
          }
          if (event.type === "output_transcript.added" && event.item?.text?.trim()) heard();
          // A handoff is neither speech nor a reason to suppress the one playback cue.
          // Keep the timeout for a later passage that stalls after sound has already begun.
          if (event.type === "delegation.created" && !current.complete && !handoffTimeout) {
            handoffTimeout = setTimeout(() => {
              if (!detectSpeech()) fail("The voice stopped reading. Elpis did not resend the passage.");
            }, 15000);
          }
          if (event.type === "error")
            fail(current.audible ? "The voice stopped before it finished." : "The voice could not start. Check Settings → Voice.");
        } catch {
          /* Non-JSON transport events carry no playback state. */
        }
      };
      const audio = playRemoteAudio(
        peer,
        () => call.current === current,
        track => {
          current.tempo?.attach();
          meter = silence.createAnalyser();
          meter.fftSize = samples.length;
          silence.createMediaStreamSource(new MediaStream([track])).connect(meter);
          track.onended = () => {
            if (call.current === current) {
              if (current.complete) stop();
              else fail("Read aloud disconnected before finishing.");
            }
          };
          void audio.play().catch(() => fail("Audio playback was blocked. Press Read aloud to try again."));
        },
      );
      current.audio = audio;
      current.tempo = speechTempo(audio, events, current.controller.signal, fail);
      peer.onconnectionstatechange = () => {
        if (call.current !== current) return;
        if (peer.connectionState === "connected") ready();
        if (["closed", "failed", "disconnected"].includes(peer.connectionState))
          fail("Read aloud disconnected. Try again explicitly.");
      };
      await peer.setLocalDescription(await peer.createOffer());
      if (call.current !== current) return;
      await new Promise<void>((resolve, reject) => {
        if (peer.iceGatheringState === "complete") return resolve();
        const cleanup = () => {
          peer.removeEventListener("icegatheringstatechange", changed);
          current.controller.signal.removeEventListener("abort", aborted);
        };
        const changed = () => {
          if (peer.iceGatheringState === "complete") {
            cleanup();
            resolve();
          }
        };
        const aborted = () => {
          cleanup();
          reject(new DOMException("Stopped", "AbortError"));
        };
        peer.addEventListener("icegatheringstatechange", changed);
        current.controller.signal.addEventListener("abort", aborted, { once: true });
        if (current.controller.signal.aborted) aborted();
      });
      await sessionReady();
      if (call.current !== current) return;
      const response = await fetch("/api/voice/read-aloud", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          threadId: chatId, text, revision: source.revision, ...(onSession ? { streaming: true } : {}),
          sdp: peer.localDescription?.sdp,
        }),
        signal: current.controller.signal,
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result?.error?.message || result?.error || "Read aloud could not start.");
      }
      if (!response.body) throw new Error("Read aloud disconnected.");
      const reader = response.body.getReader(),
        decoder = new TextDecoder();
      let pending = "";
      try {
        while (call.current === current) {
          const { done, value } = await reader.read();
          if (done) break;
          pending += decoder.decode(value, { stream: true });
          if (pending.length > 128000) throw new Error("The Read aloud connection could not be read.");
          let newline;
          while ((newline = pending.indexOf("\n")) >= 0) {
            const line = pending.slice(0, newline);
            pending = pending.slice(newline + 1);
            if (!line.trim() || call.current !== current) continue;
            const event = JSON.parse(line) as { type: string; id?: string; sdp?: string; message?: string };
            if (event.type === "session") {
              current.session = event.id;
              if (event.id) onSession?.(current);
              ready();
            }
            if (event.type === "sdp" && event.sdp) await peer.setRemoteDescription({ type: "answer", sdp: event.sdp });
            if (event.type === "cue") {
              clearHandoff();
              requests++;
              watchPlayback();
              promptIfQuiet();
            }
            if (event.type === "error") throw new Error(event.message || "Read aloud failed.");
            if (event.type === "stopped") stop();
            // The last transcript ends with its audio; a moment later the reply is done, and the call stays open a minute.
            if (event.type === "complete") {
              heard();
              current.complete = true;
              watchPlayback();
              finish();
            }
            if (event.type === "ended") throw new Error("Read aloud ended. Try again explicitly.");
          }
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      if (call.current === current) fail("Read aloud disconnected.");
    } catch (cause) {
      fail(errorText(cause, "Read aloud could not start."));
    }
  }
  const background = (!!local.current && local.current.threadId !== threadId) ||
    (!!call.current && !call.current.idle && call.current.threadId !== threadId);
  return (
    <SpeechContext.Provider
      value={
        !background && (unavailableReason || !(available || source.available || local.current || call.current))
          ? null
          : {
              active: background ? null : active,
              background,
              paused,
              canPause: !!local.current,
              revision: source.revision,
              error,
              play: (id, text, literal) => play(id, text, literal),
              live: (id, chatId = threadId) => {
                if (source.available && !chatReader) return openLive(id);
                if (source.available && chatReader && chatId && chatId !== "love-spot") return openSubscription(id, chatId);
                setError({ id, message: "The selected read aloud source is unavailable. Check Models & accounts." });
                return null;
              },
              stop,
              pause,
              resume,
              warm,
              speed,
              setSpeed,
            }
      }
    >
      <ReaderPending.Provider value={!!source.pending}>{children}</ReaderPending.Provider>
    </SpeechContext.Provider>
  );
}
