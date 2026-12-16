"use client";

import "@/components/observability-view.css";
import { useEffect, useState } from "react";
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
import { ProjectLedger } from "@/components/project-ledger";
import { SmartPruneLog } from "@/components/smart-prune-log";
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
  const [page, setPage] = useState<"trajectory" | "codebase" | "ledger" | "prune">(ledgerOnly ? "ledger" : "trajectory");
  useEffect(() => {
    if (threadId) setPicked(threadId);
  }, [threadId]);
  const projectPage = page === "codebase" || page === "ledger";
  const codebase = useCodebaseProject(picked, projectPage, ledgerOnly, page === "ledger");
  useEffect(() => {
    const show = () => setPage("ledger");
    window.addEventListener("elpis:project-ledger", show);
    return () => window.removeEventListener("elpis:project-ledger", show);
  }, []);
  return (
    <div
      className="observability"
      data-view={ledgerOnly ? "ledger" : "observability"}
      aria-label={ledgerOnly ? "Ledger" : "Observability"}
    >
      <div className="section-toolbar observability-bar">
        {ledgerOnly ? <span>Project</span> : <Segmented
          label="Observability page"
          value={page}
          onChange={setPage}
          options={[
            { value: "trajectory", label: "Trajectory" },
            { value: "codebase", label: "Codebase" },
            { value: "ledger", label: "Ledger" },
            { value: "prune", label: "Smart Prune" },
          ]}
        />}
        {page === "trajectory" && <ChatPicker chats={chats} picked={picked} setPicked={setPicked} />}
        {page === "trajectory" && picked && <ProjectHealth threadId={picked} />}
        {projectPage && (codebase.root || (!codebase.loading && !codebase.failed)) && (
          <CodebaseProjectPicker projects={codebase.projects} root={codebase.root} onChoose={codebase.choose} />
        )}
      </div>
      {projectPage && codebase.root && codebase.failed && <SettingsNotice tone="alert">
        Could not refresh the project list. Showing the previous list.{" "}
        <Button variant="outline" onClick={codebase.refresh}>Retry</Button>
      </SettingsNotice>}
      {page === "prune" && <SmartPruneLog />}
      {projectPage && (
        codebase.root ? (
          page === "ledger" ? (
            <ProjectLedger key={codebase.root} root={codebase.root} />
          ) : (
            <iframe key={page + codebase.root} title="Codebase"
              src={`/codebase/report.html?root=${encodeURIComponent(codebase.root)}`} />
          )
        ) : codebase.loading ? <SettingsNotice>Loading projects…</SettingsNotice> : codebase.failed ? (
          <SettingsNotice tone="alert">
            Could not load projects.{" "}
            <Button variant="outline" onClick={codebase.refresh}>Retry</Button>
          </SettingsNotice>
        ) : (
          <SettingsNotice>
            {picked
              ? "This chat's folder is not a Git project, and none of your chats works in one yet."
              : "None of your chats works in a Git project yet."}
          </SettingsNotice>
        )
      )}
      {page === "trajectory" && (
        picked ? (
          <iframe key={picked} title="Trajectory" src={`/trajectory/index.html?thread=${encodeURIComponent(picked)}`} />
        ) : (
          <SettingsNotice>Choose a chat to see its trajectory or its project.</SettingsNotice>
        )
      )}
    </div>
  );
}
