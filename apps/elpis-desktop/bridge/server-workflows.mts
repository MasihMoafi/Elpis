import { randomUUID } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { agentParentId, recordedAgentName } from "../lib/agent-runs.mts";
import { BridgeError, object, text } from "./validate.mts";
import { elpisHome } from "./client-paths.mts";
import { planCanvas } from "./canvas-plan.mts";
import { workflowWorkspace } from "./folders.mts";
import { body, json } from "./server-http.mts";
import { messagePage } from "./roadmap-messages.mts";
import { buildSessionsMap, type MapThread, type SessionsMapInputs } from "./sessions-map.mts";

const START_WAIT = 15 * 60_000;

/** How long one reading of the map is shared: it pages every chat and agent run, so refreshes close together reuse it. */
const MAP_SHARED_MS = 1500;
const maps = new WeakMap<object, Map<boolean, { at: number; graph: Promise<unknown> }>>();
/** The whole chat list is paged at most once in this time (W8: the open Map paged every chat each 5 s), unless a chat
 * changed: a chat that starts, ends a turn, changes state, is renamed, archived or deleted is read again at once. */
const CHATS_KEPT_MS = 15_000;
const CHAT_CHANGES = new Set([
  "thread/started",
  "thread/status/changed",
  "thread/name/updated",
  "thread/archived",
  "thread/unarchived",
  "thread/deleted",
  "thread/closed",
  "turn/started",
  "turn/completed",
  "turn/aborted",
]);
type LiveChat = MapThread & { worked?: boolean };
type ChatList = {
  at: number;
  changed: boolean;
  threads?: Promise<MapThread[]>;
  live: Map<string, LiveChat>;
  agents: Map<string, LiveChat>;
};
type ChatParams = { threadId?: unknown; thread?: MapThread; status?: MapThread["status"]; threadName?: string };
type ChatEvent = { type?: string; data?: { method?: string; params?: ChatParams } };
const chatLists = new WeakMap<object, ChatList>();
/** Limit unlisted drafts separately so a burst of agents cannot evict their own parent or siblings. */
const LIVE_KEPT = 200;

/** W2 (12 Nov, his real app): the engine lists a chat only once its first turn has written its record (its list leaves
 * out a chat with no preview), so a new chat was off the Map for its whole first turn. The bridge hears every chat
 * start and change state; the Map keeps those it has heard work until the list holds them. */
function hear({ live, agents }: ChatList, method: string | undefined, params: ChatParams | undefined) {
  const id = params?.thread?.id ?? params?.threadId;
  if (typeof id !== "string") return;
  if (method === "thread/started" && params?.thread) {
    const { name, agentNickname, cwd, workflowTaskTitle, model, path, source, status, updatedAt, archived } = params.thread;
    const parentThreadId = agentParentId(params.thread);
    // The start event may carry entire turns. Keep only the fields used for map cards and filtering.
    const row = { id, name, agentNickname, cwd, workflowTaskTitle, model, path, source, status, updatedAt, archived, parentThreadId };
    if (parentThreadId) {
      live.delete(id);
      row.name = recordedAgentName(params.thread);
      if (!agents.has(id)) agents.set(id, row);
    } else if (!agents.has(id) && !live.has(id)) live.set(id, { ...row, preview: params.thread.preview });
    if (live.size > LIVE_KEPT) live.delete(live.keys().next().value!);
    return;
  }
  const chat = agents.get(id) ?? live.get(id);
  if (!chat) return;
  if (method === "thread/deleted" || method === "thread/archived" || method === "thread/closed") {
    live.delete(id);
    agents.delete(id);
  } else if (method === "thread/name/updated") chat.name = params?.threadName ?? null;
  else if (method === "turn/started") Object.assign(chat, { status: { type: "active" }, worked: true });
  else if (method === "turn/completed" || method === "turn/aborted") chat.status = { type: "idle" };
  else if (method === "thread/status/changed" && params?.status) {
    chat.status = params.status;
    if (params.status.type === "active") chat.worked = true;
  }
}

