"use client";

import { useEffect, useRef, useState } from "react";
import { useReadAloud } from "@/components/read-aloud";
import { api, type Entry } from "@/lib/api";
import { useMatildaSpeech } from "@/lib/matilda-speech";
import { entryKey } from "@/lib/submitted-messages";
import { errorText } from "@/lib/error-text.mts";

/** Subscribe before the next turn, then speak its live prose through the board's existing sentence queue. */
export function MatildaAutoVoice({
  threadId,
  activeTurnId,
  entries,
  disabled,
}: {
  threadId: string;
  activeTurnId: string | null;
  entries: Entry[];
  disabled: boolean;
}) {
  const speech = useReadAloud();
  const voice = useMatildaSpeech();
  const alive = useRef(false),
    spoken = useRef(new Set<string>());
  const [ready, setReady] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    alive.current = true;
    void api<{ thread: { id: string } | null }>("/love-spot/talk")
      .then(value => {
        if (alive.current) setReady(value.thread?.id === threadId);
      })
      .catch(cause => {
        if (alive.current) setError(errorText(cause, "Automatic voice could not connect."));
      });
    return () => {
      alive.current = false;
    };
  }, [threadId]);
  useEffect(() => {
    if (!voice.enabled) {
      if (voice.muted && activeTurnId) spoken.current.delete(activeTurnId);
      return;
    }
    if (!ready || disabled || !activeTurnId || !speech || spoken.current.has(activeTurnId)) return;
    const entry = entries.find(
      entry =>
        entry.turnId === activeTurnId &&
        entry.item.type === "agentMessage" &&
        (!entry.item.phase || entry.item.phase === "final_answer") &&
        typeof entry.item.text === "string" &&
        entry.item.text.trim(),
    );
    if (!entry) return;
    spoken.current.add(activeTurnId);
    setError("");
    speech.stream(entryKey(entry));
  }, [ready, disabled, activeTurnId, entries, speech, voice]);
  return error ? (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  ) : null;
}
