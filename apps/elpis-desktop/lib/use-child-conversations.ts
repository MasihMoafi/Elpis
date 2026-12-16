import type { AgentPanelState } from "@/lib/use-chat-team";
import { useCallback, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { agentFamilyRootId, excludedFromTeam, panelOnly, teamParentId } from "@/lib/agent-family";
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
  const { threadsRef, hidden, captureStatuses, statusRevisions } = conversations;
  const [loadingChildren, setLoadingChildren] = useState<Record<string, boolean>>({});
  const childPaging = useRef(new Set<string>()),
    loadedChildPages = useRef(new Set<string>());
  // Switching between siblings keeps the same in-flight traversal.
  const requestedTeams = useRef(new Set<string>());
  const finishedTeam = useRef<string | null>(null);
  const checkedChildren = useRef(new Set<string>());
  const [childCursors, setChildCursors] = useState<Record<string, string | null>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  // Reuse the parent already read for navigation. A live row always takes precedence.
  const includeTeamParent = useCallback((parent: Thread) => {
    if (excludedFromTeam(parent)) return;
    setThreads(prev => {
      const current = selectedRef.current;
      if (!current || teamParentId(current) !== parent.id || hidden.current.has(parent.id) || prev.some(row => row.id === parent.id)) return prev;
      const row = { ...parent, status: statusRevisions.current[parent.id] ?? parent.status, [panelOnly]: true };
      return [...prev, row];
    });
  }, [setThreads, selectedRef, hidden, statusRevisions]);
  // Once an unavailable team read lets a draft appear, a later reply must not move it.
  const holdAgentPanel = useCallback((thread: Thread) => {
    const root = agentFamilyRootId(thread, threadsRef.current);
    if (checkedChildren.current.has(root) || threadsRef.current.some(item => teamParentId(item) === root)) return;
    setAgentsPanelState(previous =>
      previous.open && !previous.held.has(root) ? { ...previous, held: new Set([...previous.held, root]) } : previous,
    );
  }, []);
  const loadChildren = useCallback(
    async function load(id: string, cursor?: string, expand = false): Promise<void> {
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
                status: !thread.status || thread.status.type === "unknown"
                  ? known?.status ?? statusRevisions.current[thread.id] ?? thread.status
                  : status(thread, known),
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
          const selected = selectedRef.current;
          if (cursor || !requestedTeams.current.has(id) || !selected || agentFamilyRootId(selected, threadsRef.current) !== id) break;
          if (!result.nextCursor) finishedTeam.current = id;
          additional = true;
        }
      } catch (e) {
        const current = selectedRef.current;
        if (current && agentFamilyRootId(current, threadsRef.current) === id) holdAgentPanel(current);
        if (cursor) setError(String(e)); // A background read retries on its own; only his "Load more" click hears of a failure.
      } finally {
        checkedChildren.current.add(id);
        childPaging.current.delete(id);
        const selected = selectedRef.current;
        // A sidebar "More" request can be in flight when the team opens. Its tail cannot prove the head is current.
        if (cursor && requestedTeams.current.has(id) && selected && agentFamilyRootId(selected, threadsRef.current) === id) {
          await load(id);
        } else {
          requestedTeams.current.delete(id);
          setLoadingChildren(prev => ({ ...prev, [id]: false }));
        }
      }
    },
    [holdAgentPanel, captureStatuses],
  );
  const loadTeam = useCallback((id: string, reuse = false) => {
    // Map and the Agents panel share one traversal. A new chat selection still
    // refreshes the listing. Live spawn events update the same thread collection.
    if (reuse && finishedTeam.current === id) return Promise.resolve();
    finishedTeam.current = null;
    requestedTeams.current.add(id);
    return loadChildren(id);
  }, [loadChildren]);
  return { loadingChildren, checkedChildren, childCursors, expanded, setExpanded, holdAgentPanel, loadChildren, loadTeam, includeTeamParent };
}
