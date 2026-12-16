import { useEffect, useRef, useState } from "react";
import { agentParentId } from "@/lib/agent-runs.mts";
import { api, isAgentRun, type Thread } from "@/lib/api";

export function useRelatedConversations(
  selected: Thread | null,
  threads: Thread[],
  showAgentRuns: boolean,
  agentRunsOpen: boolean,
) {
  const [related, setRelated] = useState<Record<string, Thread>>({});
  const pending = useRef(new Set<string>());
  // Name the parent and the agent a continued chat came from, even when they are not on the loaded page.
  const relatedIds = [
    ...new Set([
      selected && agentParentId(selected),
      selected?.forkedFromId,
      ...(showAgentRuns && agentRunsOpen ? threads.filter(isAgentRun).map(thread => thread.parentThreadId) : []),
    ]),
  ].filter((id): id is string => !!id && !threads.some(thread => thread.id === id) && !related[id]);
  useEffect(() => {
    for (const id of relatedIds) {
      if (pending.current.has(id)) continue;
      pending.current.add(id);
      api<{ thread: Thread }>(`/threads/${encodeURIComponent(id)}?limit=1`)
        .then(({ thread }) => {
          if (thread.id === id) setRelated(prev => ({ ...prev, [id]: thread }));
        })
        .catch(() => {})
        .finally(() => pending.current.delete(id));
    }
  }, [relatedIds.join(",")]);
  return related;
}
