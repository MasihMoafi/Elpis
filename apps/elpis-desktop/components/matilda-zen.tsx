"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { agentState } from "@/lib/agents";
import { title, type Thread } from "@/lib/api";
import { savePreferences } from "@/lib/preferences";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { WorkspaceController } from "@/components/use-workspace-controller";

type Entry = { thread: Thread; reason: string };
type Digest = { decisions: Entry[]; replies: Entry[]; open: (thread: Thread) => void };
const Zen = createContext<Digest | null | undefined>(undefined);
export const useZen = () => useContext(Zen);

// The chat list owns read state and pending requests. Opening Matilda never marks a source chat read.
export function MatildaZen({ workspace, children }: { workspace: WorkspaceController; children: ReactNode }) {
  const { preferences, threads, attention, waitingIds, openThread } = workspace;
  const digest = useMemo(() => {
    if (!preferences.zenMode) return null;
    const decisions: Entry[] = [], replies: Entry[] = [];
    const unread = new Set(attention.unread);
    for (const thread of threads) {
      const state = agentState(thread, waitingIds, unread);
      if (state === "waiting") decisions.push({ thread, reason: "Needs input" });
      else if (state === "error") decisions.push({ thread, reason: "Error" });
      else if (attention.plans[thread.id]) decisions.push({ thread, reason: "Review plan" });
      else if (state === "unread") replies.push({ thread, reason: "New reply" });
    }
    return { decisions, replies, open: (thread: Thread) => void openThread(thread) };
  }, [preferences.zenMode, threads, attention, waitingIds, openThread]);
  return <Zen.Provider value={digest}>{children}</Zen.Provider>;
}

export function ZenToggle() {
  const zen = useZen();
  if (zen === undefined) return null;
  return (
    <label className="me-auto flex items-center gap-2 text-muted-foreground" title="Collect routine replies here">
      <Switch aria-label="Zen mode" checked={!!zen} onCheckedChange={zenMode => savePreferences({ zenMode })} />
      Zen
    </label>
  );
}

export function ZenDigest({ close }: { close: () => void }) {
  const zen = useZen();
  const [expanded, setExpanded] = useState(false);
  if (!zen) return null;
  const row = ({ thread, reason }: Entry) => (
    <Button
      key={thread.id}
      variant="ghost"
      size="content"
      className="flex w-full min-w-0 justify-between gap-2 px-2 py-1 text-start"
      title={title(thread)}
      onClick={() => { zen.open(thread); close(); }}
    >
      <span className="truncate">{title(thread)}</span>
      <span className="shrink-0 text-muted-foreground">{reason}</span>
    </Button>
  );
  return (
    <section aria-label="Zen inbox" className="max-h-36 shrink-0 overflow-auto overscroll-contain border-b border-border py-1">
      <p className="px-2 font-medium">
        {zen.decisions.length ? `Needs your attention · ${zen.decisions.length}` : "Nothing needs your attention"}
      </p>
      {zen.decisions.map(row)}
      {!!zen.replies.length && (
        <>
          <Button
            variant="ghost"
            size="content"
            className="gap-1 px-2 py-1 text-muted-foreground"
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
