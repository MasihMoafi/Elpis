"use client";

import "@/components/project-ledger.css";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { LedgerDependencies } from "@/components/ledger-dependencies";
import { LedgerDetails } from "@/components/ledger-details";
import { emptyFilter, LedgerFilters, matchesLedger } from "@/components/ledger-filters";
import { LedgerHeader, type LedgerView } from "@/components/ledger-navigation";
import { LedgerRows } from "@/components/ledger-rows";
import { SettingsNotice } from "@/components/settings/rows";
import { Button } from "@/components/ui/button";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { dependencyPath } from "@/lib/ledger-dependencies";
import { api } from "@/lib/api";
import { cachedChecklist, forgetChecklist, parseChecklist, rememberChecklist, takeInitialChecklist,
  type ChecklistSource, type ProjectChecklist } from "@/lib/project-checklist";

export function ProjectLedger({ root, initialView = "checklist" }: { root: string; initialView?: LedgerView }) {
  return <LedgerForRoot key={root} root={root} initialView={initialView} />;
}

function LedgerForRoot({ root, initialView }: { root: string; initialView: LedgerView }) {
  const [data, setData] = useState(() => cachedChecklist(root));
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(true);
  const [attempt, setAttempt] = useState(0);
  function refresh() {
    setError("");
    setRefreshing(true);
    setAttempt(count => count + 1);
  }
  useEffect(() => {
    const initial = !attempt && takeInitialChecklist(root);
    if (initial) {
      setData(initial);
      setRefreshing(false);
      return;
    }
    const controller = new AbortController();
    api<ChecklistSource>(`/codebase/ledger?root=${encodeURIComponent(root)}`, undefined, controller.signal).then(parseChecklist).then(result => {
      if (!controller.signal.aborted) {
        rememberChecklist(root, result);
        setData(result);
        setRefreshing(false);
      }
    }, reason => {
      if (!controller.signal.aborted) {
        if (reason instanceof Error && "status" in reason && [401, 403, 404].includes(Number(reason.status))) {
          forgetChecklist(root);
          setData(undefined);
        }
        setError(reason instanceof Error ? reason.message : "Cannot read this ledger.");
        setRefreshing(false);
      }
    });
    return () => controller.abort();
  }, [root, attempt]);

  if (!data?.tasks.length) {
    if (refreshing) return <SettingsNotice>Opening the project ledger…</SettingsNotice>;
    return (
      <SettingsNotice tone={error ? "alert" : "status"}>
        {error || "This project has no ledger yet. Add .elpis-ledger.json at its root."}{" "}
        <Button variant="outline" onClick={refresh}>Retry</Button>
      </SettingsNotice>
    );
  }
  return <LedgerContent initialView={initialView} data={data} error={error} refreshing={refreshing} onRefresh={refresh} />;
}

function LedgerContent({ initialView, data, error, refreshing, onRefresh }: {
  initialView: LedgerView;
  data: ProjectChecklist;
  error: string;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const { tasks } = data;
  const [view, setView] = useState<LedgerView>(initialView);
  const [filters, setFilters] = useState(emptyFilter);
  const [picked, setPicked] = useState(() => tasks.find(task => task.priority === 0 && task.group !== "done")?.id);
  const [trace, setTrace] = useState<string>();
  const traceRoot = trace && tasks.some(task => task.id === trace) ? trace : undefined;
  const visible = useMemo(() => {
    if (!traceRoot) return tasks.filter(task => matchesLedger(task, filters));
    const path = dependencyPath(tasks, traceRoot);
    return tasks.filter(task => path.has(task.id));
  }, [tasks, filters, traceRoot]);
  const selected = visible.find(task => task.id === picked) ?? visible[0];
  const layout = useRef<HTMLDivElement>(null);
  const focus = useRef<"row" | "evidence" | "scroll" | null>(null);

  const focusSelection = useCallback(() => {
    const panel = layout.current;
    const intent = focus.current;
    focus.current = null;
    if (!panel || !intent) return;
    const stacked = getComputedStyle(panel).getPropertyValue("--ledger-stacked").trim() === "1";
    if ((intent === "evidence" && !stacked) || (intent === "scroll" && stacked)) return;
    const target = panel.querySelector<HTMLElement>(
      intent === "evidence" ? ".ledger-details" : '[data-pick][aria-pressed="true"]',
    );
    if (intent !== "scroll") target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, []);
  useLayoutEffect(focusSelection);

  // Prerequisites can be present as context even when a filter excludes them.
  const choose = useCallback((id: string, intent: "row" | "evidence") => {
    if (!visible.some(task => task.id === id)) {
      setFilters(emptyFilter);
      setTrace(undefined);
    }
    focus.current = intent;
    if (id === picked && id === selected?.id) focusSelection();
    else setPicked(id);
  }, [visible, picked, selected?.id, focusSelection]);
  const pick = useCallback((id: string) => choose(id, "evidence"), [choose]);

  return (
    <section className="project-ledger" aria-label="Project ledger">
      <LedgerHeader name={data.name} asOf={data.asOf} tasks={visible}
        view={view} refreshing={refreshing} onRefresh={onRefresh}
        onView={next => {
          if (next === view && !traceRoot) return;
          setPicked(selected?.id);
          setTrace(undefined);
          setView(next);
          focus.current = "scroll";
        }}
      />
      {error && <SettingsNotice tone="alert">Refresh failed. Showing the previous ledger. {error}</SettingsNotice>}
      <LedgerFilters tasks={tasks} value={filters} onChange={value => {
        setFilters(value);
        setTrace(undefined);
      }} />
      <div className="ledger-layout" ref={layout}>
        {selected ? <>
          {view === "dependencies"
            ? <LedgerDependencies tasks={tasks} visible={visible} selected={selected.id} onPick={pick} />
            : <LedgerRows tasks={visible} selected={selected.id} onPick={pick} />}
          <LedgerDetails dependencies={view === "dependencies"} tasks={tasks} task={selected} onGo={id => choose(id, "row")}
            traceRoot={traceRoot} onClearTrace={() => {
              setTrace(undefined);
              focus.current = "row";
            }}
            onTrace={() => {
              setFilters(emptyFilter);
              setPicked(selected.id);
              setTrace(selected.id);
              setView("dependencies");
              focus.current = "row";
            }}
            onBack={() => { focus.current = "row"; focusSelection(); }} />
        </> : <p className="ledger-empty" role="status">No matches. Reset the filters to see every task.</p>}
      </div>
      <footer>
        <span>{visible.length} of {tasks.length} tasks · {view === "dependencies"
          ? "Dimmed tasks are prerequisites outside your filters."
          : "Checkmarks show recorded releases. Select a task to see its evidence."}</span>
        <Disclosure>
          <DisclosureSummary>How to read this ledger</DisclosureSummary>
          <p>Priority suggests an order. Live means checked in the running desktop. Installed means shipped with a recorded check.
            Tested means checked separately. Verify still needs confirmation. Blocked needs a missing resource. Decision needs your input.</p>
        </Disclosure>
      </footer>
    </section>
  );
}
