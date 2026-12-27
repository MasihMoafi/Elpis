import { LineageGraph } from "./resources/agent-relationships.mts";
import { agentSpawn, hasAgentSource, recordedAgentName, taskFromPath, workflowOwner } from "../lib/agent-runs.mts";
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
  next?: { tasks?: Member[] };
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
  const visible = input.threads.filter(thread => thread.id?.trim() && !isArchivedThread(thread) && thread.source !== "exec");
  for (const thread of visible) {
    const previous = byId.get(thread.id);
    if (!previous || (thread.updatedAt ?? 0) > (previous.updatedAt ?? 0)) byId.set(thread.id, thread);
  }
  // Old pages can be stale. Let the shared graph check every equally current record for conflicts.
  const lineage = new LineageGraph();
  for (const thread of visible) {
    if ((thread.updatedAt ?? 0) === (byId.get(thread.id)?.updatedAt ?? 0)) lineage.add(thread);
  }
  const threads = [...byId.values()];
  const parents = new Map(threads.map(thread => [thread.id, lineage.directParent(thread.id)]));
  const nodes: SessionsGraph["nodes"] = [], edges: SessionsGraph["edges"] = [];
  const included = new Set<string>();
  const isWorker = (thread: MapThread) => !!thread.parentThreadId || hasAgentSource(thread.source);
  const addThread = (thread: MapThread, kind: MapNode["kind"], title?: string, status?: string, model?: string) => {
    const id = `thread:${thread.id}`;
    if (included.has(id)) return id;
    included.add(id);
    const chosenModel = model || thread.model;
    const agent = kind === "agent" || kind === "worker";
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
  const link = (source: string, target: string, relation?: SessionsGraph["edges"][number]["relation"]) => {
    const pair = JSON.stringify([source, target]);
    if (source === target || linked.has(pair)) return;
    linked.add(pair);
    edges.push(relation ? { source, target, relation } : { source, target });
  };
  const router = input.router;
  const root = router?.enabled && router.threadId ? byId.get(router.threadId) : undefined;
  if (root) {
    const parent = addThread(root, "router", "Elpis");
    const ancestors = new Set<string>();
    for (let id: string | null | undefined = root.id; id && !ancestors.has(id); id = parents.get(id)) ancestors.add(id);
    for (const ticket of router?.tickets ?? []) {
      const worker = byId.get(ticket.threadId);
      if (!worker || ancestors.has(worker.id)) continue;
      const target = addThread(worker, "worker", ticket.title);
      if (parents.get(worker.id) !== root.id) link(parent, target, "ticket");
    }
  }
  for (const run of input.workflows ?? []) {
    const id = `workflow:${run.id}`;
    if (included.has(id)) continue;
    const rootThread = run.rootThreadId ? byId.get(run.rootThreadId) : undefined;
    const agents = [...(run.tasks ?? []), ...(run.next?.tasks ?? [])].map(task => ({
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
      for (const child of children) {
        const current = child.id === workflowOwner(task);
        link(id, addThread(child, "agent", task.title, current ? task.status : undefined, current ? task.model : undefined), "workflow");
      }
  }
  const children = new Map<string, MapThread[]>();
  for (const thread of threads) {
    const parent = parents.get(thread.id);
    if (!parent || !byId.has(parent) || parent === thread.id) continue;
    const list = children.get(parent) ?? [];
    list.push(thread);
    children.set(parent, list);
  }
  // A missing ancestor must not hide a visible lead and its recorded children.
  for (const thread of threads) {
    const parent = parents.get(thread.id);
    if (!children.has(thread.id) || (parent && byId.has(parent))) continue;
    addThread(thread, isWorker(thread) ? "agent" : "chat");
    const branch = [thread];
    for (const member of branch) {
      for (const child of children.get(member.id) ?? []) {
        link(`thread:${member.id}`, addThread(child, "agent"));
        branch.push(child);
      }
    }
  }
  for (const thread of threads) {
    if (!isWorker(thread) || included.has(`thread:${thread.id}`)) continue;
    const activity = state(thread.status?.type, thread.status?.activeFlags);
    if (activity === "working" || activity === "needs you") addThread(thread, "agent");
  }
  if (input.showAllChats) {
    const workflowRoots = new Set((input.workflows ?? []).map(run => run.rootThreadId));
    threads.filter(thread => !included.has(`thread:${thread.id}`) && !parents.get(thread.id) && !workflowRoots.has(thread.id))
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .slice(0, 30)
      .forEach(thread => addThread(thread, isWorker(thread) ? "agent" : "chat"));
  }
  return { nodes, edges };
}