/** Follows the chats of one client from the moment the desktop server is up (startDesktopServer calls it), so a worker
 * the router started before the Map was first opened is on the Map in its first turn. Once per client. */
export function followChats(client: import("./server-http.mts").ServerState["client"]): ChatList {
  const known = chatLists.get(client);
  if (known) return known;
  const list: ChatList = { at: 0, changed: true, live: new Map(), agents: new Map() };
  chatLists.set(client, list);
  client.on("event", (value: ChatEvent) => {
    if (value.type === "connection" || (value.type === "message" && CHAT_CHANGES.has(value.data?.method ?? "")))
      list.changed = true;
    if (value.type === "message") hear(list, value.data?.method, value.data?.params);
  });
  return list;
}

async function chatList({ client, options }: import("./server-http.mts").ServerState): Promise<MapThread[]> {
  const list = followChats(client);
  const threads = await listedChats(client, list, options && (options.elpisHome ?? elpisHome()));
  for (const thread of threads) {
    list.live.delete(thread.id);
    list.agents.delete(thread.id);
  }
  // A chat created and never given a message does not have to show; one that has worked shows its live state.
  const live = [...list.live.values()].filter(chat => chat.worked).map(({ worked: _, ...chat }) => chat);
  return [...threads, ...live, ...list.agents.values()];
}

function listedChats(client: import("./server-http.mts").ServerState["client"], list: ChatList, home?: string): Promise<MapThread[]> {
  if (list.threads && !list.changed && Date.now() - list.at < CHATS_KEPT_MS) return list.threads;
  const threads = mapChats(client, home);
  Object.assign(list, { at: Date.now(), changed: false, threads });
  // A reading that failed is not kept: the next refresh pages again.
  threads.catch(() => {
    if (list.threads === threads) list.changed = true;
  });
  return threads;
}

// An ordinary thread/list omits rows without a preview. The spawn index tells us which
// visible families need an ancestor query. Only the engine supplies cards, permissions and status.
function incompleteFamilies(home: string, threads: MapThread[]) {
  const listed = new Set(threads.map(thread => thread.id));
  const roots = new Set<string>();
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path.join(home, "state_5.sqlite"), { readOnly: true });
    const parents = new Map<string, string>();
    for (const edge of db.prepare(`
      SELECT e.parent_thread_id, e.child_thread_id FROM thread_spawn_edges e
      JOIN threads p ON p.id = e.parent_thread_id AND p.archived = 0
      JOIN threads c ON c.id = e.child_thread_id AND c.archived = 0
    `).iterate()) parents.set(String(edge.child_thread_id), String(edge.parent_thread_id));
    for (const [child, parent] of parents) {
      if (listed.has(child) || !listed.has(parent)) continue;
      let root = parent;
      const seen = new Set<string>();
      while (parents.has(root) && !seen.has(root)) {
        seen.add(root);
        root = parents.get(root)!;
      }
      if (!seen.has(root) && listed.has(root)) roots.add(root);
    }
  } catch {
    // Older and remote engines may have no local index. Their live and listed cards still work.
  } finally { db?.close(); }
  return roots;
}

async function mapChats(client: import("./server-http.mts").ServerState["client"], home?: string) {
  const threads = await pageChats(client);
  if (!home) return threads;
  for (const root of incompleteFamilies(home, threads)) {
    const family = await pageChats(client, root).catch(() => []);
    threads.push(...family.filter(thread => agentParentId(thread)));
  }
  return threads;
}

async function pageChats(client: import("./server-http.mts").ServerState["client"], ancestorThreadId?: string) {
  const threads: MapThread[] = [];
  const seen = new Set<string>();
  let cursor: string | null | undefined;
  do {
    const page = await client.listThreads({
      limit: 100, includeAgentRuns: true,
      ...(ancestorThreadId ? { ancestorThreadId } : {}), ...(cursor ? { cursor } : {}),
    });
    threads.push(...page.data);
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) break;
    if (cursor) seen.add(cursor);
  } while (cursor);
  return threads;
}

