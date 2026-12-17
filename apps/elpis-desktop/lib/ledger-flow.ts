import { z } from "zod";

export const ledgerPriorities = ["Critical", "High", "Normal", "Later"] as const;
const stages = [
  ["ready", "Open"], ["review", "Needs review"], ["release", "Release check"],
  ["decision", "Needs decision"], ["blocked", "Blocked"], ["other", "Other"], ["done", "Completed"],
] as const;
type Stage = typeof stages[number][0];

// Same file contract as the standalone project Ledger. The bridge only checks the envelope.
const taskSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,60}$/),
  title: z.string(), area: z.string(), note: z.string(), status: z.string(),
  priority: z.number().int().min(0).max(ledgerPriorities.length - 1),
  needs: z.array(z.string()).refine(ids => new Set(ids).size === ids.length),
  parent: z.string().nullish().transform(value => value ?? undefined),
  scope: z.array(z.string()).catch([]),
});
const ledgerSchema = z.object({ tasks: z.array(taskSchema).max(1500) });
type Task = z.infer<typeof taskSchema>;
export type LedgerFlowTask = Task & { priorityLabel: string; blockers: string[]; group: Stage; holdReason?: string };
export type LedgerFlowGroup = { id: Stage; label: string; tasks: LedgerFlowTask[] };
export type LedgerFlow = { groups: LedgerFlowGroup[]; tasks: LedgerFlowTask[] };

const assignmentSchema = taskSchema.pick({ id: true, title: true, note: true, needs: true })
  .extend({ scope: z.array(z.string()) });

export function ledgerAssignment({ id, title, note, needs, scope }: z.infer<typeof assignmentSchema>) {
  return JSON.stringify({ id, title, note, needs, scope });
}

export function changedLedgerAssignment(id?: string) {
  const reason = id ? `Ledger task ${id} changed or is no longer ready.` : "The Ledger assignment changed.";
  return `${reason} Open Project activity in Codebase and prepare the team again.`;
}

function stage(status: string, waiting: boolean): Stage {
  switch (status) {
    case "Installed":
    case "Live": return "done";
    case "Decision": return "decision";
    case "Blocked": return "blocked";
    case "Open": return waiting ? "blocked" : "ready";
    case "Verify": return waiting ? "blocked" : "review";
    case "Tested": return waiting ? "blocked" : "release";
    default: return "other";
  }
}

export function ledgerFlow(data: unknown): LedgerFlow {
  const parsed = ledgerSchema.safeParse(data);
  if (!parsed.success) throw Error("Invalid task data in this project’s ledger.");
  const source = parsed.data.tasks;
  const index = new Map(source.map(task => [task.id, task]));
  if (index.size !== source.length) throw Error("Ledger tasks need unique identifiers.");

  // Ownership and prerequisites are separate graphs. A parent never holds back its children.
  const checked = new Set<string>();
  for (const task of source) {
    const path = new Set<string>();
    let current: Task | undefined = task;
    while (current && !checked.has(current.id)) {
      if (path.has(current.id)) throw Error("Circular parent at " + current.id);
      path.add(current.id);
      if (current.parent === undefined) break;
      current = index.get(current.parent);
      if (!current) throw Error("Missing parent for " + task.id);
    }
    for (const id of path) checked.add(id);
  }

  const visiting = new Set<string>();
  const resolved = new Map<string, LedgerFlowTask>();
  function resolve(id: string): LedgerFlowTask {
    const known = resolved.get(id);
    if (known) return known;
    const task = index.get(id);
    if (!task) throw Error("A prerequisite is missing from this ledger.");
    if (visiting.has(id)) throw Error("Circular prerequisites at " + id);
    visiting.add(id);
    const pending = new Set<string>();
    for (const need of task.needs) {
      const before = resolve(need);
      if (before.group !== "done") pending.add(need);
      else for (const blocker of before.blockers) pending.add(blocker);
    }
    visiting.delete(id);
    const result = {
      ...task, priorityLabel: ledgerPriorities[task.priority]!, blockers: [...pending],
      group: stage(task.status, pending.size > 0),
    };
    resolved.set(id, result);
    return result;
  }

  const tasks = source.map(task => resolve(task.id)).sort((a, b) => a.priority - b.priority);
  return groupTasks(tasks);
}

function groupTasks(tasks: LedgerFlowTask[]): LedgerFlow {
  const groups = stages.map(([id, label]) => ({ id, label, tasks: tasks.filter(task => task.group === id) }));
  return { groups, tasks };
}

export type LedgerRun = {
  id?: string;
  projectCwd?: string;
  status: string;
  tasks?: {
    id?: string;
    kind?: string;
    dependsOn?: string[];
    ledgerTaskId?: string;
    ledgerOutcomeUnknown?: boolean;
    status?: string;
    instruction?: string;
    writeScopes?: string[];
  }[];
};

// The runner validates a complete assignment line. An absent or ambiguous record cannot prove a revision.
function changedAssignment(task: LedgerFlowTask, instruction = "") {
  const lines = instruction.split("\n").filter(line => line.startsWith("{"));
  if (lines.length !== 1) return false;
  try {
    const saved = assignmentSchema.safeParse(JSON.parse(lines[0]!));
    return saved.success && saved.data.id === task.id && ledgerAssignment(saved.data) === lines[0] &&
      ledgerAssignment(task) !== lines[0];
  } catch {
    return false;
  }
}

