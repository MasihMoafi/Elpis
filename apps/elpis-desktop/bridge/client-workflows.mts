export { impl_scriptRuns, impl_scriptRun, impl_startScriptRun, impl_stopScriptRun, impl_resumeScriptRun, impl_skipScriptAgent } from "./client-script-runs.mts";
import { subAgentSource } from "./client-thread-list.mts";
import { BridgeError, object, text, threadId } from "./validate.mts";
import { MOTHER_MODEL, WORKFLOW_PRESETS, workflowPreset } from "./workflow-presets.mts";
import { checkLedgerRevisions } from "./project-ledger.mts";
import { agentOutput } from "./agent-output.mts";
import { reviewRepair } from "./workflow-acp/review-repair.mts";
import type { WorkflowRecord } from "./workflow-acp/types.mts";
import path from "node:path";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parseMother } from "./mother-candidates.mts";

import { internal_current, internal_effort } from "./client-rewind.mts";
import { internal_decorate } from "./client-thread-list.mts";
import { internal_model, internal_providerModel } from "./client-context.mts";
import { internal_mutate } from "./client-mutation.mts";
import { internal_rpc } from "./client-rpc.mts";
import type { DesktopClient } from "./client.mts";
import type { ClientState } from "./client-state.mts";

export type FinishedWorkflow = {
  id: string;
  rootThreadId: string;
  status: string;
  error?: unknown;
  tasks: { title: string; status: string; result?: unknown; failureReason?: unknown }[];
  report?: { from?: string; to: string } | null;
  next?: {
    threadId?: string;
    status?: string;
    thread: { name: string; instructions: string; model?: string; provider?: string };
    [key: string]: unknown;
  } | null;
};

// A workflow can outlive the recent chat list. Use the profile's durable root IDs and acceptance
// criteria, then let the engine supply live statuses and evidence for those roots.
function graphIndex(home: string) {
  const roots = new Set<string>();
  const criteria = new Map<string, string[]>();
  const file = path.join(home, "work_graphs_1.sqlite");
  if (!existsSync(file)) return { roots, criteria };
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const query = db.prepare(
      "SELECT g.root_thread_id, t.graph_id, t.task_id, t.acceptance_criteria_json " +
      "FROM work_graphs g LEFT JOIN work_graph_tasks t ON g.id=t.graph_id ORDER BY g.created_at_ms DESC",
    );
    for (const row of query.iterate()) {
      roots.add(String(row.root_thread_id));
      if (!row.task_id) continue;
      const values: unknown = JSON.parse(String(row.acceptance_criteria_json));
      if (Array.isArray(values) && values.every(value => typeof value === "string")) criteria.set(String(row.graph_id) + ":" + String(row.task_id), values);
    }
  } catch {
    // When the engine has a separate or older store, fall back to visible worker threads.
    roots.clear();
  } finally { db?.close(); }
  return { roots, criteria };
}

async function internal_workflowRecords(this: DesktopClient, clientState: ClientState) {
  const saved = await clientState.workflowRuns.list();
  const { roots, criteria } = graphIndex(clientState.profileHome);
  if (!roots.size) {
    const threads = (await this.listThreads({ limit: 100, includeAgentRuns: true })).data ?? [];
    for (const thread of threads) {
      const other = subAgentSource(thread.source)?.other;
      if (typeof other === "string" && other.startsWith("work_graph:") && typeof thread.parentThreadId === "string") roots.add(thread.parentThreadId);
    }
  }
  const native = [];
  for (const rootThreadId of roots) {
    const listed = await internal_rpc(this, clientState, "workGraph/list", { rootThreadId });
    for (const record of listed.data ?? []) {
      const tasks = record.tasks.map(task => ({
        ...task, dependsOn: task.dependencies, acceptanceCriteria: criteria.get(record.id + ":" + task.id) ?? [],
      }));
      native.push({ ...record, tasks, rootThreadId, chatHosted: true });
    }
  }
  const byId = new Map([...native, ...saved.map(presentRun)].map(record => [record.id, record]));
  return [...byId.values()].sort((a, b) => (b.startedAt ?? b.createdAt ?? 0) - (a.startedAt ?? a.createdAt ?? 0));
}

export async function impl_workflowHistory(this: DesktopClient, clientState: ClientState) {
  return clientState.workflowHistory.list(await internal_workflowRecords.call(this, clientState));
}

