import type { useChatAttention } from "@/lib/use-sidebar-state";
import type { ChatWiring } from "@/lib/chat-wiring";
import { useCallback, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { api, goneChat, retryableReadError, unreadable, type Thread } from "@/lib/api";
import { activate, tabFor } from "@/lib/chat-tabs";
import { historyPath, type HistoryPage } from "@/lib/chat-history";
import { errorText } from "@/lib/error-text.mts";
import { announceScrollIntent, followEnd } from "@/lib/scroll-intent";
import { mergeHistoryWithLive } from "@/lib/live-events";
import type { useComposerState } from "@/lib/use-composer-state";
import type { useRuntimeState } from "@/lib/use-runtime-state";
import { without } from "@/lib/utils";
import type { Live, View } from "@/lib/workspace-types";

type Setter<T> = Dispatch<SetStateAction<T>>;
type OpenInputs = ChatWiring & {
  attentionRef: ReturnType<typeof useChatAttention>["attentionRef"];
  composer: ReturnType<typeof useComposerState>;
  runtime: ReturnType<typeof useRuntimeState>;
  setView: Setter<View>;
  setSidebar: Setter<boolean>;
  setError: Setter<string>;
  removeThreads: (ids: Set<string>, permanent: boolean) => void;
  rememberModes: (id: string, live: Live) => void;
};

export function useOpenConversation({
  attentionRef,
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
  removeThreads,
  rememberModes,
}: OpenInputs) {
  const {
    selectedRef,
    request,
    scroll,
    stickToBottom,
    followingBottom,
    restoreScroll,
    setLoading,
    setEntries,
    setDisplayedThreadId,
    setReadIntent,
  } = session;
  const { textRef, setText, pickedMentions, composerRef } = composer;
  const {
    setHistoryOnly,
    turnRevisions,
    modeRevisions,
    setActiveTurns,
    completedTurns,
    setLiveError,
  } = runtime;
  const { select, captureSettings, patchThread, upsertThread, statusRevisions } = conversations;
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
  const { saveDraft, savedDraft, savedMentions } = drafts;
  const { restoreAttachments } = attachments;
  const rememberFollowing = useCallback((id: string, live: Live) => {
    setHistoryOnly(previous => (live.followingLive === false ? { ...previous, [id]: true } : without(previous, id)));
  }, []);
  const reconcileLiveThread = useCallback(
    (id: string, live: Live) => {
      const thread = live.thread;
      upsertThread(thread);
      if (selectedRef.current?.id === id) select({ ...selectedRef.current, ...thread });
      if (live.thread.status) statusRevisions.current[id] = { ...live.thread.status };
      turnRevisions.current[id] = (turnRevisions.current[id] ?? 0) + 1;
      setActiveTurns(previous =>
        live.activeTurnId && !completedTurns.current.has(live.activeTurnId)
          ? { ...previous, [id]: live.activeTurnId }
          : without(previous, id),
      );
    },
    [select, upsertThread],
  );

  const modes = useRef(rememberModes);
  useLayoutEffect(() => { modes.current = rememberModes; }, [rememberModes]);
  // Subscribe without reopening the composer. A newer event owns its turn and mode.
  const resumeLive = useCallback(async (id: string, current: () => boolean, signal?: AbortSignal) => {
    const turn = turnRevisions.current[id], mode = modeRevisions.current[id];
    const reconcileSettings = captureSettings(id);
    const before = selectedRef.current?.id === id ? selectedRef.current.cwd : undefined;
    const live = await api<Live>(`/threads/${encodeURIComponent(id)}/resume`, {}, signal);
    if (!current()) return;
    if (live.thread?.id !== id) throw unreadable("conversation");
    rememberFollowing(id, live);
    if (modeRevisions.current[id] === mode) modes.current(id, live);
    // An idle event can precede a restored folder. It only supersedes turn state.
    const selected = selectedRef.current;
    const moved = selected?.id === id && selected.cwd !== before ? selected.cwd : undefined;
    if (turnRevisions.current[id] === turn) {
      live.thread = reconcileSettings(live.thread);
      if (moved) live.thread = { ...live.thread, cwd: moved };
      reconcileLiveThread(id, live);
    } else if (selected?.id === id && !moved && live.thread.cwd && live.thread.cwd !== selected.cwd) {
      patchThread(id, { cwd: live.thread.cwd });
    }
    return live;
  }, [captureSettings, rememberFollowing, reconcileLiveThread, patchThread]);

  const loadThread = useCallback(
    async (thread: Thread, { afterReplacement = false }: { afterReplacement?: boolean } = {}) => {
      // A chat that is already open in another tab brings that tab forward instead of opening twice.
      const owner = tabFor(tabsRef.current, thread.id);
      if (owner && owner.id !== tabsRef.current.activeId) updateTabs(activate(tabsRef.current, owner.id));
      saveDraft(selectedRef.current?.id || newDraftKey.current, textRef.current, [...pickedMentions.current.values()]);
      setText(savedDraft(thread.id));
      pickedMentions.current = new Map(savedMentions(thread.id).map(mention => [mention.path, mention]));
      const switching = selectedRef.current?.id !== thread.id;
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
      if (switching) stickToBottom.current = true;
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
        const reconcileSettings = captureSettings(thread.id);
        const result = await api<HistoryPage & { thread: Thread }>(historyPath(thread.id));
        if (!Array.isArray(result.data)) throw unreadable("conversations");
        if (!result.thread || result.thread.id !== thread.id) throw unreadable("conversation");
        if (request.current !== id) return;
        select(reconcileSettings(result.thread));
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
        if (goneChat(e)) {
          if (request.current === id) {
            setLoading(false);
            setDisplayedThreadId(null);
          }
          removeThreads(new Set([thread.id]), false);
          return;
        }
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
          if (retryableReadError(e)) {
            setLiveError(prev => ({ ...prev, [thread.id]: { message: errorText(e), resume: "retry" } }));
          } else setError(String(e));
          return;
        }
        // Something is on screen: still follow the chat live below, which re-reads it if that fails.
      } finally {
        // A cached page can already be paging backwards while this refresh is in
        // flight. Only the read that set the loading flag should clear it.
        if (!shown && request.current === id) setLoading(false);
      }
      // Follow it live in this app: subscribe, and learn the turn it is running now.
      let followed = false;
      try {
        const live = await resumeLive(thread.id, () => request.current === id);
        if (!live) return;
        followed = true;
        setLiveError(previous => without(previous, thread.id));
        // An edited follow-up starts on the new branch before we subscribe. The first page may
        // contain only inherited messages, and a fast reply can finish before resume returns.
        if (afterReplacement || unread || live.thread?.canAcceptDirectInput === false) {
          const again = await api<HistoryPage>(historyPath(thread.id));
          if (request.current === id && Array.isArray(again.data)) {
            applyHistoryPage(thread.id, again, historyRevision, switching && hasShown);
            setDisplayedThreadId(thread.id);
          }
        }
      } catch (e) {
        if (goneChat(e)) return removeThreads(new Set([thread.id]), false);
        if (request.current === id) setLiveError(prev => ({
          ...prev,
          [thread.id]: { message: errorText(e), resume: followed ? "ready" : retryableReadError(e) ? "retry" : "refused" },
        }));
      }
    },
    [
      select,
      captureSettings,
      removeThreads,
      setText,
      resumeLive,
      saveDraft,
      savedDraft,
      liveKeysAfter,
      applyHistoryPage,
      restoreAttachments,
      updateTabs,
      noteHistoryGap,
    ],
  );

  // Reselecting a chat is a jump to its latest reply. Keep the live transcript and draft.
  const openThread = useCallback(
    async (thread: Thread, focusDraft = true) => {
      // The keyed draft carries focus across replacement. Do this before history loads so the
      // first keystroke lands in the new chat and a late reply never steals focus back.
      if (focusDraft && composerRef.current) composerRef.current.focus({ preventScroll: true });
      else if (focusDraft) {
        const origin = document.activeElement;
        requestAnimationFrame(() => {
          if (selectedRef.current?.id !== thread.id) return;
          if (document.activeElement === origin || document.activeElement === document.body)
            composerRef.current?.focus({ preventScroll: true });
        });
      }
      if (document.visibilityState === "visible" && document.hasFocus())
        setReadIntent({ id: thread.id, request: request.current + (selectedRef.current?.id === thread.id ? 0 : 1) });
      if (selectedRef.current?.id === thread.id) {
        announceScrollIntent();
        restoreScroll.current = null;
        followingBottom.current = false;
        stickToBottom.current = true;
        if (scroll.current?.dataset.thread === thread.id) followEnd(scroll.current);
        setView("chat");
        setSidebar(false);
        // A completion can arrive without its final item. Reselecting the
        // current chat normally skips history, leaving that reply unseen.
        if (attentionRef.current.pending[thread.id]?.length) {
          const id = request.current, revision = liveRevision.current;
          try {
            const result = await api<HistoryPage & { thread: Thread }>(historyPath(thread.id));
            if (request.current !== id || selectedRef.current?.id !== thread.id ||
                result.thread?.id !== thread.id || !Array.isArray(result.data) ||
                !result.data.some(entry => attentionRef.current.pending[thread.id]?.includes(entry.turnId))) return;
            applyHistoryPage(thread.id, result, revision, true);
            setDisplayedThreadId(thread.id);
          } catch {
            // Keep the live transcript and its unread indicator until the reply arrives.
          }
        }
        return;
      }
      await loadThread(thread);
    },
    [loadThread, composerRef, attentionRef, applyHistoryPage],
  );

  return { resumeLive, loadThread, openThread };
}