export function ledgerWithRuns(flow: LedgerFlow, project: string, runs: readonly LedgerRun[]): LedgerFlow {
  const byId = new Map(flow.tasks.map(task => [task.id, task]));
  const holds = new Map<string, string>();
  const claims: { id: string; paths: string[]; unknown: boolean }[] = [];
  for (const run of runs) {
    if (run.projectCwd !== project) continue;
    const steps = run.tasks ?? [];
    const writers = steps.filter(task => task.ledgerTaskId);
    const failedChecks = new Set(steps.flatMap(step =>
      step.kind === "verify" && step.status === "failed" ? step.dependsOn ?? [] : []));
    const unknown = writers.some(task => task.ledgerOutcomeUnknown ||
      (task.status === "running" && run.status !== "running"));
    // The journal reserves the entire team's folders until every writer's outcome is known.
    const active = run.status === "running" || run.status === "pending" || run.status === "inProgress";
    for (const writer of writers) {
      const id = writer.ledgerTaskId!;
      const task = byId.get(id);
      if (unknown || active) {
        claims.push({ id, paths: writer.writeScopes ?? task?.scope ?? [], unknown });
      } else if (task && (writer.status === "succeeded" || writer.status === "completed") &&
        !changedAssignment(task, writer.instruction)) {
        if (writer.id && failedChecks.has(writer.id))
          holds.set(id, "Verification failed. Review the saved run before repeating this assignment.");
        else if (!holds.has(id))
          holds.set(id, "A writer already succeeded. Review the saved run before repeating this assignment.");
      }
    }
  }
  if (!holds.size && !claims.length) return flow;
  claims.sort((a, b) => Number(b.unknown) - Number(a.unknown));
  return groupTasks(flow.tasks.map(task => {
    if (task.group !== "ready") return task;
    const claim = claims.find(item => item.id === task.id || overlapsScope(task.scope, item.paths));
    const holdReason = claim?.unknown ? "A previous run has an unknown outcome. Check the project before retrying." :
      claim ? "A running team has reserved this work." : holds.get(task.id);
    return holdReason ? { ...task, group: "blocked", holdReason } : task;
  }));
}

/** An explicit pick reserves its paths first. Only automatic picks defer Later work. */
export function implementationBatch(flow: LedgerFlow, selected?: LedgerFlowTask, limit = flow.tasks.length): LedgerFlowTask[] {
  const parents = new Set(flow.tasks.map(task => task.parent));
  const functionalWork = flow.tasks.some(task =>
    task.group !== "done" && !parents.has(task.id) && task.priorityLabel !== "Later");
  const ready: LedgerFlowTask[] = [];
  const reserved: string[] = [];

  function admit(task: LedgerFlowTask) {
    if (task.group !== "ready" || !scopedLeaf(task, parents) || overlapsScope(task.scope, reserved)) return false;
    ready.push(task);
    reserved.push(...task.scope);
    return true;
  }

  if (!(limit >= 1)) return [];
  if (selected) {
    const current = flow.tasks.find(task => task.id === selected.id);
    if (!current || !admit(current)) return [];
  }
  for (const task of flow.tasks) {
    if (ready.length + 1 > limit) break;
    if (task.id === selected?.id || (functionalWork && task.priorityLabel === "Later")) continue;
    admit(task);
  }
  return ready;
}

export function overlapsScope(scopes: readonly string[], reserved: readonly string[]): boolean {
  return scopes.some(path => reserved.some(other =>
    path === other || path.startsWith(other + "/") || other.startsWith(path + "/")));
}

export function scopedLeaf(task: LedgerFlowTask, parents: Set<string | undefined>): boolean {
  return !parents.has(task.id) && task.scope.length > 0 && task.scope.length < 256 && task.scope.every(path =>
    path.trim() === path && !/^(?:agents|\.git)(?:\/|$)|^[A-Za-z]:|\p{Cc}/u.test(path) &&
    !path.includes("\\") && path.split("/").every(part => part && part !== "." && part !== ".."));
}

export function firstImplementation(flow: LedgerFlow): LedgerFlowTask | undefined {
  return implementationBatch(flow, undefined, 1)[0];
}

/** Unlike Board assignments, general parallel suggestions exclude shared history. */
export function parallelTasks(flow: LedgerFlow, selected: LedgerFlowTask): LedgerFlowTask[] {
  const parents = new Set(flow.tasks.map(task => task.parent));
  const index = new Map(flow.tasks.map(task => [task.id, task]));
  const used = new Set<string>();
  const paths: string[] = [];

  function admit(task: LedgerFlowTask): boolean {
    if (!["ready", "review", "release"].includes(task.group) || !scopedLeaf(task, parents)) return false;
    if (overlapsScope(task.scope, paths)) return false;
    const chain = new Set([task.id]);
    for (const id of chain) {
      if (used.has(id)) return false;
      const before = index.get(id);
      if (!before) return false;
      for (const need of before.needs) chain.add(need);
    }
    for (const id of chain) used.add(id);
    paths.push(...task.scope);
    return true;
  }

  const first = index.get(selected.id);
  return first && admit(first) ? flow.tasks.filter(admit) : [];
}
