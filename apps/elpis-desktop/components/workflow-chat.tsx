"use client";

import { useEffect, useMemo, useState } from "react";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { Button } from "@/components/ui/button";
import { AgentIdentity, agentColourSlots } from "@/components/agent-identity";
import { ModelPicker } from "@/components/model-picker";
import { MarkdownText } from "@/components/markdown-text";
import { WorkflowProgress, useWorkflowTeam, workflowThreadActive } from "@/components/workflow-progress";
import { supervisionText } from "@/lib/workflow-conversation";
import { reviewState } from "@/lib/roadmap";
import { agentParentId } from "@/lib/agent-runs.mts";
import { WorkflowChanges, type WorkflowReview } from "@/components/workflow-changes";
import { WorkflowMark } from "@/components/workflow-identity";
import { api, providerChoices, retryableReadError, type Model, type ProviderSettings, type Thread } from "@/lib/api";
import { useElpisSettings } from "@/lib/settings-store";
import { arrange, withMother, type CanvasGraph, type CanvasNode, type TaskStatus } from "@/lib/canvas";
import type { WorkflowIdentity, WorkflowRun } from "@/lib/workflow-identity";
import { errorText } from "@/lib/error-text.mts";

export type RecordedTask = {
  ledgerTaskId?: string;
  ledgerOutcomeUnknown?: boolean;
  id: string;
  title?: string;
  status?: string;
  kind?: string;
  instruction?: string;
  dependsOn?: string[];
  feedbackFrom?: string[];
  assignedThreadId?: string | null;
  threads?: string[];
  /** "mother": the Mother added it during the run. */ addedBy?: string;
  model?: string;
  provider?: string;
  reasoningEffort?: string;
  writeScopes?: string[];
  acceptanceCriteria?: string[];
  failureReason?: string | null;
  evidence?: string[];
  result?: { summary?: string; checks?: string[]; candidateCommit?: string; reviewedCommit?: string; file?: string } | string | null;
  progress?: { kind?: string; text?: string; title?: string; status?: string; at?: number }[];
  routing?: {
    requested?: { model?: string; provider?: string };
    actual?: { model?: string; provider?: string };
    attempts?: { model?: string; provider?: string; status?: string; reason?: string }[];
  };
};
export type RecordedWorkflow = Omit<WorkflowRun, "tasks" | "mother"> & {
  tasks?: RecordedTask[];
  review?: WorkflowReview;
  repair?: { commit: string; title: string };
  error?: string | null;
  endedAt?: number;
  mother?: WorkflowRun["mother"] & {
    status?: string;
    model?: string;
    provider?: string;
    decisions?: {
      at?: number;
      taskId?: string;
      kind?: string;
      decision: string;
      threadId?: string;
      summary?: string;
      status?: string;
      reasons?: string[] | string;
      delivery?: string;
    }[];
  };
  next?: { threadId?: string; graphId?: string; status: string; reported?: boolean; tasks?: RecordedTask[] };
};
export type WorkflowRunRef = Pick<WorkflowRun, "id" | "rootThreadId">;
const ACTIVE = new Set(["running", "pending", "inProgress"]);
export function taskState(value?: string): TaskStatus {
  if (value === "completed") return "succeeded";
  return (
    (["pending", "running", "succeeded", "failed", "blocked", "cancelled"] as const).find(status => status === value) ??
    "pending"
  );
}
/** Both presentations read the exact retained run, never the latest run on a different root. */
export async function readWorkflowRun(ref: WorkflowRunRef, signal?: AbortSignal): Promise<RecordedWorkflow> {
  const listed = await api<{ data: RecordedWorkflow[] }>(`/workflows?threadId=${encodeURIComponent(ref.rootThreadId)}`, undefined, signal);
  const found = listed.data?.find(run => run.id === ref.id);
  if (!found || (found.rootThreadId && found.rootThreadId !== ref.rootThreadId))
    throw Error("This saved workflow could not be loaded. Refresh and try again.");
  return { ...found, rootThreadId: ref.rootThreadId };
}
/** Rebuild the saved task DAG; generated verification tasks remain each agent's check. Positions are presentation only. */
function agentNode(task: RecordedTask, position: { x: number; y: number }): CanvasNode {
  return {
    id: task.id,
    type: "agent",
    position,
    data: {
      title: task.title || task.id,
      instruction: task.instruction ?? "",
      model: task.model ?? null,
      provider: task.provider ?? null,
      effort: task.reasoningEffort ?? null,
      writeScopes: task.writeScopes ?? [],
      acceptanceCriteria: task.acceptanceCriteria ?? [],
    },
  };
}

