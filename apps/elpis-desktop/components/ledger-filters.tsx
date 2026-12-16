"use client";

import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { OptionSelect } from "@/components/ui/option-select";
import { SearchField } from "@/components/ui/search-field";
import { ledgerPriorities, type LedgerFlowTask } from "@/lib/ledger-flow";

const slices = {
  remaining: (task: LedgerFlowTask) => task.group !== "done",
  critical: (task: LedgerFlowTask) => task.priority === 0 && task.group !== "done",
  verify: (task: LedgerFlowTask) => task.status === "Verify" || task.status === "Tested",
  shipped: (task: LedgerFlowTask) => task.group === "done",
};

export type LedgerFilter = {
  query: string;
  area: string;
  priority: string;
  status: string;
  slice: keyof typeof slices | "";
};

export const emptyFilter: LedgerFilter = { query: "", area: "", priority: "", status: "", slice: "" };

export function matchesLedger(task: LedgerFlowTask, value: LedgerFilter): boolean {
  if (value.area && task.area !== value.area) return false;
  if (value.priority && task.priority !== Number(value.priority)) return false;
  if (value.status && task.status !== value.status) return false;
  if (value.slice && !slices[value.slice](task)) return false;
  const query = value.query.trim().toLowerCase();
  return !query || [task.id, task.title, task.area, task.note, task.status].some(text => text.toLowerCase().includes(query));
}

type Props = {
  tasks: LedgerFlowTask[];
  value: LedgerFilter;
  onChange: (value: LedgerFilter) => void;
};

function visible(element: Element) {
  return !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
    element.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) !== false;
}

export function LedgerFilters({ tasks, value, onChange }: Props) {
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key !== "/" && (event.code !== "Slash" || event.shiftKey)) return;
      if (event.target instanceof HTMLElement && event.target.isContentEditable) return;
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [role="textbox"], [role="combobox"]')) return;
      if (!search.current || !visible(search.current)) return;
      const overlays = document.querySelectorAll(
        'dialog[open], [aria-modal="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
      );
      if ([...overlays].some(visible)) return;
      event.preventDefault();
      search.current.focus();
    }
    document.addEventListener("keydown", focusSearch);
    return () => document.removeEventListener("keydown", focusSearch);
  }, []);

  // A refresh can remove the last matching task. Keep its active filters readable until cleared.
  const areas = [...new Set([...tasks.map(task => task.area), value.area])].filter(Boolean);
  const statuses = [...new Set([...tasks.map(task => task.status), value.status])].filter(Boolean).sort();
  const priorities = new Set(tasks.map(task => task.priority));
  if (value.priority) priorities.add(Number(value.priority));
  const totals = [
    ["remaining", "Remaining", `${tasks.length} tracked tasks`],
    ["critical", "Critical", "Highest priority · open"],
    ["verify", "Needs proof", "Separate test or live check"],
    ["shipped", "Shipped", `${tasks.filter(task => task.status === "Live").length} checked live`],
  ] as const;

  return (
    <>
      <div className="ledger-totals">
        {totals.map(([slice, label, hint]) => (
          <Button
            key={slice}
            variant="outline"
            size="content"
            data-slice={slice}
            aria-pressed={value.slice === slice}
            onClick={() => onChange({ ...value, slice: value.slice === slice ? "" : slice })}
          >
            <span>{label}</span>
            <strong>{tasks.filter(slices[slice]).length}</strong>
            <small>{hint}</small>
          </Button>
        ))}
      </div>
      <div className="ledger-filters">
        <SearchField
          ref={search}
          type="search"
          placeholder="Find tasks or evidence"
          aria-label="Find tasks or evidence"
          aria-keyshortcuts="/"
          hint="/"
          value={value.query}
          onChange={event => onChange({ ...value, query: event.target.value })}
        />
        <OptionSelect
          aria-label="Category"
          value={value.area}
          onChange={event => onChange({ ...value, area: event.target.value })}
        >
          <option value="">All categories</option>
          {areas.map(area => <option key={area} value={area}>{area}</option>)}
        </OptionSelect>
        <OptionSelect
          aria-label="Priority"
          value={value.priority}
          onChange={event => onChange({ ...value, priority: event.target.value })}
        >
          <option value="">All priorities</option>
          {ledgerPriorities.map((label, rank) => priorities.has(rank) && (
            <option key={rank} value={rank}>{label}</option>
          ))}
        </OptionSelect>
        <OptionSelect
          aria-label="State"
          value={value.status}
          onChange={event => onChange({ ...value, status: event.target.value })}
        >
          <option value="">All states</option>
          {statuses.map(status => <option key={status} value={status}>{status}</option>)}
        </OptionSelect>
        <Button variant="ghost" onClick={() => onChange(emptyFilter)}>Reset</Button>
      </div>
    </>
  );
}
