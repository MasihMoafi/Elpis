import { currentActivity } from "./progress-activity.ts";
import { runFailure } from "./workflow-failure.ts";

/** The read-only management projection over the workflow records Elpis already keeps. It deliberately has no store of
 * its own: engine state is the source, worker results are claims, verifier results are quality evidence, and Mother's
 * decisions are course corrections. */
export type TraceCheckpointState = "done" | "current" | "claimed" | "verified" | "failed" | "blocked" | "waiting" | "skipped";
export type TraceCheckpointId = "brief" | "work" | "result" | "check";
export type TraceSource = "engine" | "worker" | "verifier" | "mother";
export type TraceEvidence = {
  kind: "brief" | "result" | "proof" | "file" | "failure" | "worktree";
  label: string;
  detail?: string;
  path?: string;
  threadId?: string;
};
export type TraceCheckpoint = {
  id: TraceCheckpointId;
  label: string;
  state: TraceCheckpointState;
  source: TraceSource;
  summary?: string;
  evidence: TraceEvidence[];
};
export type TraceLane = {
  id: string;
  title: string;
  kind: string;
  status: string;
  threadId?: string;
  checkThreadId?: string;
  model?: string;
  provider?: string;
  current?: string;
  acceptanceCriteria: string[];
  repairCount: number;
  repairSummary?: string;
  failureReason?: string;
  checkpoints: TraceCheckpoint[];
};
export type TraceRun = {
  id: string;
  name: string;
  goal?: string;
  status: string;
  origin: "workflow" | "work-graph";
  rootThreadId?: string;
  startedAt?: number;
  endedAt?: number;
  updatedAt?: number;
  lanes: TraceLane[];
  indicators: {
    lanes: number;
    done: number;
    active: number;
    failed: number;
    checkable: number;
    verified: number;
    repairs: number;
  };
  failure?: {
    reason: string;
    laneTitle?: string;
    checkpoint?: string;
    action?: { label: string; threadId?: string; folder?: string };
  };
  latestDecision?: { at?: number; summary: string; count: number };
};
export type TraceList = { data: TraceRun[]; generatedAt?: number };

type TraceTask = {
  id?: unknown;
  title?: unknown;
  instruction?: unknown;
  kind?: unknown;
  status?: unknown;
  dependsOn?: unknown;
  dependencies?: unknown;
  assignedThreadId?: unknown;
  provider?: unknown;
  model?: unknown;
  acceptanceCriteria?: unknown;
  result?: unknown;
  evidence?: unknown;
  failureReason?: unknown;
  progress?: unknown;
  fixed?: unknown;
  cancelledBy?: unknown;
  unchecked?: unknown;
  supervisorInstruction?: unknown;
  worktree?: unknown;
};
type TraceRecord = {
  id?: unknown;
  name?: unknown;
  goal?: unknown;
  status?: unknown;
  rootThreadId?: unknown;
  chatHosted?: unknown;
  error?: unknown;
  startedAt?: unknown;
  createdAt?: unknown;
  endedAt?: unknown;
  updatedAt?: unknown;
  tasks?: unknown;
  mother?: unknown;
};

const WRITERS = new Set(["implement", "fix"]);
const RUNNING = new Set(["running", "inprogress", "in_progress", "working", "retrying"]);
const SUCCEEDED = new Set(["succeeded", "completed", "done"]);
const FAILED = new Set(["failed", "error"]);
const ENDED = new Set([...SUCCEEDED, ...FAILED, "cancelled", "blocked", "skipped", "stopped"]);

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : []);
const clip = (value: string, max = 420) => {
  const plain = value.replace(/\s+/g, " ").trim();
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain;
};
const lower = (value: unknown) => (typeof value === "string" ? value.toLowerCase() : "pending");
const dependencies = (task: TraceTask) => strings(task.dependsOn).concat(strings(task.dependencies));
const resultObject = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

function summaryString(value: string | undefined) {
  if (!value?.startsWith("{")) return value;
  try {
    const parsed = resultObject(JSON.parse(value));
    return parsed ? (text(parsed.summary) ?? text(parsed.answer) ?? text(parsed.output) ?? text(parsed.result) ?? value) : value;
  } catch {
    return value;
  }
}