/** The map of his sessions: the router and its workers, chats with their agents, and workflow runs. */
function sessionsMap(state: import("./server-http.mts").ServerState, all: boolean): Promise<unknown> {
  const shared = maps.get(state.client) ?? new Map<boolean, { at: number; graph: Promise<unknown> }>();
  maps.set(state.client, shared);
  const recent = shared.get(all);
  if (recent && Date.now() - recent.at < MAP_SHARED_MS) return recent.graph;
  const graph = readSessionsMap(state, all);
  shared.set(all, { at: Date.now(), graph });
  // A reading that failed is not kept: the next refresh tries again.
  graph.catch(() => shared.delete(all));
  return graph;
}

async function readSessionsMap(state: import("./server-http.mts").ServerState, all: boolean) {
  const { client, mother } = state;
  const threads = await chatList(state);
  const background = await state.automations?.backgroundThreadIds(threads);
  const visible = threads.filter(thread => !background?.has(thread.id));
  const listed = await mother.list(visible as Parameters<typeof mother.list>[0], { includeAgentRuns: true });
  const history = await client.workflowHistory();
  return buildSessionsMap({
    threads: listed,
    router: mother.sessionLinks(),
    // A run is kept without its root chat: older runs did not record one (W1).
    workflows: history.data.filter(run => typeof run.id === "string" && !background?.has(run.rootThreadId ?? "")) as NonNullable<
      SessionsMapInputs["workflows"]
    >,
    showAllChats: all,
  });
}

export type ScheduledWorkflowJob = {
  taskId: string;
  title: string;
  request: string;
  cwd: string;
  workflow: { id: string; name: string; board: unknown };
};

/** The service announces scheduled workflows to open windows. The first window to claim a run
 * starts the saved board in the background and reports the run's chat. */
