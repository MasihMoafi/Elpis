import { LineageGraph } from "../bridge/resources/agent-relationships.mts";
import { excludedFromTeam } from "./agent-family.ts";
import { recordedAgentName } from "./agent-runs.mts";
import { agentState } from "./agents.ts";
import { taskOf, title, type Thread } from "./api.ts";
import type { MapState, SessionsGraph } from "./sessions-map.ts";

const states = {
  working: "working", waiting: "needs you", error: "failed", idle: "idle", closed: "closed", unknown: "unknown", unread: "idle",
} satisfies Record<ReturnType<typeof agentState>, MapState>;

export function mapThreadState(thread: Thread, waitingIds: ReadonlySet<string | undefined>) {
  return states[agentState(thread, waitingIds)];
}

export function sessionTeamMap(
  root: Thread,
  threads: Thread[],
  waitingIds: ReadonlySet<string | undefined>,
  graph: SessionsGraph,
): SessionsGraph {
  const empty: SessionsGraph = { nodes: [], edges: [] };
  const rootId = "thread:" + root.id;
  const cards = new Map<string, SessionsGraph["nodes"][number]>();
  const lineage = new LineageGraph();

  // A run can share a threadId with a chat. Only native thread cards prove a spawn.
  for (const node of graph.nodes) {
    if (!node.threadId || node.id !== "thread:" + node.threadId || (node.kind !== "agent" && node.kind !== "chat")) continue;
    cards.set(node.id, waitingIds.has(node.threadId) ? { ...node, state: "needs you" } : node);
  }
  const rows = [root, ...threads];
  const loaded = new Map<string, Thread>();
  for (const thread of rows) {
    const id = "thread:" + thread.id;
    const previous = loaded.get(id);
    if (!previous || (thread.updatedAt ?? 0) >= (previous.updatedAt ?? 0)) loaded.set(id, thread);
  }
  loaded.set(rootId, { ...root, ...loaded.get(rootId) });

  // A status-only row can use a saved link. A contradictory live record cannot.
  const recorded = new Set<string>();
  for (const thread of rows) {
    const id = "thread:" + thread.id;
    if ((thread.updatedAt ?? 0) !== (loaded.get(id)?.updatedAt ?? 0)) continue;
    if (excludedFromTeam(thread)) {
      loaded.delete(id);
      cards.delete(id);
      continue;
    }
    if (thread.parentThreadId === undefined && thread.source === undefined) continue;
    recorded.add(id);
    lineage.add(thread);
  }
  for (const { source, target, type, relation } of graph.edges) {
    if (type !== undefined || relation || recorded.has(target) || cards.get(target)?.kind !== "agent") continue;
    const parent = cards.get(source)?.threadId, id = cards.get(target)?.threadId;
    if (parent && id) lineage.add({ id, parentThreadId: parent });
  }
  const parents = new Map<string, string>();
  for (const id of new Set([...cards.keys(), ...loaded.keys()])) {
    const parent = lineage.directParent(id.slice("thread:".length));
    if (parent && id !== rootId) parents.set(id, "thread:" + parent);
  }

  function cardFor(id: string): SessionsGraph["nodes"][number] | undefined {
    const thread = loaded.get(id);
    const saved = cards.get(id);
    if (!thread) return saved;
    const agent = id !== rootId;
    const preview = thread.preview?.trim();
    const safeName = recordedAgentName(thread);
    const savedTask = saved?.taskTitle?.trim();
    const taskTitle = agent && (thread.workflowTaskTitle?.trim() || (savedTask !== preview && savedTask));
    // Agent previews can contain private kickoff instructions. A saved edge
    // may be the only indication that a partial row is an agent.
    const label = agent ? title({
      ...thread, parentThreadId: parents.get(id)?.slice("thread:".length) ?? null,
      ...(taskTitle && !safeName && !taskOf(thread) ? { workflowTaskTitle: taskTitle } : {}),
    }) : title(thread);
    const model = thread.model || saved?.model;
    const updatedAt = thread.updatedAt ?? saved?.updatedAt;
    return {
      id, threadId: thread.id, kind: agent ? "agent" : "chat",
      title: label, state: mapThreadState(thread, waitingIds),
      ...(taskTitle ? { taskTitle } : {}),
      ...(model ? { model } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
    };
  }

  const first = cardFor(rootId);
  if (!first) return empty;
  const children = new Map<string, string[]>();
  for (const [child, parent] of parents) {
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

/** Refresh native cards in place. Workflow membership and messages are independent of spawn lineage. */
export function mergeSessionTeam(graph: SessionsGraph, family: SessionsGraph): SessionsGraph {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const native = (id: string) => {
    const kind = nodes.get(id)?.kind;
    return kind === "agent" || kind === "chat";
  };
  for (const card of family.nodes) {
    if (!nodes.has(card.id) || native(card.id)) nodes.set(card.id, card);
  }
  const refreshed = new Set(family.nodes.map(node => node.id));
  const incoming = new Map(family.edges.filter(edge => !edge.relation && !edge.type).map(edge => [edge.target, edge]));
  const kept = new Set<string>();
  const edges = graph.edges.filter(({ source, target, type, relation }) => {
    if (type !== undefined || relation || !native(target)) return true;
    const parent = incoming.get(target);
    if (!parent) return !refreshed.has(source) || !native(source);
    if (parent.source !== source) return !native(source);
    if (kept.has(target)) return false;
    kept.add(target);
    return true;
  });
  for (const edge of incoming.values()) {
    if (!kept.has(edge.target) && native(edge.target)) edges.push(edge);
  }
  return { nodes: [...nodes.values()], edges };
}