/** Leaving History ends a run: its worktrees and branches are freed (Undo brings back only the record). */
export async function impl_removeWorkflowHistory(
  this: DesktopClient,
  clientState: ClientState,
  id: unknown,
  body: unknown,
) {
  threadId(id);
  object(body, []);
  const result = await clientState.workflowHistory.remove(id as string, () =>
    internal_workflowRecords.call(this, clientState),
  );
  await clientState.workflowRuns.free(id as string);
  return result;
}

export async function impl_undoWorkflowHistory(this: DesktopClient, clientState: ClientState, body: unknown) {
  object(body, []);
  return clientState.workflowHistory.undo();
}

function presentRun(run: WorkflowRecord) {
  const repair = reviewRepair(run);
  return repair ? { ...run, repair: { commit: repair.review.commit, taskId: repair.writer.id, title: repair.writer.title } } : run;
}

export async function impl_workflows(this: DesktopClient, clientState: ClientState, id: unknown) {
  threadId(id);
  const current = await internal_rpc(this, clientState, "thread/read", { threadId: id, includeTurns: false });
  if (current.thread?.id !== id) throw new BridgeError("Elpis returned a different thread", 502);
  internal_decorate.call(this, clientState, current.thread);
  const native = await internal_rpc(this, clientState, "workGraph/list", { rootThreadId: id });
  return { data: [...(native.data ?? []), ...(await clientState.workflowRuns.list(id)).map(presentRun)] };
}

export async function impl_workflowRun(this: DesktopClient, clientState: ClientState, id: unknown) {
  threadId(id);
  const run = (await clientState.workflowRuns.list()).find(record => record.id === id);
  if (!run) throw new BridgeError("Workflow not found", 404);
  return { run: presentRun(run) };
}

export async function impl_workflowAgentOutput(
  this: DesktopClient,
  clientState: ClientState,
  id: unknown,
  taskId: unknown,
) {
  threadId(id);
  text(taskId, "workflow node", 100);
  const run = (await clientState.workflowRuns.list()).find(record => record.id === id);
  if (!run) throw new BridgeError("Workflow not found", 404);
  return agentOutput(run, taskId);
}

export async function impl_steerWorkflow(
  this: DesktopClient,
  clientState: ClientState,
  id: unknown,
  taskId: unknown,
  body: unknown,
) {
  threadId(id);
  text(taskId, "workflow node", 100);
  object(body, ["id", "text"]);
  return clientState.workflowRuns.steer(id as string, taskId as string, body as { id?: unknown; text?: unknown });
}

export async function impl_resumeWorkflow(this: DesktopClient, clientState: ClientState, id: unknown, raw: unknown) {
  threadId(id);
  const body = object(raw, ["model", "provider", "repairCommit"]) as Record<string, unknown>;
  if (body.repairCommit !== undefined) text(body.repairCommit, "reviewed commit", 64);
  if (body.provider !== undefined && body.model === undefined)
    throw new BridgeError("A recovery provider needs a model");
  if (body.model !== undefined) text(body.model, "recovery model", 200);
  if (body.provider !== undefined) text(body.provider, "recovery provider", 100);
  const record = (await clientState.workflowRuns.list()).find(record => record.id === id);
  if (!record) throw new BridgeError("Workflow not found", 404);
  return internal_mutate(clientState, record.rootThreadId, async () => {
    const root = await internal_current.call(this, clientState, record.rootThreadId);
    if (root.status?.type === "active")
      throw new BridgeError("Wait for the current conversation turn before resuming this workflow", 409);
    await checkLedgerRevisions(root.cwd, record, "resume");
    if (body.model !== undefined) {
      await this.models();
      await internal_providerModel.call(this, clientState, body.model, body.provider ?? root.modelProvider);
    }
    return clientState.workflowRuns.resume(
      id as string,
      root as Parameters<typeof clientState.workflowRuns.resume>[1],
      body as { model?: string; provider?: string; repairCommit?: string },
    );
  });
}

export async function impl_mergeWorkflow(this: DesktopClient, clientState: ClientState, id: unknown, body: unknown) {
  threadId(id);
  object(body, []);
  return clientState.workflowRuns.merge(id as string);
}

export function impl_workflowPresets(this: DesktopClient, _clientState: ClientState) {
  return { data: WORKFLOW_PRESETS };
}

