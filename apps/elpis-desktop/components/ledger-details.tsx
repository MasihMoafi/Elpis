"use client";

import { useLayoutEffect, useMemo, useRef } from "react";
import { ArrowUp, ArrowUpRight, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ledgerPriorities, type LedgerFlowTask } from "@/lib/ledger-flow";
import { alongside } from "@/lib/project-checklist";

type Props = {
  dependencies: boolean;
  tasks: LedgerFlowTask[];
  task: LedgerFlowTask;
  onGo: (id: string) => void;
  traceRoot: string | undefined;
  onTrace: () => void;
  onClearTrace: () => void;
  onBack: () => void;
};

export function LedgerDetails({ dependencies, tasks, task, onGo, traceRoot, onTrace, onClearTrace, onBack }: Props) {
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [task.id]);

  const byId = useMemo(() => new Map(tasks.map(item => [item.id, item])), [tasks]);
  const parallel = useMemo(() => alongside(task, tasks), [task, tasks]);
  const parent = task.parent && !task.needs.includes(task.parent) ? byId.get(task.parent) : undefined;
  const parts = tasks.filter(item => item.parent === task.id);
  const needs = task.needs.map(id => byId.get(id)!);
  const dependents = tasks.filter(item => item.needs.includes(task.id));
  const other = dependents.filter(item => item.parent !== task.id);
  const linked = needs.length > 0 || dependents.length > 0;

  function relation(item: LedgerFlowTask, suffix = "") {
    const done = item.group === "done";
    const Icon = done ? Check : ArrowUpRight;
    return <Button key={item.id} className="ledger-relation" variant="ghost" size="content" onClick={() => onGo(item.id)}>
      <Icon aria-hidden data-icon="inline-start" />
      <span><bdi>{item.title.trim() || item.id}</bdi>{suffix}{done && <span className="sr-only"> · Completed</span>}</span>
    </Button>;
  }

  return <aside ref={panel} className="ledger-details" aria-label="Task details" aria-live="polite" tabIndex={-1}>
    <div className="ledger-meta">
      <span className="ledger-priority" data-priority={task.priority}>{task.priorityLabel}</span>
      <span className="ledger-status" data-status={task.status}>{task.status}</span>
    </div>
    <h2 dir="auto">{task.title.trim() || task.id}</h2>
    <small className="ledger-source"><bdi>{task.area.trim() || "Unassigned"}</bdi> / <bdi>{task.id}</bdi></small>
    <p dir="auto" className="whitespace-pre-wrap">{task.note}</p>
    {dependencies && <section className="ledger-key" aria-label="Dependency key">
      <h3>How to read the lines</h3>
      <div className="ledger-key-colors">
        {ledgerPriorities.map((label, priority) => <span key={label} data-priority={priority}>{label}</span>)}
      </div>
      <p>Each dot is a task. A filled dot means done. Follow a line down from a prerequisite to the task it unlocks.</p>
      <p>The thicker line follows the selected path. Trace this path hides unrelated tasks.</p>
    </section>}
    {traceRoot && <section className="ledger-active-trace">
      <h3>Path through <bdi>{byId.get(traceRoot)?.title.trim() || traceRoot}</bdi></h3>
      <Button variant="outline" onClick={onClearTrace}>Show all dependencies</Button>
    </section>}
    {parent && <section><h3>Part of</h3>{relation(parent)}</section>}
    {parts.length > 0 && <section>
      <h3>Subtasks · {parts.length}</h3>
      {parts.map(item => relation(item, item.needs.includes(task.id) ? " · requires this" : ""))}
    </section>}
    <section>
      <h3>Needs first · {needs.length}</h3>
      {needs.length ? needs.map(item => relation(item, item.id === task.parent ? " · parent" : ""))
        : <small>No prerequisite recorded</small>}
    </section>
    {(other.length > 0 || !dependents.length) && <section>
      <h3>Unlocks · {other.length}</h3>
      {other.length ? other.map(item => relation(item)) : <small>No dependent task recorded</small>}
    </section>}
    {linked && traceRoot !== task.id && <Button className="ledger-trace" onClick={onTrace}>Trace this path</Button>}
    {parallel.length > 0 && <section>
      <h3>Can run alongside</h3>
      {parallel.map(item => relation(item))}
      <small>No shared prerequisites or overlapping work paths recorded.</small>
    </section>}
    <Button className="ledger-back" variant="outline" onClick={onBack}>
      Back to row <ArrowUp aria-hidden data-icon="inline-end" />
    </Button>
  </aside>;
}
