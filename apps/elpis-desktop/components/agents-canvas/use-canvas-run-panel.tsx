"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { savedBoardTasks } from "@/components/workflow-chat";
import { executionGraph } from "@/lib/canvas";
import { subscriptionOf } from "@/lib/api";
import { CHECK_LABEL, MOTHER, STATUS_LABEL, waits, checkOf, type AgentData } from "@/lib/canvas";
import { over } from "./run-state";
import { RunClock, clock } from "./clock";
import { useCanvasKeyboard } from "./use-canvas-keyboard";
import { canvasReadyMade } from "./canvas-ready-made";
import { canvasPlanning } from "./canvas-planning";
import { canvasRun } from "./canvas-run";
import { plannedRequestOf } from "./graph-key";
import { MOTHER_ROUTE, workflowDefaults } from "../../bridge/workflow-models.mts";
import type { CanvasInteractions } from "./use-canvas-interactions";

export function useCanvasRunPanel(previous: CanvasInteractions) {
  const {
    graph,
    agents,
    states,
    clashes,
    titleOf,
    canonicalProvider,
    chosen,
    models,
    catalog,
    subscriptions,
    selected,
    project,
    cwd,
    run,
    setNotice,
    onUseFolder,
    requestText,
    checkpoint,
    setSelection,
    setRun,
    setStates,
    setGraph,
    flow,
    planStop,
    runtimeAttempt: connectionAttempt,
    recordedRun,
    planning,
    startingRun,
    mother,
    setPlanning,
    setMenu,
    limit,
    latest,
    workflowCatalog,
    setDashboardId,
    setUndoLoad,
    allowed,
    setStarting,
    setClashes,
    setLog,
    said,
    decisionsSeen,
    reports,
    followLog,
    identity,
    setIdentity,
    startedThread,
    onRunStarted,
    scheduled,
    replayed,
    ready,
    noticeRef,
    savedRecord,
    finding,
    setFinding,
    focusBoard,
    iso,
    isoController,
    reveal,
    runTargets,
    notice,
    board,
    boxDrag,
    cutter,
    nodeDrag,
    connectFrom,
    setSelectionBox,
    setStroke,
    setLasso,
    setInsertWire,
    flowStore,
    connectionCancelled,
    lasso,
    previewRun,
    ungroup,
    frameSelection,
    selection,
    setFindIndex,
    setAdding,
    tidySelection,
    toggleMinimap,
    nudge,
    openAdder,
    addNote,
    pointerPosition,
    keyboardMenu,
    mute,
    focusNearest,
    zoom,
    frameView,
    focusPrevious,
    addAgent,
    setPatternCommand,
    redo,
    undo,
    copy,
    remove,
    clipboard,
    paste,
    duplicate,
    removeKeepingFlow,
    fitAll,
    setRenamingFrame,
    rename,
    logList,
    log,
  } = previous;
  // Older manual boards have no plan marker. Capture their saved wording on
  // the first edit, without treating the first keystroke of a new draft as a plan.
  const [openedRequest] = useState(() => graph.request);
  const editRequest = (request: string) =>
    setGraph(current => ({
      ...current,
      request,
      plannedRequest: plannedRequestOf(current) ??
        (openedRequest?.trim() && current.request === openedRequest ? openedRequest : undefined),
    }));
  const inputsNeeded = (id: string) =>
    graph.edges
      .filter(edge => waits(edge) && edge.target === id && agents.some(node => node.id === edge.source))
      .filter(
        edge =>
          states[edge.source]?.status !== "succeeded" ||
          states[checkOf(edge.source)]?.status !== "succeeded" ||
          clashes[edge.source],
      )
      .map(
        edge =>
          `${titleOf(edge.source)} (${clashes[edge.source] ? "merge clash" : states[edge.source]?.status === "succeeded" ? CHECK_LABEL[states[checkOf(edge.source)]?.status ?? "idle"] : STATUS_LABEL[states[edge.source]?.status ?? "idle"]})`,
      );
  const choiceKey = (data: AgentData) =>
    data.model ? `${subscriptionOf(data.model) ? "" : (canonicalProvider(data.provider) ?? "")}|${data.model}` : "";
  const shared = (key: (data: AgentData) => string) =>
    chosen[0] && new Set(chosen.map(node => key(node.data))).size === 1 ? key(chosen[0].data) : "mixed";
  const modelPatch = (value: string): Partial<AgentData> => {
    const [provider, ...rest] = value.split("|");
    return value
      ? { provider: provider || null, model: rest.join("|"), effort: null }
      : { provider: null, model: null, effort: null };
  };
  // The bridge routes subscription model IDs by their prefix, even if a provider lists them too.
  const subscribed = subscriptions.flatMap(choice => choice.models);
  const { mother: defaultMother, motherFallback } = workflowDefaults(subscribed);
  const motherDefaultLabel = defaultMother
    ? `Claude ${defaultMother.model === MOTHER_ROUTE.model ? "Opus" : "Sonnet"}${motherFallback ? ", then Sonnet" : ""}`
    : "Choose a model";
  const modelOptions = (provider?: string | null, defaultLabel = "Default model", source = catalog, defaultHint?: string) => [
    <option key="" value="" data-hint={defaultHint}>
      {defaultLabel}
    </option>,
    ...source
      .filter(item => provider === undefined || item.provider === provider)
      .map(item => (
        <option
          key={`${item.provider}|${item.model}`}
          value={`${item.provider ?? ""}|${item.model}`}
          data-hint={provider === undefined ? item.providerLabel : undefined}
        >
          {item.label}
        </option>
      )),
    ...(provider === undefined
      ? subscribed.map(item => (
          <option key={`|${item.model}`} value={`|${item.model}`} data-hint={subscriptionOf(item.model)?.label}>
            {item.displayName || item.model}
          </option>
        ))
      : []),
  ];
  const motherModelOptions = () =>
    modelOptions(
      undefined,
      motherDefaultLabel,
      catalog.filter(item => !subscriptionOf(item.model)),
      defaultMother ? "Automatic Claude selection" : "Claude is not listed. Choose an available model.",
    );
  const subscriptionOptions = (prefix: string) =>
    subscriptions
      .find(choice => choice.id === prefix)
      ?.models.map(item => (
        <option key={item.model} value={`|${item.model}`}>
          {item.displayName || item.model}
        </option>
      )) ?? [];
  const mixed = (
    <option value="mixed" disabled>
      Mixed
    </option>
  );
  const selectedModel = selected
    ? catalog.find(
        item => item.model === selected.data.model && item.provider === canonicalProvider(selected.data.provider),
      )
    : undefined;
  const { readyMade, buildReadyMade, pickReadyMade, chosenWorkflow, chooseFolderFor, openResult } = canvasReadyMade({
    graph,
    latest,
    startingRun,
    planStop,
    project,
    cwd,
    run,
    setNotice,
    onUseFolder,
    requestText,
    models,
    catalog,
    checkpoint,
    setSelection,
    setRun,
    setStates,
    setGraph,
    flow,
  });
  // Leaving the draft while a chat opens must not dispatch the previous board.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const runtimeAttempt = () => {
    const connected = connectionAttempt();
    return () => mounted.current && connected();
  };
  // A saved provider is part of the choice, even if another provider offers the same model.
  const offered = useRef({ models, catalog, subscribed });
  offered.current = { models, catalog, subscribed };
  const modelAvailable = (model: string | null, provider?: string | null) => {
    if (!model) return !provider;
    const subscription = subscriptionOf(model);
    if (subscription)
      return (!provider || provider === subscription.prefix.slice(0, -1)) &&
        offered.current.subscribed.some(item => item.model === model);
    return (!provider && offered.current.models.some(item => item.model === model)) ||
      offered.current.catalog.some(item => item.model === model && item.provider === (provider ?? null));
  };
  const { letElpis } = canvasPlanning({
    modelAvailable,
    planStop,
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
  });
  const { start } = canvasRun({
    latest,
    modelAvailable,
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
    setIdentity,
    setRun,
    startedThread,
    onRunStarted,
  });
  // A scheduled replay starts once the connection and the workflow names are ready, then reports and is done.
  useEffect(() => {
    if (!scheduled || replayed.current || !ready || !workflowCatalog.hydrated) return;
    replayed.current = true;
    // The notice a failed start sets renders a moment later; read it after that render.
    void start()
      .then(() => new Promise(resolve => setTimeout(resolve, 50)))
      .then(() =>
        scheduled.onDone(
          startedThread.current
            ? { threadId: startedThread.current }
            : { error: noticeRef.current || "The workflow did not start" },
        ),
      );
  }, [scheduled, ready, workflowCatalog.hydrated]);
  const chat = selected ? states[selected.id]?.chat : null;
  const outputSource = selected && savedRecord
    ? savedBoardTasks(savedRecord).find(task => task.id === selected.id)?.source
    : undefined;
  const found =
    finding === null
      ? []
      : agents.filter(node =>
          `${node.data.title} ${node.data.instruction}`.toLowerCase().includes(finding.toLowerCase()),
        );
  const findAgent = (id: string) => {
    setSelection([id]);
    setFinding(null);
    focusBoard();
    if (iso) isoController.current?.reveal([id]);
    else reveal([id]);
  };
  const scope = runTargets ? executionGraph(graph, runTargets).nodes.filter(node => node.type === "agent") : [];
  const historicalNotice = Boolean(
    recordedRun &&
    savedRecord &&
    notice &&
    (notice === savedRecord.error || savedRecord.tasks?.some(task => task.failureReason === notice)),
  );
  useCanvasKeyboard({
    board,
    boxDrag,
    cutter,
    nodeDrag,
    connectFrom,
    setSelection,
    setSelectionBox,
    setStroke,
    setLasso,
    setGraph,
    setInsertWire,
    flowStore,
    connectionCancelled,
    iso,
    isoController,
    lasso,
    previewRun: (...args: Parameters<typeof previewRun>) => previewRun(...args),
    start,
    ungroup: (...args: Parameters<typeof ungroup>) => ungroup(...args),
    frameSelection: (...args: Parameters<typeof frameSelection>) => frameSelection(...args),
    graph,
    selection,
    setFinding,
    setFindIndex,
    setMenu,
    setAdding,
    tidySelection: (...args: Parameters<typeof tidySelection>) => tidySelection(...args),
    toggleMinimap,
    nudge: (...args: Parameters<typeof nudge>) => nudge(...args),
    openAdder,
    checkpoint: (...args: Parameters<typeof checkpoint>) => checkpoint(...args),
    addNote,
    pointerPosition: (...args: Parameters<typeof pointerPosition>) => pointerPosition(...args),
    keyboardMenu: (...args: Parameters<typeof keyboardMenu>) => keyboardMenu(...args),
    mute: (...args: Parameters<typeof mute>) => mute(...args),
    focusNearest: (...args: Parameters<typeof focusNearest>) => focusNearest(...args),
    zoom: (...args: Parameters<typeof zoom>) => zoom(...args),
    frameView: (...args: Parameters<typeof frameView>) => frameView(...args),
    focusPrevious: (...args: Parameters<typeof focusPrevious>) => focusPrevious(...args),
    addAgent,
    selected,
    setPatternCommand,
    setDashboardId,
    redo: (...args: Parameters<typeof redo>) => redo(...args),
    undo: (...args: Parameters<typeof undo>) => undo(...args),
    copy: (...args: Parameters<typeof copy>) => copy(...args),
    remove: (...args: Parameters<typeof remove>) => remove(...args),
    clipboard,
    paste: (...args: Parameters<typeof paste>) => paste(...args),
    duplicate: (...args: Parameters<typeof duplicate>) => duplicate(...args),
    removeKeepingFlow: (...args: Parameters<typeof removeKeepingFlow>) => removeKeepingFlow(...args),
    fitAll: (...args: Parameters<typeof fitAll>) => fitAll(...args),
    setRenamingFrame,
    rename: (...args: Parameters<typeof rename>) => rename(...args),
  });
  const runClock = run && (
    <section className="canvas-hud" aria-label="Run clock">
      <span>
        {previous.review ? "Elapsed" : over(run)
          ? ["succeeded", "completed"].includes(run.father?.status ?? run.status)
            ? "Run done"
            : "Run ended"
          : "Running"}
      </span>
      <>
        {over(run) && !run.endedAt ? (
          <span>Duration not recorded</span>
        ) : (
          <RunClock key={run.graphId} since={run.startedAt} until={run.endedAt} />
        )}
      </>
    </section>
  );
  const telemetry = <div className="canvas-telemetry">{runClock}</div>;
  const capturedLog = run && (
    <ol
      ref={logList}
      className="canvas-log"
      role="log"
      aria-label="Run log"
      aria-live="polite"
      aria-relevant="additions"
      onScroll={event => {
        const el = event.currentTarget;
        followLog.current = el.scrollHeight - el.scrollTop - el.clientHeight < 12;
      }}
    >
      {log.map((line, index) => (
        <li key={`${line.at}-${index}`} data-tone={line.tone}>
          <Button
            variant="ghost"
            size="xs"
            className="w-full justify-start"
            title={line.at === undefined ? line.text : `Observed +${clock(line.at - run.startedAt)} · ${line.text}`}
            onClick={() => {
              if (line.agent) {
                setSelection([line.agent]);
                setDashboardId(line.agent);
              } else if (previous.openMotherChat) previous.openMotherChat();
              else setSelection([MOTHER]);
            }}
          >
            {line.at !== undefined && <time>+{clock(line.at - run.startedAt)}</time>}
            <span title={line.text}>{line.text}</span>
          </Button>
        </li>
      ))}
    </ol>
  );
  return {
    ...previous,
    editRequest,
    inputsNeeded,
    choiceKey,
    shared,
    modelPatch,
    motherModelOptions,
    motherEfforts: catalog.find(item => item.model === mother.model && item.provider === canonicalProvider(mother.provider))?.efforts ?? [],
    modelOptions,
    subscriptionOptions,
    mixed,
    selectedModel,
    readyMade,
    pickReadyMade,
    chosenWorkflow,
    chooseFolderFor,
    openResult,
    letElpis,
    start,
    chat,
    outputSource,
    found,
    findAgent,
    scope,
    historicalNotice,
    runClock,
    telemetry,
    capturedLog,
  };
}
