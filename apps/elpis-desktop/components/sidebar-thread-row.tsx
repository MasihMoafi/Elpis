import type React from "react";
import { Bookmark, ChevronRight } from "lucide-react";
import { AgentIdentity, chatIdentity, type agentColourSlots } from "@/components/agent-identity";
import { ReorderItem, type useReorder } from "@/components/reorder";
import { ThreadActions } from "@/components/thread-actions";
import { Button } from "@/components/ui/button";
import { WorkingMark } from "@/components/working-mark";
import { ImprovementMark } from "@/components/improvement-activity";
import { agentState, attentionLine, stateLabels } from "@/lib/agents";
import { modelLogo } from "@/lib/model-logos";
import { isAgent, isAgentRun, taskOf, title, type Thread } from "@/lib/api";
import { chatOrigin, originLabel } from "@/lib/love-activity";
import type { useLoveActivity } from "@/lib/use-love-activity";
import type { useRuntimeState } from "@/lib/use-runtime-state";
import type { useChatAttention } from "@/lib/use-sidebar-state";
import type { useSidebarThreads } from "@/lib/use-sidebar-threads";
import { WORKFLOW_COLOURS, runSummary, type WorkflowRun } from "@/lib/workflow-identity";
import type { View } from "@/lib/workspace-types";

type ThreadProps = React.ComponentProps<typeof ThreadActions>;
type Setter<T> = React.Dispatch<React.SetStateAction<T>>;
type Inputs = {
  model: ReturnType<typeof useSidebarThreads>;
  runtime: ReturnType<typeof useRuntimeState>;
  loveActivity: ReturnType<typeof useLoveActivity>;
  attention: ReturnType<typeof useChatAttention>["attention"];
  threads: Thread[];
  selected: Thread | null;
  view: View;
  waitingIds: Set<string>;
  pins: string[];
  bookmarks: string[];
  marked: string[];
  childCursors: Record<string, string | null>;
  searchTerm: string;
  colorfulChats: boolean;
  agentColours: ReturnType<typeof agentColourSlots>;
  setExpanded: Setter<Record<string, boolean>>;
  checkedChildren: React.RefObject<Set<string>>;
  loadChildren: (id: string, cursor?: string, expand?: boolean) => Promise<void>;
  chatReorder: ReturnType<typeof useReorder>;
  desktop: boolean;
  hasTerminal: boolean;
  pane: boolean;
  windowAvailable: boolean;
  find: (id?: string | null) => Thread | undefined;
  deleteChats: (ids: string[], focusAt?: number) => void;
  renameDisplayedThread: (thread: Thread, name: string, runId?: string) => Promise<void>;
  archiveChats: (chats: Thread[]) => void;
  togglePin: (thread: Thread) => void;
  toggleBookmark: (thread: Thread) => void;
  openInTui: (thread: Thread) => void;
  openSplit: (thread: Thread) => void;
  openSessionWindow: (thread?: Thread) => void;
  organizationActions: (
    thread: Thread,
  ) => Pick<ThreadProps, "projectDestinations" | "onNewProject" | "parentDestinations" | "onTakeOut">;
  attentionFor: (id: string) => NonNullable<ThreadProps["attention"]>;
  chatsOf: (ids: string[]) => Thread[];
  movingIds: (id: string) => string[];
  prefetchThread: (thread: Thread) => void;
  openInNewTab: (thread: Thread) => void;
  clickRow: (thread: Thread, event: React.MouseEvent<HTMLButtonElement>, onOpen?: () => void) => void;
};

// User chat previews contain the first prompt. Worker previews may contain private setup instructions.
function chatHint(thread: Thread, name: string, parent: string | null) {
  const text = isAgent(thread) || isAgentRun(thread)
    ? thread.workflowTaskTitle || taskOf(thread)
    : thread.preview;
  const prompt = text?.replace(/\s+/g, " ").trim();
  const hint = prompt && prompt !== name ? (prompt.length > 240 ? prompt.slice(0, 239).trimEnd() + "…" : prompt) : "";
  return [hint, parent].filter(Boolean).join(" · ") || undefined;
}

