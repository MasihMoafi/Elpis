import { agentParentId } from "./agent-runs.mts";
import { agentState } from "./agents.ts";
import { title, type Thread } from "./api.ts";
import type { MapState, SessionsGraph } from "./sessions-map.ts";

const states = {
  working: "working", waiting: "needs you", error: "failed", idle: "idle", unknown: "unknown", unread: "idle",
} satisfies Record<ReturnType<typeof agentState>, MapState>;

export function sessionTeamMap(
  root: Thread,
  threads: Thread[],
  waitingIds: ReadonlySet<string | undefined>,
  graph: SessionsGraph,
): SessionsGraph {
  const empty: SessionsGraph = { nodes: [], edges: [] };
  const rootId = "thread:" + root.id;
  const cards = new Map<string, SessionsGraph["nodes"][number]>();
  const parents = new Map<string, string | null>();

  // A run can share a threadId with a chat. Only native thread cards prove a spawn.
  for (const node of graph.nodes) {
    if (!node.threadId || node.id !== "thread:" + node.threadId || (node.kind !== "agent" && node.kind !== "chat")) continue;
    cards.set(node.id, waitingIds.has(node.threadId) ? { ...node, state: "needs you" } : node);
  }
  for (const { source, target, type } of graph.edges) {
    if (type !== undefined || !cards.has(source) || cards.get(target)?.kind !== "agent") continue;
    const previous = parents.get(target);
    parents.set(target, previous === undefined || previous === source ? source : null);
  }

  // The graph can fill gaps between pages, but a loaded thread owns its actual parent and state.
  const loaded = new Map(threads.map(thread => ["thread:" + thread.id, thread]));
  loaded.set(rootId, root);
  for (const [id, thread] of loaded) {
    parents.delete(id);
    if (thread.archivedAt != null || thread.source === "exec" || ("archived" in thread && thread.archived === true)) {
      loaded.delete(id);
      cards.delete(id);
      continue;
    }
    const parent = agentParentId(thread);
    if (parent && id !== rootId) parents.set(id, "thread:" + parent);
  }

  const pending = new Set([...waitingIds].filter(id => id !== undefined));
  function cardFor(id: string): SessionsGraph["nodes"][number] | undefined {
    const thread = loaded.get(id);
    if (!thread) return cards.get(id);
    return {
      id, threadId: thread.id, kind: id === rootId ? "chat" : "agent",
      title: title(thread), state: states[agentState(thread, pending)],
      ...(thread.model ? { model: thread.model } : {}),
      ...(thread.updatedAt !== undefined ? { updatedAt: thread.updatedAt } : {}),
    };
  }

  const first = cardFor(rootId);
  if (!first) return empty;
  const children = new Map<string, string[]>();
  for (const [child, parent] of parents) {
    if (!parent) continue;
    const siblings = children.get(parent) ?? [];
    siblings.push(child);
    children.set(parent, siblings);
  }
  const result: SessionsGraph = { nodes: [first], edges: [] };
  const seen = new Set([rootId]);
  for (const { id: source } of result.nodes) {
    for (const target of children.get(source) ?? []) {
      const card = cardFor(target);
      if (!card || seen.has(target)) continue;
      seen.add(target);
      result.nodes.push(card);
      result.edges.push({ source, target });
    }
  }
  return result.edges.length ? result : empty;
}