export function createWorkflowDispatcher({
  event,
  claimWait = 60_000,
}: {
  event: (payload: { type: string; data: unknown }) => void;
  claimWait?: number;
}) {
  const workflowJobs = new Map<
    unknown,
    {
      taskId: string;
      claimed: boolean;
      settle: (error: string | Error | null, threadId?: string) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  return {
    dispatch(job: ScheduledWorkflowJob): Promise<{ threadId: string }> {
      return new Promise((resolve, reject) => {
        const token = randomUUID();
        const settle = (error: string | Error | null, threadId?: string) => {
          const pending = workflowJobs.get(token);
          if (!pending) return;
          clearTimeout(pending.timer);
          workflowJobs.delete(token);
          if (error) reject(error instanceof Error ? error : new Error(error));
          else resolve({ threadId: threadId as string });
        };
        workflowJobs.set(token, {
          taskId: job.taskId,
          claimed: false,
          settle,
          timer: setTimeout(() => settle("No Elpis window was open to run it"), claimWait),
        });
        event({
          type: "automationWorkflow",
          data: {
            token,
            taskId: job.taskId,
            title: job.title,
            request: job.request,
            cwd: job.cwd,
            workflow: { id: job.workflow.id, name: job.workflow.name },
            board: job.workflow.board,
          },
        });
      });
    },
    handleAction(id: string, action: "claim" | "result", fields: Record<string, unknown>) {
      const job = workflowJobs.get(fields.token);
      if (!job || job.taskId !== id) return { granted: false };
      if (action === "claim") {
        object(fields, ["token"]);
        if (job.claimed) return { granted: false };
        job.claimed = true;
        clearTimeout(job.timer);
        job.timer = setTimeout(() => job.settle("The window did not report whether the workflow started"), START_WAIT);
        return { granted: true };
      }
      object(fields, ["token", "threadId", "error"]);
      if (typeof fields.threadId === "string") job.settle(null, text(fields.threadId, "chat", 200));
      else job.settle(text(fields.error ?? "The workflow did not start", "error", 2000));
      return { recorded: true };
    },
    cancel(taskId: string) {
      for (const job of workflowJobs.values()) {
        if (job.taskId === taskId && !job.claimed)
          job.settle(new DOMException("Automation was paused or deleted before delivery", "AbortError"));
      }
    },
    close() {
      for (const job of workflowJobs.values()) job.settle("Elpis closed before the workflow started");
    },
  };
}

export async function handleWorkflowRoutes(
  state: import("./server-http.mts").ServerState,
  request: import("node:http").IncomingMessage,
  response: import("node:http").ServerResponse,
  url: URL,
  method: string,
  automationTool = false,
) {
  const { client, options, experimentLab, automations, workflowDispatcher } = state;
  if (url.pathname === "/api/workflows/messages" && method === "GET") {
    const before = url.searchParams.has("before") ? Number(url.searchParams.get("before")) : undefined;
    if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) throw new BridgeError("Invalid history cursor.");
    json(response, 200, await messagePage(options.elpisHome ?? elpisHome(), before));
    return true;
  }
  if (url.pathname === "/api/sessions-map" && method === "GET") {
    json(response, 200, await sessionsMap(state, url.searchParams.get("all") === "1"));
    return true;
  }
  if (url.pathname === "/api/canvas/plan" && method === "POST") {
    // Stop in the app closes this request, which ends the planner's background turn.
    const stop = new AbortController();
    response.once("close", () => {
      if (!response.writableEnded) stop.abort();
    });
    json(response, 200, await planCanvas(client, await body(request), { signal: stop.signal }));
    return true;
  }
  if (url.pathname === "/api/experiment-lab") {
    if (method === "GET") {
      json(response, 200, {
        record: await experimentLab.read(url.searchParams.get("id") || undefined),
        entries: await experimentLab.list(),
      });
      return true;
    }
    const input = await body(request);
    if (input?.action === "stop") {
      object(input, ["action"]);
      json(response, 200, { record: await experimentLab.stop(), entries: await experimentLab.list() });
      return true;
    }
    json(response, 200, { record: await experimentLab.start(input), entries: await experimentLab.list() });
    return true;
  }
  // GET lists them, POST creates one; POST to one task { action: 'update' | 'delete' | 'run', ...fields }.
  const automation = url.pathname.match(/^\/api\/automations(?:\/([a-f0-9-]{36}))?$/);
  if (automation) {
    if (!automations) throw new BridgeError("Automations are off in this window", 503);
    const id = automation[1];
    if (!id) {
      if (method === "GET") json(response, 200, { data: await automations.list() });
      else {
        // Only the desktop tool's credential authenticates the calling chat.
        const source = automationTool ? request.headers["x-elpis-automation-source"] : undefined;
        json(response, 201, await automations.create(await body(request), source));
      }
      return true;
    }
    if (method === "POST") {
      const { action, ...fields } = (await body(request)) ?? {};
      if (action === "run") {
        object(fields, []);
        json(response, 200, await automations.runNow(id));
        return true;
      }
      if (action === "delete") {
        object(fields, []);
        json(response, 200, await automations.remove(id));
        return true;
      }
      if (action === "update") {
        json(response, 200, await automations.update(id, fields));
        return true;
      }
      // The window's half of a scheduled workflow run: claim it (one window only), then report its chat or error.
      if (action === "claim" || action === "result") {
        json(response, 200, workflowDispatcher.handleAction(id, action, fields));
        return true;
      }
      throw new BridgeError("Action must be update, delete, run, claim or result");
    }
  }
  if (url.pathname === "/api/workflows/workspace" && method === "POST") {
    object(await body(request), []);
    json(response, 200, await workflowWorkspace(options.elpisHome ?? elpisHome()));
    return true;
  }
  if (url.pathname === "/api/workflows/history" && method === "GET") {
    if ([...url.searchParams.keys()].length) throw new BridgeError("Unexpected workflow history parameters");
    json(response, 200, await client.workflowHistory());
    return true;
  }
  if (url.pathname === "/api/workflows/history/undo" && method === "POST") {
    json(response, 200, await client.undoWorkflowHistory(await body(request)));
    return true;
  }
  const removeHistory = url.pathname.match(/^\/api\/workflows\/history\/([a-f0-9-]{36})\/remove$/i);
  if (removeHistory && method === "POST") {
    json(response, 200, await client.removeWorkflowHistory(removeHistory[1], await body(request)));
    return true;
  }
  if (url.pathname === "/api/workflows" && method === "GET") {
    if (
      [...url.searchParams.keys()].some(key => key !== "threadId") ||
      url.searchParams.getAll("threadId").length !== 1
    )
      throw new BridgeError("Choose one workflow conversation");
    json(response, 200, await client.workflows(url.searchParams.get("threadId")));
    return true;
  }
  // Workflows that run until they finish (SPEC WR7).
  if (url.pathname === "/api/workflow-runs" && method === "GET") {
    if ([...url.searchParams.keys()].some(key => key !== "threadId") || url.searchParams.getAll("threadId").length > 1)
      throw new BridgeError("Unexpected workflow run parameters");
    json(response, 200, await client.scriptRuns(url.searchParams.get("threadId") ?? undefined));
    return true;
  }
  if (url.pathname === "/api/workflow-runs" && method === "POST") {
    json(response, 200, await client.startScriptRun(await body(request)));
    return true;
  }
  const scriptRun = url.pathname.match(
    /^\/api\/workflow-runs\/(wf_[0-9a-f-]{36})(?:\/(stop|resume|agents\/(a[0-9a-f]{16})\/skip))?$/,
  );
  if (scriptRun && !scriptRun[2] && method === "GET") {
    json(response, 200, await client.scriptRun(scriptRun[1]));
    return true;
  }
  if (scriptRun?.[2] === "stop" && method === "POST") {
    json(response, 200, await client.stopScriptRun(scriptRun[1]));
    return true;
  }
  if (scriptRun?.[2] === "resume" && method === "POST") {
    json(response, 200, await client.resumeScriptRun(scriptRun[1]));
    return true;
  }
  if (scriptRun?.[3] && method === "POST") {
    json(response, 200, await client.skipScriptAgent(scriptRun[1], scriptRun[3]));
    return true;
  }
  if (url.pathname === "/api/workflows/run" && method === "POST") {
    json(response, 200, await client.runWorkflow(await body(request)));
    return true;
  }
  if (url.pathname === "/api/workflows/presets" && method === "GET") {
    json(response, 200, client.workflowPresets());
    return true;
  }
  if (url.pathname === "/api/workflows/presets" && method === "POST") {
    json(response, 200, await client.runWorkflowPreset(await body(request)));
    return true;
  }
  const workflowRun = url.pathname.match(/^\/api\/workflows\/([a-f0-9-]{36})$/i);
  if (workflowRun && method === "GET") {
    json(response, 200, await client.workflowRun(workflowRun[1]));
    return true;
  }
  const workflowOutput = url.pathname.match(
    /^\/api\/workflows\/([a-f0-9-]{36})\/nodes\/([A-Za-z0-9_-]{1,100})\/output$/i,
  );
  if (workflowOutput && method === "GET") {
    json(response, 200, await client.workflowAgentOutput(workflowOutput[1], workflowOutput[2]));
    return true;
  }
  const workflowMessage = url.pathname.match(
    /^\/api\/workflows\/([a-f0-9-]{36})\/nodes\/([A-Za-z0-9_-]{1,100})\/messages$/i,
  );
  if (workflowMessage && method === "POST") {
    json(response, 200, await client.steerWorkflow(workflowMessage[1], workflowMessage[2], await body(request)));
    return true;
  }
  const workflowMerge = url.pathname.match(/^\/api\/workflows\/([a-f0-9-]{36})\/merge$/i);
  if (workflowMerge && method === "POST") {
    json(response, 200, await client.mergeWorkflow(workflowMerge[1], await body(request)));
    return true;
  }
  const workflowResume = url.pathname.match(/^\/api\/workflows\/([a-f0-9-]{36})\/resume$/i);
  if (workflowResume && method === "POST") {
    json(response, 200, await client.resumeWorkflow(workflowResume[1], await body(request)));
    return true;
  }
  return false;
}
