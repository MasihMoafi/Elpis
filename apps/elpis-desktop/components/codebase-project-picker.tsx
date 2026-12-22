"use client";

import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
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
import { api, retryableReadError } from "@/lib/api";
import { parseChecklist, preferredLedgerRoot, rememberChecklist, type ChecklistSource } from "@/lib/project-checklist";
import { appStorage } from "@/lib/projects";

export type CodebaseProject = { root: string; name: string; usedAt: number; committedAt?: number; hasLedger?: boolean };
type Listing = { projects: CodebaseProject[]; current: string | null; status?: "refreshing" | "failed" };
type ProjectResponse = Listing & { initialLedger?: { root: string; data: ChecklistSource } };
const recentListings = new Map<string, Listing>();
const REMEMBERED = "elpis-codebase-project-v1";

const remembered = () => {
  try {
    return appStorage().getItem(REMEMBERED);
  } catch {
    return null;
  }
};

/**
 * The project the Codebase page reads (docs/specs/codebase-dashboard.md, D9). 13 Nov, Masih: "it says no git and I
 * couldn't find any git projects which is odd!": most of his chats run in a folder of repositories or in the router's
 * folders, which have no Git of their own. The page opens on the project he chose last (kept across restarts), else
 * on the chat's own project, else on the one with the most recent commit.
 */
export function useCodebaseProject(threadId: string | undefined, active: boolean, purpose: "codebase" | "ledger" | "prepare") {
  const ledgerOnly = purpose !== "codebase";
  const includeLedger = purpose === "ledger";
  const key = JSON.stringify([threadId, ledgerOnly, includeLedger]);
  const [result, setResult] = useState<{ key: string; listing: Listing }>();
  const listing = result?.key === key ? result.listing : recentListings.get(key);
  const [attempt, setAttempt] = useState(0);
  const [choice, setChoice] = useState<string | null>(null);
  // The native picker can finish before chat discovery. Keep its confirmed choices
  // visible even if an older list arrives afterwards.
  const [added, setAdded] = useState<CodebaseProject[]>([]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (threadId) params.set("thread", threadId);
    if (ledgerOnly) params.set("ledger", "1");
    // Team preparation only needs repository names. The sidebar also needs the checklist.
    if (includeLedger && !recentListings.has(key)) {
      params.set("includeLedger", "1");
      const saved = remembered();
      if (saved) params.set("preferred", saved);
    }
    api<ProjectResponse>(`/codebase/projects?${params.toString()}`, undefined, controller.signal).then(
      value => {
        if (controller.signal.aborted) return;
        const next = { projects: Array.isArray(value?.projects) ? value.projects : [], current: value?.current ?? null };
        const initial = value?.initialLedger;
        if (initial && initial.root === preferredLedgerRoot(next.projects, remembered(), next.current)) {
          try {
            rememberChecklist(initial.root, parseChecklist(initial.data), true);
          } catch {
            // The individual request below reports malformed task data and offers Retry.
          }
        }
        recentListings.delete(key);
        recentListings.set(key, next);
        const oldest = recentListings.keys().next().value;
        if (recentListings.size > 8 && oldest !== undefined) recentListings.delete(oldest);
        setResult({ key, listing: next });
      },
      error => {
        if (controller.signal.aborted) return;
        const previous = recentListings.get(key);
        if (previous && retryableReadError(error)) {
          setResult({ key, listing: { ...previous, status: "failed" } });
        } else {
          recentListings.delete(key);
          setResult({ key, listing: { projects: [], current: null, status: "failed" } });
        }
      },
    );
    return () => controller.abort();
  }, [threadId, active, ledgerOnly, includeLedger, attempt, key]);
  const discovered = listing?.projects ?? [];
  const projects = ledgerOnly || !added.length ? discovered : [
    ...added.filter(item => !discovered.some(project => project.root === item.root)),
    ...discovered,
  ];
  const listed = (root: string | null | undefined) => (root && projects.some(project => project.root === root) ? root : null);
  // The newest commit, not the first by name (14 Nov: it opened on artface-demo).
  const newest = projects.reduce<CodebaseProject | null>(
    (best, project) => (!best || (project.committedAt ?? 0) > (best.committedAt ?? 0) ? project : best),
    null,
  );
  // A Codebase project without a ledger must not hide an existing checklist on first open.
  const saved = listed(remembered());
  const ledger = ledgerOnly && listing ? preferredLedgerRoot(projects, saved, listing.current) : null;
  const root = listing || projects.length
    ? (listed(choice) ?? ledger ?? saved ?? listed(listing?.current) ?? newest?.root ?? null)
    : null;
  const choose = (next: string) => {
    setChoice(next);
    try {
      appStorage().setItem(REMEMBERED, next);
    } catch {
      // Not remembered on this device; the choice still holds while the page is open.
    }
  };
  function refresh() {
    if (listing) setResult({ key, listing: { ...listing, status: "refreshing" } });
    setAttempt(value => value + 1);
  }
  function include(project: CodebaseProject) {
    setAdded(previous => [project, ...previous.filter(item => item.root !== project.root)]);
    choose(project.root);
  }
  return { loading: !listing || listing.status === "refreshing", failed: listing?.status === "failed", projects, root, choose, refresh, include };
}

export function CodebaseProjectPicker({
  projects,
  root,
  onChoose,
}: {
  projects: CodebaseProject[];
  root: string | null;
  onChoose: (root: string) => void;
}) {
  const [query, setQuery] = useState("");
  const current = projects.find(project => project.root === root) ?? null;
  return (
    <Combobox
      items={projects}
      value={current}
      inputValue={query}
      onInputValueChange={setQuery}
      itemToStringLabel={(project: CodebaseProject) => project.name}
      itemToStringValue={(project: CodebaseProject) => project.root}
      onValueChange={project => {
        if (project) {
          onChoose(project.root);
          setQuery("");
        }
      }}
    >
      <ComboboxTrigger
        role="combobox"
        aria-label="Project"
        className="observability-chat hud-cut"
        disabled={!projects.length}
        title={current?.root}
      >
        <span className="truncate">{current ? current.name : projects.length ? "Choose a project" : "No Git projects"}</span>
        <ChevronDown size={16} />
      </ComboboxTrigger>
      <ComboboxContent className="observability-chat-menu">
        <SearchField variant="bare">
          <ComboboxInput aria-label="Search projects" placeholder="Search projects…" autoFocus />
        </SearchField>
        <ComboboxEmpty>No project matches.</ComboboxEmpty>
        <ComboboxList>
          {(project: CodebaseProject) => (
            <ComboboxItem key={project.root} value={project} data-project-root={project.root}>
              <span className="observability-project">
                <span className="truncate">{project.name}</span>
                <span className="observability-project-path truncate">{project.root}</span>
              </span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
