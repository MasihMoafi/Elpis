import { api } from "./api.ts";
import { ledgerFlow, parallelTasks, type LedgerFlowTask } from "./ledger-flow.ts";

export type ProjectChecklist = {
  name: string;
  asOf: string;
  tasks: LedgerFlowTask[];
};

export async function loadChecklist(root: string, signal?: AbortSignal): Promise<ProjectChecklist> {
  const data = await api<{ name?: unknown; asOf?: unknown; tasks: { id: string }[] }>(
    `/codebase/ledger?root=${encodeURIComponent(root)}`, undefined, signal,
  );
  const { tasks } = ledgerFlow(data);
  const byId = new Map(tasks.map(task => [task.id, task]));
  return {
    name: (typeof data.name === "string" && data.name.trim()) || "Workspace",
    asOf: typeof data.asOf === "string" ? data.asOf.trim() : "",
    tasks: data.tasks.map(({ id }) => byId.get(id)!),
  };
}

export function alongside(task: LedgerFlowTask, tasks: LedgerFlowTask[]): LedgerFlowTask[] {
  const ordered = [...tasks].sort((a, b) => a.priority - b.priority);
  return parallelTasks({ tasks: ordered, groups: [] }, task);
}