function resultSummary(result: unknown) {
  if (typeof result === "string") return summaryString(text(result));
  const object = resultObject(result);
  if (!object) return undefined;
  return summaryString(text(object.summary) ?? text(object.answer) ?? text(object.output) ?? text(object.result));
}

function resultEvidence(task: TraceTask, result: unknown, label = "Claimed result"): TraceEvidence[] {
  const object = resultObject(result);
  const evidence: TraceEvidence[] = [];
  const summary = resultSummary(result);
  const file = object ? text(object.file) : undefined;
  const threadId = text(task.assignedThreadId);
  if (summary || file)
    evidence.push({
      kind: "result",
      label,
      ...(summary ? { detail: clip(summary) } : {}),
      ...(file ? { path: file } : {}),
      ...(threadId ? { threadId } : {}),
    });
  for (const item of strings(task.evidence).slice(0, 4)) evidence.push({ kind: "proof", label: "Reported evidence", detail: clip(item, 240) });
  for (const item of strings(object?.changed_files).slice(0, 3)) evidence.push({ kind: "file", label: "Changed file", path: item });
  for (const item of strings(object?.checks).slice(0, 3)) evidence.push({ kind: "proof", label: "Reported check", detail: clip(item, 240) });
  const worktree = resultObject(task.worktree);
  const worktreePath = worktree ? text(worktree.path) : undefined;
  if (worktreePath) evidence.push({ kind: "worktree", label: "Worktree", path: worktreePath });
  return evidence.slice(0, 6);
}

function failureEvidence(task: TraceTask): TraceEvidence[] {
  const reason = text(task.failureReason);
  const threadId = text(task.assignedThreadId);
  return reason
    ? [
        {
          kind: "failure",
          label: "Failure",
          detail: clip(reason),
          ...(threadId ? { threadId } : {}),
        },
      ]
    : [];
}

function checkpoint(id: TraceCheckpointId, label: string, state: TraceCheckpointState, source: TraceSource, summary?: string, evidence: TraceEvidence[] = []): TraceCheckpoint {
  return { id, label, state, source, ...(summary ? { summary: clip(summary, 260) } : {}), evidence };
}

function isSucceeded(status: string) {
  return SUCCEEDED.has(status);
}