export async function impl_runWorkflowPreset(this: DesktopClient, clientState: ClientState, raw: unknown) {
  const body = object(raw, ["preset", "goal", "cwd"]) as Record<string, unknown>;
  if (!path.isAbsolute(text(body.cwd, "project folder", 4096))) throw new BridgeError("Choose a project folder");
  const preset = workflowPreset(body.preset, body.goal);
  await this.models();
  for (const model of new Set([MOTHER_MODEL, ...preset.tasks.map(task => task.model)]))
    internal_model.call(this, clientState, model);
  const created = await this.createThread({
    cwd: body.cwd,
    model: MOTHER_MODEL,
    name: preset.name,
    agents: true,
    instructions: `You are the Mother agent, the workflow coordinator. Goal: ${body.goal}. Review the children’s candidate commits and merge only after passing checks.`,
  });
  return clientState.workflowRuns.start(
    { ...preset, rootThreadId: created.thread.id } as unknown as Parameters<typeof clientState.workflowRuns.start>[0],
    created.thread as Parameters<typeof clientState.workflowRuns.start>[1],
  );
}

/** One stage's tasks, checked as the scheduler takes them. */
function internal_workflowTasks(this: DesktopClient, clientState: ClientState, tasks: unknown) {
  if (!Array.isArray(tasks) || tasks.length < 1 || tasks.length > 256)
    throw new BridgeError("A workflow must contain 1–256 tasks");
  return tasks.map(task => {
    object(task, [
      "id",
      "kind",
      "title",
      "instruction",
      "dependsOn",
      "environmentId",
      "writeScopes",
      "acceptanceCriteria",
      "provider",
      "model",
      "reasoningEffort",
      "serviceTier",
      "unchecked",
      "ledgerTaskId",
      "feedbackFrom",
      "parts",
      "output",
      "flow",
    ]);
    if (!["explore", "implement", "verify", "fix", "join"].includes(task.kind))
      throw new BridgeError("Unknown task role");
    const next: {
      id: string;
      kind: string;
      title: string;
      instruction: string;
      provider?: string;
      model?: string;
      [key: string]: unknown;
    } = {
      id: text(task.id, "task ID", 100),
      kind: task.kind,
      title: text(task.title, "task title", 256),
      instruction: text(task.instruction, "task instructions"),
    };
    for (const key of ["dependsOn", "writeScopes", "acceptanceCriteria"]) {
      if (!Array.isArray(task[key]) || task[key].length > 256) throw new BridgeError(`Invalid ${key}`);
      next[key] = task[key].map((value: unknown) => text(value, key, 4096));
    }
    if (task.feedbackFrom !== undefined) {
      if (!Array.isArray(task.feedbackFrom) || task.feedbackFrom.length > 256)
        throw new BridgeError("Invalid feedback dependencies");
      next.feedbackFrom = task.feedbackFrom.map((value: unknown) => text(value, "feedback dependency", 100));
    }
    // Elpis joins parts in order without waiting for another agent turn.
    // The engine confines both the inputs and the output to the project.
    if (task.kind === "join") {
      if (!Array.isArray(task.parts) || task.parts.length < 1 || task.parts.length > 256)
        throw new BridgeError("A join needs 1–256 parts");
      next.parts = task.parts.map((value: unknown) => text(value, "join part", 4096));
      next.output = text(task.output, "join output", 4096);
      // `flow`: pages of one text: a part that ends mid-sentence runs on into the next instead of a new paragraph.
      if (task.flow !== undefined) {
        if (typeof task.flow !== "boolean") throw new BridgeError("Invalid join flow");
        next.flow = task.flow;
      }
    } else if (task.parts !== undefined || task.output !== undefined || task.flow !== undefined)
      throw new BridgeError("Only a join has parts and an output");
    if (task.environmentId !== undefined)
      throw new BridgeError(
        "ACP workflows currently run in the selected local project; environment IDs are not supported",
      );
    if (task.provider !== undefined) {
      next.provider = text(task.provider, "task provider", 100);
      if (!/^[A-Za-z0-9_.-]+$/.test(next.provider)) throw new BridgeError("Invalid ACP provider");
      if (task.model === undefined) throw new BridgeError("A task provider requires an explicit model");
    }
    if (task.model !== undefined) {
      next.model = text(task.model, "task model", 200);
      if (!/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/.test(next.model)) throw new BridgeError("Invalid ACP model ID");
    }
    if (task.reasoningEffort !== undefined)
      next.reasoningEffort = internal_effort.call(this, clientState, task.reasoningEffort);
    if (task.ledgerTaskId !== undefined) {
      const id = text(task.ledgerTaskId, "Ledger task ID", 60);
      if (task.kind !== "implement" || !/^[A-Za-z0-9_-]+$/.test(id)) throw new BridgeError("Invalid Ledger writer");
      next.ledgerTaskId = id;
    }
    if (task.unchecked !== undefined) {
      if (task.unchecked !== true || task.kind !== "implement") throw new BridgeError("Only a writer can go unchecked");
      next.unchecked = true;
    }
    if (task.serviceTier !== undefined) {
      if (task.serviceTier !== "priority" && task.serviceTier !== "fast" && task.serviceTier !== "ultrafast")
        throw new BridgeError("Invalid task service tier");
      next.serviceTier = task.serviceTier;
    }
    return next;
  });
}

