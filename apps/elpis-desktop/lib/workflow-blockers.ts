import { workflowOwner } from "./agent-runs.mts";
import type { WorkflowRun, WorkflowTask } from "./workflow-identity";

export type WorkflowBlocker = {
  source: string;
  root: string;
  runId: string;
  task: string;
  attempts: number;
  evidence: number;
  reason: string;
};

// History includes earlier attempts at the same work. Follow a blocked chain to the
// chat that can actually resolve it, without copying errors or outputs into a message.
export function workflowBlockers(runs: WorkflowRun[]) {
  const latest = new Map<string, WorkflowRun>();
  const time = (run: WorkflowRun) => run.startedAt ?? run.createdAt ?? 0;
  for (const run of runs) {
    const previous = latest.get(run.rootThreadId);
    if (!previous || time(run) > time(previous)) latest.set(run.rootThreadId, run);
  }
  const sources = new Map<string, WorkflowBlocker>();
  for (const run of latest.values()) {
    if (!["running", "blocked", "failed", "inProgress"].includes(run.status)) continue;
    const tasks: WorkflowTask[] = run.tasks ?? [];
    const byId = new Map(tasks.map(task => [task.id, task]));
    for (const task of tasks) {
      if (task.status !== "blocked") continue;
      const dependencies = (task.dependsOn ?? []).map(id => byId.get(id));
      const failed = dependencies.filter((dep): dep is WorkflowTask => dep?.status === "failed");
      // A blocked prerequisite already has its own row. Never alert on a cancelled task.
      if (!failed.length && dependencies.some(dep => dep?.status === "blocked" || dep?.status === "cancelled")) continue;
      for (const cause of failed.length ? failed : [task]) {
        // A check may fail before it opens a chat. Only a single writer is an unambiguous fallback.
        const checked = cause.kind === "verify" && cause.dependsOn?.length === 1
          ? byId.get(cause.dependsOn[0]!)
          : undefined;
        const writer = checked?.kind === "implement" || checked?.kind === "fix" ? checked : undefined;
        const source = workflowOwner(cause) || (writer && workflowOwner(writer)) || run.rootThreadId;
        if (sources.has(source)) continue;
        sources.set(source, {
          source, root: run.rootThreadId, runId: run.id,
          task: cause.title?.trim() || cause.id,
          attempts: cause.routing?.attempts?.length ?? 0,
          evidence: cause.evidence?.filter(item => item.trim()).length ?? 0,
          reason: failed.length ? "Prerequisite failed" : "Task blocked",
        });
      }
    }
  }
  return sources;
}
