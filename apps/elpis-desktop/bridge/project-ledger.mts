import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { independentCheck } from "../lib/agent-runs.mts";
import { ledgerAssignment, ledgerFlow, scopedLeaf } from "../lib/ledger-flow.ts";
import { requirePassingCheck } from "./workflow-acp/validation.mts";
import { BridgeError } from "./validate.mts";
import type { StoredTask, WorkflowRecord, WorkflowParams } from "./workflow-acp/types.mts";

/** Only this plain data file in the selected repository. Never serve project HTML. */
export async function readProjectLedger(root: string) {
  const file = await open(join(root, ".elpis-ledger.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch((cause: NodeJS.ErrnoException) => {
      if (cause.code === "ENOENT") return null;
      throw new BridgeError("Cannot open this project's ledger.", 400);
    });
  if (!file) return { tasks: [] };
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 1_000_000) throw new BridgeError("Choose a regular ledger under one megabyte.");
    const value = JSON.parse(await file.readFile("utf8"));
    if (!Array.isArray(value?.tasks)) throw new BridgeError("The ledger needs a task list.");
    return { name: value.name, asOf: value.asOf, tasks: value.tasks };
  } catch {
    throw new BridgeError("Invalid project ledger.", 400);
  } finally { await file.close(); }
}

/** Hash raw ledger records so prerequisite receipts outside the planner schema still count. */
function revision(value: unknown) {
  const json = JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
      : item,
  );
  return createHash("sha256").update(json).digest("hex");
}

function approvedTask(task: WorkflowParams["tasks"][number]) {
  const { id, title, instruction, writeScopes, acceptanceCriteria, model, provider, reasoningEffort, serviceTier } = task;
  return { id, title, instruction, writeScopes, acceptanceCriteria, model, provider, reasoningEffort, serviceTier };
}

export async function checkLedgerRevisions(
  cwd: string | null | undefined,
  run: WorkflowParams,
  mode: "start" | "resume",
) {
  if (run.next?.tasks?.some(task => task.ledgerTaskId))
    throw new BridgeError("Ledger writers cannot run in an automatic merge stage.", 409);
  const writers = run.tasks.filter(task => task.ledgerTaskId);
  if (!writers.length) return;
  if (run.autoMerge || run.next)
    throw new BridgeError("Ledger work requires a separate merge decision.", 409);
  if (run.isolation !== "worktree")
    throw new BridgeError("Ledger writers need an isolated worktree. Prepare the team again.", 409);
  if (run.replan || run.tasks.some(task => !task.ledgerTaskId && task.kind !== "verify"))
    throw new BridgeError("Only assigned writers and their checks may run on a Ledger team.", 409);
  run.replan = false;
  if (!cwd || !isAbsolute(cwd)) throw new BridgeError("Choose the Ledger project folder.", 409);
  const project = await realpath(cwd);
  const data = await readProjectLedger(project);
  validateWriters(run, mode, ledgerSnapshot(project, data), writers);
}

function ledgerSnapshot(project: string, data: Awaited<ReturnType<typeof readProjectLedger>>) {
  let flow;
  try {
    flow = ledgerFlow(data);
  } catch (error) {
    throw new BridgeError((error as Error).message, 409);
  }
  const parents = new Set(flow.tasks.map(task => task.parent));
  const index = new Map(flow.tasks.map(task => [task.id, task]));
  const records = new Map<string, string>();
  for (const row of data.tasks) records.set(row.id, revision(row));

  return { project, index, parents, records };
}

