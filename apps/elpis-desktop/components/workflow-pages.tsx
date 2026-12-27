import dynamic from "next/dynamic";
import "@xyflow/react/dist/style.css";
import { KEY, readGraph, saveRequestGraph } from "@/lib/canvas-storage";
import { Button } from "@/components/ui/button";
import { TEMPLATES, withMother, type CanvasGraph } from "@/lib/canvas";
import { useEffect, useRef, useState } from "react";
import type { Viewport } from "@xyflow/react";
import { CanvasGuideHelp } from "@/components/canvas-guide-help";
import { ProjectMenu, projectAt } from "@/components/project-picker";
import { ViewBoundary } from "@/components/view-boundary";
import type { Model, Thread } from "@/lib/api";
import type { createChatNavigation } from "@/lib/chat-navigation";
import type { createProjectActions } from "@/lib/project-actions";
import type { useProjectState } from "@/lib/use-project-state";
import type { useRuntimeState } from "@/lib/use-runtime-state";
import type { useSidebarThreads } from "@/lib/use-sidebar-threads";
import type { useWorkspacePagesState } from "@/lib/use-workspace-pages-state";
import type { View, WorkflowReplay } from "@/lib/workspace-types";

const AgentsCanvas = dynamic(() => import("@/components/agents-canvas").then(m => m.AgentsCanvas), { ssr: false });
const SessionsMap = dynamic(() => import("@/components/sessions-map/sessions-map").then(m => m.SessionsMap), { ssr: false });
const AutomationsView = dynamic(() => import("@/components/automations-view").then(m => m.AutomationsView), { ssr: false });

type Props = {
  teamRoot: Thread | null | undefined;
  loadTeam: (id: string, reuse: boolean) => Promise<void>;
  teamLoading: boolean;
  waitingIds: ReadonlySet<string | undefined>;
  pages: ReturnType<typeof useWorkspacePagesState>;
  sidebarModel: ReturnType<typeof useSidebarThreads>;
  projectState: ReturnType<typeof useProjectState>;
  runtime: ReturnType<typeof useRuntimeState>;
  threads: Thread[];
  models: Model[];
  workflowFolder: string | undefined;
  workflowSandbox: string | undefined;
  dark: boolean;
  show: (view: View) => void;
  openById: (id: string) => void;
  keepWorkflowTab: ReturnType<typeof createChatNavigation>["keepWorkflowTab"];
  selectProject: ReturnType<typeof createProjectActions>["selectProject"];
  addProject: ReturnType<typeof createProjectActions>["addProject"];
  workIn: ReturnType<typeof createProjectActions>["workIn"];
  finishReplay: (replay: WorkflowReplay, result: { threadId?: string; error?: string }) => void;
};

