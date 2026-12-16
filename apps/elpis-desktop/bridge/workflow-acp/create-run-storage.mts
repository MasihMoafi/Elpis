import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { removeWorkflowWorkspace } from "../workflow-worktrees.mts";
import type { StoredTask, WorkflowRecord, WorkflowOptions } from "./types.mts";
import { ended } from "./status.mts";
import { admissionGuard, alive } from "./locks.mts";
import { ledgerFile, projectFolder } from "./validation.mts";
import { BridgeError } from "../validate.mts";

const overlaps = (a: string, b: string) =>
  a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);

// A result can belong to a prior attempt. Only a completed attempt saves "succeeded".
const missingLedgerReceipt = (task: StoredTask) =>
  task.ledgerTaskId && (task.ledgerOutcomeUnknown || task.status === "running");

const interruptedLedgerMessage = (task: StoredTask) =>
  `Ledger task ${task.ledgerTaskId} has an unknown outcome after interruption. Check the project before repeating the work.`;

export function checkLedgerRecovery(record: WorkflowRecord) {
  const interrupted = record.tasks.find(missingLedgerReceipt);
  if (interrupted) throw new BridgeError(interruptedLedgerMessage(interrupted), 409);
}

export function createRunStorage({
  stateDir,
  records,
}: {
  stateDir: NonNullable<WorkflowOptions["stateDir"]>;
  records: Map<string, WorkflowRecord>;
}) {
  let directory: Promise<string | undefined> | undefined;

  // Two clients can share a process. Only this store's own active records are authoritative in memory.
  const localRuns = new WeakSet<WorkflowRecord>();
  const runFile = /^[0-9a-f-]{36}\.json$/;
  const readRun = async (name: string) =>
    JSON.parse(await fs.readFile(path.join(stateDir, name), "utf8")) as WorkflowRecord;

  async function* journal() {
    for (const name of await fs.readdir(stateDir)) {
      if (!runFile.test(name)) continue;
      yield await readRun(name);
    }
  }

  function recover(record: WorkflowRecord) {
    if (record.status === "running" && !alive(record.ownerPid)) {
      record.status = "cancelled";
      record.error = "The desktop stopped before this ACP run finished.";
      record.tasks.forEach(t => {
        if (missingLedgerReceipt(t)) {
          t.ledgerOutcomeUnknown = true;
          t.status = "blocked";
          t.failureReason = interruptedLedgerMessage(t);
          record.status = "blocked";
          record.error = t.failureReason;
        } else if (!ended.has(t.status)) t.status = "cancelled";
        if (["queued", "reviewing"].includes(t.activeReview?.status as string)) t.activeReview!.status = "expired";
      });
      for (const decision of record.mother?.decisions ?? [])
        if (decision.kind === "checkpoint" && ["queued", "reviewing"].includes(decision.status as string)) {
          decision.status = "not_delivered";
          decision.reasons = "The desktop stopped before Mother agent’s guidance could be delivered.";
        }
    }
    if (
      ended.has(record.status) &&
      !alive(record.ownerPid) &&
      ["running", "reviewing"].includes(record.mother?.status as string)
    ) {
      record.mother!.status = "cancelled";
    }
    records.set(record.id, record);
  }

  const load = async () => {
    await (directory ??= fs.mkdir(stateDir, { recursive: true, mode: 0o700 }));
    // A window can predate the writer or outlive it. Read its final receipt before inferring a crash.
    for (const name of await fs.readdir(stateDir)) {
      if (!runFile.test(name)) continue;
      const id = name.slice(0, -5);
      const cached = records.get(id);
      if (cached && (!cached.ledgerScopes || cached.status === "succeeded" ||
          (cached.status === "running" && localRuns.has(cached)))) continue;
      const latest = await readRun(name);
      if (latest.id !== id || records.get(id) !== cached) continue;
      // A retry can start and finish in another window between two reads of a failed run.
      if (cached && cached.status !== "running" && (latest.resumedAt ?? 0) <= (cached.resumedAt ?? 0)) continue;
      recover(latest);
    }
  };

  let saving = Promise.resolve();

  const save = (record: { id: string }) => {
    const snapshot = JSON.stringify(record);
    const pending = saving
      .catch(() => {})
      .then(async () => {
        const file = path.join(stateDir, `${record.id}.json`),
          temp = `${file}.${process.pid}.tmp`;
        await fs.writeFile(temp, snapshot, { mode: 0o600 });
        await fs.rename(temp, file);
      });
    saving = pending;
    return pending;
  };

  // The journal is the claim. A second window can have loaded its history before the first window started.
  const admit = async (record: WorkflowRecord, cwd: string) => {
    const ids = new Set<string>();
    const revisions = new Map<string, string>();
    const scopes: string[] = [];
    for (const task of record.tasks) {
      if (!task.ledgerTaskId) continue;
      const paths: string[] = [];
      const files: string[] = [];
      for (const scope of task.writeScopes) {
        if (scope !== task.writeScopes.at(-1) && await ledgerFile(cwd, scope)) {
          files.push(scope);
          paths.push(path.join(cwd, scope));
        } else paths.push(await projectFolder(cwd, scope, "reserve"));
      }
      if (record.resumedAt && JSON.stringify(task.ledgerFiles ?? []) !== JSON.stringify(files))
        throw new BridgeError("A Ledger file or folder changed type. Review the assignment before resuming.", 409);
      task.ledgerFiles = files;
      if (ids.has(task.ledgerTaskId) || paths.some(item => scopes.some(other => overlaps(item, other))))
        throw new BridgeError("Ledger writers in this run share a task or folder", 409);
      ids.add(task.ledgerTaskId);
      if (task.ledgerRevision) revisions.set(task.ledgerTaskId, task.ledgerRevision);
      scopes.push(...paths);
    }
    if (!ids.size) return save(record);
    record.ledgerScopes = scopes;
    const project = createHash("sha256").update(cwd).digest("hex");
    const release = await admissionGuard(path.join(stateDir, `ledger-${project}`));
    try {
      for await (const other of journal()) {
        if (other.projectCwd !== cwd || !other.ledgerScopes) continue;
        if (other.id === record.id) {
          if (other.status === "succeeded" || (other.status === "running" && alive(other.ownerPid)))
            throw new BridgeError("This Ledger run already resumed or finished. Refresh its history.", 409);
          checkLedgerRecovery(other);
          if (other.tasks.some(task =>
            task.ledgerTaskId && task.status === "succeeded" &&
            !record.tasks.some(saved => saved.id === task.id && saved.status === "succeeded")
          ))
            throw new BridgeError("A Ledger task finished in another window. Refresh its history.", 409);
          continue;
        }
        const done = other.tasks.find(task =>
          task.ledgerTaskId && task.ledgerRevision && task.status === "succeeded" &&
          revisions.get(task.ledgerTaskId) === task.ledgerRevision
        );
        if (done)
          throw new BridgeError(`Ledger task ${done.ledgerTaskId} already finished in run ${other.id}. Open its history.`, 409);
        // A stopped writer with an unknown outcome still holds its task and folders.
        if (other.status !== "running" && !other.tasks.some(missingLedgerReceipt)) continue;
        if (
          other.tasks.some(task => task.ledgerTaskId && ids.has(task.ledgerTaskId)) ||
          other.ledgerScopes.some(folder => scopes.some(scope => overlaps(folder, scope)))
        )
          throw new BridgeError(`Ledger run ${other.id} already holds this task or folder. Open its history.`, 409);
      }
      await save(record);
      localRuns.add(record);
    } finally {
      await release();
    }
  };

  /** A run's worktrees and branches end with it: once its work reached the project, or when it leaves History. A Git
   * failure never fails the run or the History action; it is kept on the record and the next `free` retries it. */
  const freeRun = async (record: WorkflowRecord) => {
    if (!record.isolation && !record.worktrees) return;
    try {
      await removeWorkflowWorkspace(record as Parameters<typeof removeWorkflowWorkspace>[0]);
      record.cleanup = { status: "done", at: Date.now() };
    } catch (error) {
      record.cleanup = { status: "failed", at: Date.now(), error: (error as Error).message };
    }
  };

  const gone = "This run left History and its worktrees were removed, so it cannot resume. Start the workflow again.";
  return { save, admit, freeRun, load, gone };
}
