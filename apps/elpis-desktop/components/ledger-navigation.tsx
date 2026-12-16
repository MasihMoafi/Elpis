"use client";

import { Download, RefreshCw } from "lucide-react";
import { Segmented } from "@/components/settings/rows";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import type { LedgerFlowTask } from "@/lib/ledger-flow";

export type LedgerView = "checklist" | "dependencies";

function exportLedger(name: string, tasks: LedgerFlowTask[]) {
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

export function LedgerHeader({ name, asOf, tasks, view, onView, onRefresh, refreshing }: {
  name: string;
  asOf: string;
  tasks: LedgerFlowTask[];
  view: LedgerView;
  onView: (view: LedgerView) => void;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  return (
    <header className="ledger-header">
      <div className="ledger-heading">
        <div className="ledger-project" dir="auto">{name}</div>
        <h1>Project ledger</h1>
        <div className="ledger-stamp">{[asOf, "Read-only"].filter(Boolean).join(" · ")}</div>
      </div>
      <div className="ledger-actions">
        <Segmented<LedgerView> label="Ledger view" value={view} options={[
          { value: "checklist", label: "Checklist" },
          { value: "dependencies", label: "Dependencies" },
        ]} onChange={onView} />
        <Button variant="outline" onClick={() => exportLedger(name, tasks)}>
          <Download aria-hidden="true" /> Export
        </Button>
        <Tooltip content="Refresh project ledger">
          <Button variant="ghost" size="icon" aria-label="Refresh project ledger"
            aria-busy={refreshing} disabled={refreshing} onClick={onRefresh}>
            <RefreshCw aria-hidden="true" className={refreshing ? "motion-safe:animate-spin" : undefined} />
          </Button>
        </Tooltip>
      </div>
    </header>
  );
}
