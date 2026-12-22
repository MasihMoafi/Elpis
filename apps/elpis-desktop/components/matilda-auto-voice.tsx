"use client";

import { useEffect, useRef, useState } from "react";
import { useReadAloud, useReadAloudPending } from "@/components/read-aloud";
import { api, type Entry } from "@/lib/api";
import { useMatildaSpeech } from "@/lib/matilda-speech";
import { herReplies, miniVoice, speakReplies } from "./matilda-mini-voice";

/** Follow only a turn observed while it was active. Its last snapshot may arrive after the busy flag clears. */
export function useSpokenTurn({
  threadId, turnId, busy, entries, disabled,
}: {
  threadId: string | undefined;
  turnId: string | null;
  busy: boolean;
  entries: Entry[];
  disabled: boolean;
}) {
  const speech = useReadAloud();
  const pending = useReadAloudPending();
  const voice = useMatildaSpeech();
  const reading = useRef(miniVoice());
  useEffect(() => {
    const state = reading.current;
    return () => {
      // Finish the text already queued for this chat. The window owns the player.
      state.live?.end();
      state.live = null;
    };
  }, [threadId, speech?.revision]);
  useEffect(() => {
    if (!turnId || !threadId || voice.pending || (pending && !voice.muted)) return;
    const enabled = !disabled && !voice.muted;
    const state = reading.current;
    if (!enabled && speech?.active && state.said.has(speech.active)) speech.stop();
    const replies = herReplies(entries.filter(entry => entry.turnId === turnId && !entry.item.id.startsWith("notice-")), new Set());
    speakReplies(state, replies, {
      busy, enabled,
      warm: () => speech?.warm(threadId),
      open: id => speech?.live(id, threadId) ?? null,
    });
  }, [threadId, turnId, busy, entries, disabled, speech, pending, voice.muted, voice.pending]);
  return speech?.error && reading.current.said.has(speech.error.id) ? speech.error.message : "";
}

export function MatildaAutoVoice({
  threadId, activeTurnId, entries, disabled,
}: {
  threadId: string;
  activeTurnId: string | null;
  entries: Entry[];
  disabled: boolean;
}) {
  const [linked, setLinked] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void api<{ thread?: { id: string } }>("/love-spot/talk", undefined, controller.signal)
      .then(result => { if (!controller.signal.aborted) setLinked(result.thread?.id === threadId); })
      .catch(() => {});
    return () => controller.abort();
  }, [threadId]);
  const turn = useRef<string | null>(null);
  if (activeTurnId) turn.current = activeTurnId;
  const error = useSpokenTurn({ threadId: linked ? threadId : undefined, turnId: turn.current, busy: !!activeTurnId, entries, disabled });
  return error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null;
}
