"use client";

import { KEEP_OPEN_MS, VOICED_AHEAD, replayBuffer, spokenPieces, selectedPieces, useReadAloudSource } from "./read-aloud-text.ts";
import type { Playback, LiveSpeech, Speech } from "./read-aloud-text.ts";
export { spokenPieces, selectedPieces } from "./read-aloud-text.ts";
export type { LiveSpeech } from "./read-aloud-text.ts";
import { playRemoteAudio } from "@/lib/remote-audio";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api, sessionReady } from "@/lib/api";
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
  matilda = false,
  enabled,
  available = READ_ALOUD_AUDIO.available,
  unavailableReason,
  children,
}: {
  threadId?: string;
  matilda?: boolean;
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
  function setSpeed(value: number) {
    if (!Number.isFinite(value) || value < 0.5 || value > 2) return;
    speedRef.current = value;
    updateSpeed(value);
    if (local.current) local.current.audio.playbackRate = value / local.current.generatedSpeed;
    if (call.current?.audio) call.current.audio.playbackRate = value;
    try { appStorage().setItem(speedKey, String(value)); } catch { /* Applies for this session. */ }
  }
  const call = useRef<Playback | null>(null);
  const voice = useMatildaSpeech(call.current?.chatReader === null);
  useEffect(() => {
    if (call.current?.chatReader === null && voice.muted && !voice.pending) stop();
  }, [voice]);
  const [replay] = useState(replayBuffer);
  const local = useRef<{
    controller: AbortController;
    audio: HTMLAudioElement;
    generatedSpeed: number;
    threadId: string | undefined;
  } | null>(null);
  /** One live reading: text may keep arriving while earlier pieces play; the next pieces are voiced ahead of playback. */
  function openLive(id: string, literal = false, asMatilda = matilda): LiveSpeech {
    stop();
    setError(null);
    const controller = new AbortController(),
      audio = new Audio(),
      mine = { controller, audio, generatedSpeed: 1, threadId };
    local.current = mine;
    setActive(id);
    audio.preservesPitch = true;
    audio.playbackRate = speedRef.current;
    type Clip = { key: string; url: string; speed: number; stream?: Promise<Response>; file?: Blob };
    const voice = async (piece: string): Promise<Clip> => {
      const generatedSpeed = source.streaming && source.nativeTempo ? speedRef.current : 1;
      const key = JSON.stringify([threadId, asMatilda, source.revision, generatedSpeed, piece]);
      const request = { text: piece, ...(asMatilda ? { speaker: "matilda" } : {}), ...(source.revision ? { revision: source.revision } : {}) };
      const cached = replay.get(key);
      if (cached) return { key, url: URL.createObjectURL(cached), speed: generatedSpeed };
      if (source.streaming) {
        const result = await api<{ url: string }>("/read-aloud/prepare", {
          ...request, ...(source.nativeTempo ? { speed: generatedSpeed } : {}),
        });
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
        const next = voice(pieces[played + voiced.length]!);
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
          audio.playbackRate = speedRef.current / mine.generatedSpeed;
          if (stream) {
            const complete = await playStreamingAudio(audio, url, controller.signal, stream, () => !pausedRef.current);
            if (complete && !controller.signal.aborted) replay.remember(key, complete);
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
  /** The selected file source warms itself when its status is read. */
  function warm() {}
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
    // Live calls belong to their chat. User-started playback belongs to the window.
    if (call.current) stop();
  }, [threadId]);
  useEffect(() => {
    if ((!enabled || unavailableReason) && call.current) stop();
  }, [enabled, unavailableReason]);

  const chatReader = matilda || threadId === "love-spot" ? null : source.chatReader;
  useEffect(() => {
    if (call.current?.chatReader && call.current.chatReader !== chatReader) stop();
    if (chatReader && local.current && !matilda && local.current.threadId === threadId) stop();
  }, [chatReader]);

  async function play(id: string, text?: string, literal = false) {
    if (unavailableReason) return;
    if (text !== undefined && !chatReader) {
      if (source.available) return speakFile(id, text, literal);
      setError({ id, message: "The selected read aloud source is unavailable. Check Models & accounts." });
      return;
    }
    if (text === undefined && !available) return;
    if (text !== undefined && typeof chatReader !== "string") {
      setError({ id, message: "Couldn’t load the saved voice. Check Settings → Voice." });
      return;
    }
    const selected = text !== undefined && typeof chatReader === "string" ? chatReader : null;
    const open = call.current;
    // A call kept open after a read takes this reply's text; it reads it as soon as it arrives.
    if (open?.idle && open.chatReader === selected && open.session && text !== undefined && enabled && threadId) {
      if (open.timer) clearTimeout(open.timer);
      Object.assign(open, { idle: false, complete: false, audible: false, draining: false, timer: null, reply: id });
      setError(null);
      setActive(id);
      try {
        const rows = await open.peer?.getStats();
        if (rows)
          for (const row of rows.values())
            if (row.type === "inbound-rtp" && row.kind === "audio") open.energy = row.totalAudioEnergy ?? 0;
        await api("/voice/read-aloud/more", { id: open.session, text }, open.controller.signal);
        return;
      } catch {
        if (call.current !== open) return; /* The call had ended: start a new one below. */
      }
    }
    stop();
    setError(null);
    if (!enabled || !threadId) {
      setError({ id, message: "Reconnect to Elpis before using Read aloud." });
      return;
    }
    const current: Playback = {
      chatReader: selected,
      controller: new AbortController(),
      peer: null,
      audio: null,
      silence: null,
      timer: null,
      monitor: null,
      soundTimeout: null,
      audible: false,
      draining: false,
      energy: 0,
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
      current.timer = setTimeout(() => {
        if (call.current !== current) return;
        current.idle = true;
        setActive(null);
        current.timer = setTimeout(() => {
          if (call.current === current) stop();
        }, KEEP_OPEN_MS);
      }, 1500);
    };
    // A transcript/append acknowledgement is not playback. Check sound and an advancing player only while awaiting it.
    const watchPlayback = () => {
      if (current.audible || current.monitor) return;
      current.soundTimeout = setTimeout(() => fail("Voice returned no audible audio. Stop and try again."), 15000);
      current.monitor = setInterval(() => {
        void current.peer
          ?.getStats()
          .then(rows => {
            if (call.current !== current || !current.audio || current.audio.paused || current.audio.currentTime <= 0)
              return;
            const audible = [...rows.values()].some(
              row =>
                row.type === "inbound-rtp" &&
                row.kind === "audio" &&
                (row.totalAudioEnergy ?? 0) > current.energy + 0.000001,
            );
            if (!audible) return;
            current.audible = true;
            if (current.monitor) clearInterval(current.monitor);
            current.monitor = null;
            if (current.soundTimeout) clearTimeout(current.soundTimeout);
            current.soundTimeout = null;
            finish();
          })
          .catch(() => {});
      }, 200);
    };
    const ready = () => {
      if (
        call.current !== current ||
        current.ready ||
        !current.session ||
        current.peer?.connectionState !== "connected"
      )
        return;
      current.ready = true;
      void api("/voice/read-aloud/ready", { id: current.session }, current.controller.signal).catch(cause =>
        fail(errorText(cause, "Read aloud could not start.")),
      );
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
      const source = silence.createOscillator(),
        sink = silence.createMediaStreamDestination();
      source.connect(quiet).connect(sink);
      source.start();
      // The cue loads while the call is set up; it is first needed once the call is connected.
      const cueBuffer = fetch("/read-aloud-cue.ogg", { signal: current.controller.signal }).then(async response => {
        if (!response.ok) throw new Error("The voice playback cue could not load.");
        return silence.decodeAudioData(await response.arrayBuffer());
      });
      cueBuffer.catch(() => {});
      void silence.resume().catch(() => {});
      const cue = () =>
        void cueBuffer
          .then(buffer => {
            if (call.current !== current) return;
            const trigger = silence.createBufferSource();
            trigger.buffer = buffer;
            trigger.connect(sink);
            trigger.start();
          })
          .catch(cause => fail(errorText(cause, "The voice playback cue could not load.")));
      const track = sink.stream.getAudioTracks()[0];
      if (!track) throw new Error("Read aloud could not create its audio track.");
      peer.addTransceiver(track, { direction: "sendrecv" });
      const events = peer.createDataChannel("oai-events");
      events.onmessage = message => {
        if (call.current !== current) return;
        try {
          const event = JSON.parse(String(message.data)) as { type?: string };
          if (event.type === "error" || event.type === "delegation.created")
            fail("Read aloud could not deliver this reply. Stop and try again explicitly.");
        } catch {
          /* Non-JSON transport events carry no playback state. */
        }
      };
      const audio = playRemoteAudio(
        peer,
        () => call.current === current,
        track => {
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
      audio.playbackRate = speedRef.current;
      peer.onconnectionstatechange = () => {
        if (call.current !== current) return;
        if (peer.connectionState === "connected") {
          if (current.timer) clearTimeout(current.timer);
          current.timer = null;
          ready();
        }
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
      const response = await fetch(text === undefined ? "/api/love-spot/voice" : "/api/voice/read-aloud", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(text !== undefined ? { threadId, text } : matilda ? { speaker: "matilda" } : {}),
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
              ready();
            }
            if (event.type === "sdp" && event.sdp) await peer.setRemoteDescription({ type: "answer", sdp: event.sdp });
            if (event.type === "cue") {
              watchPlayback();
              cue();
            }
            if (event.type === "error") throw new Error(event.message || "Read aloud failed.");
            if (event.type === "stopped") stop();
            // The last transcript ends with its audio; a moment later the reply is done, and the call stays open a minute.
            if (event.type === "complete") {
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
  const background = !!local.current && local.current.threadId !== threadId;
  return (
    <SpeechContext.Provider
      value={
        !background && (unavailableReason || !(available || source.available || local.current))
          ? null
          : {
              active: background ? null : active,
              background,
              paused,
              canPause: !!local.current,
              pinVoiceChoice: source.pinVoiceChoice === true,
              error,
              play: (id, text, literal) => play(id, text, literal),
              stream: id => void play(id),
              live: (id, speaker) => {
                if (source.available) return openLive(id, false, speaker === undefined ? matilda : speaker === "matilda");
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
