import { ComposerRow, composerVisibility, useComposerDisplay } from "@/components/composer-visibility";
import { AsyncQuestions, type usePendingQuestions } from "@/components/async-questions";
import type React from "react";
import { BackgroundProcesses } from "@/components/background-processes";
import { BranchChip } from "@/components/branch-chip";
import { ElpisFeatures } from "@/components/elpis-features";
import { EnvironmentMenu, ProjectMenu } from "@/components/project-picker";
import { useCompactionNotice } from "@/lib/follow-ups";
import { QueuedFollowUps } from "@/components/queued-follow-ups";
import type { SettingsDestination } from "@/components/settings-view";
import { SideChat } from "@/components/side-chat";
import { DiffPanel, ReviewPanel, SessionPanel } from "@/components/slash-panels";
import { TaskList } from "@/components/task-list";
import { Button } from "@/components/ui/button";
import { ViewBoundary } from "@/components/view-boundary";
import { AGENT_RUN_NOTICE, type Entry } from "@/lib/api";
import type { createChatSend } from "@/lib/chat-send";
import type { createCommandActions } from "@/lib/command-actions";
import type { createConversationActions } from "@/lib/conversation-actions";
import type { createProjectActions } from "@/lib/project-actions";
import type { createReplyActions } from "@/lib/reply-actions";
import type { useComposerState } from "@/lib/use-composer-state";
import type { useConversationSession } from "@/lib/use-conversation-session";
import type { useProjectState } from "@/lib/use-project-state";
import type { useRuntimeState } from "@/lib/use-runtime-state";
import type { ComposerPanel, SideChatState } from "@/lib/use-composer-panels";

type Props = {
  clearing: boolean;
  entries: Entry[];
  pending: ReturnType<typeof usePendingQuestions>;
  session: ReturnType<typeof useConversationSession>;
  runtime: ReturnType<typeof useRuntimeState>;
  projectState: ReturnType<typeof useProjectState>;
  sideChat: SideChatState;
  setSideChat: React.Dispatch<React.SetStateAction<SideChatState>>;
  panel: ComposerPanel;
  setPanel: React.Dispatch<React.SetStateAction<ComposerPanel>>;
  sessionRows: [string, string][];
  closePanel: () => void;
  openSettings: (tab: SettingsDestination) => void;
  startReview: ReturnType<typeof createCommandActions>["startReview"];
  visibleSlashNotice: string;
  fastSuccess: RegExpExecArray | null;
  slashNotice: string;
  setSlashNotice: React.Dispatch<React.SetStateAction<string>>;
  selectedLiveError: string | undefined;
  setError: React.Dispatch<React.SetStateAction<string>>;
  restoreComposerFocus: (origin: Element | null) => number;
  editQueued: ReturnType<typeof createReplyActions>["editQueued"];
  send: ReturnType<typeof createChatSend>;
  focusComposer: () => void;
  activeTurn: string | undefined;
  chatFolder: string | null | undefined;
  newWorktree: boolean;
  setNewWorktree: React.Dispatch<React.SetStateAction<boolean>>;
  readOnlyRun: boolean;
  setWorkingHost: React.Dispatch<React.SetStateAction<HTMLDivElement | null>>;
  continueHere: ReturnType<typeof createConversationActions>["continueHere"];
  selectProject: ReturnType<typeof createProjectActions>["selectProject"];
  addProject: ReturnType<typeof createProjectActions>["addProject"];
  moveChat: ReturnType<typeof createProjectActions>["moveChat"];
  moveChatToFolder: ReturnType<typeof createProjectActions>["moveChatToFolder"];
  composer: Pick<ReturnType<typeof useComposerState>, "shellMode" | "occupied" | "setShellMode">;
  children: React.ReactNode;
};