// Board keys are local to the view. Keep the writer and its generated check in the same namespace.
export function continuationKey(first: readonly { id: string }[]) {
  const ids = new Set(first.map(task => task.id.replace(/-check$/, "")));
  return (id: string) => ids.has(id.replace(/-check$/, "")) ? `next:${id}` : id;
}

export function savedBoardTasks(run: RecordedWorkflow) {
  const first = run.tasks ?? [];
  function stage(tasks: RecordedTask[], runId: string | undefined, key: (id: string) => string) {
    const local = new Set(tasks.map(task => task.id));
    return tasks.map(task => ({
      ...task,
      id: key(task.id),
      title: task.title || task.id,
      dependsOn: (task.dependsOn ?? []).filter(id => local.has(id)).map(key),
      source: { runId, taskId: task.id },
    }));
  }
  return [...stage(first, run.id, id => id), ...stage(run.next?.tasks ?? [], run.next?.graphId, continuationKey(first))];
}

export function graphForWorkflow(run: RecordedWorkflow, liveAgents: readonly Thread[] = []): CanvasGraph {
  const tasks = savedBoardTasks(run),
    byId = new Map(tasks.map(task => [task.id, task]));
  const agents = tasks.filter(task => task.kind !== "verify");
  const ids = new Set(agents.map(task => task.id));
  const sources = (id: string, seen = new Set<string>()): string[] => {
    if (seen.has(id)) return [];
    seen.add(id);
    const task = byId.get(id);
    return task?.kind === "verify"
      ? (task.dependsOn ?? []).flatMap(parent => sources(parent, seen))
      : ids.has(id)
        ? [id]
        : [];
  };
  const nodes: CanvasNode[] = agents.map((task, index) => agentNode(task, { x: 0, y: index * 140 }));
  const edges = agents.flatMap(task =>
    [...new Set((task.dependsOn ?? []).flatMap(id => sources(id)))]
      .filter(id => id !== task.id)
      .map(source => ({ id: `${source}->${task.id}`, source, target: task.id })),
  );
  const assigned = new Map(
    agents.flatMap(task => [task.assignedThreadId, ...(task.threads ?? [])].flatMap(id => id ? [[id, task.id] as const] : [])),
  );
  const checks = new Set(tasks.filter(task => task.kind === "verify").flatMap(task => [task.assignedThreadId, ...(task.threads ?? [])]));
  // Anonymous, inactive leaf sessions stay in Live team without inventing a pending task on the Board.
  const parents = new Set(liveAgents.map(agentParentId));
  const extra = liveAgents.filter(thread => !assigned.has(thread.id) && !checks.has(thread.id) &&
    (parents.has(thread.id) || workflowThreadActive(thread) || thread.name?.trim() || thread.agentNickname?.trim() || thread.workflowTaskTitle?.trim()));
  for (const thread of extra) assigned.set(thread.id, `live:${thread.id}`);
  for (const thread of extra) {
    const id = assigned.get(thread.id)!;
    nodes.push({
      id,
      type: "agent",
      position: { x: 0, y: nodes.length * 140 },
      data: {
        title: thread.agentNickname || thread.name || thread.workflowTaskTitle || "Agent",
        instruction: "",
        model: thread.model ?? null,
        provider: thread.modelProvider ?? null,
        writeScopes: [],
        acceptanceCriteria: [],
      },
    });
    const parent = assigned.get(agentParentId(thread) ?? "");
    if (parent && parent !== id) edges.push({ id: `${parent}->${id}`, source: parent, target: id });
  }
  return arrange(withMother({ name: run.name || "Workflow", workflowId: run.id, nodes, edges }));
}

/** The agents the Mother added during a run (bridge/workflow-acp.mts `decide`), put on the live board with their
 * wiring; the board is returned unchanged when there are none new. Their checks stay inside them, as on any board. */
