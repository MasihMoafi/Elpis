import { overlapsScope, scopedLeaf, type LedgerFlow, type LedgerFlowTask } from "./ledger-flow.ts";

export function teamPlan(flow: LedgerFlow, limit: number) {
  const parents = new Set(flow.tasks.map(task => task.parent));
  const functionalWork = flow.tasks.some(task =>
    task.group !== "done" && !parents.has(task.id) && task.priorityLabel !== "Later");
  const reserved: string[] = [];
  const ready: LedgerFlowTask[] = [];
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

    if (parents.has(task.id)) waiting.push(task);
    else if (task.group === "review") review.push(task);
    else if (task.group === "release") release.push(task);
    else if (
      task.group === "ready" && ready.length + 1 <= limit &&
      !(functionalWork && task.priorityLabel === "Later") && scopedLeaf(task, parents) &&
      !overlapsScope(task.scope, reserved)
    ) {
      ready.push(task);
      reserved.push(...task.scope);
    } else waiting.push(task);
  }

  const lanes = Array.from(areas, ([name, tasks]) => ({ name, tasks }));
  return { lanes, ready, review, release, waiting };
}
