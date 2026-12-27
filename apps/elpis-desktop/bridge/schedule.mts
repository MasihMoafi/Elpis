// Automations send scheduled prompts to a fixed chat or a new chat on each run (bridge/schedule-rules.mts).
// The timer runs while Elpis is open or in the tray. As in DeepSeek Harness, missed runs collapse into
// one run at the next start. Tasks live in <ELPIS_HOME>/automations/tasks.json.
// A task can specify its model, provider and effort (E26). If the chosen model cannot run,
// report the failure without switching models.
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { BRIDGED_PROVIDERS, bridgedProviderOf } from "../lib/bridged-models.mts";
import { scheduledFirstInput } from "./scheduled-inputs.mts";
import { agentParentId } from "../lib/agent-runs.mts";
import { DEFAULT_SCHEDULE_TARGET, type ScheduledRun as Run, type ScheduleTarget } from "../lib/scheduled-run.mts";
import { BridgeError, object, projectFolder, text, threadId as chatId } from "./validate.mts";
import { describeRule, legacyRule, nextRun, parseRule, sameRule } from "./schedule-rules.mts";
import {
  quotaStopLine,
  unconnectedLine,
  unlistedModelLine,
  workflowModelRoutes,
  workflowRoute,
} from "./workflow-models.mts";

type Board = { nodes: unknown[] };
type Workflow = { id: string; name: string; board?: Board | undefined };
type TurnEvent = {
  method?: string;
  params?: { threadId?: unknown; turnId?: unknown; turn?: { id?: unknown; status?: unknown } };
};
type Task = {
  id: string;
  title: string;
  prompt: string;
  cwd: string | null;
  rule: string;
  target: ScheduleTarget;
  status: string;
  threadId: string | null;
  sourceThreadId?: string;
  runs: Run[];
  lastRunAt: number | null;
  nextRunAt: number | null;
  createdAt: number;
  updatedAt: number;
  workflow?: Workflow | null;
  /** The chat's model, its connection (none for a subscription route or the engine's own list) and effort; none: the
   * app's default at run time. Tasks saved before 12 Nov have none. */
  model?: string | null;
  provider?: string | null;
  effort?: string | null;
};
type Route = { model: string; provider: string | null; effort: string | null };
type Timers = { set: (fn: () => void, ms: number) => object; clear: (handle: object) => unknown };
type Client = {
  scheduledInputs?: import("./scheduled-inputs.mts").ScheduledInputs;
  createThread: (body: {
    cwd?: string;
    name: string;
    automatic: boolean;
    model?: string;
    provider?: string;
  }) => Promise<{ thread?: { id?: string } }>;
  send: (id: string, body: { text: string; automatic: boolean; model?: string; effort?: string }, source: "schedule") => Promise<unknown>;
  /** The current model list: the engine's, or one connection's (bridge/client-models.mts). */
  models?: (options?: { provider?: string; cursor?: string; refresh?: boolean }) =>
    Promise<{ data?: { model: string }[]; nextCursor?: string | null }>;
  readThreadMetadata?: (id: string) => Promise<ListedThread & { model?: string | null | undefined }>;
  settings?: () => Promise<{ managed?: { modelProvider?: string | null } }>;
  /** The subscriptions and their usage (bridge/client-settings.mts impl_providers). */
  providers?: () => Promise<Parameters<typeof workflowModelRoutes>[1]>;
};

const TARGETS = ["reuse", "new", "telegram", "matilda"],
  RUN_LIMIT = 50,
  LONGEST_WAIT = 2 ** 31 - 1,
  /** How long a run waits for Elpis to connect to its runtime before it fails (14 Nov). */
  CONNECT_WAIT = 3 * 60_000,
  /** Thrown by a run still waiting for the connection when the app closes: not recorded, so it runs at the next start. */
  STOPPED = new Error("Elpis closed before the run started"),
  CANCELLED = new Error("Automation was paused or deleted before delivery");

