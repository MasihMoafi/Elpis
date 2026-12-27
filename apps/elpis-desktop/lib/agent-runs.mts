/** Saved sessions and live notifications use different casing for the same source. */
export function hasAgentSource(source: unknown): source is { subAgent: unknown } | { subagent: unknown } {
  return typeof source === "object" && source !== null && ("subAgent" in source || "subagent" in source);
}

export function agentSpawn(source: unknown) {
  if (!hasAgentSource(source)) return null;
  const sub = "subAgent" in source ? source.subAgent : source.subagent;
  if (!sub || typeof sub !== "object") return null;
  const spawn = "thread_spawn" in sub ? sub.thread_spawn : "threadSpawn" in sub ? sub.threadSpawn : null;
  return spawn && typeof spawn === "object" ? (spawn as Record<string, unknown>) : null;
}

export function taskFromPath(path: unknown) {
  const task = typeof path === "string" ? path.split("/").filter(Boolean).at(-1)?.replace(/[_-]+/g, " ").trim() : "";
  return task ? task.charAt(0).toUpperCase() + task.slice(1) : "";
}

/** A direct chat can have a parent and repeat its title in the preview.
 * A spawned agent's matching name can instead be its private kickoff. */
export function recordedAgentName(thread: {
  name?: string | null | undefined;
  preview?: string | null | undefined;
  source?: unknown;
  desktopAccess?: { mode?: string } | undefined;
}) {
  const name = thread.name?.trim();
  if (!name) return;
  const preview = thread.preview?.trim();
  // Older delegates saved a 63-character prefix of the setup prompt with an ellipsis.
  // Ignore only a matching generated prefix. Keep explicit names, including shortened titles.
  if (name.endsWith("…") && Array.from(name).length === 64 && preview?.startsWith(name.slice(0, -1)) &&
      /^(?:read|open)\s+(?:~?\/|\.\.?\/)|\b(?:AGENTS|SKILL)\.md\b/i.test(name)) return;
  if (name !== preview) return name;
  return thread.desktopAccess?.mode === "direct" && !isAgentRun(thread) ? name : undefined;
}

/** A user's own chat may also be titled "Worker". Only trust the recorded source. */
export function isAgentRun(thread: { source?: unknown }) {
  return thread.source === "exec" || hasAgentSource(thread.source);
}

export function agentParentId(thread: { parentThreadId?: string | null | undefined; source?: unknown }) {
  if (thread.parentThreadId) return thread.parentThreadId;
  const spawn = agentSpawn(thread.source);
  const parent = spawn?.parent_thread_id ?? spawn?.parentThreadId;
  return typeof parent === "string" && parent ? parent : null;
}
export const AGENT_RUN_NOTICE = "Run by an agent in the background; open its parent to talk to it";

type Assignment = {
  assignedThreadId?: string | null;
  threads?: string[];
  failureReason?: string | null;
  acceptanceCriteria?: string[];
};

export const workflowOwner = (task: Assignment) => task.assignedThreadId || task.threads?.at(-1);

export function independentCheck(writer: Assignment, check: Assignment) {
  const author = workflowOwner(writer);
  const reviewer = workflowOwner(check);
  return !!author && !!reviewer && author !== reviewer && !writer.failureReason && !check.failureReason &&
    [writer, check].every(task => task.acceptanceCriteria?.some(value => value.trim()));
}
