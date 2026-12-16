"use client";

import { Download } from "lucide-react";
import { Segmented } from "@/components/settings/rows";
import { Button } from "@/components/ui/button";
import type { LedgerFlowTask } from "@/lib/ledger-flow";
import type { LedgerFilter } from "./ledger-filters";

function exportChecklist(name: string, tasks: LedgerFlowTask[]) {
  const line = (value: string) => value.replace(/[\r\n]/g, " ");
  const rows = tasks.map(task => {
    const mark = task.group === "done" ? "x" : " ";
    const needs = task.needs.length ? " — needs " + task.needs.join(", ") : "";
    return `- [${mark}] ${task.priorityLabel} · ${line(task.area)} · ${line(task.title)} (${task.id}, ${line(task.status)})${needs}\n  ${line(task.note)}`;
  });
  const text = [`# ${line(name)} · Ledger`, "", ...rows].join("\n");
  const download = document.createElement("a");
  download.href = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
  download.download = "Project ledger.md";
  download.click();
  setTimeout(() => URL.revokeObjectURL(download.href), 1000);
}

export function LedgerHeader({ name, asOf, tasks, onDependencies }: {
  name: string;
  asOf: string;
  tasks: LedgerFlowTask[];
  onDependencies: () => void;
}) {
  return (
    <header className="ledger-header">
      <div className="ledger-heading">
        <div className="ledger-project" dir="auto">{name}</div>
        <h1>Project ledger</h1>
        <div className="ledger-stamp">{[asOf, "Read-only"].filter(Boolean).join(" · ")}</div>
      </div>
      <div className="ledger-actions">
        <Segmented label="Ledger view" value="checklist" options={[
          { value: "checklist", label: "Checklist" },
          { value: "dependencies", label: "Dependencies" },
        ]} onChange={view => { if (view === "dependencies") onDependencies(); }} />
        <Button variant="outline" onClick={() => exportChecklist(name, tasks)}>
          <Download aria-hidden="true" /> Export
        </Button>
      </div>
    </header>
  );
}

export function LedgerDependencies({ root, selected, trace, filters, onChecklist }: {
  root: string;
  selected: string;
  trace: boolean;
  filters: LedgerFilter;
  onChecklist: (id: string, filters: LedgerFilter) => void;
}) {
  return (
    <iframe
      className="ledger-dependencies"
      title="Project ledger"
      src={`/codebase/ledger.html?root=${encodeURIComponent(root)}#dependencies`}
      data-ledger-view={JSON.stringify({ selected, trace, filters })}
      ref={frame => {
        if (!frame) return;
        const showChecklist = (event: Event) => {
          const view = (event as CustomEvent<{ selected: string; filters: LedgerFilter }>).detail;
          onChecklist(view.selected, view.filters);
        };
        frame.addEventListener("ledger-checklist", showChecklist);
        return () => frame.removeEventListener("ledger-checklist", showChecklist);
      }}
    />
  );
}