const credits = BRIDGED_PROVIDERS.find(item => item.id === "openai-credits")!;

// The bridge owns this prefix. A configured provider would select a different catalog and carrier.
function routeOf(task: Pick<Task, "model" | "provider" | "effort">): Route | null {
  if (!task.model) return null;
  const { model, provider = null, effort = null } = task;
  const prefixed = model.startsWith(credits.prefix);
  if (!prefixed && provider !== credits.id) return { model, provider, effort };
  const id = prefixed ? model.slice(credits.prefix.length) : model;
  if ((provider && provider !== credits.id && provider !== "openai") ||
      !/^[A-Za-z0-9][A-Za-z0-9._:@+-]*$/.test(id) || id.length + credits.prefix.length > 200)
    throw new BridgeError("Choose one model from OpenAI API credits without a conflicting connection.");
  return { model: credits.prefix + id, provider: null, effort };
}

type ListedThread = { id: string; parentThreadId?: string | null | undefined; source?: unknown };

async function reviewOwner(file: string) {
  try {
    const owner = path.join(path.dirname(file), "matilda-review", "owner.json");
    const id: unknown = JSON.parse(await fs.readFile(owner, "utf8"))?.automationId;
    return typeof id === "string" && id.trim() ? id : null;
  } catch {
    // An absent or unreadable local preference leaves every task visible.
    return null;
  }
}

