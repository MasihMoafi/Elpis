"use client";

import { useEffect, useState } from "react";
import { api, retryableReadError } from "@/lib/api";

export type Playback = {
  chatReader: string;
  threadId: string;
  automatic: boolean;
  requestedAt: number;
  settled?: (() => void) | undefined;
  controller: AbortController;
  peer: RTCPeerConnection | null;
  audio: HTMLAudioElement | null;
  tempo?: ReturnType<typeof import("@/lib/remote-audio").speechTempo>;
  silence: AudioContext | null;
  timer: ReturnType<typeof setTimeout> | null;
  monitor: ReturnType<typeof setInterval> | null;
  soundTimeout: ReturnType<typeof setTimeout> | null;
  audible: boolean;
  draining: boolean;
  session?: string | undefined;
  ready: boolean;
  complete: boolean;
  idle?: boolean;
  reply: string;
};

export type LiveSpeech = { feed: (text: string) => void; end: () => void; done: Promise<void> };

export type Speech = {
  active: string | null;
  background?: boolean;
  paused: boolean;
  canPause: boolean;
  revision?: string | undefined;
  error: { id: string; message: string } | null;
  play: (id: string, text: string, literal?: boolean) => Promise<void>;
  live: (id: string, chatId?: string) => LiveSpeech | null;
  stop: () => void;
  pause: () => void;
  resume: () => void;
  warm: (chatId?: string) => void;
  speed: number;
  setSpeed: (speed: number) => void;
};

/** After a read the call stays open this long, so the next Read aloud only sends its text. */
export const KEEP_OPEN_MS = 60_000;

/** How many pieces may be voiced at once, counting the one playing. */
export const VOICED_AHEAD = 3;

export const MIN_CLAUSE = 32;
const MAX_PIECE = 280;
const FIRST_PIECE = 112;

/** A snapshot can end at punctuation, before the next space arrives. For long prose without
 * punctuation, release complete groups of words at the same size as the player's first piece. */