export function WorkspaceComposer({
  clearing,
  entries,
  pending,
  session,
  runtime,
  projectState,
  sideChat,
  setSideChat,
  panel,
  setPanel,
  sessionRows,
  closePanel,
  openSettings,
  startReview,
  visibleSlashNotice,
  fastSuccess,
  slashNotice,
  setSlashNotice,
  selectedLiveError,
  setError,
  restoreComposerFocus,
  editQueued,
  send,
  focusComposer,
  activeTurn,
  chatFolder,
  newWorktree,
  setNewWorktree,
  readOnlyRun,
  setWorkingHost,
  continueHere,
  selectProject,
  addProject,
  moveChat,
  moveChatToFolder,
  composer,
  children,
}: Props) {
  const visible = composerVisibility(useComposerDisplay());
  const { shellMode, occupied, setShellMode } = composer;
  // The tray takes the row before calling onEdit. Keep it queued while Bash has a draft.
  const editInChat: Props["editQueued"] = item => {
    if (shellMode) setShellMode(false);
    editQueued(item);
  };
  const { selected, busy, loading } = session;
  const { ready, connected, plans, activeTurns, historyOnly } = runtime;
  const { projects, project } = projectState;
  const compactNotice = useCompactionNotice(selected?.id);
  const notice = visibleSlashNotice || compactNotice;
  const selectedPlan = selected ? plans[selected.id] : undefined;
  const folder = (path?: string | null) => (path ? path.split("/").filter(Boolean).at(-1) || path : "");
  return (
    <div
      className="composer-wrap"
      onSubmitCapture={event => {
        if (clearing) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onKeyDownCapture={event => {
        if (clearing && event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      {sideChat && selected?.id === sideChat.parentId && (
        <SideChat
          key={`${sideChat.parentId}:${sideChat.question?.kind === "recap" ? sideChat.question.id : "side"}`}
          parentId={sideChat.parentId}
          open={sideChat.open}
          {...(sideChat.question !== undefined ? { question: sideChat.question } : {})}
          onClose={() => {
            setSideChat(previous => (previous ? { ...previous, open: false } : null));
            focusComposer();
          }}
          onForward={answer => void send(`From the side chat:\n\n${answer}`)}
        />
      )}
      <ViewBoundary label="This panel" resetKey={panel}>
        {panel === "status" && (
          <SessionPanel
            rows={sessionRows}
            {...(selected ? { threadId: selected.id } : {})}
            onUsage={() => {
              setPanel(null);
              openSettings("usage");
            }}
            onClose={closePanel}
          />
        )}
        {panel === "review" && selected && (
          <ReviewPanel
            threadId={selected.id}
            onStart={target => void startReview(selected, target)}
            onClose={closePanel}
          />
        )}
        {panel === "diff" && selected && <DiffPanel threadId={selected.id} onClose={closePanel} />}
      </ViewBoundary>
      {notice && (
        <p
          key={notice}
          role="status"
          data-fast-notice={fastSuccess ? "" : undefined}
          onAnimationEnd={
            fastSuccess ? () => setSlashNotice(current => (current === slashNotice ? "" : current)) : undefined
          }
          className="mx-auto mb-2 w-full max-w-[var(--transcript-width,740px)] px-1 text-sm text-muted-foreground"
        >
          {notice}
        </p>
      )}
      {selected && selectedPlan && (
        <TaskList plan={selectedPlan} running={activeTurns[selected.id] === selectedPlan.turnId} />
      )}
      {!selected && (visible("environment") || visible("project")) && (
        <ComposerRow className="composer-tray" worktree={newWorktree}>
          {visible("environment") && (
            <EnvironmentMenu
              folder={chatFolder || null}
              disabled={!ready || busy}
              worktree={newWorktree}
              onWorktree={setNewWorktree}
            />
          )}
          {visible("project") && (
            <ProjectMenu
              variant="chip"
              projects={projects}
              selected={project}
              disabled={!ready || busy}
              onSelect={selectProject}
              onAdd={() => void addProject()}
            />
          )}
        </ComposerRow>
      )}
      <div className="composer-working" ref={setWorkingHost} />
      {selected && !selected.motherAgent && ready && !loading && (activeTurn || selected.status?.type !== "notLoaded") && (
        <div className="composer-background-dock">
          <BackgroundProcesses key={selected.id} threadId={selected.id} active={!!activeTurn} entries={entries} />
        </div>
      )}
      <AsyncQuestions
        pending={pending}
        busy={!ready || !connected || loading || busy || clearing}
        send={send}
      />
      <QueuedFollowUps
        {...(selected ? { threadId: selected.id } : {})}
        {...(activeTurn !== undefined ? { activeTurnId: activeTurn } : {})}
        sendDisabled={!ready || !connected || readOnlyRun || loading || clearing}
        onError={message => {
          if (session.selectedRef.current?.id === selected?.id) setError(message);
        }}
        onComplete={origin => {
          if (session.selectedRef.current?.id === selected?.id) restoreComposerFocus(origin);
        }}
        {...(shellMode && occupied ? {} : { onEdit: editInChat })}
      />
      <ComposerRow className="composer-frame">
        {readOnlyRun ? (
          <div
            className="mx-auto flex w-full max-w-[var(--transcript-width,740px)] flex-col gap-3 rounded-lg border p-4 text-sm text-muted-foreground"
            role="status"
          >
            <p>{selected?.desktopAccess?.reason ?? AGENT_RUN_NOTICE}</p>
            {selected?.desktopAccess?.canContinue && !activeTurn && selected.status?.type !== "active" && (
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                disabled={busy || !connected || loading}
                onClick={() => void continueHere(selected)}
              >
                Continue here
              </Button>
            )}
          </div>
        ) : (
          children
        )}
        <ComposerRow className="composer-meta">
          {visible("project") && selected && !selected.motherAgent && (
            <ProjectMenu
              variant="chip"
              label="Change folder"
              addLabel="Choose folder…"
              allowNone={false}
              projects={projects}
              disabled={!ready || !connected || readOnlyRun}
              selected={
                projects.find(item => item.cwd.replace(/\/+$/, "") === selected.cwd?.replace(/\/+$/, "")) ??
                (selected.cwd ? { id: `folder:${selected.cwd}`, name: folder(selected.cwd), cwd: selected.cwd } : null)
              }
              onSelect={moveChat}
              onAdd={() => void moveChatToFolder()}
            />
          )}
          {visible("branch") && selected?.cwd && !selected.motherAgent && (
            <BranchChip key={selected.id} threadId={selected.id} running={!!activeTurn} onNotice={setSlashNotice} />
          )}
          <span className="composer-hint">
            {clearing ? "You can type now. Send will be ready when the new chat opens." : selectedLiveError
              ? `Not following live (${selectedLiveError}); the chat refreshes every few seconds.`
              : selected && historyOnly[selected.id]
                ? "This agent is running in an earlier Elpis runtime. Its completed history will appear when it finishes."
                : ""}
          </span>
          <ElpisFeatures subagents={!selected?.motherAgent} />
        </ComposerRow>
      </ComposerRow>
    </div>
  );
}
