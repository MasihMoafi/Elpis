// Relationship is relative to the authenticated caller. It never grants access.
export const relationshipGuide =
  "Before messaging or reporting a relationship, check session_status or sessions_list when available. " +
  "Your child is a subagent you directly spawned. Siblings share a direct parent. An independent project chat is a peer. " +
  "Use one child for a bounded assignment. Resume its thread for corrections. To get independent checks, the parent starts separate children with distinct labels and scopes. " +
  "A sibling asks the shared parent to assign work. Start a separate peer chat only when the user requests independent ownership and confirms it in the desktop. " +
  "Use a workflow when explicitly requested for repeatable phases, parallel assignments, dependencies or retries. Membership, a shared project, a fork or a message does not establish parentage. If unverified, say unknown. " +
  "Relationship grants no permissions. Use send_input, delegate follow-ups and agent controls only for your own children. " +
  "For an authorized peer or sibling note use session_message if available. If unavailable, report the limitation.";

export function callingChat(extra?: { _meta?: Record<string, unknown> | undefined }) {
  // The provider launches a server per chat. Native chats share one and identify the caller per invocation.
  const id = process.env.ELPIS_PARENT_THREAD ?? extra?._meta?.threadId;
  return validId(id) ? id : undefined;
}

export type Lineage = {
  id: string;
  parentThreadId?: string | null | undefined;
  source?: unknown;
  archived?: boolean | undefined;
  path?: string | null | undefined;
  runtime?: string | undefined;
};

function validId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id.trim() === id;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

const invalid = Symbol("invalid lineage");
type Edge = string | null | undefined | typeof invalid;
function evidence(thread: Lineage): Edge {
  if (!validId(thread.id) || thread.archived || thread.path?.includes("/archived_sessions/") ||
      (thread.runtime !== undefined && thread.runtime !== "elpis")) return invalid;
  const source = record(thread.source);
  let parent = thread.parentThreadId;
  // A bridge can carry both wire formats. Every supplied edge must agree.
  for (const raw of [source?.subAgent, source?.subagent]) {
    const agent = record(raw);
    for (const value of [agent?.thread_spawn, agent?.threadSpawn]) {
      const spawn = record(value);
      for (const id of [spawn?.parent_thread_id, spawn?.parentThreadId]) {
        if (id == null) continue;
        if (!validId(id) || (parent != null && id !== parent)) return invalid;
        parent = id;
      }
    }
  }
  if (parent != null) return validId(parent) && parent !== thread.id ? parent : invalid;
  if (thread.source == null) return parent;
  if (thread.source === "cli" || thread.source === "vscode" || thread.source === "appServer") return null;
  return undefined;
}

/** null means a known main chat. Missing or conflicting evidence stays unknown. */
export function directParent(thread: Lineage): string | null | undefined {
  const parent = evidence(thread);
  return parent === invalid ? undefined : parent;
}

/** One authenticated Elpis directory snapshot. No transcript or project data participates. */
export class LineageGraph {
  private readonly parents = new Map<string, Edge>();

  // Recovery starts with a single target row. Follow only its recorded ancestry,
  // stopping at the first repeated id so trace() can reject a cycle.
  static async confirmsChild(caller: string, child: Lineage, read: (id: string) => Promise<Lineage | undefined>) {
    if (directParent(child) !== caller) return false;
    const graph = new LineageGraph();
    graph.add(child);
    let id: Edge = caller;
    while (typeof id === "string" && !graph.parents.has(id)) {
      const row: Lineage | undefined = await read(id);
      if (row?.id !== id) return false;
      graph.add(row);
      id = graph.parents.get(id);
    }
    return graph.relationship(caller, child.id) === "child";
  }

  add(thread: Lineage) {
    const parent = evidence(thread);
    const conflict = this.parents.has(thread.id) && this.parents.get(thread.id) !== parent;
    this.parents.set(thread.id, conflict ? invalid : parent);
  }

  // Missing ancestors can still establish a shared direct parent. A known cycle
  // or conflict invalidates any path through it, including a partial family.
  private trace(id: string) {
    const path = new Set<string>();
    let node: Edge = id;
    while (typeof node === "string") {
      if (path.has(node)) return undefined;
      path.add(node);
      if (!this.parents.has(node)) return { path, missing: true };
      node = this.parents.get(node);
    }
    return node === invalid ? undefined : { path, missing: false };
  }

  needsMore(id: string) {
    return this.trace(id)?.missing === true;
  }

  directParent(id: string): string | null | undefined {
    const parent = this.parents.get(id);
    return parent === invalid || !this.trace(id) ? undefined : parent;
  }

  relationship(caller: string | undefined, target: string) {
    if (!validId(caller) || !validId(target) || !this.parents.has(caller) || !this.parents.has(target)) return "unknown";
    const ancestry = this.trace(caller);
    if (!ancestry || !this.trace(target)) return "unknown";
    if (target === caller) return "self";
    const mine = this.parents.get(caller), theirs = this.parents.get(target);
    if (theirs === caller) return "child";
    if (mine === target) return "parent";
    if (mine && mine === theirs) return "sibling";
    return theirs === null && mine !== undefined && !ancestry.path.has(target) ? "peer" : "unknown";
  }
}

export function relationship(caller: Lineage | undefined, target: Lineage | undefined) {
  if (!caller || !target) return "unknown";
  const graph = new LineageGraph();
  graph.add(caller);
  graph.add(target);
  return graph.relationship(caller.id, target.id);
}
