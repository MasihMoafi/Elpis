"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { agentState } from "@/lib/agents";
import { title, type Thread } from "@/lib/api";
import { workflowBlockers, type WorkflowBlocker } from "@/lib/workflow-blockers";
import { savePreferences } from "@/lib/preferences";
import { ChatIcon, ZenLeaf } from "@/components/elpis-icons";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenuGroup, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Tooltip } from "@/components/ui/tooltip";
import type { WorkspaceController } from "@/components/use-workspace-controller";

type Entry = { thread: Thread; reason: string; blocker?: WorkflowBlocker | undefined };
type Digest = {
  listed: ReadonlyMap<string, Thread>;
  enabled: boolean;
  decisions: Entry[];
  blocked: Entry[];
  replies: Entry[];
  open: (entry: Pick<Entry, "thread" | "blocker">) => void;
};
const Zen = createContext<Digest | undefined>(undefined);
export function useZen() {
  const digest = useContext(Zen);
  return digest?.enabled ? digest : undefined;
}

// The chat list owns read state and pending requests. Opening Matilda never marks a source chat read.
export function MatildaZen({ workspace, children }: { workspace: WorkspaceController; children: ReactNode }) {
  const { preferences, sidebarModel, attention, attentionOp, waitingIds, openThread } = workspace;
  const { workflowRuns, sidebarThreads, setOpenedRunId } = sidebarModel;
  const quiet = workspace.zen.active || preferences.zenMode;
  const chatId = workspace.view === "chat" ? workspace.selected?.id ?? null : null;
  useEffect(() => {
    window.elpisDesktop?.setZenFocus?.(workspace.zen.active, chatId);
  }, [workspace.zen.active, chatId]);
  const blockers = useMemo(() => workflowBlockers(workflowRuns), [workflowRuns]);
  const digest = useMemo(() => {
    const decisions: Entry[] = [], blocked: Entry[] = [], replies: Entry[] = [];
    const unread = new Set(attention.unread), goals = new Set(attention.blocked);
    const listed = new Map(sidebarThreads.map(thread => [thread.id, thread]));
    const work = new Map<string, WorkflowBlocker>();
    for (const blocker of blockers.values()) {
      const id = listed.has(blocker.source) ? blocker.source : blocker.root;
      if (!work.has(id)) work.set(id, blocker);
    }
    for (const thread of listed.values()) {
      const state = agentState(thread, waitingIds, unread);
      const blocker = work.get(thread.id);
      if (state === "waiting") decisions.push({ thread, reason: "Needs input", blocker });
      else if (attention.plans[thread.id]) decisions.push({ thread, reason: "Review plan", blocker });
      else if (goals.has(thread.id)) {
        const group = attention.seenGoals?.includes(thread.id) ? blocked : decisions;
        group.push({ thread, reason: "Goal blocked", blocker });
      } else if (blocker) blocked.push({ thread, reason: blocker.reason, blocker });
      else if (state === "error") blocked.push({ thread, reason: "Error" });
      else if (!quiet && state === "unread") replies.push({ thread, reason: "New reply" });
    }
    const open: Digest["open"] = ({ thread, blocker }) => {
      if (goals.has(thread.id)) attentionOp({ kind: "seeGoal", id: thread.id });
      if (blocker && thread.id === blocker.root) setOpenedRunId(blocker.runId);
      void openThread(thread);
    };
    return { listed, enabled: quiet, decisions, blocked, replies, open };
  }, [quiet, sidebarThreads, attention, attentionOp, waitingIds, openThread, blockers, setOpenedRunId]);
  return <Zen.Provider value={digest}>{children}</Zen.Provider>;
}

export function NoticeSource({ source, close, children }: {
  source: string | undefined;
  close: (() => void) | undefined;
  children: ReactElement;
}) {
  const zen = useContext(Zen);
  const thread = source && zen?.listed.get(source);
  if (!zen || !thread || !close) return children;
  const name = title({ ...thread, preview: "" });
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={children}
        role="group"
        aria-label="Notice actions"
        aria-haspopup="menu"
        aria-keyshortcuts="Shift+F10"
        tabIndex={0}
      />
      <ContextMenuContent data-matilda-notice-menu="" aria-label="Notice actions">
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={() => { zen.open({ thread }); close(); }}>
            <ChatIcon />
            <span className="shrink-0">Open source chat</span>
            <bdi className="truncate">{name}</bdi>
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function ZenToggle() {
  const zen = useContext(Zen);
  if (!zen) return null;
  return (
    <Tooltip content={zen.enabled ? "Turn off Zen" : "Turn on Zen"} detail="Hide routine updates and keep requests for your attention visible">
      <Button
        type="button"
        role="switch"
        aria-label="Zen mode"
        aria-checked={zen.enabled}
        variant={zen.enabled ? "secondary" : "ghost"}
        size="icon-sm"
        onClick={() => savePreferences({ zenMode: !zen.enabled })}
      >
        <ZenLeaf enabled={zen.enabled} />
      </Button>
    </Tooltip>
  );
}

export function ZenDigest({ close }: { close: () => void }) {
  const zen = useContext(Zen);
  const [expanded, setExpanded] = useState(false);
  if (!zen || (!zen.decisions.length && !zen.blocked.length && !zen.replies.length)) return null;
  const row = (entry: Entry) => {
    const { thread, reason, blocker } = entry;
    // The mini chat may show the saved chat name, never a fallback message preview.
    const name = title({ ...thread, preview: "" });
    return (
      <Button
        key={thread.id}
        variant="ghost"
        size="content"
        className="flex w-full min-w-0 shrink-0 flex-col items-stretch gap-1 px-2 py-1 text-start"
        onClick={() => { zen.open(entry); close(); }}
      >
        <span className="sr-only">Open source chat</span>
        <span className="flex min-w-0 items-center gap-2">
          <bdi className="truncate">{name}</bdi>
          <span className="ms-auto shrink-0 text-muted-foreground">{reason}</span>
          <ChatIcon aria-hidden="true" />
        </span>
        {blocker && (
          <span className="flex min-w-0 flex-col text-muted-foreground">
            {blocker.task !== name && <bdi className="truncate">{blocker.task}</bdi>}
            <span className="whitespace-normal">
              {blocker.attempts ? (blocker.attempts === 1 ? "1 attempt" : `${blocker.attempts} attempts`) : "No attempts recorded"}
              {" · "}
              {blocker.evidence ? (blocker.evidence === 1 ? "1 evidence item" : `${blocker.evidence} evidence items`) : "No evidence recorded"}
            </span>
          </span>
        )}
      </Button>
    );
  };
  return (
    <section aria-label="Zen inbox" className="matilda-mini-inbox">
      {!!zen.decisions.length && <p className="font-medium">Needs your attention · {zen.decisions.length}</p>}
      {zen.decisions.map(row)}
      {!!zen.blocked.length && <p className="font-medium">Blocked work · {zen.blocked.length}</p>}
      {zen.blocked.map(row)}
      {!!zen.replies.length && (
        <>
          <Button
            variant="ghost"
            size="content"
            className="justify-start gap-2 px-2 py-1 text-muted-foreground"
            aria-expanded={expanded}
            onClick={() => setExpanded(value => !value)}
          >
            <ChevronRight size={14} className={expanded ? "rotate-90" : undefined} />
            {zen.replies.length === 1 ? "1 chat with new replies" : `${zen.replies.length} chats with new replies`}
          </Button>
          {expanded && zen.replies.map(row)}
        </>
      )}
    </section>
  );
}