export function speakablePrefix(pending: string, writing: boolean) {
  if (!writing) return speakable(pending);
  let safe = pending.length;
  const fence = [...pending.matchAll(/```/g)];
  if (fence.length % 2) safe = fence.at(-1)!.index;
  const comment = pending.lastIndexOf("<!--");
  if (comment > pending.lastIndexOf("-->")) safe = Math.min(safe, comment);
  const link = pending.lastIndexOf("[");
  if (link > pending.lastIndexOf("]") || (link >= 0 && /\]\([^)]*$/.test(pending.slice(link))))
    safe = Math.min(safe, link);

  // Strip complete paintings and links before cutting a piece so a boundary inside
  // hidden markup cannot expose its contents to the player.
  const plain = speakable(pending.slice(0, safe));
  let ready = 0;
  for (const match of plain.matchAll(/\S+\s*/gu)) {
    const end = match.index + match[0].length;
    const word = match[0].trimEnd();
    const complete = word.length < match[0].length;
    const size = end - ready;
    if (/[.!?؟。！]["')\]”’]*$/u.test(word) ||
        (complete && (size >= (ready ? FIRST_PIECE : MIN_CLAUSE) || (size >= MIN_CLAUSE && /[,;:،؛]$/u.test(word)))))
      ready = end;
  }
  return plain.slice(0, ready);
}

/** Text as it should sound: no Markdown marks, list bullets, code or addresses (Matilda's portrait markers included), on
 * one line. Applying it twice changes nothing. */
export const speakable = (text: string) =>
  text
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/^\s{0,3}(#{1,6}|[-*+•]|\d+[.)]|>)\s+/gm, "")
    .replace(/[*_~|]+/g, "")
    .replace(/\s+/g, " ");

/** Text as it should sound (`speakable`), in sentence groups short enough that the first one plays almost at once. */
export function spokenPieces(text: string): string[] {
  const plain = speakable(text).trim();
  const pieces: string[] = [];
  for (const sentence of plain.match(/[^.!?؟。！]+[.!?؟。！]+["')\]”’]*\s*|[^.!?؟。！]+$/gu) ?? []) {
    const last = pieces.at(-1);
    const limit = pieces.length === 1 ? FIRST_PIECE : MAX_PIECE;
    if (last && last.length + sentence.length <= limit) pieces[pieces.length - 1] = last + sentence;
    else pieces.push(sentence);
  }
  return pieces
    .map(piece => piece.trim())
    .filter(Boolean)
    .flatMap((piece, index) => selectedPieces(piece, index === 0));
}

export function selectedPieces(text: string, first = true): string[] {
  const pieces: string[] = [];
  let current = "";
  for (const token of text.match(/\S+\s*|\s+/gu) ?? []) {
    const limit = first && text.length > MAX_PIECE && !pieces.length ? FIRST_PIECE : MAX_PIECE;
    if (current && current.length + token.length > limit) {
      pieces.push(current);
      current = "";
    }
    let rest = token;
    while (rest.length > MAX_PIECE) {
      let end = MAX_PIECE;
      if (
        rest.charCodeAt(end - 1) >= 0xd800 &&
        rest.charCodeAt(end - 1) <= 0xdbff &&
        rest.charCodeAt(end) >= 0xdc00 &&
        rest.charCodeAt(end) <= 0xdfff
      )
        end--;
      pieces.push(rest.slice(0, end));
      rest = rest.slice(end);
    }
    current += rest;
  }
  if (current) pieces.push(current);
  return pieces;
}

/** Audio belongs to one open player. Never put speech or its text in persistent storage. */
export function replayBuffer() {
  const clips = new Map<string, Blob>();
  const limit = 24 * 1024 * 1024;
  let bytes = 0;
  return {
    get(key: string) {
      const clip = clips.get(key);
      if (clip) {
        clips.delete(key);
        clips.set(key, clip);
      }
      return clip;
    },
    remember(key: string, clip: Blob) {
      if (!clip.size || clip.size > limit || clips.has(key)) return;
      clips.set(key, clip);
      bytes += clip.size;
      for (const [old, entry] of clips) {
        if (bytes <= limit && clips.size <= 128) break;
        clips.delete(old);
        bytes -= entry.size;
      }
    },
  };
}

/** The chosen read-aloud source; refresh after Settings changes it. */
export function notifyReadingChoice() {
  const name = "elpis-read-aloud-settings";
  window.dispatchEvent(new Event(name));
  if (typeof window.BroadcastChannel === "function") {
    const channel = new BroadcastChannel(name);
    channel.postMessage("changed");
    channel.close();
  }
}

type ReaderStatus = {
  source?: string; voice?: string | null; hasJessica?: boolean; hasChatGPTReader?: boolean; localAvailable?: boolean; reason?: string;
  available: boolean; pending?: boolean; revision?: string;
  streaming?: boolean; nativeTempo?: boolean; preferredSpeed?: number;
};
export function useReadAloudSource(enabled = true) {
  const [source, setSource] = useState<ReaderStatus>({ available: false, pending: true });
  useEffect(() => {
    if (!enabled) return;
    let active = true,
      request = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = 1000;
    const load = () => {
      clearTimeout(retry);
      const current = ++request;
      void api<ReaderStatus>("/read-aloud").then(
        result => {
          if (!active || current !== request) return;
          if (typeof result.available !== "boolean") {
            setSource(previous => ({ ...previous, available: false, pending: false }));
            return;
          }
          delay = 1000;
          setSource(result);
        },
        error => {
          if (!active || current !== request) return;
          if (!retryableReadError(error)) {
            // Block new requests without discarding the active player's confirmed voice.
            setSource(previous => ({ ...previous, available: false, pending: false }));
            return;
          }
          // A missed settings refresh isn't a voice change. Never replay a speech request.
          retry = setTimeout(load, delay);
          delay = Math.min(delay * 2, 30000);
        },
      );
    };
    load();
    const channel = typeof window.BroadcastChannel === "function" ? new BroadcastChannel("elpis-read-aloud-settings") : null;
    if (channel) channel.onmessage = load;
    window.addEventListener("elpis-read-aloud-settings", load);
    window.addEventListener("focus", load);
    window.addEventListener("online", load);
    return () => {
      active = false;
      clearTimeout(retry);
      channel?.close();
      window.removeEventListener("online", load);
      window.removeEventListener("elpis-read-aloud-settings", load);
      window.removeEventListener("focus", load);
    };
  }, [enabled]);
  return source;
}
