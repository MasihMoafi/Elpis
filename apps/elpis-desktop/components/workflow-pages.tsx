import { useCodebaseProject } from "@/components/codebase-project-picker";
import { ProjectActivity } from "@/components/workflow-roadmap";
import { Button } from "@/components/ui/button";
import { ledgerBoard } from "@/components/agents-canvas/ledger-board";
import type { CanvasGraph } from "@/lib/canvas";
import { AgentsCanvas } from "@/components/agents-canvas";
import { SessionsMap } from "@/components/sessions-map/sessions-map";
import { useEffect, useRef, useState } from "react";
import type { Viewport } from "@xyflow/react";
import { AutomationsView } from "@/components/automations-view";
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
    draft: { initial: CanvasGraph; save: (graph: CanvasGraph) => void };
  }>();
  const activeDelivery = recordedWorkflow ? undefined : delivery;
  const boardFolder = activeDelivery?.root ?? workflowFolder;
  const { workflowCatalog } = sidebarModel;
  const { projects, workflowProject, workflowChanging, setPlanningFolder } = projectState;
  const { ready, connected, replays } = runtime;
  // Activity uses the Board's project. Filtering to all projects never changes the working folder.
  const [activityOpen, setActivityOpen] = useState(false);
  const showActivity = view === "canvas" && workflowTab === "board" && activityOpen;
  const [allProjects, setAllProjects] = useState(false);
  const ledger = useCodebaseProject(undefined, showActivity, true);
  const defaultLedger = ledger.projects.find(item => item.root === ledger.root && item.hasLedger);
  const activityRoot = allProjects ? "" : activeDelivery?.root ?? workflowProject?.cwd ?? defaultLedger?.root ?? "";
  function chooseActivityProject(root: string) {
    if (root !== delivery?.root) setDelivery(undefined);
    setAllProjects(!root);
    if (root) setPlanningFolder(projectAt(projects, root));
  }
  useEffect(() => {
    function openActivity(event: Event) {
      const root = (event as CustomEvent).detail;
      if (typeof root !== "string" || !root.startsWith("/")) return;
      setAllProjects(false);
      setDelivery(undefined);
      setPlanningFolder(projectAt(projects, root));
      setRecordedWorkflow(undefined);
      setWorkflowTab("board");
      setActivityOpen(true);
      show("canvas");
    }
    // Older embedded reports still emit the previous event.
    window.addEventListener("elpis:roadmap", openActivity);
    window.addEventListener("elpis:project-activity", openActivity);
    return () => {
      window.removeEventListener("elpis:roadmap", openActivity);
      window.removeEventListener("elpis:project-activity", openActivity);
    };
  }, [projects, setPlanningFolder, setRecordedWorkflow, setWorkflowTab, show]);
  useEffect(() => {
    if (view !== "canvas" || workflowTab !== "board") setActivityOpen(false);
  }, [view, workflowTab]);
  return (
    <>
      {view === "canvas" && (
        <ViewBoundary label="Workflows">
          {showActivity && workflowCatalog && (
            <ProjectActivity
              close={() => setActivityOpen(false)}
              catalog={workflowCatalog}
              threads={threads}
              projects={projects}
              plans={runtime.plans}
              pending={new Set(runtime.approvals.map(a => a.params.threadId).filter((id): id is string => typeof id === "string"))}
              membership={projectState.projectChats} project={activityRoot} discovery={ledger}
              choose={chooseActivityProject} open={id => { setActivityOpen(false); show("chat"); openById(id); }}
              prepare={tasks => {
                if (!activityRoot || !tasks.length) return;
                setActivityOpen(false);
                const signature = JSON.stringify([activityRoot, tasks]);
                const drafts = deliveryDrafts.current;
                const initial = drafts.get(signature) ?? ledgerBoard(tasks);
                setDelivery({
                  root: activityRoot,
                  key: crypto.randomUUID(),
                  draft: {
                    get initial() { return drafts.get(signature) ?? initial; },
                    save: graph => { drafts.set(signature, graph); },
                  },
                });
                setRecordedWorkflow(undefined);
                setWorkflowTab("board");
              }}
              board={run => {
                setActivityOpen(false);
                setDelivery(undefined);
                if (!run && activityRoot && !workflowProject) chooseActivityProject(activityRoot);
                setRecordedWorkflow(run);
                setWorkflowTab("board");
              }} />
          )}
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
                onLeaveRecordedRun={() => setRecordedWorkflow(undefined)}
                onOpenRecordedRun={run => setRecordedWorkflow(run)}
                ready={ready && connected && !workflowChanging}
                workflowCatalog={workflowCatalog}
                models={models}
                {...(boardFolder !== undefined ? { cwd: boardFolder } : {})}
                dark={dark}
                onOpenChat={id => {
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
                        onSelect={async project => { await selectProject(project); setAllProjects(false); }}
                        onAdd={() => { setAllProjects(false); void addProject(); }}
                      />
                    )}
                    {workflowCatalog && (
                      <Button size="sm" variant="ghost" type="button" aria-label="Project activity"
                        aria-haspopup="dialog" onClick={() => setActivityOpen(true)}>
                        Activity
                      </Button>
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
