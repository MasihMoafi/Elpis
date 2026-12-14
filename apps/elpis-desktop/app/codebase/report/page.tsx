"use client";

import { useEffect, useRef, useState } from "react";
import type { CodebaseReport } from "@/bridge/codebase.mts";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { Churn, Code, Docs, Duplicates, Readiness, Review, Worktrees } from "./reports";
import "./report.css";

const pages = [
  { id: "code", title: "Code", View: Code },
  { id: "churn", title: "Churn", View: Churn },
  { id: "docs", title: "Docs", View: Docs },
  { id: "worktrees", title: "Worktrees", View: Worktrees },
  { id: "review", title: "Code review", View: Review },
  { id: "ready", title: "Readiness", View: Readiness },
  { id: "dups", title: "Duplicates", View: Duplicates },
] as const;

function Project({ report }: { report: CodebaseReport }) {
  const [active, setActive] = useState(() => pages.find(p => p.id === location.hash.slice(1)) ?? pages[0]);
  const content = useRef<HTMLElement>(null);
  function open(page: (typeof pages)[number]) {
    setActive(page);
    history.replaceState(history.state, "", location.search + "#" + page.id);
    content.current?.scrollTo(0, 0);
  }
  return (
    <div className="codebase">
      <nav aria-label="Codebase sections"><div>
        {pages.map(page => (
          <Button
            key={page.id}
            variant="ghost"
            size="sm"
            aria-current={page === active ? "page" : undefined}
            tabIndex={page === active ? 0 : -1}
            onFocus={event => {
              if (event.currentTarget.matches(":focus-visible") && page !== active) open(page);
            }}
            onClick={() => open(page)}
          >
            {page.title}
          </Button>
        ))}
        <Button variant="ghost" size="sm" onClick={() => {
          if (window.parent === window) location.assign("/codebase/ledger.html?root=" + encodeURIComponent(report.root));
          else window.parent.dispatchEvent(new Event("elpis:project-ledger"));
        }}>Ledger</Button>
        <Button variant="ghost" size="sm" onClick={() =>
          window.parent.dispatchEvent(new CustomEvent("elpis:roadmap", { detail: report.root }))
        }>Roadmap</Button>
      </div></nav>
      <main ref={content} aria-label={active.title} tabIndex={0}>
        <div className="report-body"><active.View report={report} /></div>
      </main>
    </div>
  );
}

// The embedded page follows the workspace even when the desktop stores preferences outside browser storage.
function followAppearance() {
  if (window.parent === window) return;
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

export default function ReportPage() {
  const [report, setReport] = useState<CodebaseReport | null>(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(followAppearance, []);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const root = params.get("root"), thread = params.get("thread");
    if (!root && !thread) { setError("Choose a project."); return; }
    const route = root ? "/codebase/report?root=" + encodeURIComponent(root) : "/threads/" + encodeURIComponent(thread ?? "") + "/codebase";
    setError("");
    const controller = new AbortController();
    api<CodebaseReport>(route, undefined, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      document.title = result.name + " · Codebase";
      setReport(result);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not read the project.");
    });
    return () => controller.abort();
  }, [attempt]);
  if (report) return <Project report={report} />;
  return <div className="flex items-center gap-2 p-4">
    <p role="status">{error || "Reading the project…"}</p>
    {error && <Button variant="outline" onClick={() => retry(attempt + 1)}>Retry</Button>}
  </div>;
}
