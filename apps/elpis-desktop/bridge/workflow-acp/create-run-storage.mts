import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs/promises";
import path from "node:path";
import { removeWorkflowWorkspace } from "../workflow-worktrees.mts";
import type { WorkflowRecord, WorkflowOptions } from "./types.mts";
import { ended } from "./status.mts";
import { alive } from "./locks.mts";
import { projectFolder } from "./validation.mts";
import { BridgeError } from "../validate.mts";

const { lock } = createRequire(import.meta.url)("proper-lockfile") as {
  lock(file: string, options: {
    realpath: false;
    retries: { retries: number; minTimeout: number; maxTimeout: number };
  }): Promise<() => Promise<void>>;
};

const overlaps = (a: string, b: string) =>
  a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);

export function createRunStorage({
  stateDir,
  records,
}: {
  stateDir: NonNullable<WorkflowOptions["stateDir"]>;
  records: Map<string, WorkflowRecord>;
}) {
  let loaded: Promise<void> | undefined;

  async function* journal() {
    for (const name of await fs.readdir(stateDir)) {
      if (!/^[0-9a-f-]{36}\.json$/.test(name)) continue;
      yield JSON.parse(await fs.readFile(path.join(stateDir, name), "utf8")) as WorkflowRecord;
    }
  }

  const load = () =>
    (loaded ??= (async () => {
      await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
      for await (const record of journal()) {
        if (record.status === "running" && !alive(record.ownerPid)) {
          record.status = "cancelled";
          record.error = "The desktop stopped before this ACP run finished.";
          record.tasks.forEach(t => {
            if (!ended.has(t.status)) t.status = "cancelled";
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
    })());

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
    const scopes: string[] = [];
    for (const task of record.tasks) {
      if (!task.ledgerTaskId) continue;
      const folders: string[] = [];
      for (const scope of task.writeScopes) folders.push(await projectFolder(cwd, scope));
      if (ids.has(task.ledgerTaskId) || folders.some(folder => scopes.some(other => overlaps(folder, other))))
        throw new BridgeError("Ledger writers in this run share a task or folder", 409);
      ids.add(task.ledgerTaskId);
      scopes.push(...folders);
    }
    if (!ids.size) return save(record);
    record.ledgerScopes = scopes;
    const project = createHash("sha256").update(cwd).digest("hex");
    const release = await lock(path.join(stateDir, `ledger-${project}`), {
      realpath: false,
      retries: { retries: 40, minTimeout: 10, maxTimeout: 100 },
    });
    try {
      for await (const other of journal()) {
        if (other.projectCwd !== cwd || !other.ledgerScopes) continue;
        if (other.id === record.id) {
          if (other.status === "succeeded" || (other.status === "running" && alive(other.ownerPid)))
            throw new BridgeError("This Ledger run already resumed or finished. Refresh its history.", 409);
          continue;
        }
        // A dead owner leaves uncertain work. Only recovery of its original run can reclaim it.
        if (other.status !== "running") continue;
        if (
          other.tasks.some(task => task.ledgerTaskId && ids.has(task.ledgerTaskId)) ||
          other.ledgerScopes.some(folder => scopes.some(scope => overlaps(folder, scope)))
        )
          throw new BridgeError(`Ledger run ${other.id} already holds this task or folder. Open its history.`, 409);
      }
      await save(record);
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
