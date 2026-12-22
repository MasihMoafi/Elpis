import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { api, type Thread } from "@/lib/api";
import { panelOnly } from "@/lib/agent-family";
import { mergeListedThreads } from "@/lib/agents";
import { loadConversationPage } from "@/lib/conversation-page";

export function useConversationList(
  threads: Thread[],
  setThreads: Dispatch<SetStateAction<Thread[]>>,
  selectedRef: RefObject<Thread | null>,
  setSelected: Dispatch<SetStateAction<Thread | null>>,
  setError: Dispatch<SetStateAction<string>>,
) {
  const [moreLoading, setMoreLoading] = useState(false);
  const rootPaging = useRef(false),
    loadedRootPages = useRef(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const select = useCallback((thread: Thread | null) => {
    const launch = new URL(window.location.href);
    if (launch.searchParams.has("session") && launch.searchParams.get("session") !== (thread?.id || "")) {
      launch.searchParams.set("session", thread?.id || "");
      window.history.replaceState(null, "", launch.pathname + launch.search);
    }
    selectedRef.current = thread;
    setSelected(thread);
    try {
      window.elpisDesktop?.storage?.setItem("elpis-last-chat", thread?.id || "");
    } catch {
      /* The in-memory selection remains usable. */
    }
  }, []);
  // Reported routes are authoritative; remembered settings fill list rows that omit model metadata.
  const savingEfforts = useRef(new Map<string, { value: string }>());
  const settingsOf = useRef<Record<string, Pick<Thread, "model" | "modelProvider" | "reasoningEffort">>>({});
  const remember = useCallback((thread: Thread) => {
    // History, resume and list reads can still report the last saved effort while a pick is in flight.
    const pending = savingEfforts.current.get(thread.id);
    if (pending) thread = { ...thread, reasoningEffort: pending.value };
    if (thread.model)
      settingsOf.current[thread.id] = {
        model: thread.model,
        modelProvider: thread.modelProvider,
        reasoningEffort: thread.reasoningEffort ?? null,
      };
    return thread;
  }, []);
  // A read started before or during a save can arrive after the write has finished.
  const captureSettings = useCallback((id?: string) => {
    const before = id ? { [id]: settingsOf.current[id] } : { ...settingsOf.current };
    for (const pending of savingEfforts.current.keys()) delete before[pending];
    return (thread: Thread) => {
      const current = settingsOf.current[thread.id];
      return current && current !== before[thread.id] ? { ...thread, ...current } : remember(thread);
    };
  }, [remember]);
  const threadsRef = useRef<Thread[]>([]);
  useEffect(() => {
    threadsRef.current = threads;
  }, [threads]);
  // Object identity marks the revision. Keep its value too, since an event can
  // arrive before a later page first supplies the agent's row and parent.
  const statusRevisions = useRef<Record<string, NonNullable<Thread["status"]>>>({});
  // A list snapshot must not undo a live update received while the request was in flight.
  const captureStatuses = useCallback(() => {
    const atRequest = { ...statusRevisions.current };
    return (listed: Thread, current: Thread | undefined) =>
      statusRevisions.current[listed.id] !== atRequest[listed.id]
        ? (current?.status ?? statusRevisions.current[listed.id] ?? listed.status)
        : listed.status;
  }, []);
  const patchThread = useCallback(
    (id: string, patch: Partial<Thread>, spawn?: Thread) => {
      if (patch.status) statusRevisions.current[id] = { ...patch.status };
      setThreads(prev => {
        // A parent can announce a spawn before the child is listed. Keep the real row once it arrives.
        if (spawn && !prev.some(thread => thread.id === id))
          return hidden.current.has(id) ? prev : [{ ...spawn, ...patch }, ...prev];
        return prev.map(thread => {
          if (thread.id !== id) return thread;
          const updated = { ...spawn, ...thread, ...patch };
          if (spawn && !updated.parentThreadId) updated.parentThreadId = spawn.parentThreadId ?? null;
          if (spawn && thread.status?.type === "active" && patch.status?.type === "active")
            updated.status = thread.status;
          return updated;
        });
      });
      if (selectedRef.current?.id === id) select({ ...selectedRef.current, ...patch });
    },
    [select],
  );
  // Deleted and archived chats never reappear from a list read that raced with their removal.
  const hidden = useRef(new Set<string>());
  const upsertThread = useCallback(
    (thread: Thread) =>
      setThreads(prev =>
        hidden.current.has(thread.id)
          ? prev
          : prev.some(item => item.id === thread.id)
            ? prev.map(item => (item.id === thread.id ? { ...item, ...thread } : item))
            : [thread, ...prev],
      ),
    [],
  );
  const refreshThreads = useCallback(async () => {
    const reconcileSettings = captureSettings();
    const status = captureStatuses();
    const result = await loadConversationPage(api);
    result.data = result.data.filter(thread => !hidden.current.has(thread.id));
    // Preserve an event or local acknowledgment that arrived after this list request began.
    for (const thread of result.data)
      if (thread.model) reconcileSettings({ ...settingsOf.current[thread.id], ...thread });
    // Listed rows omit forkedFromId (native stored rows); keep what thread/read or a fork already reported.
    const known = (t: Thread, prev: Thread[]) => ({
      ...t,
      [panelOnly]: false,
      status: status(
        t,
        prev.find(p => p.id === t.id),
      ),
      ...settingsOf.current[t.id],
      forkedFromId: t.forkedFromId ?? prev.find(p => p.id === t.id)?.forkedFromId ?? null,
    });
    setThreads(prev =>
      mergeListedThreads(
        prev,
        result.data.map(t => known(t, prev)),
        hidden.current,
        true,
      ),
    );
    if (!loadedRootPages.current) setNextCursor(result.nextCursor);
    const updated = result.data.find(t => t.id === selectedRef.current?.id);
    if (updated)
      select({
        ...selectedRef.current,
        ...updated,
        status: status(updated, selectedRef.current ?? undefined),
        ...settingsOf.current[updated.id],
        forkedFromId: updated.forkedFromId ?? selectedRef.current?.forkedFromId ?? null,
      });
  }, [select, captureSettings, captureStatuses]);

  const loadMoreConversations = useCallback(async () => {
    if (!nextCursor || rootPaging.current) return;
    rootPaging.current = true;
    setMoreLoading(true);
    try {
      const result = await loadConversationPage(api, nextCursor);
      loadedRootPages.current = true;
      const page = result.data.map(thread => ({ ...thread, [panelOnly]: false }));
      setThreads(prev => mergeListedThreads(prev, page, hidden.current));
      setNextCursor(result.nextCursor);
    } catch (cause) {
      setError(String(cause));
    } finally {
      rootPaging.current = false;
      setMoreLoading(false);
    }
  }, [nextCursor]);

  return {
    select,
    settingsOf,
    savingEfforts,
    remember,
    captureSettings,
    threadsRef,
    statusRevisions,
    captureStatuses,
    patchThread,
    hidden,
    upsertThread,
    refreshThreads,
    loadMoreConversations,
    nextCursor,
    moreLoading,
  };
}
