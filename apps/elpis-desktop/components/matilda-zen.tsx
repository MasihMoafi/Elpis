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
type Digest = { enabled: boolean; decisions: Entry[]; replies: Entry[]; open: (thread: Thread) => void };
const Zen = createContext<Digest | undefined>(undefined);
// The pin suppresses sidebar nudges only while Zen is enabled.
export function useZen() {
  const digest = useContext(Zen);
  return digest?.enabled ? digest : undefined;
}

// The chat list owns read state and pending requests. Opening Matilda never marks a source chat read.
export function MatildaZen({ workspace, children }: { workspace: WorkspaceController; children: ReactNode }) {
  const { preferences, threads, attention, waitingIds, openThread } = workspace;
  const digest = useMemo(() => {
    const decisions: Entry[] = [], replies: Entry[] = [];
    const unread = new Set(attention.unread);
    for (const thread of threads) {
      const state = agentState(thread, waitingIds, unread);
      if (state === "waiting") decisions.push({ thread, reason: "Needs input" });
      else if (state === "error") decisions.push({ thread, reason: "Error" });
      else if (attention.plans[thread.id]) decisions.push({ thread, reason: "Review plan" });
      else if (!preferences.zenMode && state === "unread") replies.push({ thread, reason: "New reply" });
    }
    return { enabled: preferences.zenMode, decisions, replies, open: (thread: Thread) => void openThread(thread) };
  }, [preferences.zenMode, threads, attention, waitingIds, openThread]);
  return <Zen.Provider value={digest}>{children}</Zen.Provider>;
}

export function ZenToggle() {
  const zen = useContext(Zen);
  if (zen === undefined) return null;
  return (
    <label className="me-auto flex items-center gap-2 text-muted-foreground" title="Hide routine updates and keep requests for your attention visible">
      <Switch aria-label="Zen mode" checked={zen.enabled} onCheckedChange={zenMode => savePreferences({ zenMode })} />
      Zen
    </label>
  );
}

export function ZenDigest({ close }: { close: () => void }) {
  const zen = useContext(Zen);
  const [expanded, setExpanded] = useState(false);
  if (!zen || (!zen.decisions.length && !zen.replies.length)) return null;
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
    <section aria-label="Zen inbox" className="matilda-mini-inbox">
      {!!zen.decisions.length && <p className="font-medium">Needs your attention · {zen.decisions.length}</p>}
      {zen.decisions.map(row)}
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
