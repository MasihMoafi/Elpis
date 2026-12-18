import { useReactFlow } from "@xyflow/react";
import { api, providerLabel } from "@/lib/api";
import {
  type ReadyMade,
  TEMPLATES,
  applyPlan,
  boardForPlan,
  withMother,
  type CanvasGraph,
  type MotherSettings,
  type Plan,
  type TaskStatus,
} from "@/lib/canvas";
import { errorText, plainMessage } from "@/lib/error-text.mts";
import { MOTHER_FALLBACK, MOTHER_ROUTE, quotaFailure } from "../../bridge/workflow-models.mts";
import type * as React from "react";
import { Run, BoardMenu, Props } from "./types";
import { editKey } from "./graph-key";
import { boardRequest, wantsLedgerBoard } from "@/lib/workflow-request.mts";
import { ledgerPlan } from "./ledger-plan";
import { FIT } from "./constants";
import { useProjectFolders } from "./folders";

function planningFailure(error: unknown, mother: MotherSettings) {
  const message = plainMessage(errorText(error));
  // Provider errors can contain private diagnostics. Only repeat known route names.
  if (!/^Elpis could not (?:fill in the team|plan):/.test(message))
    return `${message} Your draft is unchanged.`;
  const provider = providerLabel(mother.provider ? null : mother.model, mother.provider);
  const routes = [MOTHER_ROUTE, MOTHER_FALLBACK].filter(route => message.includes(`${route.model}:`));
  const choice = mother.model
    ? [mother.model, provider].filter(Boolean).join(" on ")
    : routes.map(route => route.model).join(" and ") || "the default Claude model";
  let recovery = "Choose another Mother agent model or try again.";
  if (message.includes(": Usage limit") || quotaFailure({ message }))
    recovery = "The usage limit was reached. Wait for it to reset or choose another Mother agent model.";
  else if (/timed out|timeout|did not finish planning within/i.test(message))
    recovery = "Planning timed out. Try again or add the agents yourself.";
  else if (/connection unavailable|disconnected|lost connection|could not connect|not connected/i.test(message))
    recovery = "Reconnect to the provider or choose another Mother agent model.";
  return `Planning failed with ${choice}. Your draft is unchanged. ${recovery}`;
}

