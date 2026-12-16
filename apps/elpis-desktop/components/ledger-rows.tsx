"use client";

import type { KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { LedgerFlowTask } from "@/lib/ledger-flow";

type Props = {
  tasks: LedgerFlowTask[];
  selected: string;
  onPick: (id: string) => void;
};

function moveRowFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      !(event.target instanceof HTMLButtonElement)) return;
  const { key } = event;
  if (!["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"].includes(key)) return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-pick]"));
  const index = rows.indexOf(event.target);
  if (index < 0) return;
  event.preventDefault();
  const next = key === "Home" ? 0 : key === "End" ? rows.length - 1 :
    index + (key === "ArrowDown" || key === "ArrowRight" ? 1 : -1);
  rows[next]?.focus();
}

export function LedgerRows({ tasks, selected, onPick }: Props) {
  const areas = new Map<string, LedgerFlowTask[]>();
  for (const task of tasks) {
    const area = task.area.trim() || "Unassigned";
    const rows = areas.get(area);
    if (rows) rows.push(task);
    else areas.set(area, [task]);
  }

  return <div className="ledger-rows" onKeyDown={moveRowFocus}>
    {Array.from(areas, ([area, rows]) => <section key={area}>
      <h3>
        <bdi>{area}</bdi>
        <span>{rows.filter(task => task.group === "done").length} of {rows.length} shipped</span>
      </h3>
      <ul>{rows.sort((a, b) => a.priority - b.priority).map(task => {
        const picked = task.id === selected;
        const title = task.title.trim() || task.id;
        return <li key={task.id} className="ledger-row" data-selected={picked || undefined}>
          <Checkbox disabled readOnly checked={task.group === "done"} data-mark={task.id}
            aria-label={`Shipped · ${title}`} />
          <Button size="content" variant="ghost" data-pick={task.id}
            aria-pressed={picked} onClick={() => onPick(task.id)}>
            <span className="ledger-row-title" dir="auto">{title}</span>
            <span className="ledger-row-status" dir="auto">{task.status}</span>
            <span className="ledger-row-priority">{task.priorityLabel}</span>
            {!!task.blockers.length && <span className="ledger-row-blockers">
              Waiting on {task.blockers.join(", ")}
            </span>}
          </Button>
        </li>;
      })}</ul>
    </section>)}
  </div>;
}
