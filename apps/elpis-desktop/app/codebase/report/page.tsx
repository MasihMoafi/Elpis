"use client";

import { ArrowLeft } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CodebaseOverview, CodebaseReport, SavedReport } from "@/bridge/codebase.mts";
import type { LedgerView } from "@/components/ledger-navigation";
import { ProjectLedger } from "@/components/project-ledger";
import { Choice } from "@/components/settings/rows";
import { Button } from "@/components/ui/button";
import { api, retryableReadError } from "@/lib/api";
import { followWindowTheme } from "@/lib/use-appearance";
import { Churn, Code, Docs, Duplicates, Readiness, Review, Worktrees } from "./reports";
import "./report.css";

const pages = [
  { id: "code", title: "Code", View: Code },
  { id: "churn", title: "Churn", View: Churn },
  { id: "docs", title: "Docs", View: Docs },
  { id: "worktrees", title: "Worktrees", View: Worktrees },
  { id: "review", title: "Code review", View: Review },
  { id: "ready", title: "Repository setup", View: Readiness },
  { id: "dups", title: "Duplicates", View: Duplicates },
] as const;

function Project({ report, root, hidden, notice }: {
  report: CodebaseReport | CodebaseOverview | null;
  root: string | null | undefined;
  hidden: boolean;
  notice: React.ReactNode;
}) {
  const [active, setActive] = useState(() => pages.find(p => p.id === location.hash.slice(1)) ?? pages[0]);
  const content = useRef<HTMLElement>(null);
  const entry = useRef<HTMLButtonElement>(null);
  const returning = useRef(false);
  useEffect(() => {
    if (!hidden && returning.current) entry.current?.focus();
    returning.current = hidden;
  }, [hidden]);
  function open(page: (typeof pages)[number]) {
    setActive(page);
    history.replaceState(history.state, "", location.search + "#" + page.id);
    content.current?.scrollTo(0, 0);
  }
  return (
    <div className="codebase" hidden={hidden}>
      <nav aria-label="Codebase sections"><div>
        <Choice label="Report section" value={active.id}
          options={pages.map(page => ({ value: page.id, label: page.title }))}
          onChange={id => open(pages.find(page => page.id === id) ?? pages[0])} />
        {pages.map(page => (
          <Button
            key={page.id}
            className="report-tab"
            variant="ghost"
            size="sm"
            aria-current={page === active ? "page" : undefined}
            onClick={() => open(page)}
          >
            {page.title}
          </Button>
        ))}
        <Button ref={entry} variant="ghost" size="sm" onClick={() => {
          if (window.parent === window) location.hash = "ledger";
          else window.parent.dispatchEvent(new Event("elpis:project-ledger"));
        }}>Ledger</Button>
        {root && window.parent !== window && <Button variant="ghost" size="sm" aria-label="Project activity" onClick={() =>
          window.parent.dispatchEvent(new CustomEvent("elpis:project-activity", { detail: root }))
        }>Activity</Button>}
      </div></nav>
      <main ref={content} aria-label={active.title} tabIndex={0}>
        <div className="report-body">
          {notice}
          {report && ("churnLog" in report ? <active.View report={report} />
            : active.id === "code" ? <Code report={report} />
            : active.id === "docs" ? <Docs report={report} /> : null)}
        </div>
      </main>
    </div>
  );
}

// The embedded page follows the workspace even when the desktop stores preferences outside browser storage.
function followAppearance() {
  if (window.parent === window) return followWindowTheme();
  const source = window.parent.document.documentElement;
  const root = document.documentElement;
  const sync = () => {
    root.classList.toggle("dark", source.classList.contains("dark"));
    for (const attr of ["data-accent", "data-corners", "data-custom-palette", "style"]) {
      const value = source.getAttribute(attr);
      if (value === null) root.removeAttribute(attr);
      else root.setAttribute(attr, value);
    }
  };
  sync();
  const observer = new MutationObserver(sync);
  observer.observe(source, { attributes: true });
  return () => observer.disconnect();
}