function lane(task: TraceTask, checks: TraceTask[]): TraceLane {
  const status = lower(task.status);
  const summary = resultSummary(task.result);
  const hasResult = Boolean(summary || resultObject(task.result));
  const motherCancelled = status === "cancelled" && task.cancelledBy === "mother";
  const running = RUNNING.has(status) || (Array.isArray(task.progress) && task.progress.length > 0 && !ENDED.has(status));
  const current = currentActivity({
    progress: Array.isArray(task.progress)
      ? (task.progress as { text?: string; title?: string; at?: number }[])
      : [],
  });
  const acceptanceCriteria = strings(task.acceptanceCriteria);
  const instruction = text(task.instruction);
  const threadId = text(task.assignedThreadId);
  const model = text(task.model);
  const provider = text(task.provider);
  const failureReason = text(task.failureReason);
  const title = text(task.title) ?? text(task.id) ?? "Agent";
  const workState: TraceCheckpointState = motherCancelled
    ? "skipped"
    : (FAILED.has(status) || status === "cancelled" || status === "stopped") && !hasResult
      ? "failed"
      : status === "blocked"
        ? "blocked"
        : hasResult || isSucceeded(status)
          ? "done"
          : running
            ? "current"
            : "waiting";
  const resultState: TraceCheckpointState = hasResult
    ? "claimed"
    : workState === "failed" || workState === "blocked" || workState === "skipped"
      ? workState === "skipped" ? "skipped" : "blocked"
      : "waiting";
  const checkStates = checks.map(item => lower(item.status));
  const expectsCheck = WRITERS.has(lower(task.kind)) || checks.length > 0;
  const repairMatch = text(task.supervisorInstruction)?.match(/^Your check found a problem: ([^\n]+)/);
  const repairCount = task.fixed === true || repairMatch ? 1 : 0;
  const repairSummary = repairMatch?.[1] ? clip(repairMatch[1], 180) : undefined;
  const checkThreadId = checks.map(item => text(item.assignedThreadId)).find(Boolean);
  const checkSummary = checks.length
    ? checks.map(item => resultSummary(item.result) ?? text(item.failureReason)).find(Boolean)
    : undefined;
  const checkState: TraceCheckpointState = !checks.length
    ? "skipped"
    : checkStates.some(item => FAILED.has(item) || item === "cancelled" || item === "stopped")
      ? "failed"
      : checkStates.length > 0 && checkStates.every(isSucceeded)
        ? "verified"
        : checkStates.some(item => RUNNING.has(item))
          ? "current"
          : workState === "failed" || workState === "blocked" || workState === "skipped"
            ? "blocked"
            : "waiting";
  const criteriaEvidence: TraceEvidence[] = acceptanceCriteria.slice(0, 4).map(item => ({ kind: "proof", label: "Acceptance evidence", detail: clip(item, 240) }));
  if (instruction)
    criteriaEvidence.unshift({ kind: "brief", label: "Assignment", detail: clip(instruction, 300), ...(threadId ? { threadId } : {}) });
  const checkEvidence = checks.flatMap(item => [...resultEvidence(item, item.result, "Verifier result"), ...failureEvidence(item)]).slice(0, 6);
  const skippedCheck = task.unchecked === true
    ? "No independent check was requested; the person judges this result."
    : "No independent check was recorded.";
  const checkpoints: TraceCheckpoint[] = [
    checkpoint(
      "brief",
      "Brief",
      status === "blocked" ? "blocked" : "done",
      "engine",
      acceptanceCriteria.length ? `${acceptanceCriteria.length} acceptance ${acceptanceCriteria.length === 1 ? "check" : "checks"}` : instruction ?? title,
      criteriaEvidence.slice(0, 6),
    ),
    checkpoint("work", "Work", workState, "engine", workState === "current" ? current || "Working" : failureReason, failureEvidence(task)),
    checkpoint("result", "Result", resultState, "worker", summary, resultEvidence(task, task.result)),
  ];
  if (expectsCheck)
    checkpoints.push(
      checkpoint(
        "check",
        "Check",
        checkState,
        checks.length ? "verifier" : "engine",
        checkSummary ?? (!checks.length ? skippedCheck : undefined),
        checkEvidence,
      ),
    );
  const failed = checkpoints.some(point => point.state === "failed");
  const active = checkpoints.some(point => point.state === "current");
  const laneStatus = motherCancelled
    ? "skipped"
    : failed
      ? "failed"
      : status === "blocked"
        ? "blocked"
        : active || RUNNING.has(status)
          ? "running"
          : isSucceeded(status) && (!expectsCheck || checkState === "verified" || checkState === "skipped")
            ? "succeeded"
            : status === "cancelled" || status === "stopped"
              ? "failed"
              : "pending";
  return {
    id: text(task.id) ?? title,
    title,
    kind: text(task.kind) ?? "agent",
    status: laneStatus,
    ...(threadId ? { threadId } : {}),
    ...(checkThreadId ? { checkThreadId } : {}),
    ...(model ? { model } : {}),
    ...(provider ? { provider } : {}),
    ...(current && (workState === "current" || checkState === "current") ? { current } : {}),
    acceptanceCriteria,
    repairCount,
    ...(repairSummary ? { repairSummary } : {}),
    ...(failureReason ? { failureReason: clip(failureReason, 300) } : {}),
    checkpoints,
  };
}

