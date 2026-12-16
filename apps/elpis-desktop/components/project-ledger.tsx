"use client";

import "@/components/project-ledger.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { LedgerDetails } from "@/components/ledger-details";
import { emptyFilter, LedgerFilters, matchesLedger, type LedgerFilter } from "@/components/ledger-filters";
import { LedgerDependencies, LedgerHeader } from "@/components/ledger-navigation";
import { LedgerRows } from "@/components/ledger-rows";
import { SettingsNotice } from "@/components/settings/rows";
import { Button } from "@/components/ui/button";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { loadChecklist, type ProjectChecklist } from "@/lib/project-checklist";

export function ProjectLedger({ root }: { root: string }) {
  const [data, setData] = useState<ProjectChecklist>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    loadChecklist(root, controller.signal).then(result => {
      if (!controller.signal.aborted) setData(result);
    }, reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Cannot read this ledger.");
    });
    return () => controller.abort();
  }, [root, attempt]);

  if (error || data?.tasks.length === 0) return (
    <SettingsNotice tone={error ? "alert" : "status"}>
      {error || "This project has no ledger yet. Add .elpis-ledger.json at its root."}{" "}
      <Button variant="outline" onClick={() => {
        setData(undefined);
        setError("");
        setAttempt(count => count + 1);
      }}>Retry</Button>
    </SettingsNotice>
  );
  if (!data) return <SettingsNotice>Opening the project ledger…</SettingsNotice>;
  return <Checklist root={root} data={data} />;
}

function Checklist({ root, data }: { root: string; data: ProjectChecklist }) {
  const { tasks } = data;
  const [filters, setFilters] = useState(emptyFilter);
  const [picked, setPicked] = useState(() => tasks.find(task => task.priority === 0 && task.group !== "done")?.id);
  const [graph, setGraph] = useState<"dependencies" | "trace">();
  const layout = useRef<HTMLDivElement>(null);
  const visible = tasks.filter(task => matchesLedger(task, filters));
  const selected = visible.find(task => task.id === picked) ?? visible[0];
  const focus = useRef<"row" | "evidence" | null>(null);

  function focusSelection() {
    const panel = layout.current;
    if (!panel || !focus.current || !selected) return;
    const stacked = getComputedStyle(panel).getPropertyValue("--ledger-stacked").trim() === "1";
    const target = focus.current === "row" ? panel.querySelector<HTMLElement>('[data-pick][aria-pressed="true"]')
      : stacked ? panel.querySelector<HTMLElement>(".ledger-details") : null;
    focus.current = null;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }
  useLayoutEffect(focusSelection);

  function reveal(id: string, value: LedgerFilter = filters) {
    const task = tasks.find(item => item.id === id);
    setFilters(task && !matchesLedger(task, value) ? emptyFilter : value);
    setPicked(id);
    setGraph(undefined);
    focus.current = task ? "row" : null;
  }

  if (graph) return (
    <LedgerDependencies root={root} selected={selected?.id ?? ""} trace={graph === "trace"}
      filters={filters} onChecklist={reveal} />
  );

  return (
    <section className="project-ledger" aria-label="Project ledger">
      <LedgerHeader name={data.name} asOf={data.asOf} tasks={visible} onDependencies={() => setGraph("dependencies")} />
      <LedgerFilters tasks={tasks} value={filters} onChange={setFilters} />
      <div className="ledger-layout" ref={layout}>
        {selected ? <>
          <LedgerRows tasks={visible} selected={selected.id} onPick={id => {
            focus.current = "evidence";
            if (id === picked) focusSelection();
            else setPicked(id);
          }} />
          <LedgerDetails tasks={tasks} task={selected} onGo={reveal} onTrace={() => setGraph("trace")}
            onBack={() => { focus.current = "row"; focusSelection(); }} />
        </> : <p className="ledger-empty" role="status">No matches. Reset the filters to see every task.</p>}
      </div>
      <footer>
        <span>{visible.length} of {tasks.length} tasks · Checkmarks show recorded releases. Select a task to see its evidence.</span>
        <Disclosure>
          <DisclosureSummary>How to read this ledger</DisclosureSummary>
          <p>Priority suggests an order. Live means checked in the running desktop. Installed means shipped with a recorded check.
            Tested means checked separately. Verify still needs confirmation. Blocked needs a missing resource. Decision needs your input.</p>
        </Disclosure>
      </footer>
    </section>
  );
}
