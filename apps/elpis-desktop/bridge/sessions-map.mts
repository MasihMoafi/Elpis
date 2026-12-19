import { agentParentId, agentSpawn, isAgentRun, recordedAgentName, taskFromPath } from "../lib/agent-runs.mts";
import { isArchivedThread } from "./client-thread-decorate.mts";
import type { MapNode, MapState, SessionsGraph } from "../lib/sessions-map.ts";

export type MapThread = {
  id: string;
  name?: string | null | undefined;
  agentNickname?: string | null | undefined;
  cwd?: string | undefined;
  preview?: string | null | undefined;
  workflowTaskTitle?: string | undefined;
  model?: string | null | undefined;
  archived?: boolean | undefined;
  path?: string | null | undefined;
  parentThreadId?: string | null | undefined;
  source?: unknown;
  status?: { type?: string; activeFlags?: string[] } | undefined;
  updatedAt?: number | undefined;
};
type Member = { title?: string; status?: string; model?: string; assignedThreadId?: string | null; threads?: string[] };
type Workflow = {
  id: string;
  /** Older runs did not record the chat that started them. */
  rootThreadId?: string;
  name?: string;
  status: string;
  tasks?: Member[];
};
export type SessionsMapInputs = {
  threads: MapThread[];
  router?: { enabled: boolean; threadId: string | null; tickets?: { title: string; threadId: string }[] };
  workflows?: Workflow[];
  showAllChats?: boolean;
};

function state(status?: string, flags: string[] = []): MapState {
  if (flags.includes("waitingOnApproval") || flags.includes("waitingOnUserInput")) return "needs you";
  if (["failed", "error", "systemError", "blocked"].includes(status ?? "")) return "failed";
  if (["running", "active", "inProgress"].includes(status ?? "")) return "working";
  if (["succeeded", "completed", "done"].includes(status ?? "")) return "done";
  if (status === "unknown") return "unknown";
  return "idle";
}

/** Assemble a read-only graph from the existing thread, router and workflow records. */
export function buildSessionsMap(input: SessionsMapInputs): SessionsGraph {
  // A creator may be returned on each page containing one of its children.
  const byId = new Map<string, MapThread>();
  for (const thread of input.threads) {
    if (isArchivedThread(thread)) continue;
    const previous = byId.get(thread.id);
    if (!previous || (thread.updatedAt ?? 0) > (previous.updatedAt ?? 0)) byId.set(thread.id, thread);
  }
  const threads = [...byId.values()];
  const nodes: SessionsGraph["nodes"] = [], edges: { source: string; target: string }[] = [];
  const included = new Set<string>();
  const addThread = (thread: MapThread, kind: MapNode["kind"], title?: string, status?: string, model?: string) => {
    const id = `thread:${thread.id}`;
    if (included.has(id)) return id;
    included.add(id);
    const chosenModel = model || thread.model;
    const agent = kind === "agent" || kind === "worker" || (kind === "chat" && isAgentRun(thread));
    const spawn = agentSpawn(thread.source);
    const recordedNickname = thread.agentNickname ?? spawn?.agent_nickname ?? spawn?.agentNickname;
    const nickname = typeof recordedNickname === "string" ? recordedNickname.trim() : "";
    const name = agent ? recordedAgentName(thread) : thread.name?.trim();
    // Some lists use the kickoff as the name. Never use that or a nickname as the assignment.
    const named = name !== nickname && name;
    const taskTitle = agent && (title?.trim() || thread.workflowTaskTitle?.trim() || named ||
      taskFromPath(spawn?.agent_path ?? spawn?.agentPath));
    nodes.push({
      id, kind, title: agent ? taskTitle || nickname || "Untitled agent" : title || name || thread.preview || "Untitled",
      ...(taskTitle ? { taskTitle } : {}),
      state: state(status || thread.status?.type, thread.status?.activeFlags), threadId: thread.id,
      ...(chosenModel ? { model: chosenModel } : {}),
      ...(thread.updatedAt !== undefined ? { updatedAt: thread.updatedAt } : {}),
    });
    return id;
  };
  const linked = new Set<string>();
  const link = (source: string, target: string) => {
    const pair = `${source}>${target}`;
    if (source === target || linked.has(pair)) return;
    linked.add(pair);
    edges.push({ source, target });
  };
  const router = input.router;
  const root = router?.enabled && router.threadId ? byId.get(router.threadId) : undefined;
  if (root) {
    const parent = addThread(root, "router", "Elpis");
    for (const ticket of router?.tickets ?? []) {
      const worker = byId.get(ticket.threadId);
      if (worker) link(parent, addThread(worker, "worker", ticket.title));
    }
  }
  for (const run of input.workflows ?? []) {
    const id = `workflow:${run.id}`;
    if (included.has(id)) continue;
    const rootThread = run.rootThreadId ? byId.get(run.rootThreadId) : undefined;
    const agents = (run.tasks ?? []).map(task => ({
      task,
      threads: [...new Set([...(task.threads ?? []), ...(task.assignedThreadId ? [task.assignedThreadId] : [])])]
        .map(threadId => byId.get(threadId))
        .filter((child): child is MapThread => !!child && child.id !== run.rootThreadId),
    }));
    // A finished run whose chat he archived or deleted is history, not a session: a card that opens nothing is noise.
    if (run.rootThreadId && !rootThread && state(run.status) !== "working") continue;
    // A run that recorded no chat is its own group, the run and its agents, joined to nothing it cannot prove (W1).
    if (!run.rootThreadId && state(run.status) !== "working" && !agents.some(agent => agent.threads.length)) continue;
    included.add(id);
    nodes.push({
      id, kind: "workflow", title: run.name || "Workflow", state: state(run.status),
      ...(rootThread?.updatedAt !== undefined ? { updatedAt: rootThread.updatedAt } : {}),
      ...(rootThread ? { threadId: rootThread.id } : {}), ...(rootThread?.model ? { model: rootThread.model } : {}),
    });
    for (const { task, threads: children } of agents)
      for (const child of children) link(id, addThread(child, "agent", task.title, task.status, task.model));
  }
  const children = new Map<string, MapThread[]>();
  for (const thread of threads) {
    const parent = agentParentId(thread);
    if (!parent || !byId.has(parent) || parent === thread.id) continue;
    const list = children.get(parent) ?? [];
    list.push(thread);
    children.set(parent, list);
  }
  const visiting = new Set<string>();
  const visit = (thread: MapThread, parent: string) => {
    if (visiting.has(thread.id)) return;
    visiting.add(thread.id);
    for (const child of children.get(thread.id) ?? []) {
      if (visiting.has(child.id)) continue;
      const childId = addThread(child, "agent");
      link(parent, childId);
      visit(child, childId);
    }
    visiting.delete(thread.id);
  };
  for (const thread of threads) {
    if (!children.has(thread.id) || agentParentId(thread)) continue;
    const existing = `thread:${thread.id}`;
    const workflow = (input.workflows ?? []).find(run => run.rootThreadId && run.rootThreadId === thread.id);
    const parent = included.has(existing) ? existing : workflow ? `workflow:${workflow.id}` : addThread(thread, "chat");
    visit(thread, parent);
  }
  if (input.showAllChats) {
    const workflowRoots = new Set((input.workflows ?? []).map(run => run.rootThreadId));
    threads.filter(thread => !included.has(`thread:${thread.id}`) && !agentParentId(thread) && !workflowRoots.has(thread.id))
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .slice(0, 30)
      .forEach(thread => addThread(thread, "chat"));
  }
  return { nodes, edges };
}
