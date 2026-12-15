import { implementationBatch, overlapsScope, scopedLeaf, type LedgerFlow, type LedgerFlowTask } from "./ledger-flow.ts";

export function teamPlan(flow: LedgerFlow, limit: number, selected?: LedgerFlowTask) {
  const parents = new Set(flow.tasks.map(task => task.parent));
  const suggested = implementationBatch(flow, undefined, limit);
  const batch = selected ? implementationBatch(flow, selected, limit) : suggested;
  const ready = batch.length ? batch : suggested;
  const hints = new Map<string, string>();
  const assigned = new Set(ready);
  const review: LedgerFlowTask[] = [];
  const release: LedgerFlowTask[] = [];
  const waiting: LedgerFlowTask[] = [];
  const areas = new Map<string, LedgerFlowTask[]>();

  for (const task of flow.tasks) {
    if (task.group === "done") continue;
    const name = task.area.trim() || "Unassigned";
    const lane = areas.get(name);
    if (lane) lane.push(task);
    else areas.set(name, [task]);

    if (task.group === "ready") {
      if (assigned.has(task)) hints.set(task.id, "In the proposed team");
      else if (parents.has(task.id)) hints.set(task.id, "Groups child tasks. Choose a child to prepare it.");
      else if (!task.scope.length) hints.set(task.id, "No paths assigned. Add paths in the Ledger.");
      else if (!scopedLeaf(task, parents)) hints.set(task.id, "Invalid project paths. Check the Ledger.");
      else if (limit > 0) {
        const other = ready.find(candidate => overlapsScope(task.scope, candidate.scope));
        hints.set(task.id, other ? `Overlaps ${other.id}. Select this task instead.` :
          ready.length >= limit ? "Team full. Select this task to give it priority." :
          "Higher-priority work is unfinished.");
      }
    }

    if (parents.has(task.id)) waiting.push(task);
    else if (task.group === "review") review.push(task);
    else if (task.group === "release") release.push(task);
    else if (!assigned.has(task)) waiting.push(task);
  }

  const lanes = Array.from(areas, ([name, tasks]) => ({ name, tasks }));
  return { lanes, ready, review, release, waiting, suggested: suggested[0], batch, hints };
}
