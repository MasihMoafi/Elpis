import type { ChatWiring } from "@/lib/chat-wiring";
import { useCallback, type Dispatch, type SetStateAction } from "react";
import { api, retryableSessionError, unreadable, type Thread } from "@/lib/api";
import { activate, tabFor } from "@/lib/chat-tabs";
import { historyPath, type HistoryPage } from "@/lib/chat-history";
import { errorText } from "@/lib/error-text.mts";
import { mergeHistoryWithLive } from "@/lib/live-events";
import type { useComposerState } from "@/lib/use-composer-state";
import type { useRuntimeState } from "@/lib/use-runtime-state";
import { without } from "@/lib/utils";
import type { Live, View } from "@/lib/workspace-types";

type Setter<T> = Dispatch<SetStateAction<T>>;
type OpenInputs = ChatWiring & {
  composer: ReturnType<typeof useComposerState>;
  runtime: ReturnType<typeof useRuntimeState>;
  setView: Setter<View>;
  setSidebar: Setter<boolean>;
  setError: Setter<string>;
  rememberModes: (id: string, live: Live) => void;
};

export function useOpenConversation({
  composer,
  runtime,
  conversations,
  history,
  drafts,
  attachments,
  tabsRef,
  updateTabs,
  session,
  newDraftKey,
  setView,
  setSidebar,
  setError,
  rememberModes,
}: OpenInputs) {
  const {
    selectedRef,
    request,
    stickToBottom,
    followingBottom,
    restoreScroll,
    scrollPositions,
    pendingPosition,
    setLoading,
    setEntries,
    setDisplayedThreadId,
    setReadIntent,
  } = session;
  const { textRef, setText } = composer;
  const { setHistoryOnly, turnRevisions, modeRevisions, setActiveTurns, completedTurns, setLiveError } = runtime;
  const { select, remember, upsertThread, statusRevisions } = conversations;
  const {
    liveRevision,
    liveVersions,
    liveKeysAfter,
    applyHistoryPage,
    noteHistoryGap,
    transcripts,
    prefetching,
    setItemCursor,
  } = history;
  const { saveDraft, savedDraft } = drafts;
  const { restoreAttachments } = attachments;
  const rememberFollowing = useCallback((id: string, live: Live) => {
    setHistoryOnly(previous => (live.followingLive === false ? { ...previous, [id]: true } : without(previous, id)));
  }, []);
  const reconcileLiveThread = useCallback(
    (id: string, live: Live) => {
      remember(live.thread);
      upsertThread(live.thread);
      if (selectedRef.current?.id === id) select({ ...selectedRef.current, ...live.thread });
      if (live.thread.status) statusRevisions.current[id] = (statusRevisions.current[id] ?? 0) + 1;
      turnRevisions.current[id] = (turnRevisions.current[id] ?? 0) + 1;
      setActiveTurns(previous =>
        live.activeTurnId && !completedTurns.current.has(live.activeTurnId)
          ? { ...previous, [id]: live.activeTurnId }
          : without(previous, id),
      );
      setLiveError(previous => without(previous, id));
    },
    [select, upsertThread],
  );

  const loadThread = useCallback(
    async (thread: Thread) => {
      // A chat that is already open in another tab brings that tab forward instead of opening twice.
      const owner = tabFor(tabsRef.current, thread.id);
      if (owner && owner.id !== tabsRef.current.activeId) updateTabs(activate(tabsRef.current, owner.id));
      saveDraft(selectedRef.current?.id || newDraftKey.current, textRef.current);
      setText(savedDraft(thread.id));
      const switching = selectedRef.current?.id !== thread.id;
      // The place was recorded as he scrolled (workspace-transcript.tsx); measured now it is already the next chat's.
      const id = ++request.current;
      followingBottom.current = false;
      restoreScroll.current = null;
      liveVersions.current.clear();
      const historyRevision = liveRevision.current;
      let unread = false;
      const shown = transcripts.current.get(thread.id);
      let hasShown = !!shown;
      // Remember which cached items came from the live stream across subsequent reopenings.
      for (const key of shown?.liveKeys ?? []) liveVersions.current.set(key, 0);
      const position = switching ? scrollPositions.current.get(thread.id) : undefined;
      pendingPosition.current = position ? { id: thread.id, ...position } : null;
      if (switching) stickToBottom.current = position?.atBottom ?? true;
      select(thread);
      setView("chat");
      setSidebar(false);
      if (shown) {
        setEntries(shown.entries);
        setDisplayedThreadId(thread.id);
        setItemCursor(shown.cursor);
      } else if (!switching) {
        setEntries([]);
        setDisplayedThreadId(null);
        setItemCursor(null);
      }
      setLoading(!shown);
      setError("");
      restoreAttachments(thread.id);
      // Start `/threads/:id/resume` in parallel only when this chat is already cached/shown;
      // cold uncached opens inspect history first so unavailable/missing-source chats never call `/resume`.
      const turnRevision = turnRevisions.current[thread.id];
      const modeRevision = modeRevisions.current[thread.id];
      const resumePromise =
        shown && thread.desktopAccess?.mode !== "unavailable"
          ? api<Live>(`/threads/${encodeURIComponent(thread.id)}/resume`, {}).then(
              live => ({ ok: true as const, live }),
              error => ({ ok: false as const, error }),
            )
          : null;
      try {
        // Reuse an in-flight hover/warm prefetch so clicking a hovered chat paints as soon as that read lands.
        if (!shown && prefetching.current.has(thread.id)) {
          await prefetching.current.get(thread.id);
          if (request.current !== id) return;
          const prefetched = transcripts.current.get(thread.id);
          if (prefetched) {
            hasShown = true;
            setEntries(prefetched.entries);
            setDisplayedThreadId(thread.id);
            setItemCursor(prefetched.cursor);
          }
        }
        const result = await api<HistoryPage & { thread: Thread }>(historyPath(thread.id));
        if (!Array.isArray(result.data)) throw unreadable("conversations");
        if (!result.thread || result.thread.id !== thread.id) throw unreadable("conversation");
        if (request.current !== id) return;
        if (switching && result.thread.motherAgent) {
          pendingPosition.current = null;
          stickToBottom.current = true;
        }
        select(remember(result.thread));
        const recovered = result.thread.desktopAccess?.mode === "unavailable";
        if (recovered) liveVersions.current.clear();
        applyHistoryPage(thread.id, result, historyRevision, !recovered && switching && hasShown);
        setDisplayedThreadId(thread.id);
        if (recovered) {
          setActiveTurns(previous => without(previous, thread.id));
          setLiveError(previous => without(previous, thread.id));
          return;
        }
        // The engine lists a chat's items only once it has loaded the chat; until then a saved chat reads as empty. Like
        // the Codex TUI, which resumes before it reads history, read it again once the resume below has loaded it.
        unread = !result.data.length && !result.nextCursor;
      } catch (e) {
        // 5 Nov, Masih: "this error doesn't even need to show ... the chat was loaded when this error showed." A chat already
        // on screen from its saved copy stays as it is; only a chat with nothing to show reports the failure.
        // The hover's early read may have landed while this one failed: show its copy instead of an error.
        await prefetching.current.get(thread.id);
        const landed = !hasShown && request.current === id ? transcripts.current.get(thread.id) : undefined;
        if (landed) {
          hasShown = true;
          setEntries(previous => mergeHistoryWithLive(previous, landed.entries, liveKeysAfter(historyRevision)));
          setItemCursor(landed.cursor);
          setDisplayedThreadId(thread.id);
        }
        if (request.current !== id) return;
        if (!hasShown) {
          setEntries([]);
          setDisplayedThreadId(null);
          setItemCursor(null);
          if (!retryableSessionError(e)) setError(String(e));
          return;
        }
        // Something is on screen: still follow the chat live below, which re-reads it if that fails.
      } finally {
        if (request.current === id) setLoading(false);
      }
      // Follow it live in this app: subscribe, and learn the turn it is running now.
      const resumed = resumePromise
        ? await resumePromise
        : await api<Live>(`/threads/${encodeURIComponent(thread.id)}/resume`, {}).then(
            live => ({ ok: true as const, live }),
            error => ({ ok: false as const, error }),
          );
      if (request.current !== id) return;
      if (!resumed.ok) {
        setLiveError(prev => ({ ...prev, [thread.id]: errorText(resumed.error) }));
        return;
      }
      const { live } = resumed;
      if (live.thread?.id !== thread.id) return;
      rememberFollowing(thread.id, live);
      if (modeRevisions.current[thread.id] === modeRevision) rememberModes(thread.id, live);
      if (turnRevisions.current[thread.id] === turnRevision) reconcileLiveThread(thread.id, live);
      if (unread || live.thread?.canAcceptDirectInput === false) {
        try {
          const again = await api<HistoryPage>(historyPath(thread.id));
          if (request.current === id && Array.isArray(again.data)) {
            applyHistoryPage(thread.id, again, historyRevision, switching && hasShown);
            setDisplayedThreadId(thread.id);
          }
        } catch (e) {
          if (request.current === id) setLiveError(prev => ({ ...prev, [thread.id]: errorText(e) }));
        }
      }
    },
    [
      select,
      setText,
      reconcileLiveThread,
      rememberFollowing,
      saveDraft,
      savedDraft,
      liveKeysAfter,
      applyHistoryPage,
      restoreAttachments,
      updateTabs,
      noteHistoryGap,
    ],
  );

  // Navigation to the visible chat preserves its live transcript, draft and scroll. Explicit reloads still use loadThread.
  const openThread = useCallback(
    async (thread: Thread) => {
      if (document.visibilityState === "visible" && document.hasFocus())
        setReadIntent({ id: thread.id, request: request.current + (selectedRef.current?.id === thread.id ? 0 : 1) });
      if (selectedRef.current?.id === thread.id) {
        setView("chat");
        setSidebar(false);
        return;
      }
      await loadThread(thread);
    },
    [loadThread],
  );

  return { rememberFollowing, reconcileLiveThread, loadThread, openThread };
}