function currentRoute() {
  const params = new URLSearchParams(location.search);
  const ledger: LedgerView | null = location.hash === "#ledger" || location.hash === "#roadmap"
    ? "checklist" : location.hash === "#dependencies" ? "dependencies" : null;
  return { root: params.get("root"), thread: params.get("thread"), ledger };
}

export default function ReportPage() {
  const [route, setRoute] = useState<ReturnType<typeof currentRoute>>();
  const [report, setReport] = useState<CodebaseOverview | CodebaseReport | null>(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [savedAt, setSavedAt] = useState<number>();
  const back = useRef<HTMLButtonElement>(null);
  const openedHere = useRef(false);
  useEffect(followAppearance, []);
  useEffect(() => {
    setRoute(currentRoute());
    function navigate() {
      const next = currentRoute();
      openedHere.current = !!next.ledger;
      setRoute(next);
    }
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  // Hash navigation should neither cancel a refresh nor request a second scan.
  const path = route?.root ? "/codebase/report?root=" + encodeURIComponent(route.root)
    : route?.thread ? "/threads/" + encodeURIComponent(route.thread) + "/codebase" : "";
  const started = useRef("");
  const shouldRead = !!route && (!route.ledger || !route.root || started.current === path);
  useEffect(() => {
    if (!shouldRead) return;
    if (!path) { setError("Choose a project."); return; }
    started.current = path;
    setError("");
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      const initial = attempt ? path : path + (path.includes("?") ? "&" : "?") + "preferSaved=1&overview=1";
      const first = await api<CodebaseReport | SavedReport | { overview: CodebaseOverview }>(initial, undefined, signal);
      if (signal.aborted) return;
      if ("savedAt" in first || "overview" in first) {
        if ("savedAt" in first) {
          setReport(first.report);
          setSavedAt(first.savedAt);
        } else setReport(first.overview);
        const current = await api<CodebaseReport>(path, undefined, signal);
        if (signal.aborted) return;
        setReport(current);
      } else setReport(first);
      setSavedAt(undefined);
    }
    void read().catch((cause: unknown) => {
      if (signal.aborted) return;
      if (!retryableReadError(cause)) { setReport(null); setSavedAt(undefined); }
      setError(cause instanceof Error ? cause.message : "Could not read the project.");
    });
    return () => controller.abort();
  }, [attempt, path, shouldRead]);
  const root = report?.root ?? route?.root;
  const ledger = root && route?.ledger;
  useEffect(() => {
    document.title = (report ? report.name + " · " : "") + (ledger ? "Ledger" : "Codebase");
    if (ledger) back.current?.focus();
  }, [ledger, report]);
  if (report || ledger || (root && !error)) return <>
    {ledger && root && <div className="codebase">
      <nav aria-label="Project navigation"><div>
        <Button ref={back} variant="ghost" size="sm" onClick={() => {
          if (openedHere.current) history.back();
          else location.replace("#code");
        }}><ArrowLeft aria-hidden="true" />Back to Codebase</Button>
      </div></nav>
      <ProjectLedger key={ledger} root={root} initialView={ledger} />
    </div>}
    {(!ledger || report) && <Project report={report} root={root} hidden={!!ledger} notice={
      (savedAt !== undefined || !report || !("churnLog" in report)) && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {savedAt !== undefined && <time dateTime={new Date(savedAt).toISOString()}>Saved {new Date(savedAt).toLocaleString()}</time>}
          {error ? <>{error} <Button variant="outline" size="sm" onClick={() => retry(n => n + 1)}>Retry</Button></>
            : savedAt !== undefined ? "Refreshing…" : report ? "Loading the remaining sections…" : "Counting tracked files…"}
        </div>
      )
    } />}
  </>;
  return <div className="flex items-center gap-2 p-4">
    <p role="status">{error || "Reading the project…"}</p>
    {error && <Button variant="outline" onClick={() => retry(attempt + 1)}>Retry</Button>}
  </div>;
}
