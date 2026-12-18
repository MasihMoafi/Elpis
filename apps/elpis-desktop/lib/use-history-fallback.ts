import { useEffect } from "react";
import { api, retryableReadError, type Thread } from "@/lib/api";
import { historyPath, type HistoryPage } from "@/lib/chat-history";
import type { useConversationSession } from "@/lib/use-conversation-session";
import type { useOpenConversation } from "@/lib/use-open-conversation";
import type { useRuntimeState } from "@/lib/use-runtime-state";
import type { useTranscriptHistory } from "@/lib/use-transcript-history";
import { without } from "@/lib/utils";
import type { View } from "@/lib/workspace-types";

type Inputs = {
  session: ReturnType<typeof useConversationSession>;
  runtime: ReturnType<typeof useRuntimeState>;
  view: View;
  history: ReturnType<typeof useTranscriptHistory>;
  resumeLive: ReturnType<typeof useOpenConversation>["resumeLive"];
};

/** Repair only the failed part of a reconnect. Never reload the draft or replay a send. */
export function useHistoryFallback({ session, runtime, view, history, resumeLive }: Inputs) {
  const { selected, loading, selectedRef, request, setDisplayedThreadId } = session;
  const { connected, liveError, setLiveError } = runtime;
  const { liveRevision, applyHistoryPage } = history;
  const id = selected?.id;
  const failure = id ? liveError[id] : undefined;
  useEffect(() => {
    if (!id || !failure || !connected || view !== "chat" || loading) return;
    const controller = new AbortController();
    const { signal } = controller;
    const owner = request.current;
    const current = () => !signal.aborted && selectedRef.current?.id === id && request.current === owner;
    let resume = failure.resume;
    let pending = false;
    async function refresh(threadId: string) {
      if (!current() || pending || document.visibilityState !== "visible") return;
      pending = true;
      try {
        const revision = liveRevision.current;
        if (resume === "retry") {
          try {
            const live = await resumeLive(threadId, current, signal);
            if (!live) return;
            resume = "ready";
          } catch (error) {
            if (!retryableReadError(error)) resume = "refused";
          }
        }
        // Subscribe first so messages between the outage and this snapshot cannot fall into a gap.
        if (!current()) return;
        const result = await api<HistoryPage & { thread: Thread }>(historyPath(threadId), undefined, signal);
        if (!current() || result.thread?.id !== threadId || !Array.isArray(result.data)) return;
        applyHistoryPage(threadId, result, revision, true);
        setDisplayedThreadId(threadId);
        if (resume === "ready") {
          setLiveError(previous => previous[threadId] === failure ? without(previous, threadId) : previous);
        }
      } catch {
        // Keep displaying the last readable page until the next attempt.
      } finally {
        pending = false;
      }
    }
    const retry = () => void refresh(id);
    const timer = setInterval(retry, 3000);
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retry);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", retry);
    };
  }, [id, failure, connected, view, loading, resumeLive, applyHistoryPage, setDisplayedThreadId]);
}
