"use client";

import "@/components/observability-view.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Segmented, SettingsNotice } from "@/components/settings/rows";
import { Button } from "@/components/ui/button";
import { SearchField } from "@/components/ui/search-field";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "@/components/ui/combobox";
import { CodebaseProjectPicker, useCodebaseProject } from "@/components/codebase-project-picker";
import { ObservabilityStatus } from "@/components/observability-status";
import { ProjectLedger } from "@/components/project-ledger";
import { SmartPruneLog } from "@/components/smart-prune-log";
import { followReportAppearance } from "@/lib/report-appearance";
import { api, title, type Thread } from "@/lib/api";

const recency = (chat: Thread) => chat.recencyAt ?? chat.updatedAt ?? chat.createdAt ?? 0;
type Health = {
  branch: string | null;
  uncommitted: number;
  worktrees: number;
  unmerged: { local: number; remote: number };
  stashes: number;
};
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** The chat's project, as the project board counts its loose ends (5 Nov, Masih: "in our dashboard ... give us those
 * numbers too"). A folder outside Git shows nothing. */
function ProjectHealth({ threadId }: { threadId: string }) {
  const [health, setHealth] = useState<Health | null>(null);
  useEffect(() => {
    let live = true;
    setHealth(null);
    api<Health>(`/threads/${encodeURIComponent(threadId)}/git?view=health`).then(
      value => {
        if (live && typeof value?.uncommitted === "number") setHealth(value);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [threadId]);
  if (!health) return null;
  return (
    <dl className="observability-health" aria-label="Project">
      {health.branch && (
        <div>
          <dt>Branch</dt>
          <dd>{health.branch}</dd>
        </div>
      )}
      <div>
        <dt>Uncommitted</dt>
        <dd>{plural(health.uncommitted, "file")}</dd>
      </div>
      <div>
        <dt>Worktrees</dt>
        <dd>{health.worktrees}</dd>
      </div>
      <div>
        <dt>Unmerged branches</dt>
        <dd>
          {health.unmerged.local} here · {health.unmerged.remote} on GitHub
        </dd>
      </div>
      <div>
        <dt>Stashes</dt>
        <dd>{health.stashes}</dd>
      </div>
    </dl>
  );
}

// Adapt the desktop copy only. The terminal dashboard uses the same standalone
// bundle and continues to follow the system theme.
function TrajectoryFrame({ threadId }: { threadId: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    let stop: (() => void) | undefined;
    const attach = () => {
      stop?.();
      const report = element.contentDocument;
      if (!report || report.location.pathname !== "/trajectory/index.html") {
        element.style.removeProperty("visibility");
        return;
      }
      stop = followReportAppearance(report);
      const sheet = report.createElement("link");
      sheet.rel = "stylesheet";
      sheet.href = "/trajectory-appearance.css";
      sheet.onload = sheet.onerror = () => element.style.removeProperty("visibility");
      report.head.append(sheet);
    };
    // A cold load must not flash the standalone white canvas in a dark workspace.
    element.style.visibility = "hidden";
    element.addEventListener("load", attach);
    return () => {
      element.removeEventListener("load", attach);
      stop?.();
    };
  }, []);
  return <iframe ref={frame} title="Trajectory" src={`/trajectory/index.html?thread=${encodeURIComponent(threadId)}`} />;
}

function ChatPicker({
  chats,
  picked,
  setPicked,
}: {
  chats: Thread[];
  picked: string | undefined;
  setPicked: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const rows = [...chats].filter(chat => !chat.parentThreadId).sort((a, b) => recency(b) - recency(a));
  const current = chats.find(chat => chat.id === picked) ?? null;
  const currentTitle = current ? title(current) : undefined;
  return (
    <Combobox
      items={rows}
      value={current}
      inputValue={query}
      onInputValueChange={setQuery}
      itemToStringLabel={(chat: Thread) => title(chat)}
      itemToStringValue={(chat: Thread) => chat.id}
      onValueChange={chat => {
        if (chat) {
          setPicked(chat.id);
          setQuery("");
        }
      }}
    >
      <ComboboxTrigger
        role="combobox"
        aria-label="Chat"
        className="observability-chat hud-cut"
        title={currentTitle}
      >
        <span className="truncate" dir="auto" title={currentTitle}>
          {currentTitle ?? (picked ? "Chat" : "Choose a chat")}
        </span>
        <ChevronDown size={16} />
      </ComboboxTrigger>
      <ComboboxContent className="observability-chat-menu">
        <SearchField variant="bare">
          <ComboboxInput aria-label="Search chats" placeholder="Search chats…" autoFocus />
        </SearchField>
        <ComboboxEmpty>No chat matches.</ComboboxEmpty>
        <ComboboxList>
          {(chat: Thread) => (
            <ComboboxItem key={chat.id} value={chat} data-thread-id={chat.id}>
              <span className="truncate pr-6" dir="auto" title={title(chat)}>{title(chat)}</span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

/** Observability is the TUI's /dashboard page (apps/elpis-trajectory, DeepSeek Harness's Trajectory tab), served by the
 * bridge with a chat's rollout (5 Nov, Masih: "it already was there", A132, R33). It opens on the selected chat; its
 * Chat menu names the chat shown and picks any other, newest first (5 Nov: "observability doesn't show which session it's
 * observing! I can't pick?"). */
export function ObservabilityView({
  threadId, chats, ledgerOnly = false,
}: { threadId?: string; chats: Thread[]; ledgerOnly?: boolean }) {
  const [picked, setPicked] = useState(threadId);
  // Trajectory shows what the chat did; Codebase shows the project it works in (11 Nov, Masih: "see that to the end").
  const [tab, setPage] = useState<"trajectory" | "codebase" | "prune">("trajectory");
  useEffect(() => {
    if (threadId) setPicked(threadId);
  }, [threadId]);
  const page = ledgerOnly ? "ledger" : tab;
  const projectPage = page === "ledger" || page === "codebase";
  const codebase = useCodebaseProject(picked, projectPage, ledgerOnly ? "ledger" : "codebase");
  const addRepository = page === "codebase" && typeof window !== "undefined" ? window.elpisDesktop?.addCodebaseRepository : undefined;
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState("");
  async function pickRepository() {
    if (!addRepository || adding) return;
    setAdding(true);
    setAddError("");
    try {
      const selected = await addRepository();
      if (selected) codebase.include(selected);
    } catch (error) {
      const message = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "";
      setAddError(message || "Could not add this repository. Try again.");
    } finally {
      setAdding(false);
    }
  }
  return (
    <div
      className="observability"
      data-view={ledgerOnly ? "ledger" : "observability"}
      data-observation={page}
      aria-label={ledgerOnly ? "Ledger" : "Observability"}
    >
      <div className="section-toolbar observability-bar">
        {ledgerOnly ? <span>Project</span> : <Segmented
          label="Observability page"
          value={tab}
          onChange={setPage}
          options={[
            { value: "trajectory", label: "Trajectory" },
            { value: "codebase", label: "Codebase" },
            { value: "prune", label: "Smart Prune" },
          ]}
        />}
        {page === "trajectory" && <ChatPicker chats={chats} picked={picked} setPicked={setPicked} />}
        {page === "trajectory" && picked && <ProjectHealth threadId={picked} />}
        {ledgerOnly && (codebase.root || (!codebase.loading && !codebase.failed)) && (
          <CodebaseProjectPicker projects={codebase.projects} root={codebase.root} onChoose={codebase.choose} />
        )}
        {page === "codebase" && (
          <div className="observability-repositories">
            {(codebase.root || (!codebase.loading && !codebase.failed)) && (
              <CodebaseProjectPicker projects={codebase.projects} root={codebase.root} onChoose={root => {
                setAddError("");
                codebase.choose(root);
              }} />
            )}
            {addRepository && <Button variant="outline" size="sm" onClick={() => void pickRepository()}
              disabled={adding} disabledReason="Choosing a repository…" aria-busy={adding}
              aria-label="Add repository" title="Choose a local Git repository">
              {adding ? "Choosing…" : "Add repository"}
            </Button>}
          </div>
        )}
      </div>
      {page === "codebase" && addError && <SettingsNotice tone="alert">{addError}</SettingsNotice>}
      {projectPage && codebase.root && codebase.failed && <SettingsNotice tone="alert">
        Could not refresh the project list. Showing the previous list.{" "}
        <Button variant="outline" onClick={codebase.refresh}>Retry</Button>
      </SettingsNotice>}
      {page === "prune" && <SmartPruneLog />}
      {projectPage && (
        codebase.root ? (
          ledgerOnly ? (
            <ProjectLedger key={codebase.root} root={codebase.root} />
          ) : (
            <iframe key={page + codebase.root} title="Codebase"
              src={`/codebase/report.html?root=${encodeURIComponent(codebase.root)}`} />
          )
        ) : codebase.loading ? <ObservabilityStatus>Loading projects…</ObservabilityStatus> : codebase.failed ? (
          <SettingsNotice tone="alert">
            Could not load projects.{" "}
            <Button variant="outline" onClick={codebase.refresh}>Retry</Button>
          </SettingsNotice>
        ) : (
          <SettingsNotice>
            {addRepository ? "Add a local Git repository to see its code and history." : picked
              ? "This chat's folder is not a Git project, and none of your chats works in one yet."
              : "None of your chats works in a Git project yet."}
          </SettingsNotice>
        )
      )}
      {page === "trajectory" && (
        picked ? (
          <TrajectoryFrame key={picked} threadId={picked} />
        ) : (
          <SettingsNotice>Choose a chat to see its trajectory or its project.</SettingsNotice>
        )
      )}
    </div>
  );
}
