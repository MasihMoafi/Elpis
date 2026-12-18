import { wantsLedgerBoard } from "./workflow-request.mts";
import type { RecordedTask, RecordedWorkflow } from "../components/workflow-chat";
import type { Exchange } from "../bridge/roadmap-messages.mts";

import { independentCheck, workflowOwner as owner } from "./agent-runs.mts";
export { owner };
const passed = (task: { status?: string }) => task.status === "succeeded" || task.status === "completed";
const stopped = (task: RecordedTask) => ["failed", "blocked", "cancelled", "stopped"].includes(task.status ?? "");

function checkEvidence(task: RecordedTask) {
  if (task.kind !== "verify" || !passed(task) || !owner(task)) return "";
  const result = task.result;
  const raw = typeof result === "string" ? result : result?.summary;
  if (typeof raw === "string" && raw.trim()) {
    try {
      const verdict = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
      if (verdict && typeof verdict === "object" && "passed" in verdict)
        return verdict.passed === true && typeof verdict.summary === "string" ? verdict.summary.trim() : "";
    } catch { /* Plain summaries require structured checks and evidence below. */ }
  }
  if (typeof result === "object" && Array.isArray(result?.checks) && result.checks.length &&
      Array.isArray(task.evidence) && task.evidence.length &&
      [...result.checks, ...task.evidence].every(line => typeof line === "string" && line.trim()))
    return [...result.checks, ...task.evidence].join("\n");
  return "";
}

export function checkpoints(run: Pick<RecordedWorkflow, "tasks">) {
  const tasks = run.tasks ?? [];
  const byId = new Map(tasks.map(task => [task.id, task]));
  const duplicates = new Set<string>();
  for (const task of tasks) if (byId.get(task.id) !== task) duplicates.add(task.id);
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
    const blocker = needs.find(id => !byId.has(id) || blocked.has(id));
    const reason = duplicates.has(task.id) ? "Duplicate task identifier" : task.failureReason || failed?.failureReason ||
      (cycles.has(task.id) ? "Circular dependency" :
        stopped(task) ? task.status : failed ? "Verification failed" :
          blocker ? "Blocked by a prerequisite" : "");
    if (reason) blocked.add(task.id);
    const evidence = checks.map(check => {
      const valid = !!check.dependsOn?.length && check.dependsOn.every(id => {
        const input = byId.get(id);
        return input && passed(input) && independentCheck(input, check) && !blocked.has(id);
      });
      return { agent: owner(check), summary: valid ? checkEvidence(check) : "" };
    });
    const done = !reason && passed(task) && owner(task) && criteria.length && !waiting.length &&
      checks.length && evidence.every(proof => proof.summary) &&
      needs.every(id => verified.has(id) || (task.kind === "verify" && passed(byId.get(id)!)));
    if (done) verified.add(task.id);
    const running = ["running", "inProgress", "active"].includes(task.status ?? "");
    const starting = running && task.ledgerTaskId && !task.assignedThreadId;
    const state = reason ? "Blocked" : waiting.length ? "Waiting" : done ? "Verified" :
      passed(task) ? "Needs evidence" : starting ? "Starting" : running ? "In progress" : "Next";
    const recovery = blocker ? "Resolve " + (byId.get(blocker)?.title || blocker) :
      duplicates.has(task.id) ? "Give each task a unique identifier" :
      cycles.has(task.id) ? "Remove the circular dependency" :
      !owner(task) ? "Assign an agent to resolve the blocker" :
      failed ? "Review the failed check with " + (owner(failed) || "the verifier") :
      criteria.length ? "Resolve the blocker, then check “" + criteria[0] + "”" : "Review the failure with the task owner";
    const next = reason ? reason + " · " + recovery :
      waiting.length ? "Waiting for " + waiting.map(id => byId.get(id)?.title || id).join(", ") :
      starting ? "Waiting for a worker assignment" : !owner(task) ? "Assign an agent" : !criteria.length ? "Define acceptance criteria" :
      passed(task) && !done ? "Record the results of an independent check" : criteria[0];
    return { task, state, criteria, evidence, next };
  });
}

// A continuation is a separate graph. Its task identifiers and proofs are local to that stage.
export function workflowStages(run: RecordedWorkflow) {
  const first = { run, rootThreadId: run.rootThreadId, tasks: run.tasks ?? [], status: run.status, continuation: false };
  return run.next ? [first, {
    run, rootThreadId: run.next.threadId || run.rootThreadId, tasks: run.next.tasks ?? [], status: run.next.status, continuation: true,
  }] : [first];
}

export function reportInsteadOfBoard(run: RecordedWorkflow) {
  const request = run.goal?.trim();
  const work = run.tasks?.filter(task => task.kind === "implement");
  return !!request && wantsLedgerBoard(request) && work?.length === 1 &&
    work[0]?.instruction?.split("\n").some(line => line.trim() === request);
}

export type ReviewState = "Needs a fix" | "Not applied" | "Review pending" | "In review";

export function reviewState(run?: Pick<RecordedWorkflow, "status" | "review" | "repair">): ReviewState | undefined {
  if (!run?.review) return;
  if (run.review.status === "reviewing") return "In review";
  if (!passed(run) || run.review.status !== "ready") return;
  if (run.repair) return "Needs a fix";
  return run.review.error ? "Not applied" : "Review pending";
}

export function workflowStatusLine(run: Pick<RecordedWorkflow, "status" | "review" | "repair"> & { tasks?: { status?: string }[] }) {
  const status = reviewState(run) ?? run.status;
  if (run.repair) return `${status} · ${run.repair.title}`;
  return run.tasks ? `${status} · ${run.tasks.filter(passed).length}/${run.tasks.length} tasks complete` : status;
}

export function workflowCompletion(run: RecordedWorkflow) {
  const stages = workflowStages(run);
  const remaining = stages.flatMap((stage, index) =>
    checkpoints(stage)
      .filter(item => item.state !== "Verified")
      .map(item => ({ ...item, stage: index })),
  );
  const incomplete = stages.findIndex(stage => !passed(stage));
  const reports = run.tasks?.filter(task => task.kind === "implement");
  const ledgerReview = reports?.length && reports.every(task => task.instruction?.includes("Check Ledger item "));
  const status = incomplete === 0 && run.status === "running" ? "Running" :
    incomplete >= 0 ? (incomplete ? "Next stage " : "Run ") + stages[incomplete]?.status :
    run.error || run.review?.error ? "Review the recorded error" :
    run.review && !["merged", "empty"].includes(run.review.status) ? "Review pending" :
    stages.some(stage => !stage.tasks?.length) ? "Checklist unavailable" :
    remaining.length ? "" : reportInsteadOfBoard(run) ? "Report checked · Ledger steps were not drawn" :
    ledgerReview ? "Review verified · Check the Ledger before closing items" : "Run verified";
  return { status: reviewState(run) ?? status, remaining };
}

export type Connection = { from: string; to: string; kind: "Messages" | "Depends on" | "Delegated"; messages: Exchange[] };
export function connections(runs: Pick<RecordedWorkflow, "rootThreadId" | "tasks">[], messages: Exchange[]) {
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