/** `dispatchWorkflow(job)` runs a scheduled workflow in an open window and resolves to its chat. */
export function createSchedule({
  client,
  file,
  boardDirectory,
  linkedEffort,
  now = Date.now,
  timers = { set: setTimeout, clear: clearTimeout } as Timers,
  dispatchWorkflow,
  cancelWorkflow,
  reviewTelegram,
  queueNotice,
}: {
  client: Client;
  file: string;
  boardDirectory?: string;
  linkedEffort?: (threadId: string) => Promise<string | undefined>;
  now?: () => number;
  timers?: Timers;
  dispatchWorkflow?: (job: object) => Promise<{ threadId: string }>;
  cancelWorkflow?: (taskId: string) => void;
  reviewTelegram?: () => Promise<void>;
  queueNotice?: (message: string, sourceThreadId?: string, occurrence?: string) => Promise<void>;
}) {
  let tasks: Task[] = [],
    timer: object | undefined,
    closed = false,
    writing = Promise.resolve();
  let review: Task | undefined;
  const reviewThreads = new Set<string>();
  const boardJobs = new Map<string, { task: Task; created: boolean }>();
  const boardTask = (task: Task) => !!boardDirectory && task.cwd === boardDirectory &&
    task.target === "reuse" && !task.workflow;
  // Only follow recorded parent links. A title, a reminder's source or a matching project never establishes ownership.
  function rememberChildren(threads: readonly ListedThread[]) {
    if (!reviewThreads.size || !threads.length) return;
    const children = new Map<string, string[]>();
    for (const thread of threads) {
      const parent = agentParentId({ parentThreadId: thread.parentThreadId ?? null, source: thread.source });
      if (!parent) continue;
      const ids = children.get(parent) ?? [];
      ids.push(thread.id);
      children.set(parent, ids);
    }
    // Set iteration visits newly added children too, even when the page lists grandchildren first.
    for (const id of reviewThreads)
      for (const child of children.get(id) ?? []) reviewThreads.add(child);
  }
  // Search and restored tabs may supply only a grandchild. Follow recorded links
  // through metadata without resuming the missing chats or adding them to the page.
  async function reviewAncestry(threads: readonly ListedThread[]) {
    if (!reviewThreads.size || !client.readThreadMetadata || !threads.length) return threads;
    const rows = [...threads];
    const seen = new Set(rows.map(row => row.id));
    const pending: string[] = [];
    function queueParent(row: ListedThread) {
      if (reviewThreads.has(row.id)) return;
      const parent = agentParentId(row);
      if (!parent || reviewThreads.has(parent) || seen.has(parent)) return;
      seen.add(parent);
      pending.push(parent);
    }
    for (const row of threads) queueParent(row);
    for (let start = 0; start < pending.length;) {
      const batch = pending.slice(start, start + 4);
      start += batch.length;
      const parents = await Promise.all(batch.map(async id => {
        const row = await client.readThreadMetadata?.(id).catch(() => undefined);
        return row?.id === id ? row : undefined;
      }));
      for (const parent of parents) {
        if (!parent) continue;
        rows.push(parent);
        queueParent(parent);
      }
    }
    return rows;
  }
  const shown = ({ sourceThreadId: _source, ...task }: Task) => ({
    ...task,
    ...(review?.id === task.id ? { background: true } : {}),
    ...(task.workflow ? { workflow: { id: task.workflow.id, name: task.workflow.name } } : {}),
    description: describeRule(task.rule),
  });
  const running = new Map<string, Promise<ReturnType<typeof shown>>>(); // task id -> its run in flight
  const revisions = new WeakMap<Task, number>(); // pause or deletion revokes a run that has not yet sent
  const pauses = new Set<() => void>(); // runs waiting for the connection
  const loaded = (async () => {
    try {
      const saved = JSON.parse(await fs.readFile(file, "utf8")) as {
        scheduledInputs?: unknown;
        tasks?: (Task & { anchor?: number; background?: unknown })[];
      };
      // Rules saved before 6 Nov were local-time objects; they become RFC 5545 text in this computer's zone.
      tasks = (Array.isArray(saved?.tasks) ? saved.tasks : []).map(({ background: _background, ...task }) => ({
        ...task,
        rule: legacyRule(task.rule, task.anchor ?? task.createdAt),
      }));
      client.scheduledInputs?.restore(saved?.scheduledInputs);
      for (const task of tasks)
        for (const run of task.runs ?? [])
          if (run.threadId && run.turnId) client.scheduledInputs?.previous(run.threadId, run.turnId, task.prompt);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new BridgeError(`Automations could not be read from ${file}: ${(error as Error).message}`, 500);
    }
    for (const task of tasks)
      if (boardTask(task) && task.threadId && task.runs?.some(run => run.threadId === task.threadId && run.turnId))
        boardJobs.set(task.threadId, { task, created: false });
    const owner = await reviewOwner(file);
    review = owner ? tasks.find(task => task.id === owner) : undefined;
    if (review) {
      if (review.target === "reuse" && review.threadId) reviewThreads.add(review.threadId);
      for (const run of review.runs ?? []) if (run.threadId) reviewThreads.add(run.threadId);
    }
    arm();
  })();
  const save = () =>
    (writing = writing.then(async () => {
      await fs.mkdir(path.dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      await fs.writeFile(temporary, JSON.stringify({ version: 1, tasks, scheduledInputs: client.scheduledInputs }, null, 2));
      await fs.rename(temporary, file);
    }));
  const find = (id: string) => {
    const task = tasks.find(item => item.id === id);
    if (!task) throw new BridgeError("That automation no longer exists", 404);
    return task;
  };

  /** Waits `ms` on the schedule's timers; close() ends every wait at once. */
  function pause(ms: number) {
    return new Promise<void>(resolve => {
      const handle = timers.set(() => {
        pauses.delete(stop);
        resolve();
      }, ms);
      (handle as { unref?: () => void } | undefined)?.unref?.();
      const stop = () => {
        timers.clear(handle);
        resolve();
      };
      pauses.add(stop);
    });
  }

  /** The current model list for a run. While Elpis has no connection to its runtime (at its start, or reconnecting)
   * the read fails with 503 or 504; the run then waits, up to `wait` ms, and nothing is judged until the list is read
   * (14 Nov: two runs missed overnight failed at the app's start as "not in the current model list"). */
  async function readModels(route: Route | null, wait: number, check?: () => void) {
    const named = route && { model: route.model, provider: workflowRoute(route.model, route.provider ?? "").provider };
    const deadline = now() + wait;
    for (let attempt = 0; ; attempt++) {
      check?.();
      try {
        if (route && bridgedProviderOf(route.model)?.id === credits.id) {
          const seen = new Set<string>();
          let page = await client.models!({ refresh: true });
          while (page.nextCursor && !page.data?.some(item => item.model === route.model)) {
            if (seen.has(page.nextCursor)) throw new BridgeError("Repeated cursor in the model list.");
            seen.add(page.nextCursor);
            check?.();
            page = await client.models!({ cursor: page.nextCursor });
          }
          return page;
        }
        return await client.models!(route?.provider ? { provider: route.provider } : {});
      } catch (error) {
        if (![503, 504].includes((error as { status?: number })?.status ?? 0)) {
          // Connected, but this list cannot be read: a task without a model does not need it.
          if (!named) return null;
          throw new BridgeError(`${unlistedModelLine(named, "automation")} (${(error as Error).message})`);
        }
        if (closed) throw STOPPED;
        const ms = Math.min(1000 * 2 ** attempt, 10_000, deadline - now());
        if (ms <= 0 && !wait)
          throw new BridgeError("Elpis is not connected to its runtime, so the model could not be checked; try again", 503);
        if (ms <= 0) throw new BridgeError(unconnectedLine(named, Math.round(wait / 60_000)), 503);
        await pause(ms);
        if (closed) throw STOPPED;
      }
    }
  }

  /** Throws the one line saying why the route cannot run: its model is not in the current list, or its subscription's
   * plan limit is reached. `quota`: also ask the subscriptions (at run time; a task being saved only needs the list).
   * `wait`: how long a run waits for Elpis to connect before the list is read; a task being saved does not wait. */
  async function checkRoute(route: Route, quota: boolean, wait = 0, check?: () => void) {
    const named = { model: route.model, provider: workflowRoute(route.model, route.provider ?? "").provider };
    const usesCredits = named.provider === credits.id;
    if (!client.models) {
      if (usesCredits) throw new BridgeError(unlistedModelLine(named, "automation"));
      return;
    }
    const listed = (await readModels(route, wait, check)) ?? { data: [] };
    if (!(listed?.data ?? []).some(item => item.model === route.model))
      throw new BridgeError(unlistedModelLine(named, "automation"));
    if (usesCredits) {
      if ((await client.settings?.())?.managed?.modelProvider)
        throw new BridgeError("OpenAI API credits are restricted by managed settings.", 403);
      return;
    }
    if (!quota || !client.providers) return;
    const providers = await client.providers().catch(() => null);
    const subscription = providers
      ? workflowModelRoutes(listed.data ?? [], providers).find(
          item => item.model === route.model && item.provider === named.provider,
        )
      : undefined;
    if (subscription?.exhausted)
      throw new BridgeError(quotaStopLine(named, false, subscription.resetsAt ?? null, "automation"), 409);
  }

  /** One timer for the earliest active task; a task already due runs now. */
  function arm() {
    if (timer) timers.clear(timer);
    timer = undefined;
    if (closed) return;
    const due = tasks.filter(task => task.status === "active" && task.nextRunAt != null && !running.has(task.id));
    if (!due.length) return;
    const wait = Math.max(0, Math.min(...due.map(task => task.nextRunAt!)) - now());
    timer = timers.set(tick, Math.min(wait, LONGEST_WAIT));
    (timer as { unref?: () => void } | undefined)?.unref?.();
  }
  function tick() {
    timer = undefined;
    for (const task of tasks)
      if (task.status === "active" && task.nextRunAt != null && task.nextRunAt <= now() && !running.has(task.id))
        void run(task, task.nextRunAt);
    arm();
  }

  // A fast turn may finish before send returns its ID. Buffer only outcomes for chats currently sending.
  const sending = new Map<Run, Map<string, NonNullable<Run["result"]>>>();
  async function event({ method, params }: TurnEvent) {
    if (closed || (method !== "turn/completed" && method !== "turn/aborted")) return;
    const threadId = params?.threadId, id = params?.turn?.id ?? params?.turnId;
    if (typeof threadId !== "string" || typeof id !== "string") return;
    const result = method === "turn/aborted" ? "interrupted" : params?.turn?.status;
    if (result !== "completed" && result !== "failed" && result !== "interrupted") return;
    for (const [run, early] of sending) {
      if (run.threadId !== threadId) continue;
      if (run.turnId === id) run.result = result;
      else if (!run.turnId) early.set(id, result);
    }
    for (const task of tasks) {
      const run = task.runs?.find(item => item.threadId === threadId && item.turnId === id);
      if (run && !run.result) {
        run.result = result;
        await save();
        return;
      }
    }
  }

  /** Local checks do not start a conversation or wait for a model. */
  async function deliver(task: Task, revision: number, record: Run) {
    const check = () => {
      if (!tasks.includes(task) || (revisions.get(task) ?? 0) !== revision) throw CANCELLED;
    };
    check();
    if (task.target === "matilda") {
      if (!queueNotice) throw new Error("Matilda’s pin is unavailable in this window.");
      // The inbox write can survive a crash before save() advances nextRunAt.
      // Manual runs are independent, even when they happen in the same millisecond.
      const occurrence = record.scheduledFor === null ? undefined : JSON.stringify([task.id, record.scheduledFor]);
      await queueNotice(task.prompt, task.sourceThreadId, occurrence);
      return null;
    }
    if (task.target === "telegram") {
      if (!reviewTelegram) throw new Error("Telegram checks are unavailable in this window.");
      await reviewTelegram();
      return null;
    }
    if (task.workflow) {
      if (!dispatchWorkflow) throw new Error("Workflows run in the Elpis window, and none is connected");
      try {
        return (await dispatchWorkflow({
          taskId: task.id,
          title: task.title,
          request: task.prompt,
          cwd: task.cwd,
          workflow: task.workflow,
        })).threadId;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") check();
        throw error;
      }
    }
    let threadId: string | null | undefined = task.target === "reuse" ? task.threadId : null;
    // A chat that already exists keeps its own model; a new one starts on the task's, or on the app's default.
    const requested = routeOf(task);
    const creditModel = requested && bridgedProviderOf(requested.model)?.id === credits.id ? requested.model : undefined;
    const route = threadId ? null : requested;
    // Every run first waits for Elpis to be connected; one with a model reads the list it is judged by.
    try {
      if (threadId && creditModel && requested) {
        await checkRoute(requested, true, CONNECT_WAIT, check);
        const actual = await client.readThreadMetadata?.(threadId);
        if (actual?.id !== threadId || actual.model !== creditModel)
          throw new BridgeError("The saved chat does not match the selected OpenAI API credits model. Check its model before retrying.", 409);
      } else if (route) await checkRoute(route, true, CONNECT_WAIT, check);
      else if (client.models) await readModels(null, CONNECT_WAIT, check);
    } catch (error) {
      check();
      throw error;
    }
    check();
    if (!threadId) {
      const name = /^Workflows\s*[·:]/i.test(task.title) ? task.title : `Workflows · ${task.title}`;
      let made: Awaited<ReturnType<Client["createThread"]>>;
      try {
        made = await client.createThread({
          ...(task.cwd ? { cwd: task.cwd } : {}),
          ...(route ? { model: route.model, ...(route.provider ? { provider: route.provider } : {}) } : {}),
          name,
          automatic: true,
        });
      } catch (error) {
        check();
        throw error;
      }
      check();
      threadId = made?.thread?.id;
      if (typeof threadId !== "string") throw new Error("Elpis did not start a chat for it");
      if (task.target === "reuse") task.threadId = threadId;
      if (boardTask(task)) boardJobs.set(threadId, { task, created: true });
    }
    const effort = route?.effort ?? (task.target === "reuse" ? await linkedEffort?.(threadId) : undefined);
    check();
    if (task === review) reviewThreads.add(threadId);
    record.threadId = threadId;
    const early = new Map<string, NonNullable<Run["result"]>>();
    sending.set(record, early);
    const sent = await client.send(threadId, {
      text: task.prompt, automatic: true, ...(creditModel ? { model: creditModel } : {}), ...(effort ? { effort } : {}),
    }, "schedule") as { turn?: { id?: unknown } } | undefined;
    const turnId = sent?.turn?.id;
    if (typeof turnId === "string" && turnId) {
      record.turnId = turnId;
      const result = early.get(turnId);
      if (result) record.result = result;
    }
    return threadId;
  }

  /** Runs a task once and records it, with its error if it failed; runs that came due meanwhile are one run. */
  function run(task: Task, scheduledFor: number | null) {
    const revision = revisions.get(task) ?? 0;
    const work = (async () => {
      const record: Run = { at: now(), scheduledFor, title: task.title, target: task.target, threadId: null, error: null };
      try {
        record.threadId = await deliver(task, revision, record);
      } catch (error) {
        if (error === STOPPED || error === CANCELLED) return shown(task);
        record.error = error instanceof Error ? error.message : String(error);
        // The kept chat was deleted: the next run starts a new one.
        if (/not found|no longer exists|unknown thread/i.test(record.error) && record.threadId === task.threadId) {
          task.threadId = null;
          record.threadId = null;
        }
      }
      sending.delete(record);
      task.runs = [record, ...(task.runs ?? [])].slice(0, RUN_LIMIT);
      task.lastRunAt = record.at;
      if (scheduledFor != null && (revisions.get(task) ?? 0) === revision) {
        task.nextRunAt = nextRun(task.rule, Math.max(now(), scheduledFor));
        if (task.nextRunAt == null) task.status = "ended";
      }
      task.updatedAt = now();
      await save();
      return shown(task);
    })().finally(() => {
      running.delete(task.id);
      arm();
    });
    running.set(task.id, work);
    return work;
  }

  function fields(raw: unknown, partial: boolean) {
    const input = object(
      raw,
      partial
        ? ["title", "prompt", "cwd", "rule", "target", "status", "workflow", "model", "provider", "effort"]
        : ["title", "prompt", "cwd", "rule", "target", "status", "threadId", "workflow", "model", "provider", "effort"],
    ) as Record<string, unknown>;
    const value: Partial<Task> = {};
    if (!partial || input.title !== undefined) value.title = text(input.title, "name", 120).trim();
    if (!partial || input.prompt !== undefined) value.prompt = text(input.prompt, "instruction", 32000);
    if (input.cwd !== undefined) value.cwd = (projectFolder(input.cwd || null) ?? null) as string | null;
    if (!partial || input.rule !== undefined) value.rule = parseRule(input.rule);
    if (!partial || input.target !== undefined) {
      const target = input.target ?? DEFAULT_SCHEDULE_TARGET;
      if (!TARGETS.includes(target as string))
        throw new BridgeError("Choose a chat, Matilda’s pin or the Telegram check.");
      value.target = target as ScheduleTarget;
    }
    // A workflow scheduled from the Workflows board (6 Nov): which one, by its id and name; its request is the prompt.
    if (input.workflow !== undefined) {
      if (input.workflow === null) value.workflow = null;
      else {
        const workflow = object(input.workflow, ["id", "name", "board"]) as Record<string, unknown>;
        const board = workflow.board as Board | undefined;
        // The board as it was when he pressed Schedule; the window replays exactly this one. An edit may leave it out.
        if (board === undefined && !partial) throw new BridgeError("A scheduled workflow needs its board");
        if (
          board !== undefined &&
          (!board ||
            typeof board !== "object" ||
            Array.isArray(board) ||
            !Array.isArray(board.nodes) ||
            JSON.stringify(board).length > 2_000_000)
        )
          throw new BridgeError("The workflow board could not be saved with the automation");
        value.workflow = {
          id: text(workflow.id, "workflow id", 200),
          name: text(workflow.name, "workflow name", 120),
          ...(board ? { board } : {}),
        };
      }
    }
    // Create only: the chat to keep using from the first run (an agent's "remind me here").
    if (input.threadId !== undefined) {
      if (value.target === "telegram" || value.target === "matilda") throw new BridgeError("Local notices cannot target a chat.");
      value.threadId = chatId(input.threadId);
      value.target = "reuse";
    }
    if (input.status !== undefined) {
      if (!["active", "paused"].includes(input.status as string))
        throw new BridgeError("Status must be active or paused");
      value.status = input.status as string;
    }
    // A model given replaces the whole route: its provider and effort come with it, or are none. No model: the default.
    if (input.model !== undefined) {
      const model = input.model || null;
      if (model !== null && (typeof model !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/.test(model)))
        throw new BridgeError("Give a model ID from the current model list");
      value.model = model as string | null;
      value.provider = model && input.provider ? text(input.provider, "provider", 64) : null;
      if (value.provider && !/^[a-z][a-z0-9_-]*$/.test(value.provider))
        throw new BridgeError("Give a provider ID from Settings > Models & accounts");
      if (!model && input.provider === credits.id) throw new BridgeError("Choose a model for OpenAI API credits.");
      if (model) Object.assign(value, routeOf(value));
      value.effort = null;
    } else if (input.provider !== undefined) throw new BridgeError("Give the model with its provider");
    if (input.effort !== undefined) {
      const effort = input.effort || null;
      if (effort !== null && (typeof effort !== "string" || !/^[a-z]{1,20}$/.test(effort)))
        throw new BridgeError("Give a reasoning effort the model offers, such as low, medium or high");
      value.effort = effort as string | null;
    }
    return value;
  }

  /** A route being saved: an effort needs its model, and a model must be in the current list. */
  async function saveable(task: Partial<Task>, input: Partial<Task>) {
    if (task.target === "telegram" || task.target === "matilda") {
      if (task.workflow || task.model || task.effort || task.provider || task.cwd || task.threadId)
        throw new BridgeError("Matilda’s pin cannot use a chat, project, model or workflow.");
      if (task.target === "matilda" && (!task.prompt?.replace(/[<>`]/g, "").trim() || task.prompt.length > 2000))
        throw new BridgeError("Enter a reminder of up to 2,000 characters.");
      if (task.target === "telegram" && tasks.some(other => other.target === "telegram" && other.id !== task.id))
        throw new BridgeError("Edit the existing Telegram check instead of adding a second one.");
      return;
    }
    if (task.effort && !task.model) throw new BridgeError("Choose a model before its reasoning effort");
    const route = routeOf(task as Task);
    if (route && input.model !== undefined) await checkRoute(route, false);
  }

  return {
    event,
    async backgroundThreadIds(threads: readonly ListedThread[] = []) {
      // A broken schedule must not break chat navigation.
      await loaded.catch(() => {});
      rememberChildren(await reviewAncestry(threads));
      return new Set(reviewThreads);
    },
    async discoveryThreadIds(threads: readonly ListedThread[]) {
      const hidden = await this.backgroundThreadIds(threads);
      for (const row of threads) {
        const job = boardJobs.get(row.id);
        // Existing chats can receive reminders. Require a later creation time and a receipt
        // for the original input before treating an older saved job as scheduler-created.
        if (!job) continue;
        if (!job.created && "cwd" in row && row.cwd === boardDirectory &&
          "createdAt" in row && typeof row.createdAt === "number" && row.createdAt * 1000 > job.task.createdAt &&
          scheduledFirstInput in row && row[scheduledFirstInput] === true) job.created = true;
        if (job.created) hidden.add(row.id);
      }
      return hidden;
    },
    hidesDiscoveryEvent(value: { type: string; data: unknown }) {
      if (value.type !== "message" || (!reviewThreads.size && !boardJobs.size)) return false;
      const data = value.data as { method?: string; params?: { thread?: ListedThread; threadId?: string } } | null;
      const thread = data?.params?.thread;
      if (data?.method === "thread/started" && thread?.id) rememberChildren([thread]);
      // These notifications can create a sidebar row before the next list refresh. Keep approvals and turn results live.
      else if (data?.method !== "item/completed" && data?.method !== "thread/status/changed") return false;
      const id = thread?.id ?? data.params?.threadId;
      return !!id && (reviewThreads.has(id) || boardJobs.get(id)?.created === true);
    },
    async list() {
      await loaded;
      return [...tasks].sort((a, b) => b.createdAt - a.createdAt).map(shown);
    },
    async create(input: unknown, source?: unknown) {
      await loaded;
      const value = fields(input, false),
        at = now();
      const task = {
        id: randomUUID(),
        cwd: null,
        status: "active",
        threadId: null,
        runs: [],
        lastRunAt: null,
        createdAt: at,
        updatedAt: at,
        ...value,
      } as Task;
      if (task.target === "matilda" && source !== undefined) task.sourceThreadId = chatId(source);
      await saveable(task, value);
      task.nextRunAt = task.status === "active" ? nextRun(task.rule, at) : null;
      if (task.nextRunAt == null && task.status === "active") throw new BridgeError("That time has already passed");
      tasks.push(task);
      await save();
      arm();
      return shown(task);
    },
    async update(id: string, input: unknown) {
      await loaded;
      const task = find(id),
        value = fields(input, true);
      if (value.target && value.target !== task.target) {
        if (running.has(id)) throw new BridgeError("Wait for the current run to finish before changing its destination.", 409);
        value.threadId = null;
      }
      if (value.workflow && !value.workflow.board) value.workflow.board = task.workflow?.board;
      await saveable({ ...task, ...value }, value);
      const timingChanged =
        (value.rule !== undefined && (!sameRule(value.rule, task.rule) || task.status === "ended")) ||
        (value.status !== undefined && value.status !== task.status);
      if (value.status === "paused") {
        revisions.set(task, (revisions.get(task) ?? 0) + 1);
        cancelWorkflow?.(id);
      }
      if (value.target && value.target !== task.target) delete task.sourceThreadId;
      Object.assign(task, value, { updatedAt: now() });
      // An ended task given a new rule runs again; the next run counts from now.
      if (value.rule && task.status === "ended") task.status = "active";
      if (timingChanged) {
        task.nextRunAt = task.status === "active" ? nextRun(task.rule, now()) : null;
        if (task.status === "active" && task.nextRunAt == null) task.status = "ended";
      }
      await save();
      arm();
      return shown(task);
    },
    async remove(id: string) {
      await loaded;
      const task = find(id);
      revisions.set(task, (revisions.get(task) ?? 0) + 1);
      cancelWorkflow?.(id);
      tasks = tasks.filter(task => task.id !== id);
      for (const [thread, job] of boardJobs) if (job.task === task) boardJobs.delete(thread);
      if (task === review) {
        review = undefined;
        reviewThreads.clear();
      }
      await save();
      arm();
      return { deleted: id };
    },
    /** Run now: once, outside the schedule; the next scheduled run stays. */
    async runNow(id: string) {
      await loaded;
      const task = find(id);
      if (running.has(id)) throw new BridgeError("This automation is running now", 409);
      return run(task, null);
    },
    busy: () => running.size > 0,
    async close() {
      closed = true;
      if (timer) timers.clear(timer);
      for (const stop of pauses) stop();
      await Promise.allSettled(running.values());
      await writing;
    },
  };
}