export function withAddedAgents(
  graph: CanvasGraph,
  tasks: readonly Omit<RecordedTask, "result" | "status">[],
): CanvasGraph {
  const present = new Set(graph.nodes.map(node => node.id)),
    fresh = tasks.filter(task => task.addedBy === "mother" && task.kind !== "verify" && !present.has(task.id));
  if (!fresh.length) return graph;
  const byId = new Map(tasks.map(task => [task.id, task])),
    agentIds = new Set([...present, ...fresh.map(task => task.id)]);
  const source = (id: string) => (byId.get(id)?.kind === "verify" ? (byId.get(id)?.dependsOn?.[0] ?? id) : id);
  const right = Math.max(0, ...graph.nodes.map(node => node.position.x)),
    low = Math.max(0, ...graph.nodes.map(node => node.position.y));
  const nodes: CanvasNode[] = fresh.map((task, index) =>
    agentNode(task, { x: right + 300, y: low + (index + 1) * 140 }),
  );
  const edges = fresh.flatMap(task =>
    [...new Set((task.dependsOn ?? []).map(source))]
      .filter(id => id !== task.id && agentIds.has(id))
      .map(from => ({ id: `${from}->${task.id}`, source: from, target: task.id })),
  );
  return {
    ...graph,
    nodes: [...graph.nodes, ...nodes],
    edges: [...graph.edges, ...edges.filter(edge => !graph.edges.some(old => old.id === edge.id))],
  };
}
/** The Mother's re-plan decisions as lines for the run history ("Added: Fact-checker 4 — section 4 was missed"). */
export const motherDecisionLines = (run: Pick<RecordedWorkflow, "mother">) =>
  (run.mother?.decisions ?? [])
    .filter(item => item.kind === "replan" && item.summary)
    .map(item => ({
      ...(item.at === undefined ? {} : { at: item.at }),
      text: `MOTHER · ${item.summary}`,
      tone: item.decision === "invalid" ? ("fail" as const) : ("done" as const),
    }));

