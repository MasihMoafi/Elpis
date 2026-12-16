import { ledgerFlow, parallelTasks, type LedgerFlowTask } from "./ledger-flow.ts";

export type ProjectChecklist = {
  name: string;
  asOf: string;
  tasks: LedgerFlowTask[];
};

export function preferredLedgerRoot(projects: readonly { root: string; hasLedger?: boolean }[], saved: string | null, current: string | null) {
  return [saved, current].find(id => projects.some(project => project.root === id && project.hasLedger))
    ?? projects.find(project => project.hasLedger)?.root;
}

export type ChecklistSource = { name?: unknown; asOf?: unknown; tasks: { id: string }[] };

export function parseChecklist(data: ChecklistSource): ProjectChecklist {
  const { tasks } = ledgerFlow(data);
  const byId = new Map(tasks.map(task => [task.id, task]));
  return {
    name: (typeof data.name === "string" && data.name.trim()) || "Workspace",
    asOf: typeof data.asOf === "string" ? data.asOf.trim() : "",
    tasks: data.tasks.map(({ id }) => byId.get(id)!),
  };
}

// Keep only validated snapshots in renderer memory. The initial project response can
// supply the first read, while every later visit checks the selected root again.
const recent = new Map<string, { data: ProjectChecklist; initial: boolean }>();
export function rememberChecklist(root: string, data: ProjectChecklist, initial = false) {
  recent.delete(root);
  if (!data.tasks.length) return;
  recent.set(root, { data, initial });
  const oldest = recent.keys().next().value;
  if (recent.size > 4 && oldest !== undefined) recent.delete(oldest);
}

export const cachedChecklist = (root: string) => recent.get(root)?.data;
export const forgetChecklist = (root: string) => recent.delete(root);
export function takeInitialChecklist(root: string) {
  const entry = recent.get(root);
  if (!entry?.initial) return;
  entry.initial = false;
  return entry.data;
}

export function alongside(task: LedgerFlowTask, tasks: LedgerFlowTask[]): LedgerFlowTask[] {
  const ordered = [...tasks].sort((a, b) => a.priority - b.priority);
  return parallelTasks({ tasks: ordered, groups: [] }, task);
}
