// Relationship is relative to the authenticated caller. It never grants access.
export const relationshipGuide =
  "Before messaging or reporting a relationship, check session_status or sessions_list when available. " +
  "Your child is a subagent you directly spawned. Siblings share a direct parent. An independent project chat is a peer. " +
  "A shared project, title or message does not establish parentage. If unverified, say unknown. " +
  "Relationship grants no permissions. Use send_input, delegate follow-ups and agent controls only for your own children. " +
  "For an authorized peer or sibling note use session_message if available. If unavailable, report the limitation.";

export function callingChat(extra?: { _meta?: Record<string, unknown> | undefined }) {
  // The provider launches a server per chat. Native chats share one and identify the caller per invocation.
  const id = process.env.ELPIS_PARENT_THREAD ?? extra?._meta?.threadId;
  return typeof id === "string" && id.trim() ? id : undefined;
}

export type Lineage = { id: string; parentThreadId?: string | null; source?: unknown; archived?: boolean };
function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : undefined;
}

/** null means a known main chat. Missing or conflicting evidence stays unknown. */
export function directParent(thread: Lineage): string | null | undefined {
  const source = record(thread.source);
  const agent = record(source?.subAgent ?? source?.subagent);
  const spawn = record(agent?.thread_spawn ?? agent?.threadSpawn);
  const ids = [thread.parentThreadId, spawn?.parent_thread_id, spawn?.parentThreadId].filter(id => id != null);
  const parent = ids[0];
  if (ids.length) return typeof parent === "string" && parent.trim() && parent !== thread.id &&
    ids.every(id => id === parent) ? parent : undefined;
  if (source || (thread.source && !["cli", "vscode", "appServer"].includes(String(thread.source)))) return undefined;
  return thread.source || thread.parentThreadId === null ? null : undefined;
}

export function relationship(caller: Lineage | undefined, target: Lineage | undefined) {
  if (!caller || !target || caller.archived || target.archived) return "unknown";
  if (target.id === caller.id) return "self";
  const mine = directParent(caller), theirs = directParent(target);
  if (theirs === caller.id && mine === target.id) return "unknown";
  if (theirs === caller.id) return "child";
  if (mine === target.id) return "parent";
  if (mine && mine === theirs) return "sibling";
  return theirs === null && mine !== undefined ? "peer" : "unknown";
}
