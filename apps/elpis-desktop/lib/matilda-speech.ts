"use client";

import { useSyncExternalStore } from "react";
import { api, signedIn, unreadable } from "@/lib/api";
import { subscribeLoveSpotEvents } from "@/lib/love-spot-events";
import { readPreferences } from "@/lib/preferences";
import { errorText } from "@/lib/error-text.mts";

type Voice = { muted: boolean; enabled: boolean };
const route = "/love-spot/voice/settings";
const listeners = new Set<() => void>();
const initial = { turnId: null as string | null, muted: true, enabled: false, pending: true, error: "" };
let current = initial;
let unsubscribe: (() => void) | undefined;
let generation = 0;
let migrated = false;
let saving = false;
function update(next: typeof current) {
  current = next;
  for (const listener of listeners) listener();
}
function accept(voice: Voice, turnId = current.turnId) {
  if (typeof voice?.muted !== "boolean") throw unreadable("Matilda voice settings");
  if (current.pending || current.error || turnId !== current.turnId || current.muted !== voice.muted || current.enabled !== voice.enabled)
    update({ turnId, muted: voice.muted, enabled: voice.enabled, pending: false, error: "" });
}

// The board and full chat need a live connection. The pinned chat needs only the saved mute and its own reader.
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    const mine = ++generation;
    void signedIn(() => mine === generation).then(async ready => {
      if (!ready || mine !== generation) return;
      const migrate = !migrated && !readPreferences().speakMatildaReplies;
      let received = false;
      // Two windows already hold runtime and board event streams. Opening a conversation stream just for
      // speech in each would occupy all six HTTP/1.1 connections and stall the editor's remaining requests.
      unsubscribe = subscribeLoveSpotEvents(event => {
        try {
          const value = JSON.parse(event.data);
          if (value?.type !== "matilda" || !value.voice || saving || (migrate && !migrated)) return;
          accept(value.voice, value.activeTurnId ?? null);
          received = true;
        } catch { /* A later snapshot will refresh the setting. */ }
      });
      try {
        const voice = await api<Voice>(route, migrate ? { migrateMuted: true } : undefined);
        if (mine === generation && !received) {
          accept(voice);
          migrated = true;
        }
      } catch (cause) {
        if (mine === generation && !received)
          update({ ...initial, pending: false, error: errorText(cause, "Matilda's voice settings could not load.") });
      }
    });
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      generation++;
      saving = false;
      unsubscribe?.();
      unsubscribe = undefined;
      current = initial;
    }
  };
}

const inactive = () => () => {};
export const useMatildaSpeech = (watch = true) =>
  useSyncExternalStore(watch ? subscribe : inactive, () => current, () => initial);

export async function setMatildaMuted(muted: boolean) {
  if (saving) return;
  saving = true;
  const previous = current;
  const mine = generation;
  // Stop playback on press, but wait for confirmation before speaking again.
  const pending = { ...current, muted: true, enabled: false, pending: true, error: "" };
  update(pending);
  try {
    const result = await api<Voice>(route, { enabled: !muted });
    if (generation === mine && current === pending) accept(result);
  } catch (cause) {
    if (generation === mine && current === pending)
      update({ ...previous, error: errorText(cause, "Matilda's voice setting could not be saved.") });
  } finally {
    if (generation === mine) saving = false;
  }
}
