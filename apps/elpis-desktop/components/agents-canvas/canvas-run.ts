import { launchKey, requestChanged } from "./graph-key";
import type { WorkflowIdentity } from "@/lib/workflow-identity";
import { executionGraph } from "@/lib/canvas";
import { api, type Thread } from "@/lib/api";
import { requiresIsolation, runPayload, wantsIsolation, worktreesEnabled } from "@/lib/canvas-isolation";
import {
  type ReadyMade,
  runParts,
  type CanvasGraph,
  type CanvasNode,
  type MotherSettings,
  type RunTask,
  type TaskStatus,
} from "@/lib/canvas";
import { errorText } from "@/lib/error-text.mts";
import { type LogLine } from "@/lib/run-log";
import type * as React from "react";
import { Run, Props } from "./types";
import { over, OFFLINE_WORKFLOW, runFailure } from "./run-state";
import { validateReview } from "./ledger-plan";
import { checkLedgerAssignments } from "./ledger-board";
import { DRAWN, RUN_MINUTES } from "./constants";
import { useProjectFolders } from "./folders";

export function canvasRun({
  allowed,
  mother,
  graph,
  cwd,
  readyMade,
  requestText,
  recordedRun,
  runtimeAttempt,
  startingRun,
  planning,
  run,
  setNotice,
  setStarting,
  project,
  letElpis,
  agents,
  setUndoLoad,
  setStates,
  setClashes,
  setLog,
  said,
  decisionsSeen,
  reports,
  followLog,
  workflowCatalog,
  identity,
  latest,
  modelAvailable,
  setIdentity,
  setRun,
  startedThread,
  onRunStarted,
}: {
  allowed: { graph: number; atOnce: number; source: string };
  mother: MotherSettings;
  graph: CanvasGraph;
  cwd: Props["cwd"];
  readyMade: (id?: string) => ReadyMade | undefined;
  requestText: string;
  recordedRun: Props["recordedRun"];
  runtimeAttempt: () => () => boolean;
  startingRun: React.RefObject<boolean>;
  planning: string;
  run: Run | null;
  setNotice: React.Dispatch<React.SetStateAction<string>>;
  setStarting: React.Dispatch<React.SetStateAction<boolean>>;
  project: ReturnType<typeof useProjectFolders>;
  letElpis: (goal: string, scope?: CanvasGraph, newWorkflow?: boolean, forRun?: boolean) => Promise<CanvasGraph | null>;
  agents: Extract<CanvasNode, { type: "agent" }>[];
  setUndoLoad: React.Dispatch<React.SetStateAction<{ loaded: string; previous: CanvasGraph } | null>>;
  setStates: React.Dispatch<
    React.SetStateAction<Record<string, { status: TaskStatus; chat: string | null; activity?: string | undefined }>>
  >;
  setClashes: React.Dispatch<React.SetStateAction<Record<string, string[]>>>;
  setLog: React.Dispatch<React.SetStateAction<LogLine[]>>;
  said: React.RefObject<Record<string, TaskStatus>>;
  decisionsSeen: React.RefObject<number>;
  reports: React.RefObject<Set<string>>;
  followLog: React.RefObject<boolean>;
  workflowCatalog: Props["workflowCatalog"];
  identity: WorkflowIdentity | undefined;
  latest: React.RefObject<CanvasGraph>;
  modelAvailable: (model: string | null, provider?: string | null) => boolean;
  setIdentity: (patch: Partial<Pick<CanvasGraph, "workflowId" | "name">>) => void;
  setRun: React.Dispatch<React.SetStateAction<Run | null>>;
  startedThread: React.RefObject<string | null>;
  onRunStarted: Props["onRunStarted"];
}) {
  // oxlint-disable-next-line typescript/require-await -- Preserve the existing async validation contract.
  async function workflowLimit() {
    if (allowed.atOnce < 1) throw Error("No workflow agents are available for this session.");
    return allowed.atOnce;
  }
  async function needsWorktrees(tasks: RunTask[]) {
    const required = requiresIsolation(tasks);
    if (!required && (readyMade(graph.planningPattern) || !wantsIsolation(tasks))) return false;
    if (!cwd) return worktreesEnabled(tasks, false);
    const repository = await api<{ repository?: boolean }>(`/repository?cwd=${encodeURIComponent(cwd)}`).catch(error => {
      if (required) throw error;
      return null;
    });
    return worktreesEnabled(tasks, repository?.repository === true);
  }
  async function fatherPart(tasks: RunTask[], current: () => boolean) {
    if (!current()) throw Error(OFFLINE_WORKFLOW);
    const goal = mother.brief.trim(),
      name = `Father agent · ${graph.name || "Workflows"}`.slice(0, 120);
    const repository = await needsWorktrees(tasks);
    if (!current()) throw Error(OFFLINE_WORKFLOW);
    const limit = await workflowLimit();
    if (!current()) throw Error(OFFLINE_WORKFLOW);
    const { rootThreadId: _root, name: _name, ...stage } = runPayload("", name, tasks, limit, repository);
    return {
      ...stage,
      name,
      thread: {
        name,
        instructions: [
          goal && `Goal of the whole run: ${goal}`,
          "You are the Father agent: you run the agents past the Mother agent's ten, after her part has succeeded, and you report to her.",
        ]
          .filter(Boolean)
          .join("\n\n"),
        ...(mother.model ? { model: mother.model, ...(mother.provider ? { provider: mother.provider } : {}) } : {}),
      },
    };
  }
  async function runPart(
    rootThreadId: string,
    name: string,
    tasks: RunTask[],
    repository: boolean,
    current: () => boolean,
    next?: Awaited<ReturnType<typeof fatherPart>>,
  ) {
    if (!current()) throw Error(OFFLINE_WORKFLOW);
    const limit = await workflowLimit();
    if (!current()) throw Error(OFFLINE_WORKFLOW);
    return api<{ graphId: string }>("/workflows/run", {
      ...(graph.template === "recursive" ? { roundLimit: graph.roundLimit } : {}),
      ...runPayload(rootThreadId, name, tasks, limit, repository),
      runLimitSeconds: (graph.timeLimit ?? RUN_MINUTES) * 60,
      replan: graph.replan !== false,
      ...(mother.model
        ? { motherModel: { model: mother.model, ...(mother.provider ? { provider: mother.provider } : {}) } }
        : {}),
      ...(mother.brief.trim() || requestText.trim() ? { goal: mother.brief.trim() || requestText.trim() } : {}),
      ...(next ? { next } : {}),
    });
  }
  async function start(targets?: string[]) {
    if (recordedRun) return;
    if (requestChanged(graph)) {
      setNotice("The request changed. Create a new plan before running.");
      return;
    }
    const connected = runtimeAttempt();
    if (!connected()) return;
    if (startingRun.current || planning || (run && !over(run))) {
      setNotice("Wait for this run to finish before starting another.");
      return;
    }
    if (!cwd) {
      setNotice("Choose the project the agents work in, then run again.");
      return;
    }
    const motherRoute = mother.model ? { model: mother.model, provider: mother.provider ?? null } : null;
    let expected = graph;
    let awaitingFill = false;
    let scope = executionGraph(graph, targets);
    // Recheck after each wait, including creation of the root chat. React may still
    // be displaying the initial graph while committing the planner's own fill.
    const current = () => {
      if (!connected()) return false;
      if (latest.current !== graph) awaitingFill = false;
      if (!awaitingFill && latest.current !== expected && launchKey(latest.current) !== launchKey(expected)) {
        setNotice("The workflow changed while starting. Review the current plan and run again.");
        return false;
      }
      if (!modelAvailable(mother.model, mother.provider)) {
        setNotice(
          `Mother agent's model, ${mother.model || mother.provider}, is unavailable. Choose an available model in Mother agent settings and run again.`,
        );
        return false;
      }
      for (const node of scope.nodes) {
        if (node.type !== "agent" || node.data.join || !node.data.model) continue;
        if (!modelAvailable(node.data.model, node.data.provider)) {
          setNotice(
            `“${node.data.title}” uses an unavailable model, ${node.data.model}. Choose an available model and run again.`,
          );
          return false;
        }
      }
      return true;
    };
    if (!current()) return;
    startingRun.current = true;
    setStarting(true);
    try {
      // Fill only when work in this execution scope needs it; muted and unrelated agents never start it.
      if (scope.nodes.some(node => node.type === "agent" && node.data.ledgerTaskId)) {
        const ledger = await api<unknown>(`/codebase/ledger?root=${encodeURIComponent(cwd)}`);
        if (!current()) return;
        checkLedgerAssignments(scope, ledger);
      }
      if (scope.nodes.some(node => node.type === "agent" && node.data.ledgerReview)) {
        const ledger = await api<unknown>(`/codebase/ledger?root=${encodeURIComponent(cwd)}`);
        if (!current()) return;
        validateReview(scope, ledger, cwd);
      }
      const empty = scope.nodes.some(
        node =>
          node.type === "agent" &&
          (!node.data.instruction.trim() || (!node.data.ledgerReview && !node.data.writeScopes.length && Boolean(project.folders?.length))),
      );
      const planned = empty
        ? await letElpis(
            mother.brief.trim() || DRAWN,
            targets || agents.some(node => node.data.muted) ? scope : undefined,
            false,
            true,
          )
        : graph;
      if (!planned) return;
      expected = planned;
      awaitingFill = planned !== graph;
      scope = executionGraph(planned, targets);
      if (!current()) return;
      const built = runParts(scope);
      if ("error" in built) {
        setNotice(built.error);
        return;
      }
      const repository = await needsWorktrees(built.mother);
      if (!current()) return;
      setNotice("");
      setUndoLoad(null);
      setStates({});
      setClashes({});
      setLog([]);
      said.current = {};
      decisionsSeen.current = 0;
      reports.current.clear();
      followLog.current = true;
      const runIdentity = workflowCatalog.ensure(
        identity?.rootThreadId ? crypto.randomUUID() : graph.workflowId || crypto.randomUUID(),
        scope.name,
      );
      const created = await api<{ thread: Thread }>("/threads", {
        ...(cwd ? { cwd } : {}),
        agents: true,
        name: runIdentity.name,
        ...(motherRoute
          ? { model: motherRoute.model, ...(motherRoute.provider ? { provider: motherRoute.provider } : {}) }
          : {}),
        ...(mother.brief.trim() ? { instructions: mother.brief.trim() } : {}),
      });
      const result = await runPart(
        created.thread.id,
        runIdentity.name,
        built.mother,
        repository,
        current,
        built.father.length ? await fatherPart(built.father, current) : undefined,
      );
      workflowCatalog.attach(runIdentity.id, result.graphId, created.thread.id);
      setIdentity({ workflowId: result.graphId, name: runIdentity.name });
      setRun({
        rootThreadId: created.thread.id,
        graphId: result.graphId,
        status: "running",
        startedAt: Date.now(),
        ...(built.father.length ? { father: { tasks: built.father, status: "pending" } } : {}),
      });
      startedThread.current = created.thread.id;
      onRunStarted?.(created.thread);
    } catch (error) {
      if (current()) setNotice(runFailure(errorText(error)));
    } finally {
      startingRun.current = false;
      setStarting(false);
    }
  }
  return { start };
}