/** A stage's limits: how many agents at once, how long, and whether writers work in worktrees. */
function internal_workflowLimits(
  this: DesktopClient,
  _clientState: ClientState,
  body: Record<string, unknown>,
  params: Record<string, unknown>,
) {
  for (const key of ["maxConcurrency", "maxRuntimeSeconds", "runLimitSeconds"])
    if (body[key] !== undefined) {
      if (
        !Number.isSafeInteger(body[key]) ||
        (body[key] as number) < 1 ||
        (key === "maxConcurrency" && (body[key] as number) > 32) ||
        (key !== "maxConcurrency" && (body[key] as number) > 2147483)
      )
        throw new BridgeError(`Invalid ${key}`);
      params[key] = body[key];
    }
  // 'worktree': each implement/fix task works in its own git worktree, merged after the run.
  if (body.isolation !== undefined) {
    if (body.isolation !== "worktree") throw new BridgeError('Workflow isolation must be "worktree" or absent');
    params.isolation = body.isolation;
  }
  return params;
}

/** `next`: the stage that runs after this one has succeeded (the Father's part), in its own chat (`thread`). The bridge
 * starts it and delivers its report here (#workflowEnded), so the run goes on with the Workflows screen closed. */
export async function impl_runWorkflow(this: DesktopClient, clientState: ClientState, raw: unknown) {
  const body = object(raw, [
    "rootThreadId",
    "name",
    "goal",
    "tasks",
    "maxConcurrency",
    "maxRuntimeSeconds",
    "runLimitSeconds",
    "isolation",
    "roundLimit",
    "next",
    "replan",
    "motherModel",
  ]) as Record<string, unknown> & {
    motherModel?: { model?: unknown; provider?: unknown };
    next?: Record<string, unknown> & {
      thread: { name?: unknown; instructions?: unknown; model?: unknown; provider?: unknown };
    };
  };
  const id = threadId(body.rootThreadId);
  const params = internal_workflowLimits.call(this, clientState, body, {
    rootThreadId: id,
    name: text(body.name, "workflow name", 256),
    tasks: internal_workflowTasks.call(this, clientState, body.tasks),
  });
  if (body.roundLimit !== undefined) params.roundLimit = body.roundLimit;
  // "Mother re-plans" (1 Nov): she may change the team when a child succeeds. The board sends it, on by default.
  if (body.replan !== undefined) {
    if (typeof body.replan !== "boolean") throw new BridgeError("Invalid replan switch");
    params.replan = body.replan;
  }
  // Preserve the submitted provider until both planning and execution check the same candidate.
  if (body.motherModel !== undefined) params.motherModel = parseMother(body.motherModel);
  // The run's goal reaches the Mother agent when she rescues a failed step or reviews the result (28 Oct: her prompts said "Goal: .").
  if (body.goal !== undefined && String(body.goal as string).trim())
    params.goal = text(body.goal, "workflow goal", 32000);
  if (body.next !== undefined) {
    object(body.next, ["name", "tasks", "thread", "maxConcurrency", "isolation"]);
    object(body.next.thread, ["name", "instructions", "model", "provider"]);
    const thread = {
      name: text(body.next.thread.name, "chat name", 120),
      instructions: text(body.next.thread.instructions, "chat instructions", 32000),
      ...(body.next.thread.model !== undefined ? { model: text(body.next.thread.model, "model", 200) } : {}),
      ...(body.next.thread.provider !== undefined
        ? { provider: text(body.next.thread.provider, "provider", 200) }
        : {}),
    };
    params.next = internal_workflowLimits.call(this, clientState, body.next, {
      name: text(body.next.name, "workflow name", 256),
      ...(params.goal ? { goal: params.goal } : {}),
      tasks: internal_workflowTasks.call(this, clientState, body.next.tasks),
      thread,
      status: "waiting",
    });
  }
  return internal_mutate(clientState, id, async () => {
    const current = await internal_current.call(this, clientState, id);
    if (current.desktopAccess.mode === "continue")
      throw new BridgeError("Run workflows from a root conversation; this agent takes turns only from its parent", 409);
    if (current.status?.type === "active")
      throw new BridgeError("Wait for the current turn to finish before running a workflow", 409);
    const run = params as Parameters<typeof clientState.workflowRuns.start>[0];
    await checkLedgerRevisions(current.cwd, run, "start");
    return clientState.workflowRuns.start(
      run,
      current as Parameters<typeof clientState.workflowRuns.start>[1],
    );
  });
}