export function createSidebarThreadRow({
  model,
  runtime,
  loveActivity,
  attention,
  threads,
  selected,
  view,
  waitingIds,
  pins,
  bookmarks,
  marked,
  childCursors,
  searchTerm,
  agentColours,
  colorfulChats,
  setExpanded,
  checkedChildren,
  loadChildren,
  chatReorder,
  desktop,
  hasTerminal,
  pane,
  windowAvailable,
  find,
  deleteChats,
  renameDisplayedThread,
  archiveChats,
  togglePin,
  toggleBookmark,
  openInTui,
  openSplit,
  openSessionWindow,
  organizationActions,
  attentionFor,
  chatsOf,
  prefetchThread,
  openInNewTab,
  clickRow,
}: Inputs) {
  const {
    workflowRoots,
    workflowCatalog,
    sidebarTitle,
    workflowOpen,
    branchOpen,
    workflowChild,
    unreadIds,
    workflowSteps,
    ordinaryThreads,
    agentParents,
    displayParentIds,
  } = model;
  const { approvals } = runtime;
  /** `inOrigin`: the row sits in the group named for its origin, so the origin is not written again beside its title. */
  function threadRow(thread: Thread, depth = 0, inOrigin = false, recordedRun?: WorkflowRun) {
    const run = recordedRun ?? workflowRoots.get(thread.id),
      identity = run ? workflowCatalog.identities[run.id] : undefined,
      savedName = identity?.name ?? sidebarTitle(thread),
      name = identity?.name ?? model.displayTitle(thread, savedName);
    const active = selected?.id === thread.id && view === "chat" && (!run || model.selectedWorkflow?.id === run.id);
    const expandId = run ? `workflow:${run.id}` : thread.id,
      open = run ? workflowOpen(run) : branchOpen(thread.id);
    const state = run
        ? run.status === "running" ||
          threads.some(child => workflowChild(child, run) && child.status?.type === "active")
          ? "working"
          : run.status === "failed"
            ? "error"
            : workflowRoots.get(thread.id)?.id === run.id && unreadIds.has(thread.id)
              ? "unread"
              : "idle"
        : agentState(thread, waitingIds, unreadIds),
      pinned = pins.includes(thread.id),
      bookmarked = bookmarks.includes(thread.id);
    const origin = workflowSteps.has(thread.id) ? null : chatOrigin(thread, loveActivity.threads);
    const runParent = find(thread.parentThreadId);
    const parentLabel =
      isAgentRun(thread) && thread.parentThreadId && !workflowSteps.has(thread.id)
        ? `from ${runParent ? title(runParent) : "parent conversation"}`
        : null;
    const subtitle = attentionLine(
      approvals.find(approval => (approval.params.threadId ?? approval.ownerThreadId) === thread.id),
      !!attention.plans[thread.id],
    );
    const hasAgents =
      (run ? ordinaryThreads.some(child => workflowChild(child, run)) : agentParents.has(thread.id)) ||
      !!childCursors[thread.id];
    const canExpandAgents = !searchTerm && hasAgents,
      branchName = displayParentIds.has(thread.id) ? "chats" : "agents";
    const selection = marked.length > 1 && marked.includes(thread.id) ? chatsOf(marked) : undefined;
    const colourSlot = agentColours.get(thread.id),
      role = run ? runSummary(run) : undefined;
    const rowModel = run ? null : thread.model,
      provider = run ? null : thread.modelProvider;
    const maker = depth > 0 && (modelLogo(rowModel) ?? modelLogo(provider));
    const providerIcon = maker
      ? <img className={maker.mono ? "model-logo mono" : "model-logo"} src={maker.src} alt={maker.label} />
      : null;
    const actions = attentionFor(thread.id);
    const dotLabel = state === "unread" ? "Unread response. Mark as read" : "Read. Mark as unread";
    const statusIndicator = state === "unread" || state === "idle" ? (
      <Button
        variant="surface"
        type="button"
        data-slot="thread-dot"
        className={`grid size-full cursor-pointer place-items-center border-0 bg-transparent p-0${state === "unread" ? " conversation-status" : ""}`}
        data-state={state}
        aria-label={dotLabel}
        title={dotLabel}
        onClick={actions.onToggleRead}
      >
        <span aria-hidden="true" className="thread-dot" data-state={state} />
      </Button>
    ) : (
      <span
        className="thread-dot conversation-status"
        role="img"
        data-state={state}
        aria-label={stateLabels[state]}
        title={state === "working" ? undefined : stateLabels[state]}
      >
        {state === "working" && <WorkingMark threadId={thread.id} animatedEdges={false} />}
      </span>
    );
    return (
      <ThreadActions
        key={thread.id}
        thread={{ ...thread, name: savedName }}
        onRequestDelete={() => deleteChats(marked.includes(thread.id) ? marked : [thread.id])}
        onRename={(thread, name) => renameDisplayedThread(thread, name, identity?.id)}
        onArchive={archiveChats}
        pinned={pinned}
        onPin={togglePin}
        {...(hasTerminal ? { onOpenInTui: openInTui } : {})}
        {...(!pane ? { onOpenSplit: openSplit } : {})}
        {...(windowAvailable ? { onOpenWindow: openSessionWindow } : {})}
        bookmarked={bookmarked}
        onBookmark={toggleBookmark}
        {...(identity ? { renameDescription: "The workflow name is saved on this device." } : {})}
        {...organizationActions(thread)}
        attention={actions}
        {...(selection ? { selection } : {})}
        area={
          <ReorderItem
            reorder={chatReorder}
            itemId={thread.id}
            enabled={!searchTerm}
            render={
              <div
                className={`thread-row${origin === "Love Spot" ? " love-chat accent-scope" : ""}${depth ? " child" : ""}${active ? " active" : ""}${marked.includes(thread.id) ? " selected" : ""}`}
                data-thread-id={thread.id}
                data-workflow-run={run?.id}
                data-depth={depth}
              />
            }
          />
        }
      >
        {menu => (
          <>
            {canExpandAgents && (
              <Button
                variant="ghost"
                size="icon-xs"
                className="thread-disclosure"
                aria-label={`${open ? "Collapse" : "Expand"} ${branchName} in ${name}`}
                aria-expanded={!!open}
                title={`${open ? "Collapse" : "Expand"} ${branchName} in ${name}`}
                onClick={() => {
                  if (open) setExpanded(previous => ({ ...previous, [expandId]: false }));
                  else {
                    setExpanded(previous => ({ ...previous, [expandId]: true }));
                    if (!checkedChildren.current.has(thread.id)) void loadChildren(thread.id, undefined, false);
                  }
                }}
              >
                <ChevronRight size={14} className={open ? "rotate-90" : undefined} />
              </Button>
            )}
            <span className="conversation-state-slot">
              {providerIcon ?? statusIndicator}
            </span>
            <Button
              variant="surface"
              data-slot="chat-row"
              aria-description={thread.forkedFromId ? "Continued agent chat" : undefined}
              className="thread-link"
              data-conversation-colour={colorfulChats ? WORKFLOW_COLOURS[chatIdentity(thread.id).colour % WORKFLOW_COLOURS.length] : undefined}
              onPointerEnter={() => prefetchThread(thread)}
              onFocus={() => prefetchThread(thread)}
              onMouseDown={event => {
                if (event.shiftKey || event.button === 1) event.preventDefault();
              }}
              onAuxClick={event => {
                if (event.button === 1 && desktop) {
                  event.preventDefault();
                  openInNewTab(thread);
                }
              }}
              onClick={event => clickRow(thread, event, () => model.setOpenedRunId(run?.id))}
              title={chatHint(thread, name, depth ? parentLabel : null)}
            >
              <ImprovementMark threadId={thread.id} />
              <>
                {isAgent(thread) || workflowSteps.has(thread.id) || run ? (
                  <AgentIdentity
                    compact
                    subagent={!run && isAgent(thread)}
                    metadataInTitle={depth > 0 && !run}
                    id={thread.id}
                    {...(colourSlot !== undefined ? { colourSlot } : {})}
                    name={name}
                    nameClassName="thread-title"
                    {...(rowModel !== undefined ? { model: rowModel } : {})}
                    {...(provider !== undefined ? { provider } : {})}
                    {...(role !== undefined ? { role } : {})}
                  />
                ) : (
                  <span className="thread-title" title={thread.preview?.trim() === name ? name : undefined}>
                    {name}
                  </span>
                )}
              </>
              {!depth && parentLabel && (
                <span className="text-xs text-muted-foreground" title={parentLabel}>
                  {parentLabel}
                </span>
              )}
              {subtitle && (
                <span className="thread-subtitle" title={subtitle}>
                  {subtitle}
                </span>
              )}
              {originLabel(origin, name) && !inOrigin && (
                <span className="thread-nickname thread-origin" data-origin={origin}>
                  {origin}
                </span>
              )}
            </Button>
            {providerIcon && (
              <span className="conversation-activity-slot">{statusIndicator}</span>
            )}
            {bookmarked && (
              <span className="thread-bookmark" role="img" aria-label="Bookmarked" title="Bookmarked">
                <Bookmark size={13} fill="currentColor" aria-hidden="true" />
              </span>
            )}
            {menu}
          </>
        )}
      </ThreadActions>
    );
  }
  return threadRow;
}
