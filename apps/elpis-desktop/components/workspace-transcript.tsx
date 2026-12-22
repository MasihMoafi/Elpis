import { FollowReply } from "@/components/streaming-reply";
import { announceScrollIntent, followEnd, stillAtEnd } from "@/lib/scroll-intent";
import { useCallback, useMemo } from "react";
import type React from "react";
import { useChatPageKeys } from "@/lib/use-chat-page-keys";
import { ApprovalCard } from "@/components/approval-card";
import { BrandWordmark } from "@/components/brand-wordmark";
import type { PermissionMode } from "@/components/composer-controls";
import { FailedTurnCard } from "@/components/failed-turn-card";
import { LoadOnScroll } from "@/components/load-on-scroll";
import { PersonalTip, type usePersonal } from "@/components/personal-tip";
import { PlanCard } from "@/components/plan-card";
import { ProjectMenu } from "@/components/project-picker";
import { PromptRail } from "@/components/prompt-rail";
import { HasEarlierHistory, WorkingPlacement } from "@/components/transcript";
import { Button } from "@/components/ui/button";
import { workflowMembers } from "@/lib/workflow-identity";
import { WorkflowConversationNav } from "@/components/workflow-conversation-nav";
import { WorkflowChat } from "@/components/workflow-chat";
import type { Entry, Model } from "@/lib/api";
import type { createApprovalActions } from "@/lib/approval-actions";
import type { createConversationSettings } from "@/lib/conversation-settings";
import type { createEarlierMessages } from "@/lib/earlier-messages";
import type { createMessageActions } from "@/lib/message-actions";
import type { modelSelection } from "@/lib/model-selection";
import type { createProjectActions } from "@/lib/project-actions";
import { approvalDraftKey } from "@/lib/use-drafts";
import type { useConversationSession } from "@/lib/use-conversation-session";
import type { useProjectState } from "@/lib/use-project-state";
import type { useRuntimeState } from "@/lib/use-runtime-state";
import type { useSidebarThreads } from "@/lib/use-sidebar-threads";
import type { useTranscriptHistory } from "@/lib/use-transcript-history";
import type { useTurnReplacementView } from "@/lib/use-turn-replacement-view";
import { isReplacementPendingKey } from "@/lib/turn-replacement";
import type { useWorkspacePagesState } from "@/lib/use-workspace-pages-state";
import type { View } from "@/lib/workspace-types";

type Props = {
  clearing: boolean;
  session: ReturnType<typeof useConversationSession>;
  runtime: ReturnType<typeof useRuntimeState>;
  history: ReturnType<typeof useTranscriptHistory>;
  projectState: ReturnType<typeof useProjectState>;
  pages: ReturnType<typeof useWorkspacePagesState>;
  sidebarModel: ReturnType<typeof useSidebarThreads>;
  selectedModel: ReturnType<typeof modelSelection>;
  replacement: ReturnType<typeof useTurnReplacementView>;
  earlier: ReturnType<typeof createEarlierMessages>;
  personal: ReturnType<typeof usePersonal>;
  shownEntries: Entry[];
  pendingDrafts: Record<string, boolean>;
  models: Model[];
  chatConversation: React.ReactNode;
  workingHost: HTMLDivElement | null;
  activeTurn: string | undefined;
  proposedPlan: string | null | undefined;
  permissionMode: PermissionMode;
  error: string;
  dark: boolean;
  awaitingTeam: boolean;
  continues: boolean;
  readOnlyRun: boolean;
  selectProject: ReturnType<typeof createProjectActions>["selectProject"];
  addProject: ReturnType<typeof createProjectActions>["addProject"];
  replaceFrom: ReturnType<typeof createMessageActions>["replaceFrom"];
  answerPlan: ReturnType<typeof createConversationSettings>["answerPlan"];
  approvalCardProps: ReturnType<typeof createApprovalActions>["approvalCardProps"];
  openById: (id: string) => Promise<void>;
  show: (view: View) => void;
  children: React.ReactNode;
};

