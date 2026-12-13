import type { RecordedTask, RecordedWorkflow } from "../components/workflow-chat";
import type { Exchange } from "../bridge/roadmap-messages.mts";

export const owner = (task: RecordedTask) => task.assignedThreadId || task.threads?.at(-1);
const passed = (task: RecordedTask) => task.status === "succeeded" || task.status === "completed";
const stopped = (task: RecordedTask) => ["failed", "blocked", "cancelled", "stopped"].includes(task.status ?? "");

function checkEvidence(task: RecordedTask) {
  if (task.kind !== "verify" || !passed(task) || !owner(task)) return "";
  const result = task.result;
  if (typeof result === "object" && Array.isArray(result?.checks) && result.checks.length &&
      Array.isArray(task.evidence) && task.evidence.length &&
      [...result.checks, ...task.evidence].every(line => typeof line === "string" && line.trim()))
    return [...result.checks, ...task.evidence].join("\n");
  const raw = typeof result === "string" ? result : result?.summary;
  if (typeof raw !== "string" || !raw.trim()) return "";
  try {
    const verdict = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ""));
    return verdict?.passed === true && typeof verdict.summary === "string" ? verdict.summary.trim() : "";
  } catch { return ""; }
}

export function checkpoints(run: RecordedWorkflow) {
  const tasks = run.tasks ?? [];
  const byId = new Map(tasks.map(task => [task.id, task]));
  const visiting = new Set<string>(), seen = new Set<string>(), ordered: RecordedTask[] = [];
  const cycles = new Set<string>();
  function visit(task: RecordedTask) {
    if (visiting.has(task.id)) { cycles.add(task.id); return; }
    if (seen.has(task.id)) return;
    visiting.add(task.id);
    for (const id of task.dependsOn ?? []) {
      const parent = byId.get(id);
      if (parent) visit(parent);
    }
    visiting.delete(task.id);
    seen.add(task.id);
    ordered.push(task);
  }
  tasks.forEach(visit);
  const verifiers = new Map<string, RecordedTask[]>();
  for (const check of tasks) if (check.kind === "verify") {
    for (const id of check.dependsOn ?? []) verifiers.set(id, [...(verifiers.get(id) ?? []), check]);
  }
  const blocked = new Set<string>();
  const verified = new Set<string>();
  return ordered.map(task => {
    const needs = task.dependsOn ?? [];
    const checks = task.kind === "verify" ? [task] : verifiers.get(task.id) ?? [];
    const criteria = (task.acceptanceCriteria ?? []).filter(value => value.trim());
    const waiting = needs.filter(id => !byId.has(id) || !passed(byId.get(id)!));
    const failed = checks.find(stopped);
    const reason = task.failureReason || failed?.failureReason ||
      (cycles.has(task.id) ? "Circular dependency" :
        stopped(task) ? task.status : failed ? "Verification failed" :
          needs.some(id => !byId.has(id) || blocked.has(id)) ? "Blocked by a prerequisite" : "");
    if (reason) blocked.add(task.id);
    const evidence = checks.map(check => {
      const valid = !check.failureReason && check.acceptanceCriteria?.some(value => value.trim()) &&
        !!check.dependsOn?.length && check.dependsOn.every(id => {
        const input = byId.get(id);
        return input && passed(input) && owner(input) && owner(input) !== owner(check) && !blocked.has(id);
      });
      return { agent: owner(check), summary: valid ? checkEvidence(check) : "" };
    });
    const done = !reason && passed(task) && owner(task) && criteria.length && !waiting.length &&
      checks.length && evidence.every(proof => proof.summary) &&
      needs.every(id => verified.has(id) || (task.kind === "verify" && passed(byId.get(id)!)));
    if (done) verified.add(task.id);
    const state = reason ? "Blocked" : waiting.length ? "Waiting" : done ? "Verified" :
      passed(task) ? "Needs evidence" : ["running", "inProgress", "active"].includes(task.status ?? "") ? "In progress" : "Next";
    const next = reason || (waiting.length ? "Waiting for " + waiting.map(id => byId.get(id)?.title || id).join(", ") :
      !owner(task) ? "Assign an agent" : !criteria.length ? "Define acceptance criteria" :
      passed(task) && !done ? "Confirm the acceptance checks" : criteria[0]);
    return { task, state, criteria, evidence, next };
  });
}

export type Connection = { from: string; to: string; kind: "Messages" | "Depends on" | "Delegated"; messages: Exchange[] };
export function connections(runs: RecordedWorkflow[], messages: Exchange[]) {
  const links = new Map<string, Connection>();
  function add(from: string | undefined, to: string | undefined, kind: Connection["kind"], message?: Exchange) {
    if (!from || !to || from === to) return;
    const key = JSON.stringify([from, to, kind]);
    if (!links.has(key)) links.set(key, { from, to, kind, messages: [] });
    if (message) links.get(key)!.messages.push(message);
  }
  for (const message of messages) add(message.from, message.to, "Messages", message);
  for (const run of runs) {
    const tasks = new Map(run.tasks?.map(task => [task.id, task]));
    for (const task of tasks.values()) {
      add(run.rootThreadId, owner(task), "Delegated");
      for (const id of task.dependsOn ?? []) {
        const parent = tasks.get(id);
        if (parent) add(owner(task), owner(parent), "Depends on");
      }
    }
  }
  return [...links.values()];
}