function validateWriters(
  run: WorkflowParams, mode: "start" | "resume",
  { project, index, parents, records }: ReturnType<typeof ledgerSnapshot>,
  writers: WorkflowParams["tasks"],
) {
  const reports = new Set<string>();
  for (const writer of writers) {
    const id = writer.ledgerTaskId!;
    const changed = () => new BridgeError(`Ledger task ${id} changed or is no longer ready. Refresh Roadmap and prepare the team again.`, 409);
    if (writer.kind !== "implement" || writer.unchecked)
      throw new BridgeError(`Ledger task ${id} requires a directly dependent check.`, 409);
    const task = index.get(id);
    if (!task || task.group !== "ready" || !scopedLeaf(task, parents)) throw changed();
    const extra = writer.writeScopes.slice(task.scope.length);
    if (task.scope.some((scope, i) => writer.writeScopes[i] !== scope) ||
        extra.length > 1 || (extra.length && !/^agents\/[A-Za-z0-9_-]+$/.test(extra[0]!)) ||
        !writer.instruction.split("\n").includes(ledgerAssignment(task))) throw changed();

    const report = extra[0];
    if (!report || reports.has(report) || writer.dependsOn.length)
      throw new BridgeError("Ledger writers need distinct report folders and independent assignments.", 409);
    reports.add(report);
    const checks = run.tasks.filter(check => check.kind === "verify" && check.dependsOn.includes(writer.id));
    if (checks.length !== 1 || checks[0]!.dependsOn.length !== 1 ||
        checks[0]!.writeScopes.length !== 1 || checks[0]!.writeScopes[0] !== report + "/check")
      throw new BridgeError("Each Ledger check may write only its own report.", 409);
    const chain = new Set([id]);
    for (const key of chain) for (const need of index.get(key)!.needs) chain.add(need);
    const ledgerRevision = revision({
      project, id, acceptanceCriteria: writer.acceptanceCriteria,
      records: [...chain].sort().map(key => records.get(key)),
    });
    // The writer's revision also prevents duplicate work across launches. Keep team approval on its check.
    const check = checks[0]!;
    const approval = revision({ ledgerRevision, writer: approvedTask(writer), check: approvedTask(check) });
    if (mode === "start") {
      writer.ledgerRevision = ledgerRevision;
      check.ledgerRevision = approval;
    } else {
      if (!check.ledgerRevision)
        throw new BridgeError(
          `This run lacks the approved team details for Ledger task ${id}. Review the saved work and prepare the team again.`,
          409,
        );
      if (writer.ledgerRevision !== ledgerRevision || check.ledgerRevision !== approval) throw changed();
    }
  }
  if (run.tasks.length !== writers.length * 2)
    throw new BridgeError("Remove extra steps from the Ledger team.", 409);
}

// Recheck only the affected writer and its check. An unrelated edit must not interrupt the team.
export function checkLedgerStep(record: WorkflowRecord, step: StoredTask) {
  const writer = step.kind === "verify" ? record.tasks.find(item => item.id === step.dependsOn[0]) : step;
  if (!writer?.ledgerRevision) return;
  const tasks = record.tasks.filter(item => item === writer || (item.kind === "verify" && item.dependsOn.includes(writer.id)));
  return checkLedgerRevisions(record.projectCwd, { ...record, tasks }, "resume");
}

// Derive progress without rewriting the approved input or granting a merge or release.
export async function projectLedgerView(root: string, runs: readonly WorkflowRecord[]) {
  const data = await readProjectLedger(root);
  if (!data.tasks.length || !runs.length) return data;
  const project = await realpath(root);
  const recent = runs.filter(run => run.projectCwd === project && run.tasks.some(task => task.ledgerTaskId));
  if (!recent.length) return data;
  const snapshot = ledgerSnapshot(project, data);
  const seen = new Set<string>();
  const stages = new Map<string, string>();
  for (const run of recent.sort((a, b) => b.startedAt - a.startedAt)) {
    for (const writer of run.tasks) {
      const id = writer.ledgerTaskId;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (run.persistenceError || run.isolation !== "worktree" || run.autoMerge || run.next || run.replan ||
          writer.ledgerOutcomeUnknown || writer.status !== "succeeded" || writer.result?.projectChanged !== true ||
          !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(writer.result.candidateCommit ?? "")) continue;
      const checks = run.tasks.filter(step => step.kind === "verify" && step.dependsOn.includes(writer.id));
      const check = checks[0];
      if (!check || check.ledgerOutcomeUnknown || check.status === "failed") continue;
      try {
        validateWriters({ ...run, tasks: [writer, ...checks] }, "resume", snapshot, [writer]);
        if (check.status === "succeeded") {
          if (!independentCheck(writer, check)) continue;
          requirePassingCheck(check.result?.summary ?? "");
          stages.set(id, "Tested");
        } else if (check.status === "pending" || check.status === "running") stages.set(id, "Verify");
      } catch (error) {
        if (error instanceof BridgeError) continue;
        throw error;
      }
    }
  }
  for (const row of data.tasks) if (stages.has(row.id)) row.status = stages.get(row.id);
  return data;
}