export function WorkflowPages({
  teamRoot,
  loadTeam,
  teamLoading,
  waitingIds,
  pages,
  sidebarModel,
  projectState,
  runtime,
  threads,
  models,
  workflowFolder,
  workflowSandbox,
  dark,
  show,
  openById,
  keepWorkflowTab,
  selectProject,
  addProject,
  workIn,
  finishReplay,
}: Props) {
  const mapViewport = useRef<Viewport | null>(null);
  const teamViews = useRef(new Map<string, Viewport>());
  const branchPreferences = useRef(new Map<string, boolean>());
  const [showAllChats, setShowAllChats] = useState(false);
  const {
    view,
    workflowTab,
    setWorkflowTab,
    recordedWorkflow,
    setRecordedWorkflow,
    workflowPrefill,
    setWorkflowPrefill,
  } = pages;
  const mapRoot = view === "canvas" && workflowTab === "map" ? teamRoot?.id : undefined;
  useEffect(() => {
    if (mapRoot) void loadTeam(mapRoot, true);
  }, [loadTeam, mapRoot]);
  // The board lays itself out when it first shows: mounted hidden behind the Map, it packed every agent into one
  // corner. So it mounts the first time Board opens, and then stays, so its draft survives the other views.
  const [boardOpened, setBoardOpened] = useState(false);
  useEffect(() => {
    if (view === "canvas" && workflowTab === "board") setBoardOpened(true);
  }, [view, workflowTab]);
  // Keep the editable delivery board separate from the user's saved Board and from automatic replays.
  const deliveryDrafts = useRef(new Map<string, CanvasGraph>());
  const [delivery, setDelivery] = useState<{
    root: string;
    key: string;
    draft: { prompt: boolean; initial: CanvasGraph; save: (graph: CanvasGraph) => Promise<void> };
  }>();
  const openDraft = (root: string, signature: string, graph: CanvasGraph, runId?: string) => {
    const requestKey = runId ? KEY + ":" + runId : undefined;
    const drafts = deliveryDrafts.current;
    setDelivery({
      root,
      key: crypto.randomUUID(),
      draft: {
        prompt: !!requestKey,
        get initial() { return drafts.get(signature) ?? (requestKey ? readGraph(requestKey) : null) ?? graph; },
        save: async next => {
          drafts.set(signature, next);
          if (requestKey) await saveRequestGraph(next, requestKey);
        },
      },
    });
    setRecordedWorkflow(undefined);
    setWorkflowTab("board");
  };
  const activeDelivery = recordedWorkflow ? undefined : delivery;
  const boardFolder = activeDelivery?.root ?? workflowFolder;
  const { workflowCatalog } = sidebarModel;
  const { projects, workflowProject, workflowChanging } = projectState;
  const { ready, connected, replays } = runtime;
  return (
    <>
      {view === "canvas" && (
        <ViewBoundary label="Workflows">
          {workflowTab === "map" && (
            <SessionsMap
              key={teamRoot?.id}
              teamRoot={teamRoot}
              teamLoading={teamLoading}
              waitingIds={waitingIds}
              threads={threads}
              dark={dark}
              viewport={mapViewport}
              teamViews={teamViews}
              branchPreferences={branchPreferences}
              showAll={showAllChats}
              onShowAll={setShowAllChats}
              onOpenChat={id => { show("chat"); openById(id); }}
              runNames={workflowCatalog?.identities}
              runs={workflowCatalog?.runs ?? []}
            />
          )}
          {boardOpened && <div className="contents" hidden={workflowTab !== "board"}>
            <CanvasGuideHelp onOpen={() => show("agentsGuide")}>
              <AgentsCanvas
                threads={threads}
                key={recordedWorkflow?.id ?? activeDelivery?.key ?? "draft"}
                {...(activeDelivery ? { draft: activeDelivery.draft } : {})}
                {...(recordedWorkflow ? { recordedRun: recordedWorkflow } : {})}
                onLeaveRecordedRun={() => { setDelivery(undefined); setRecordedWorkflow(undefined); }}
                onEditRequest={run => {
                  const root = run.projectCwd ?? boardFolder;
                  if (!root || !run.goal) return;
                  openDraft(root, JSON.stringify(["request", root, run.id]), {
                    ...withMother(TEMPLATES[0].build()), template: TEMPLATES[0].id, request: run.goal,
                  }, run.id);
                }}
                onEditLedgerPlan={(root, graph) => openDraft(root, JSON.stringify([root, graph.nodes.map(node => node.data)]), graph)}
                onOpenRecordedRun={run => setRecordedWorkflow(run)}
                ready={ready && connected && !workflowChanging}
                workflowCatalog={workflowCatalog}
                models={models}
                {...(boardFolder !== undefined ? { cwd: boardFolder } : {})}
                dark={dark}
                onOpenChat={(id, from) => {
                  if (from) setRecordedWorkflow({ id: from.id, rootThreadId: from.rootThreadId });
                  show("chat");
                  void openById(id);
                }}
                onRunStarted={keepWorkflowTab}
                onSchedule={workflow => {
                  setWorkflowPrefill(workflow);
                  setWorkflowTab("scheduled");
                }}
                projectMenu={
                  <>
                    {activeDelivery ? (
                      <>
                        <span className="truncate" title={activeDelivery.root}>{projectAt(projects, activeDelivery.root).name}</span>
                        <Button size="sm" variant="outline" type="button" onClick={() => setDelivery(undefined)}>
                          Return to draft
                        </Button>
                      </>
                    ) : (
                      <ProjectMenu
                        variant="chip"
                        projects={projects}
                        selected={workflowProject ?? { id: "workflow-sandbox", name: "Sandbox", cwd: workflowSandbox ?? "" }}
                        allowNone={!!workflowProject}
                        noneLabel="Use sandbox"
                        disabled={!ready || workflowChanging}
                        onSelect={selectProject}
                        onAdd={() => void addProject()}
                      />
                    )}
                  </>
                }
                {...(!activeDelivery ? { onUseFolder: workIn } : {})}
              />
            </CanvasGuideHelp>
          </div>}
          {workflowTab === "scheduled" && (
            <AutomationsView
              projects={projects}
              models={models}
              threads={threads}
              prefill={workflowPrefill}
              onPrefillUsed={() => setWorkflowPrefill(null)}
              onOpenChat={id => {
                show("chat");
                void openById(id);
              }}
            />
          )}
        </ViewBoundary>
      )}
      {replays.map(replay => (
        <div key={replay.token} hidden aria-hidden="true">
          <AgentsCanvas
            threads={threads}
            workflowCatalog={workflowCatalog}
            models={models}
            {...(replay.cwd != null ? { cwd: replay.cwd } : {})}
            dark={dark}
            ready={ready && connected}
            onOpenChat={id => {
              show("chat");
              void openById(id);
            }}
            scheduled={{ board: replay.board, onDone: result => finishReplay(replay, result) }}
          />
        </div>
      ))}
    </>
  );
}