function decision(record: TraceRecord): TraceRun["latestDecision"] {
  const mother = resultObject(record.mother);
  const decisions = Array.isArray(mother?.decisions) ? mother.decisions : [];
  const readable = decisions
    .map(item => resultObject(item))
    .filter((item): item is Record<string, unknown> => Boolean(item))
    .filter(item => text(item.decision) !== "invalid")
    .map((item, index) => {
      const reasons = [text(item.reasons), ...strings(item.reasons)].filter((reason): reason is string => Boolean(reason));
      const summary = text(item.summary) ?? [text(item.decision), ...reasons].filter(Boolean).join(": ");
      return { at: number(item.at) ?? index, ...(number(item.at) !== undefined ? { exactAt: number(item.at) } : {}), summary };
    })
    .filter(item => item.summary);
  const latest = readable.sort((a, b) => b.at - a.at)[0];
  return latest
    ? {
        ...(latest.exactAt !== undefined ? { at: latest.exactAt } : {}),
        summary: clip(latest.summary!, 260),
        count: readable.length,
      }
    : undefined;
}

function project(record: TraceRecord): TraceRun | null {
  if (!text(record.id)) return null;
  const tasks = (Array.isArray(record.tasks) ? record.tasks : []).filter((task): task is TraceTask => Boolean(task) && typeof task === "object" && !Array.isArray(task));
  const verify = tasks.filter(task => lower(task.kind) === "verify");
  const attached = new Set<TraceTask>();
  const lanes = tasks
    .filter(task => lower(task.kind) !== "verify")
    .map(task => {
      const checks = verify.filter(item => dependencies(item).includes(text(task.id) ?? ""));
      checks.forEach(item => attached.add(item));
      return lane(task, checks);
    });
  for (const item of verify.filter(item => !attached.has(item))) lanes.push(lane(item, []));
  const failedLane = lanes.find(item => item.checkpoints.some(point => point.state === "failed"));
  const failedPoint = failedLane?.checkpoints.find(point => point.state === "failed");
  const friendly = runFailure(
    {
      status: lower(record.status),
      rootThreadId: text(record.rootThreadId) ?? "",
      error: text(record.error) ?? null,
      tasks: tasks.map(task => {
        const title = text(task.title);
        return {
          ...(title ? { title } : {}),
          status: lower(task.status),
          failureReason: text(task.failureReason) ?? null,
          assignedThreadId: text(task.assignedThreadId) ?? null,
        };
      }),
    },
    true,
  );
  const action = friendly?.step
    ? "chat" in friendly.step
      ? { label: friendly.step.label, threadId: failedPoint?.id === "check" ? (failedLane?.checkThreadId ?? friendly.step.chat) : friendly.step.chat }
      : { label: friendly.step.label, folder: friendly.step.folder }
    : undefined;
  const checkable = lanes.filter(item => item.checkpoints.some(point => point.id === "check")).length;
  const verified = lanes.filter(item => item.checkpoints.find(point => point.id === "check")?.state === "verified").length;
  const latestDecision = decision(record);
  const rootThreadId = text(record.rootThreadId);
  const goal = text(record.goal);
  const startedAt = number(record.startedAt);
  const endedAt = number(record.endedAt);
  const updatedAt = number(record.updatedAt);
  return {
    id: text(record.id)!,
    name: text(record.name) ?? "Workflow",
    ...(goal ? { goal: clip(goal, 260) } : {}),
    status: lower(record.status),
    origin: record.chatHosted === true ? "work-graph" : "workflow",
    ...(rootThreadId ? { rootThreadId } : {}),
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(endedAt !== undefined ? { endedAt } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    lanes,
    indicators: {
      lanes: lanes.length,
      done: lanes.filter(item => item.status === "succeeded" || item.status === "skipped").length,
      active: lanes.filter(item => item.status === "running").length,
      failed: lanes.filter(item => item.status === "failed").length,
      checkable,
      verified,
      repairs: lanes.reduce((count, item) => count + item.repairCount, 0),
    },
    ...(friendly
      ? {
          failure: {
            reason: friendly.reason,
            ...(failedLane ? { laneTitle: failedLane.title } : {}),
            ...(failedPoint ? { checkpoint: failedPoint.label } : {}),
            ...(action ? { action } : {}),
          },
        }
      : {}),
    ...(latestDecision ? { latestDecision } : {}),
  };
}

/** Newest-first in the same order History supplied; invalid partial rows are omitted rather than guessed at. */
export function projectWorkflowTraces(records: TraceRecord[]): TraceRun[] {
  return records.map(project).filter((run): run is TraceRun => Boolean(run));
}