export function canvasPlanning({
  modelAvailable,
  runtimeAttempt,
  recordedRun,
  planning,
  startingRun,
  setNotice,
  cwd,
  readyMade,
  graph,
  buildReadyMade,
  mother,
  setPlanning,
  planStop,
  setMenu,
  project,
  limit,
  latest,
  checkpoint,
  workflowCatalog,
  setRun,
  setStates,
  setDashboardId,
  setUndoLoad,
  setGraph,
  setSelection,
  flow,
}: {
  modelAvailable: (model: string | null, provider?: string | null) => boolean;
  runtimeAttempt: () => () => boolean;
  recordedRun: Props["recordedRun"];
  planning: string;
  startingRun: React.RefObject<boolean>;
  setNotice: React.Dispatch<React.SetStateAction<string>>;
  cwd: Props["cwd"];
  readyMade: (id?: string) => ReadyMade | undefined;
  graph: CanvasGraph;
  buildReadyMade: (workflow: ReadyMade, goal: string) => Promise<CanvasGraph | null>;
  mother: MotherSettings;
  setPlanning: React.Dispatch<React.SetStateAction<string>>;
  planStop: React.RefObject<AbortController | null>;
  setMenu: React.Dispatch<React.SetStateAction<BoardMenu | null>>;
  project: ReturnType<typeof useProjectFolders>;
  limit: number;
  latest: React.RefObject<CanvasGraph>;
  checkpoint: () => void;
  workflowCatalog: Props["workflowCatalog"];
  setRun: React.Dispatch<React.SetStateAction<Run | null>>;
  setStates: React.Dispatch<
    React.SetStateAction<Record<string, { status: TaskStatus; chat: string | null; activity?: string | undefined }>>
  >;
  setDashboardId: React.Dispatch<React.SetStateAction<string | null>>;
  setUndoLoad: React.Dispatch<React.SetStateAction<{ loaded: string; previous: CanvasGraph } | null>>;
  setGraph: React.Dispatch<React.SetStateAction<CanvasGraph>>;
  setSelection: React.Dispatch<React.SetStateAction<string[]>>;
  flow: ReturnType<typeof useReactFlow>;
}) {
  async function letElpis(
    goal: string,
    scope?: CanvasGraph,
    newWorkflow = false,
    forRun = false,
    automatic = false,
  ): Promise<CanvasGraph | null> {
    const current = runtimeAttempt();
    if (!current()) return null;
    if (recordedRun) return null;
    if (planning || planStop.current || (startingRun.current && !forRun)) {
      setNotice("Wait for the current design to finish.");
      return null;
    }
    if (!cwd) {
      setNotice("Choose the project the agents work in, then try again.");
      return null;
    }
    const pattern = automatic ? "auto" : graph.planningPattern;
    const readyWorkflow = newWorkflow && readyMade(pattern);
    if (readyWorkflow) return buildReadyMade(readyWorkflow, goal);
    const chosenPattern = newWorkflow ? TEMPLATES.find(item => item.id === pattern) : undefined;
    const local = newWorkflow && !chosenPattern && wantsLedgerBoard(goal);
    if (!local && !modelAvailable(mother.model, mother.provider)) {
      setNotice(
        `Mother agent's model, ${mother.model || mother.provider}, is unavailable. Choose an available model before designing.`,
      );
      return null;
    }
    const starter = chosenPattern?.build();
    const base = newWorkflow
      ? withMother({
          ...starter,
          name: "Workflow",
          request: goal,
          nodes:
            starter?.nodes.map(node =>
              node.type === "agent"
                ? { ...node, data: { ...node.data, instruction: "", writeScopes: [], acceptanceCriteria: [] } }
                : node,
            ) ?? [],
          edges: starter?.edges ?? [],
          template: chosenPattern?.id,
          planningPattern: pattern ?? "auto",
          maxAgents: graph.maxAgents,
          mother: { ...mother, brief: goal },
        })
      : graph;
    const planningGoal = chosenPattern
      ? `${goal}\n\nUse the selected ${chosenPattern.name} pattern exactly: keep these agents and their dependencies, without adding or removing agents. Tailor their prompts, folders and completion checks to this goal.`
      : goal;
    setPlanning(goal);
    setNotice("");
    setMenu(null);
    const stop = new AbortController();
    planStop.current = stop;
    let receivedPlan = false;
    try {
      const review = local
        ? ledgerPlan(base, await api<unknown>(`/codebase/ledger?root=${encodeURIComponent(cwd)}`, undefined, stop.signal), cwd)
        : undefined;
      const plan = review ? undefined : await api<Plan>(
        "/canvas/plan",
        {
          goal: planningGoal,
          preflight: true,
          cwd,
          folders: project.folders ?? [],
          agents: boardForPlan(scope ?? base),
          maxAgents: limit,
          ...(mother.model
            ? { motherModel: { model: mother.model, ...(mother.provider ? { provider: mother.provider } : {}) } }
            : {}),
        },
        stop.signal,
      );
      receivedPlan = true;
      if (!current()) return null;
      stop.signal.throwIfAborted();
      if (!local && !modelAvailable(mother.model, mother.provider))
        throw Error("Mother agent’s model is no longer available. Choose an available model before designing.");
      if (editKey(latest.current) !== editKey(graph))
        throw Error("The current workflow changed while Elpis was designing. Your changes are kept; try again.");
      if (newWorkflow && !chosenPattern && boardRequest(goal) && plan?.agents.length === 1 &&
          boardRequest(plan.agents[0]!.prompt)) {
        throw Error("The planner returned a request to draw a graph. No steps were created. Try again or add the tasks yourself.");
      }
      if (chosenPattern && plan) {
        const selected = boardForPlan(base);
        if (
          plan.agents.length !== selected.length ||
          selected.some(agent => {
            const planned = plan.agents.find(item => item.key === agent.key);
            return (
              !planned || JSON.stringify([...planned.waitsFor].sort()) !== JSON.stringify([...agent.waitsFor].sort())
            );
          })
        )
          throw Error("Elpis changed the selected pattern. Your current workflow is kept; try again.");
      }
      // A scoped run may fill its missing instructions, but cannot redesign the board behind its scope preview.
      const next = review ?? (scope
        ? {
            ...graph,
            nodes: graph.nodes.map(node => {
              const item =
                scope.nodes.some(item => item.id === node.id) && plan?.agents.find(item => item.key === node.id);
              return node.type === "agent" && item
                ? {
                    ...node,
                    data: {
                      ...node.data,
                      instruction: node.data.instruction.trim() ? node.data.instruction : item.prompt,
                      reportOnly: !node.data.writeScopes.length && !item.folders.length,
                      writeScopes: node.data.writeScopes.length ? node.data.writeScopes : item.folders,
                      acceptanceCriteria: node.data.acceptanceCriteria.length
                        ? node.data.acceptanceCriteria
                        : item.doneWhen,
                    },
                  }
                : node;
            }),
          }
        : applyPlan(base, plan!));
      if (newWorkflow) {
        checkpoint();
        void workflowCatalog.refresh();
        setRun(null);
        setStates({});
        setDashboardId(null);
        setUndoLoad(null);
      }
      // Filling gaps during Run must preserve the request that authorized this plan.
      const planned = !forRun && (newWorkflow || goal === graph.request)
        ? { ...next, plannedRequest: goal, mother: { ...mother, brief: goal } }
        : next;
      setGraph(planned);
      setSelection([]);
      // The planner says why it chose one agent or a team (28 Oct: Mother as a parent who does a simple task herself).
      if (newWorkflow && plan?.why?.trim())
        setNotice(
          `${plan.mode === "direct" ? "One agent does it" : `A team of ${plan.agents.length}`}: ${plan.why.trim()}`,
        );
      setTimeout(() => void flow.fitView({ ...FIT, duration: 250 }), 60);
      return planned;
    } catch (error) {
      if (current())
        setNotice(
          stop.signal.aborted
            ? "Stopped. Your workflow is unchanged."
            : receivedPlan
              ? plainMessage(errorText(error))
              : planningFailure(error, mother),
        );
      return null;
    } finally {
      planStop.current = null;
      setPlanning("");
    }
  }
  return { letElpis };
}
