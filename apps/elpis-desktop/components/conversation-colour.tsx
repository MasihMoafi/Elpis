"use client";
import { useState, useSyncExternalStore } from "react";
import { pendingEdits } from "@/lib/pending-edits";
import { appStorage } from "@/lib/projects";
import { WORKFLOW_COLOURS } from "@/lib/workflow-identity";

export const CONVERSATION_COLOURS = [...WORKFLOW_COLOURS, "orange"] as const;
export type ConversationColour = (typeof CONVERSATION_COLOURS)[number];
const KEY = "elpis-conversation-colours-v1";
type Colours = Record<string, ConversationColour>;
const empty = { colours: {} as Colours, error: "" };
let snapshot = empty,
  disconnect: (() => void) | undefined;
const listeners = new Set<() => void>();
function readColours(): Colours {
  const raw: unknown = JSON.parse(appStorage().getItem(KEY) || "{}");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error("Invalid conversation colours");
  return Object.fromEntries(
    Object.entries(raw).filter((entry): entry is [string, ConversationColour] =>
      CONVERSATION_COLOURS.some(colour => colour === entry[1]),
    ),
  );
}
const edits = pendingEdits(KEY, readColours);
function refresh() {
  try {
    snapshot = { colours: edits.visible(), error: "" };
  } catch {
    snapshot = { ...snapshot, error: "Could not read saved conversation colours." };
  }
  listeners.forEach(listener => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  disconnect ??= edits.subscribe(refresh);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      disconnect?.();
      disconnect = undefined;
    }
  };
}

/** A manual conversation colour, independent of agent identity and live status. */
export function useConversationColour(id: string) {
  const { colours, error: readError } = useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => empty,
  );
  const colour = colours[id];
  const [error, setError] = useState("");
  function choose(value: ConversationColour | null) {
    setError("");
    edits.submit({
      id,
      apply: current => {
        if ((current[id] ?? null) === value) return current;
        const next = { ...current };
        if (value) next[id] = value;
        else delete next[id];
        return next;
      },
      fail: () => setError("Could not save conversation colour. Try again."),
    });
  }
  return { colour, choose, error: error || readError };
}