/** A run has ended. A stage that succeeded starts its `next` in a new chat; one that failed or stopped never does. A
 * run started that way (`report`) sends its report to the chat it came from. */
export async function internal_workflowEnded(this: DesktopClient, clientState: ClientState, record: FinishedWorkflow) {
  const from = record.report?.from ?? record.id;
  try {
    if (record.report) {
      const lines = [
        `Report from the Father agent · ${record.rootThreadId}`,
        `Work graph: ${record.id}`,
        `Status: ${record.status}`,
        record.error,
        ...record.tasks.map(
          task =>
            `${task.title}: ${task.status}\n${JSON.stringify(task.result ?? { failure: task.failureReason ?? null })}`,
        ),
        "This is the Father agent's completed run report. Acknowledge it briefly without tools, edits, or another run.",
      ].filter(Boolean);
      // A refused delivery is tried again a few times; the reason stays on her record if it never goes through.
      for (let attempt = 1; ; attempt++) {
        try {
          await this.send(record.report.to, { text: lines.join("\n\n") });
          break;
        } catch (error) {
          const failure = error as { message?: string } | null | undefined;
          if (attempt >= clientState.reportAttempts) {
            await clientState.workflowRuns.note(from, {
              status: record.status,
              reported: false,
              error: `Father agent report not delivered: ${String(failure?.message ?? (error as string)).slice(0, 300)}`,
            });
            return;
          }
          await new Promise(resolve => setTimeout(resolve, clientState.reportRetryMs * attempt));
        }
      }
      await clientState.workflowRuns.note(from, { status: record.status, reported: true, error: null });
      return;
    }
    const next = record.next;
    if (!next || next.threadId || next.status !== "waiting") return;
    if (record.status !== "succeeded") {
      await clientState.workflowRuns.note(from, { status: "cancelled" });
      return;
    }
    const mother = await internal_current.call(this, clientState, record.rootThreadId);
    const created = await this.createThread({
      ...(mother.cwd ? { cwd: mother.cwd } : {}),
      agents: true,
      name: next.thread.name,
      instructions: next.thread.instructions,
      ...(next.thread.model ? { model: next.thread.model } : {}),
      ...(next.thread.provider ? { provider: next.thread.provider } : {}),
    });
    const { thread: _thread, status: _status, ...stage } = next;
    const run = await clientState.workflowRuns.start(
      {
        ...stage,
        autoMerge: true,
        rootThreadId: created.thread.id,
        report: { to: record.rootThreadId, from: record.id },
      } as unknown as Parameters<typeof clientState.workflowRuns.start>[0],
      created.thread as Parameters<typeof clientState.workflowRuns.start>[1],
    );
    await clientState.workflowRuns.note(from, { threadId: created.thread.id, graphId: run.graphId, status: "running" });
  } catch (error) {
    const failure = error as { message?: string } | null | undefined;
    await clientState.workflowRuns
      .note(from, { status: "failed", error: String(failure?.message ?? (error as string)).slice(0, 500) })
      .catch(() => {});
  }
}
