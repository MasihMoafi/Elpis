import { useEffect, useMemo, type RefObject } from "react";
import type { Op } from "./attention-state.cts";
import { agentFamilyRootId, teamParentId } from "@/lib/agent-family";
import { trackCompactions } from "@/lib/attention";
import { useHistoryFallback } from "@/lib/use-history-fallback";
import { useRelatedConversations } from "@/lib/use-related-conversations";
import { useTranscriptPresentation } from "@/lib/use-transcript-presentation";
import type { useConversationSession } from "@/lib/use-conversation-session";
import type { useRuntimeState } from "@/lib/use-runtime-state";
import type { useTranscriptHistory } from "@/lib/use-transcript-history";
import type { useConversationList } from "@/lib/use-conversation-list";
import type { useChildConversations } from "@/lib/use-child-conversations";
import type { View } from "@/lib/workspace-types";

type Inputs = {
  session: ReturnType<typeof useConversationSession>;
  runtime: ReturnType<typeof useRuntimeState>;
  history: ReturnType<typeof useTranscriptHistory>;
  conversations: ReturnType<typeof useConversationList>;
  children: ReturnType<typeof useChildConversations>;
  view: View;
  showAgentRuns: boolean;
  agentRunsOpen: boolean;
  newDraftKey: RefObject<string>;
  attentionOp: (op: Op) => void;
  pending: Record<string, string[]>;
};

export function useConversationView({
  session,
  runtime,
  history,
  conversations,
  children,
  view,
  showAgentRuns,
  agentRunsOpen,
  newDraftKey,
  attentionOp,
  pending,
}: Inputs) {
  const {
    selected,
    threads,
    entries,
    submissions,
    setSubmissions,
    scroll,
    restoreScroll,
    stickToBottom,
    loading,
    displayedThreadId,
    readIntent,
    setReadIntent,
    request,
  } = session;
  const { ready, liveError } = runtime,
    { loadTeam, includeTeamParent } = children,
    { prefetchThread, transcripts } = history;
  const selectedTeamId = useMemo(() => {
    if (!selected) return null;
    // A restored tab starts as just an ID and title. Let history or the listing
    // identify its parent before treating a nested worker as a main chat.
    if (loading && !selected.cwd && !teamParentId(selected) && !threads.some(row => row.id === selected.id)) return null;
    return agentFamilyRootId(selected, threads);
  }, [loading, selected, threads]);
  useEffect(() => {
    if (ready && selectedTeamId) void loadTeam(selectedTeamId);
  }, [ready, selectedTeamId, loadTeam]);
  // Warm the top recent chats in the background so switching in the sidebar is instant.
  useEffect(() => {
    if (!ready || loading || !threads.length) return;
    const candidates = threads
      .filter(thread => !thread.parentThreadId && thread.id !== selected?.id && !transcripts.current.has(thread.id))
      .slice(0, 6);
    if (!candidates.length) return;
    let index = 0;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = () => {
      if (cancelled || index >= candidates.length) return;
      const thread = candidates[index++];
      if (thread && !transcripts.current.has(thread.id)) prefetchThread(thread);
      timer = setTimeout(next, 250);
    };
    timer = setTimeout(next, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [ready, loading, threads, selected?.id, prefetchThread, transcripts]);
  // Chats this app could not subscribe to are refreshed by reading them instead.
  const selectedLiveError = selected ? liveError[selected.id] : undefined;
  useHistoryFallback({ session, selectedLiveError, view, history, conversations });
  const related = useRelatedConversations(selected, threads, showAgentRuns, agentRunsOpen);
  const parentId = selected && teamParentId(selected);
  const relatedParent = parentId ? related[parentId] : undefined;
  useEffect(() => {
    if (relatedParent) includeTeamParent(relatedParent);
  }, [relatedParent, includeTeamParent]);
  const { shownEntries, newestPrompt } = useTranscriptPresentation({
    selected,
    entries,
    submissions,
    setSubmissions,
    newDraftKey,
    scroll,
    restoreScroll,
    stickToBottom,
    loading,
    displayedThreadId,
    view,
  });
  useEffect(() => {
    const readDisplayed = () => {
      if (view !== "chat" || !selected || displayedThreadId !== selected.id || loading ||
          document.visibilityState !== "visible" || !document.hasFocus()) return;
      const outstanding = new Set(pending[selected.id] ?? []);
      if (!outstanding.size && readIntent?.id !== selected.id) return;
      const turns = new Set(shownEntries.filter(entry =>
        (entry.item.type === "agentMessage" || entry.item.type === "plan") &&
        (!entry.item.phase || entry.item.phase === "final_answer") &&
        typeof entry.item.text === "string" && entry.item.text.trim(),
      ).map(entry => entry.turnId));
      // Older versions saved standalone compactions as unread. Reconcile only the
      // exact turn in view, never a delayed answer or the person's manual mark.
      if (outstanding.size) {
        const history = trackCompactions();
        for (const { turnId, item } of shownEntries)
          if (outstanding.has(turnId)) history.observe(turnId, item.type);
        for (const id of outstanding) if (history.finish(id)) turns.add(id);
      }
      // Another window can commit a newer reply before its storage event arrives here.
      // Scope even a deliberate reopen to the turns on screen.
      const displayed = [...outstanding].filter(turn => turns.has(turn));
      if (readIntent?.id === selected.id && readIntent.request === request.current && turns.size &&
          displayed.length === outstanding.size) {
        setReadIntent(null);
        const turn = displayed.pop() ?? turns.values().next().value;
        if (turn) attentionOp({ kind: "read", id: selected.id, turn, manual: true });
      }
      for (const turn of displayed) attentionOp({ kind: "read", id: selected.id, turn, manual: false });
    };
    readDisplayed();
    window.addEventListener("focus", readDisplayed);
    document.addEventListener("visibilitychange", readDisplayed);
    return () => {
      window.removeEventListener("focus", readDisplayed);
      document.removeEventListener("visibilitychange", readDisplayed);
    };
  }, [view, selected?.id, displayedThreadId, loading, shownEntries, pending, attentionOp, readIntent]);
  return { selectedLiveError, related, shownEntries, newestPrompt };
}
