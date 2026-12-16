import type { AgentPanelState } from "@/lib/use-chat-team";
import { useCallback, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { mergeListedThreads } from "@/lib/agents";
import { api, unreadable, type Thread } from "@/lib/api";
import type { useConversationList } from "@/lib/use-conversation-list";

type Inputs = {
  conversations: ReturnType<typeof useConversationList>;
  selectedRef: RefObject<Thread | null>;
  setThreads: Dispatch<SetStateAction<Thread[]>>;
  setError: Dispatch<SetStateAction<string>>;
  setAgentsPanelState: Dispatch<SetStateAction<AgentPanelState>>;
};

// The Agents panel and sidebar share live rows. Later pages fetched only for the
// panel remain folded behind the sidebar's own More agents button.
const panelOnly = Symbol("panelOnly");
export function listedInSidebar(thread: Thread & { [panelOnly]?: boolean }) {
  return !thread[panelOnly];
}

export async function* childPages(id: string, cursor?: string) {
  const seen = new Set<string>();
  do {
    if (cursor) seen.add(cursor);
    const result = await api<{ data: Thread[]; nextCursor: string | null }>(
      `/threads?ancestorThreadId=${encodeURIComponent(id)}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
    if (!Array.isArray(result.data)) throw unreadable("conversations");
    cursor = result.nextCursor && !seen.has(result.nextCursor) ? result.nextCursor : undefined;
    yield { data: result.data, nextCursor: cursor ?? null };
  } while (cursor);
}

export function useChildConversations({
  conversations,
  selectedRef,
  setThreads,
  setError,
  setAgentsPanelState,
}: Inputs) {
  const { threadsRef, hidden, captureStatuses } = conversations;
  const [loadingChildren, setLoadingChildren] = useState<Record<string, boolean>>({});
  const childPaging = useRef(new Set<string>()),
    loadedChildPages = useRef(new Set<string>());
  // A selected worker can be several levels below the team requested by Map.
  const requestedTeams = useRef(new Map<string, string | undefined>());
  const finishedTeam = useRef<string | null>(null);
  const checkedChildren = useRef(new Set<string>());
  const [childCursors, setChildCursors] = useState<Record<string, string | null>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  // Once an unavailable team read lets a draft appear, a later reply must not move it.
  const holdAgentPanel = useCallback((thread: Thread) => {
    const root = thread.parentThreadId ?? thread.id;
    if (checkedChildren.current.has(root) || threadsRef.current.some(item => item.parentThreadId === root)) return;
    setAgentsPanelState(previous =>
      previous.open && !previous.held.has(root) ? { ...previous, held: new Set([...previous.held, root]) } : previous,
    );
  }, []);
  const loadChildren = useCallback(
    async (id: string, cursor?: string, expand = false) => {
      if (childPaging.current.has(id)) return;
      childPaging.current.add(id);
      setLoadingChildren(prev => ({ ...prev, [id]: true }));
      try {
        const status = captureStatuses();
        let additional = false;
        for await (const result of childPages(id, cursor)) {
          const forPanel = additional;
          setThreads(prev => {
            const current = new Map(prev.map(thread => [thread.id, thread]));
            const children = result.data.map(thread => {
              const known = current.get(thread.id);
              return {
                ...thread,
                status: status(thread, known),
                [panelOnly]: forPanel && (!known || !listedInSidebar(known)),
              };
            });
            return mergeListedThreads(prev, children, hidden.current);
          });
          if (!additional) {
            if (cursor) loadedChildPages.current.add(id);
            if (cursor || !loadedChildPages.current.has(id))
              setChildCursors(prev => ({ ...prev, [id]: result.nextCursor }));
            if (expand) setExpanded(prev => ({ ...prev, [id]: true }));
          }
          if (!requestedTeams.current.has(id) || requestedTeams.current.get(id) !== selectedRef.current?.id) break;
          if (!result.nextCursor) finishedTeam.current = id;
          additional = true;
        }
      } catch (e) {
        const current = selectedRef.current;
        if (current && (current.parentThreadId ?? current.id) === id) holdAgentPanel(current);
        if (cursor) setError(String(e)); // A background read retries on its own; only his "Load more" click hears of a failure.
      } finally {
        checkedChildren.current.add(id);
        requestedTeams.current.delete(id);
        childPaging.current.delete(id);
        setLoadingChildren(prev => ({ ...prev, [id]: false }));
      }
    },
    [holdAgentPanel, captureStatuses],
  );
  const loadTeam = useCallback((id: string, reuse = false) => {
    // Map and the Agents panel share one traversal. A new chat selection still
    // refreshes the listing. Live spawn events update the same thread collection.
    if (reuse && finishedTeam.current === id) return Promise.resolve();
    finishedTeam.current = null;
    requestedTeams.current.set(id, selectedRef.current?.id);
    return loadChildren(id);
  }, [loadChildren, selectedRef]);
  return { loadingChildren, checkedChildren, childCursors, expanded, setExpanded, holdAgentPanel, loadChildren, loadTeam };
}
