import type { LedgerFlowTask } from "./ledger-flow.ts";

export const dependencyRowHeight = 56;

export function dependencyPath(tasks: LedgerFlowTask[], id: string): Set<string> {
  const needs = new Map(tasks.map(task => [task.id, task.needs]));
  if (!needs.has(id)) return new Set();
  const dependents = new Map(tasks.map(task => [task.id, [] as string[]]));
  for (const task of tasks) {
    for (const before of task.needs) dependents.get(before)!.push(task.id);
  }

  // Walk each direction separately. Reversing at an ancestor would include siblings.
  function reachable(links: Map<string, string[]>) {
    const seen = new Set([id]);
    for (const current of seen) {
      for (const next of links.get(current)!) seen.add(next);
    }
    return seen;
  }
  return new Set([...reachable(needs), ...reachable(dependents)]);
}

// The ledger is already validated. Visit prerequisites in recorded order, before their task.
function dependencyOrder(tasks: LedgerFlowTask[]) {
  const index = new Map(tasks.map(task => [task.id, task]));
  const ordered: LedgerFlowTask[] = [];
  const seen = new Set<string>();
  for (const root of [...tasks].sort((a, b) => a.priority - b.priority)) {
    if (seen.has(root.id)) continue;
    const stack = [{ task: root, next: 0 }];
    seen.add(root.id);
    while (stack.length) {
      const current = stack[stack.length - 1]!;
      const need = current.task.needs[current.next++];
      if (need === undefined) {
        ordered.push(current.task);
        stack.pop();
      } else if (!seen.has(need)) {
        seen.add(need);
        stack.push({ task: index.get(need)!, next: 0 });
      }
    }
  }
  return ordered;
}

export function dependencyLayout(tasks: LedgerFlowTask[], visible: LedgerFlowTask[]) {
  const ordered = dependencyOrder(tasks);
  const matches = new Set(visible.map(task => task.id));
  const included = new Set(matches);
  // One reverse pass adds all prerequisite context without storing paths for every task.
  for (let i = ordered.length - 1; i >= 0; i--) {
    const task = ordered[i]!;
    if (included.has(task.id)) for (const id of task.needs) included.add(id);
  }

  const rows = ordered.filter(task => included.has(task.id));
  const lastUse = new Map<string, number>();
  rows.forEach((task, row) => {
    for (const id of task.needs) lastUse.set(id, row);
  });
  const until: number[] = [];
  const lanes = rows.map((task, row) => {
    let lane = until.findIndex(end => end <= row);
    if (lane < 0) lane = until.length;
    until[lane] = lastUse.get(task.id) ?? row;
    return lane;
  });
  const step = until.length > 12 ? 11 : 14;
  const nodes = rows.map((task, row) => ({
    task, x: 19 + lanes[row]! * step, y: (row + 0.5) * dependencyRowHeight, context: !matches.has(task.id),
  }));
  const byId = new Map(nodes.map(node => [node.task.id, node]));
  const edges = nodes.flatMap(({ task, x, y }) => task.needs.map(from => {
    const start = byId.get(from)!;
    const d = `M${start.x} ${start.y}V${y - 24}C${start.x} ${y - 11} ${x} ${y - 21} ${x} ${y}`;
    return { from, to: task.id, d, priority: start.task.priority };
  }));
  return { width: 28 + step * until.length, height: rows.length * dependencyRowHeight, nodes, edges };
}
