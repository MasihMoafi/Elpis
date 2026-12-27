import { directParent, LineageGraph } from "../bridge/resources/agent-relationships.mts";
import type { Thread } from "./api.ts";

// A row discovered by the panel joins the sidebar only once a sidebar page lists it.
export const panelOnly = Symbol("panelOnly");

export function excludedFromTeam(thread: Thread) {
  return thread.source === "exec" || thread.archivedAt != null || ("archived" in thread && thread.archived === true);
}

export function teamParentId(thread: Thread): string | null {
  return excludedFromTeam(thread) ? null : directParent(thread) ?? null;
}

export function teamParents(threads: readonly Thread[]) {
  const graph = new LineageGraph();
  for (const thread of threads) {
    graph.add(excludedFromTeam(thread) ? { id: thread.id, archived: true } : thread);
  }
  return Object.fromEntries(threads.map(thread => [thread.id, graph.directParent(thread.id) ?? null]));
}

/** Request the highest known ancestor, including a parent whose row has not arrived yet. */
export function agentFamilyRootId(thread: Thread, threads: readonly Thread[]): string {
  let parent = teamParentId(thread);
  if (thread.parentThreadId === undefined && thread.source === undefined && !excludedFromTeam(thread)) {
    const listed = threads.find(item => item.id === thread.id);
    if (listed) parent = teamParentId(listed);
  }
  if (!parent) return thread.id;
  const byId = new Map(threads.map(item => [item.id, item]));
  const seen = new Set([thread.id]);
  while (parent) {
    if (seen.has(parent)) return thread.id;
    seen.add(parent);
    const ancestor = byId.get(parent);
    if (!ancestor) return parent;
    const next = teamParentId(ancestor);
    if (!next) return parent;
    parent = next;
  }
  return thread.id;
}