export function WorkspaceTranscript({
  clearing,
  session,
  runtime,
  history,
  projectState,
  pages,
  sidebarModel,
  selectedModel,
  replacement,
  earlier,
  personal,
  shownEntries,
  pendingDrafts,
  models,
  chatConversation,
  workingHost,
  activeTurn,
  proposedPlan,
  permissionMode,
  error,
  dark,
  awaitingTeam,
  continues,
  readOnlyRun,
  selectProject,
  addProject,
  replaceFrom,
  answerPlan,
  approvalCardProps,
  openById,
  show,
  children,
}: Props) {
  const {
    selected,
    displayedThreadId,
    threads,
    loading,
    busy,
    scroll,
    stickToBottom,
    followingBottom,
  } = session;
  const { ready, connected, stoppedTurns, failedTurns, approvals } = runtime;
  const stopping = !!selected && runtime.stopping(selected.id);
  const placement = useMemo(() => ({ host: workingHost, stopping }), [workingHost, stopping]);
  const { itemCursor, heldCount, historyGaps } = history;
  const { project, projects } = projectState;
  const { setRecordedWorkflow, setWorkflowTab } = pages;
  const { workflowCatalog, selectedWorkflow } = sidebarModel;
  // A chat can host several graphs. When opened from History, return to that particular run.
  const source = pages.recordedWorkflow;
  const conversationRun = useMemo(() => {
    const id = selected?.id;
    if (!id) return;
    const explicit = source && workflowCatalog.runs.find(run => run.id === source.id);
    if (explicit && (explicit.rootThreadId === id || workflowMembers(explicit).some(member => member.threadId === id)))
      return explicit;
    return selectedWorkflow ?? workflowCatalog.runs.find(run =>
      !run.chatHosted && workflowMembers(run).some(member => member.threadId === id));
  }, [selected?.id, source, workflowCatalog.runs, selectedWorkflow]);
  const openConversation = (id: string) => {
    if (conversationRun) {
      workflowCatalog.rememberMother(conversationRun, id);
      setRecordedWorkflow({ id: conversationRun.id, rootThreadId: conversationRun.rootThreadId });
    }
    void openById(id);
  };
  const { selectedChoice } = selectedModel;
  const { replaceable, replacementOptions } = replacement;
  const { earlierHeld, older } = earlier;
  const hasEarlier = !!itemCursor || (heldCount >= 0 && earlierHeld(selected?.id));
  // The last page may still fit. Keep the same alignment when its loader disappears.
  const paged = hasEarlier || (!!displayedThreadId && history.heldEarlier.current.has(displayedThreadId));
  const workflowIdentity = selectedWorkflow ? workflowCatalog.identities[selectedWorkflow.id] : undefined;
  const failedTurn = selected ? failedTurns[selected.id] : undefined;
  const replacementPending =
    !!selected && Object.keys(pendingDrafts).some(key => isReplacementPendingKey(key, selected.id));
  const failedInput = failedTurn ? replacementOptions.get(failedTurn.turnId) : undefined;
  useChatPageKeys(
    scroll,
    useCallback(
      (toBottom: boolean) => {
        followingBottom.current = false;
        stickToBottom.current = toBottom;
      },
      [followingBottom, stickToBottom],
    ),
  );
  const followReply = useCallback(() => {
    const element = scroll.current;
    if (element && stickToBottom.current) followEnd(element);
  }, [scroll, stickToBottom]);
  const empty = !selectedWorkflow && !loading && !shownEntries.length && !activeTurn;
  if (clearing) return (
    <div className="chat-scroll-wrap" data-empty="">
      <div className="chat-scroll"><div className="chat-content"><EmptyConversation /></div></div>
    </div>
  );
  return (
    <div className="chat-scroll-wrap" data-empty={empty ? "" : undefined}>
      {selected && conversationRun && (
        <WorkflowConversationNav
          run={conversationRun}
          selected={selected.id}
          title={workflowCatalog.identities[conversationRun.id]?.name ?? conversationRun.name ?? "Workflow"}
          open={openConversation}
          back={() => {
            workflowCatalog.rememberMother(conversationRun, selected.id);
            setRecordedWorkflow({ id: conversationRun.id, rootThreadId: conversationRun.rootThreadId });
            setWorkflowTab("board");
            show("canvas");
          }}
        />
      )}
      <div
        className="chat-scroll"
        data-thread={displayedThreadId ?? ""}
        data-switching={loading && selected && displayedThreadId && displayedThreadId !== selected.id ? "" : undefined}
        aria-busy={awaitingTeam || undefined}
        ref={scroll}
        onClickCapture={event => {
          const scroller = event.currentTarget;
          const trigger = event.target instanceof Element ? event.target.closest("summary, .tool-collapse") : null;
          const detail = trigger?.closest("details");
          if (detail?.open && detail.matches(".activity-group, .worked-for, .step")) {
            const turn = detail.closest(".turn");
            if (turn && !turn.matches(".turn:has(~ .turn)")) {
              const thread = scroller.dataset.thread;
              requestAnimationFrame(() => {
                if (detail.open || !scroller.contains(detail) || thread !== scroller.dataset.thread || scroller.hasAttribute("data-switching")) return;
                announceScrollIntent();
                stickToBottom.current = true;
                followEnd(scroller);
              });
            }
          }
          // A person opening work wants to read from its heading. Release auto-follow
          // before the native disclosure and its lazily drawn children resize the chat,
          // unless they are already at the bottom opening tool work in the newest turn.
          if (event.target instanceof Element && event.target.closest("details:not([open]) > summary, [data-preserve-scroll]")) {
            const openingNewestWork =
              !!detail &&
              !detail.open &&
              detail.matches(".activity-group, .worked-for, .step") &&
              !detail.closest(".turn")?.matches(".turn:has(~ .turn)") &&
              stillAtEnd(scroller, stickToBottom.current);
            if (openingNewestWork) {
              followingBottom.current = true;
              stickToBottom.current = true;
              scroller.dataset.followEnd = "true";
              const thread = scroller.dataset.thread;
              requestAnimationFrame(() =>
                requestAnimationFrame(() => {
                  const keep = scroller.dataset.followEnd === "true";
                  delete scroller.dataset.followEnd;
                  followingBottom.current = false;
                  if (!keep || !detail.open || !scroller.contains(detail) || thread !== scroller.dataset.thread || scroller.hasAttribute("data-switching")) return;
                  stickToBottom.current = true;
                  followEnd(scroller);
                }),
              );
            } else {
              delete scroller.dataset.followEnd;
              followingBottom.current = false;
              stickToBottom.current = false;
              announceScrollIntent();
            }
          }
        }}
        onWheel={event => {
          delete event.currentTarget.dataset.followEnd;
          followingBottom.current = false;
        }}
        onPointerDown={event => {
          delete event.currentTarget.dataset.followEnd;
          followingBottom.current = false;
        }}
        onKeyDown={event => {
          if (["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown"].includes(event.key)) {
            delete event.currentTarget.dataset.followEnd;
            followingBottom.current = false;
          }
        }}
        onScrollEnd={event => {
          if (followingBottom.current) {
            followingBottom.current = false;
            followEnd(event.currentTarget);
          }
        }}
        onScroll={event => {
          const element = event.currentTarget;
          if (element.hasAttribute("data-switching")) return;
          // At the bottom means at it: a reader who scrolls up even a little is not pulled back by streaming text
          // (specs/chat-scrolling.md C2; 10 Nov: 40px up was yanked 635px down). The button shows a third of a screen away (C4).
          stickToBottom.current = followingBottom.current || stillAtEnd(element, stickToBottom.current);
        }}
      >
        <div className="chat-content" data-paged={paged || undefined}>
          {hasEarlier ? selected?.motherAgent ? (
            <Button
              variant="ghost"
              className="load-earlier-messages"
              disabled={loading}
              onClick={() => void older()}
            >
              {loading ? "Loading earlier messages…" : "Load more messages"}
            </Button>
          ) : (
            <LoadOnScroll
              className="load-earlier-messages"
              loading={loading}
              paused={!!error}
              label="Loading earlier messages"
              onLoad={() => void older()}
            />
          ) : (
            !loading &&
            selected &&
            historyGaps.has(selected.id) && (
              <div className="context-event" role="note">
                {selected.desktopAccess?.mode === "unavailable"
                  ? shownEntries.length
                    ? "This is incomplete retained history. Messages may be missing anywhere in the conversation."
                    : "The source file is missing, and no retained messages could be loaded."
                  : "The earliest part of this chat is missing, so it opened with the history that remains."}
              </div>
            )
          )}
          {loading && !shownEntries.length && (
            <p role="status" className="chat-loading text-muted-foreground">
              Loading conversation…
            </p>
          )}
          {selectedWorkflow && (
            <WorkflowChat
              key={selectedWorkflow.id}
              threads={threads}
              run={selectedWorkflow}
              {...(workflowIdentity !== undefined ? { identity: workflowIdentity } : {})}
              ready={ready && connected}
              models={models}
              onOpenChat={openConversation}
              onOpenCanvas={run => {
                setRecordedWorkflow({ id: run.id, rootThreadId: run.rootThreadId });
                setWorkflowTab("board");
                show("canvas");
              }}
            />
          )}
          {empty && (
            selected ? <EmptyConversation unavailable={selected.desktopAccess?.mode === "unavailable"} /> : (
              <div className="empty-state">
                  <BrandWordmark className="empty-mark" dark={dark} />
                  <h2>
                    {project ? (
                      <>
                        What should we build in{" "}
                        <ProjectMenu
                          variant="heading"
                          projects={projects}
                          selected={project}
                          disabled={!ready || busy}
                          onSelect={selectProject}
                          onAdd={() => void addProject()}
                        />
                        ?
                      </>
                    ) : (
                      "What should we build?"
                    )}
                  </h2>
                  {personal.showTip && <PersonalTip onOpen={personal.open} onDismiss={personal.dismiss} />}
              </div>
            )
          )}
          <FollowReply.Provider value={followReply}>
            <WorkingPlacement.Provider value={placement}>
              <HasEarlierHistory.Provider value={hasEarlier}>{chatConversation}</HasEarlierHistory.Provider>
            </WorkingPlacement.Provider>
          </FollowReply.Provider>
          {replacementPending && !activeTurn && (
            <p className="turn-stopped" role="status">
              Replacing the conversation…
            </p>
          )}
          {selected && stoppedTurns[selected.id] && !activeTurn && (
            <p className="turn-stopped" role="status">
              Stopped. The reply above is where it was when the turn was stopped.
            </p>
          )}
          {selected && failedTurn && !activeTurn && (
            <FailedTurnCard
              key={`${selected.id}:${failedTurn.turnId}`}
              failure={failedTurn}
              onDismiss={() => runtime.dismissFailure(selected.id, failedTurn.turnId)}
              models={selectedChoice?.models ?? models}
              {...(selected?.model !== undefined ? { currentModel: selected.model } : {})}
              disabled={!replaceable}
              {...(continues
                ? { blockedReason: "Continue this conversation here before trying again." }
                : failedInput?.allowed
                  ? {}
                  : {
                      blockedReason:
                        failedInput?.reason ??
                        "The original complete input is unavailable, so this turn cannot be safely resent.",
                    })}
              {...(!continues && failedInput?.allowed
                ? {
                    onRetry: (retryModel: string | undefined) =>
                      replaceFrom(failedTurn.turnId, failedInput.prompt, undefined, retryModel),
                  }
                : {})}
            />
          )}
          {selected && proposedPlan && !readOnlyRun && (
            <PlanCard
              mode={permissionMode}
              busy={busy || !connected}
              onImplement={permissions =>
                answerPlan(selected, proposedPlan, { implement: true, ...(permissions ? { permissions } : {}) })
              }
              onKeepPlanning={feedback => answerPlan(selected, proposedPlan, { feedback })}
            />
          )}
          {approvals
            .filter(a => a.params.threadId === selected?.id)
            .map(a => (
              <ApprovalCard key={approvalDraftKey(a)} {...approvalCardProps(a)} />
            ))}
          {children}
        </div>
        <PromptRail
          scroller={scroll}
          threadId={selected?.id ?? null}
          entries={shownEntries}
          onBottom={selected?.id === displayedThreadId && !loading ? () => {
            announceScrollIntent();
            followingBottom.current = true;
            stickToBottom.current = true;
            scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: "smooth" });
          } : undefined}
          shownOnly={!!selected?.motherAgent}
          onLoadEarlier={older}
          onNavigate={() => {
            followingBottom.current = false;
            stickToBottom.current = false;
            announceScrollIntent();
          }}
        />
      </div>
      {awaitingTeam && (
        <p role="status" className="chat-loading chat-team-loading text-muted-foreground">
          Loading conversation…
        </p>
      )}
    </div>
  );
}

function EmptyConversation({ unavailable = false }: { unavailable?: boolean }) {
  return (
    <div className="empty-state">
      <h2>{unavailable ? "This chat’s messages are unavailable." : "This conversation has no messages yet."}</h2>
      <p>{unavailable ? "Restore its source file to read this conversation." : "Messages and tool activity appear here."}</p>
    </div>
  );
}