export function WorkflowChat({
  run,
  identity,
  ready,
  models = [],
  threads = [],
  onOpenChat,
  onOpenCanvas,
}: {
  run: WorkflowRun;
  identity?: WorkflowIdentity;
  ready: boolean;
  models?: Model[];
  threads?: readonly Thread[];
  onOpenChat: (threadId: string) => void;
  onOpenCanvas: (run: WorkflowRun) => void;
}) {
  const [record, setRecord] = useState<RecordedWorkflow>(run),
    [readError, setReadError] = useState(""),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false),
    [revision, setRevision] = useState(0);
  const [pick, setPick] = useState({ model: "", choiceId: "" });
  const team = useWorkflowTeam(record, ready, threads);
  const working = team.agents.some(workflowThreadActive) || workflowThreadActive(team.mother);
  const settings = useElpisSettings().data;
  const choices = useMemo(() => providerChoices(models, settings as ProviderSettings | null), [models, settings]);
  useEffect(() => {
    setRecord(run);
    setError("");
    setPick({ model: "", choiceId: "" });
  }, [run.id, run.rootThreadId]); // Preserve a live record across catalog refreshes.
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>, retryAfter = 1500;
    const read = async () => {
      try {
        const next = await readWorkflowRun(run, controller.signal);
        if (controller.signal.aborted) return;
        setRecord(next);
        setReadError("");
        retryAfter = 1500;
        const active =
          pending || ACTIVE.has(next.status) ||
          next.review?.status === "reviewing" ||
          (next.next && !next.next.reported && ACTIVE.has(next.next.status));
        if (active || !["succeeded", "completed"].includes(next.status))
          timer = setTimeout(() => void read(), active ? 1500 : 5000);
      } catch (cause) {
        if (controller.signal.aborted) return;
        setReadError(errorText(cause));
        if (retryableReadError(cause)) {
          timer = setTimeout(() => void read(), retryAfter);
          retryAfter = Math.min(retryAfter * 2, 30000);
        }
      }
    };
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [run.id, run.rootThreadId, run.status, ready, pending, revision]);
  const disabled = !ready || pending || working || team.loading || !!team.error || record.id !== run.id;
  const reviewReady = record.review?.status === "ready";
  const issue = error || readError || (reviewReady && !pending && !record.error && record.review?.error);
  async function request(action: "resume" | "merge" | "repair") {
    if (disabled) return;
    const owner = record.id;
    setPending(true);
    setError("");
    try {
      const provider = choices.find(choice => choice.id === pick.choiceId)?.provider;
      const result = await api<{ review?: WorkflowReview }>(
        `/workflows/${encodeURIComponent(owner)}/${action === "repair" ? "resume" : action}`,
        action === "repair" ? { repairCommit: record.repair?.commit } :
          action === "resume" && pick.model ? { model: pick.model, ...(provider ? { provider } : {}) } : {},
      );
      const review = result?.review;
      if (review?.status === "merged") {
        setRecord(current => (current.id === owner ? { ...current, review } : current));
      }
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setRevision(value => value + 1);
      setPending(false);
    }
  }
  const tasks = record.tasks ?? [],
    complete = tasks.filter(task => ["succeeded", "completed"].includes(task.status ?? "")).length;
  const liveColours = agentColourSlots(
    team.agents.map(thread => ({
      ...thread,
      parentThreadId: agentParentId(thread) || team.motherId || record.rootThreadId,
    })),
  );
  const savedColours = agentColourSlots(
    tasks.map(task => ({
      id: task.assignedThreadId || `${record.id}:${task.id}`,
      parentThreadId: record.rootThreadId,
    })),
  );
  return (
    <section className="context-event space-y-3" role="region" aria-label="Workflow run">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex min-w-0 items-center gap-2 text-base font-semibold">
          {identity && <WorkflowMark identity={identity} neutral />}
          {identity?.name || record.name || "Workflow"}
        </h2>
        <span role="status">
          {reviewState(record) ?? record.status} · {complete}/{tasks.length} tasks complete
        </span>
      </div>
      {record.goal && (
        <Disclosure>
          <DisclosureSummary>Original request</DisclosureSummary>
          <p className="whitespace-pre-wrap select-text [overflow-wrap:anywhere]" dir="auto">{record.goal}</p>
        </Disclosure>
      )}
      {record.review && <WorkflowChanges review={record.review} pending={pending && reviewReady && !record.repair} />}
      {issue && <p role="alert" className="text-destructive">{issue}</p>}
      {reviewReady && record.repair && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={disabled || !!readError} onClick={() => void request("repair")}>
            {pending ? "Starting correction…" : "Fix with Mother"}
          </Button>
          <span>Reopen “{record.repair.title}” and its checks. Review the new changes before applying them.</span>
        </div>
      )}
      {reviewReady && !record.repair && record.status === "succeeded" && (
        <Button size="sm" disabled={disabled || !!readError} onClick={() => void request("merge")}>
          {pending ? "Reviewing…" : "Review and apply"}
        </Button>
      )}
      <WorkflowProgress
        run={record}
        team={team}
        onOpenChat={onOpenChat}
        onRefresh={() => {
          team.refresh();
          setRevision(value => value + 1);
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => onOpenCanvas(record)}>
          Open workflow canvas
        </Button>
        {["failed", "blocked", "cancelled"].includes(record.status) && (
          <>
            <Button
              variant="outline"
              size="sm"
              disabled={disabled || record.review?.status === "reviewing"}
              title={working ? "A workflow agent is already working; open its chat to steer it." : undefined}
              onClick={() => void request("resume")}
            >
              {reviewReady
                ? pending ? "Reviewing…" : "Retry review and apply"
                : pending ? "Resuming…" : "Resume workflow"}
            </Button>
            {!!choices.length && (
              <div role="group" aria-label="Model for retry">
                <ModelPicker
                  choices={choices}
                  models={models}
                  model={pick.model}
                  choiceId={pick.choiceId}
                  disabled={!ready || pending}
                  allowCustom={false}
                  onChange={setPick}
                />
              </div>
            )}
          </>
        )}
      </div>
      {working && ["failed", "blocked", "cancelled"].includes(record.status) && (
        <p role="status">
          An agent is working now. The failure below belongs to the saved attempt; open the live team to follow or steer
          the current work. Resume is unavailable while work is active.
        </p>
      )}
      {!ready && <p role="status">Reconnect to refresh or resume this workflow. Its saved state remains visible.</p>}
      {!tasks.length && <p>No task details have been recorded for this run.</p>}
      <Disclosure open={!working && !(record.goal && record.status === "succeeded")}>
        <DisclosureSummary>Saved attempt · {record.status}</DisclosureSummary>
        {record.error && !tasks.some(task => task.failureReason === record.error) && (
          <p className="text-destructive">{record.error}</p>
        )}
        <ol className="space-y-3 pt-3" aria-label="Saved workflow tasks">
          {tasks.map(task => (
            <li key={task.id} className="space-y-2 rounded-md border border-border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <AgentIdentity
                  id={task.assignedThreadId || `${record.id}:${task.id}`}
                  colourSlot={
                    liveColours.get(task.assignedThreadId || `${record.id}:${task.id}`) ??
                    savedColours.get(task.assignedThreadId || `${record.id}:${task.id}`)
                  }
                  name={task.title || task.id}
                  model={task.routing?.actual?.model}
                  provider={task.routing?.actual?.provider}
                />
                <span>{task.status || "not recorded"}</span>
              </div>
              {!!task.dependsOn?.length && (
                <p className="text-xs text-muted-foreground">
                  After: {task.dependsOn.map(id => tasks.find(item => item.id === id)?.title || id).join(", ")}
                </p>
              )}
              {task.failureReason && <p className="text-destructive">{task.failureReason}</p>}
              {task.routing?.requested &&
                (task.routing.requested.model !== task.routing.actual?.model ||
                  task.routing.requested.provider !== task.routing.actual?.provider) && (
                  <p className="text-xs text-muted-foreground">
                    Requested: {task.routing.requested.provider || "not recorded"} /{" "}
                    {task.routing.requested.model || "not recorded"}
                  </p>
                )}
              {!!task.routing?.attempts?.length && (
                <Disclosure>
                  <DisclosureSummary>Model attempts</DisclosureSummary>
                  <ol>
                    {task.routing.attempts.map((attempt, index) => (
                      <li key={index}>
                        {attempt.provider} / {attempt.model} · {attempt.status}
                        {attempt.reason ? ` · ${attempt.reason}` : ""}
                      </li>
                    ))}
                  </ol>
                </Disclosure>
              )}
              {task.result && (
                <Disclosure>
                  <DisclosureSummary>Result</DisclosureSummary>
                  <MarkdownText
                    text={
                      typeof task.result === "string"
                        ? task.result
                        : task.result.summary || "A result was recorded without a text summary."
                    }
                    allowImages={false}
                  />
                </Disclosure>
              )}
              {task.assignedThreadId && (
                <Button variant="ghost" size="sm" onClick={() => onOpenChat(task.assignedThreadId!)}>
                  Open {task.title || task.id} chat
                </Button>
              )}
            </li>
          ))}
        </ol>
      </Disclosure>
      {record.mother?.status && (
        <p>
          Mother agent: {record.mother.status}
          {record.mother.model ? ` · ${record.mother.model}` : ""}
        </p>
      )}
      {!!record.mother?.decisions?.length && (
        <Disclosure>
          <DisclosureSummary>Mother agent decisions</DisclosureSummary>
          <ol className="space-y-3 pt-2">
            {record.mother.decisions.map((decision, index) => (
              <li key={index} className="[overflow-wrap:anywhere]">
                {decision.taskId ? `${decision.taskId}: ` : ""}
                {decision.summary ? supervisionText(decision.summary) : decision.decision}
                {decision.reasons
                  ? ` · ${Array.isArray(decision.reasons) ? decision.reasons.join("; ") : decision.reasons}`
                  : ""}
                {decision.delivery ? ` · ${decision.delivery}` : ""}
                {decision.threadId && record.mother?.threads?.includes(decision.threadId) && (
                  <Button size="xs" variant="ghost" onClick={() => onOpenChat(decision.threadId!)}>
                    Open review {index + 1}
                  </Button>
                )}
              </li>
            ))}
          </ol>
        </Disclosure>
      )}
    </section>
  );
}
