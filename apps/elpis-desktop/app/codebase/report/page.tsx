"use client";

import { ArrowLeft } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CodebaseReport } from "@/bridge/codebase.mts";
import type { LedgerView } from "@/components/ledger-navigation";
import { ProjectLedger } from "@/components/project-ledger";
import { Choice } from "@/components/settings/rows";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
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

function Project({ report, hidden }: { report: CodebaseReport; hidden: boolean }) {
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
        {window.parent !== window && <Button variant="ghost" size="sm" aria-label="Project activity" onClick={() =>
          window.parent.dispatchEvent(new CustomEvent("elpis:project-activity", { detail: report.root }))
        }>Activity</Button>}
      </div></nav>
      <main ref={content} aria-label={active.title} tabIndex={0}>
        <div className="report-body"><active.View report={report} /></div>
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
  const [report, setReport] = useState<CodebaseReport | null>(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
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
  useEffect(() => {
    // A direct Ledger link only needs the task list. A thread link must resolve its project first.
    if (!route || report || (route.ledger && route.root)) return;
    const { root, thread } = route;
    if (!root && !thread) { setError("Choose a project."); return; }
    const path = root ? "/codebase/report?root=" + encodeURIComponent(root) : "/threads/" + encodeURIComponent(thread ?? "") + "/codebase";
    setError("");
    const controller = new AbortController();
    api<CodebaseReport>(path, undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setReport(result);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not read the project.");
    });
    return () => controller.abort();
  }, [attempt, route, report]);
  const root = report?.root ?? route?.root;
  const ledger = root && route?.ledger;
  useEffect(() => {
    document.title = (report ? report.name + " · " : "") + (ledger ? "Ledger" : "Codebase");
    if (ledger) back.current?.focus();
  }, [ledger, report]);
  if (report || ledger) return <>
    {ledger && root && <div className="codebase">
      <nav aria-label="Project navigation"><div>
        <Button ref={back} variant="ghost" size="sm" onClick={() => {
          if (openedHere.current) history.back();
          else location.replace("#code");
        }}><ArrowLeft aria-hidden="true" />Back to Codebase</Button>
      </div></nav>
      <ProjectLedger key={ledger} root={root} initialView={ledger} />
    </div>}
    {report && <Project report={report} hidden={!!ledger} />}
  </>;
  return <div className="flex items-center gap-2 p-4">
    <p role="status">{error || "Reading the project…"}</p>
    {error && <Button variant="outline" onClick={() => retry(attempt + 1)}>Retry</Button>}
  </div>;
}
