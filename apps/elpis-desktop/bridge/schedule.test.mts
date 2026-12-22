// Automations: when a rule runs next, and that a due task sends its prompt where it says, once per due time.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describeRule, legacyRule, nextRun, parseRule } from "./schedule-rules.mts";
import { createSchedule } from "./schedule.mts";

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi);
/** A rule in UTC from its start and RRULE body, as the form writes it. */
const rule = (start: string, body: string, zone = "UTC") => `DTSTART;TZID=${zone}:${start}\nRRULE:${body}`;
const runs = (text: string, from: number, count: number) => {
  const found = [];
  for (let t: number | null = from; found.length < count;) {
    t = nextRun(text, t!);
    if (t === null) break;
    found.push(new Date(t).toISOString().slice(0, 16));
  }
  return found;
};

test("each preset finds its next time, strictly after the given moment", () => {
  const wed = at(2026, 11, 4, 10); // a Wednesday, 10:00 UTC
  assert.equal(nextRun(rule("20261101T090000", "FREQ=DAILY;INTERVAL=1;BYHOUR=9;BYMINUTE=0"), wed), at(2026, 11, 5, 9));
  assert.equal(
    nextRun(rule("20261101T100000", "FREQ=DAILY"), wed),
    at(2026, 11, 5, 10),
    'the same minute is not "after"',
  );
  assert.equal(
    nextRun(rule("20261101T090000", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"), at(2026, 11, 6, 12)),
    at(2026, 11, 9, 9),
    "Friday noon -> Monday",
  );
  assert.equal(
    nextRun(rule("20261101T083000", "FREQ=WEEKLY;BYDAY=SU,TU"), wed),
    at(2026, 11, 8, 8, 30),
    "Sunday comes before next Tuesday",
  );
  assert.deepEqual(
    runs(rule("20260131T090000", "FREQ=MONTHLY;BYMONTHDAY=31,-1;BYSETPOS=1"), at(2026, 2, 1), 2),
    ["2026-02-28T09:00", "2026-03-31T09:00"],
    "a short month runs on its last day",
  );
  assert.equal(nextRun(rule("20261104T110000", "FREQ=DAILY;COUNT=1"), wed), at(2026, 11, 4, 11));
  assert.equal(
    nextRun(rule("20261104T090000", "FREQ=DAILY;COUNT=1"), wed),
    null,
    "a past one-time rule has no next run",
  );
  assert.equal(
    nextRun(rule("20261104T100000", "FREQ=MINUTELY;INTERVAL=90"), wed + 100 * 60_000),
    wed + 180 * 60_000,
    "every 90 minutes from its start",
  );
  assert.equal(
    describeRule(rule("20261101T090000", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "Asia/Tehran")),
    "Every weekday at 09:00 (Asia/Tehran)",
  );
});

test("a zone keeps its local clock across daylight saving: a skipped time is skipped, a repeated one runs once", () => {
  assert.equal(
    nextRun(rule("20261106T090000", "FREQ=DAILY", "Asia/Tehran"), at(2026, 11, 6, 4)),
    at(2026, 11, 6, 5, 30),
    "09:00 in Tehran is 05:30 UTC",
  );
  // Berlin: 28 Mar 2027 has no 02:30; 25 Oct 2026 has two.
  assert.deepEqual(runs(rule("20270320T023000", "FREQ=DAILY", "Europe/Berlin"), at(2027, 3, 26), 3), [
    "2027-03-26T01:30",
    "2027-03-27T01:30",
    "2027-03-29T00:30",
  ]);
  assert.deepEqual(runs(rule("20261020T023000", "FREQ=DAILY", "Europe/Berlin"), at(2026, 10, 24), 3), [
    "2026-10-24T00:30",
    "2026-10-25T00:30",
    "2026-10-26T01:30",
  ]);
});

test("rules that cannot run are refused with what is wrong", () => {
  for (const [text, message] of [
    ["FREQ=DAILY", /DTSTART line/],
    [rule("20261101T090000", "FREQ=SECONDLY"), /FREQ/],
    [rule("20261101T090000", "FREQ=DAILY;INTERVAL=0"), /INTERVAL/],
    [rule("20261101T090000", "FREQ=DAILY", "Mars/Olympus"), /time zone/],
    [{ kind: "daily" }, /when the automation runs/],
  ] as [unknown, RegExp][])
    assert.throws(() => parseRule(text), message);
  assert.equal(
    legacyRule({ kind: "weekdays", time: "09:30" }, at(2026, 11, 4), "UTC"),
    rule("20261104T093000", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"),
    "a rule saved before 6 Nov is read as RRULE",
  );
});

/** `models`: the current model list, per connection ("" is the engine's own list); `providers`: the subscriptions;
 * `offline`: how many reads of the list fail first as they do while Elpis is not connected (Infinity: it never is). */
function harness(
  start: number,
  {
    models = {},
    providers = {},
    offline = 0,
  }: { models?: Record<string, string[]>; providers?: object; offline?: number } = {},
) {
  let clock = start,
    sets = 0,
    busy = () => false;
  const pending = new Set<{ fn: () => void; due: number }>();
  const reads: number[] = [];
  const sent: { id: string; text: string; automatic: boolean }[] = [],
    sends: Record<string, unknown>[] = [],
    made: { id: string; cwd?: string; name: string; automatic: boolean; model?: string; provider?: string }[] = [];
  const client = {
    async createThread(body: { cwd?: string; name: string; automatic: boolean }) {
      const id = `chat-${made.length + 1}`;
      made.push({ id, ...body });
      return { thread: { id } };
    },
    async send(id: string, body: { text: string; automatic: boolean }) {
      sent.push({ id, text: body.text, automatic: body.automatic });
      sends.push({ id, ...body });
    },
    async models(options: { provider?: string } = {}) {
      reads.push(clock);
      // As bridge/client-rpc.mts rejects while the runtime connection is closed.
      if (reads.length <= offline) throw Object.assign(new Error("Elpis is disconnected"), { status: 503 });
      const listed = models[options.provider ?? ""];
      if (!listed) throw new Error("This connection needs a saved API address before Elpis can list its models.");
      return { data: listed.map(model => ({ model })) };
    },
    async providers() {
      return providers;
    },
  };
  const timers = {
    set(fn: () => void, ms: number) {
      const handle = { fn, due: clock + ms };
      pending.add(handle);
      sets++;
      return handle;
    },
    clear(handle: object) {
      pending.delete(handle as { fn: () => void; due: number });
    },
  };
  return {
    client,
    timers,
    sent,
    sends,
    made,
    reads,
    now: () => clock,
    /** Lets advance() wait for the schedule's runs. */
    watch(schedule: { busy: () => boolean }) {
      busy = schedule.busy;
    },
    /** Moves the clock and fires the timers that came due; waits until the runs they start finish or wait on a timer. */
    async advance(to: number) {
      clock = to;
      const due = [...pending].filter(item => item.due <= clock).sort((a, b) => a.due - b.due);
      for (const item of due) pending.delete(item);
      for (const item of due) item.fn();
      const before = sets;
      await new Promise(resolve => setTimeout(resolve, 20));
      // A run writes its record to disk before it ends; a slow disk (GitHub's runners) needs more than 20 ms.
      for (let waited = 0; due.length && busy() && sets === before && waited < 5000; waited += 5)
        await new Promise(resolve => setTimeout(resolve, 5));
    },
  };
}

test("only the privately designated review and its recorded chats stay in the background", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "elpis-review-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const options = { ...harness(at(2026, 11, 4)), file: path.join(dir, "tasks.json") };
  let schedule = createSchedule(options);
  t.after(() => schedule.close());
  const fields = { title: "Review", prompt: "Check", target: "reuse", rule: rule("20261104T200000", "FREQ=DAILY") };
  const task = await schedule.create(fields);
  const other = await schedule.create(fields);
  await schedule.runNow(task.id);
  await schedule.runNow(other.id);
  assert.deepEqual(await schedule.backgroundThreadIds(), new Set());
  await schedule.close();
  await fs.mkdir(path.join(dir, "matilda-review"));
  const owner = path.join(dir, "matilda-review", "owner.json");
  await fs.writeFile(owner, JSON.stringify({ automationId: task.id }));
  schedule = createSchedule(options);
  await schedule.update(task.id, { title: "Renamed" });
  assert.deepEqual((await schedule.list()).filter(item => item.background).map(item => item.id), [task.id]);
  assert.deepEqual(await schedule.backgroundThreadIds(), new Set(["chat-1"]));
  await schedule.update(task.id, { target: "new" });
  await schedule.update(task.id, { target: "reuse" });
  const result = await schedule.runNow(task.id);
  assert.equal(result.nextRunAt, task.nextRunAt);
  assert.equal(result.threadId, "chat-3");
  await schedule.close();
  schedule = createSchedule(options);
  assert.deepEqual(await schedule.backgroundThreadIds([
    { id: "nested", parentThreadId: "child" },
    { id: "child", source: { subAgent: { thread_spawn: { parent_thread_id: "chat-1" } } } },
    { id: "unrelated", parentThreadId: "chat-2" },
  ]), new Set(["chat-1", "chat-3", "nested", "child"]));
  const started = (parentThreadId: string) => ({
    type: "message", data: { method: "thread/started", params: { thread: { id: "live-" + parentThreadId, parentThreadId } } },
  });
  assert.equal(schedule.hidesDiscoveryEvent(started("nested")), true);
  assert.equal(schedule.hidesDiscoveryEvent(started("chat-2")), false);
  assert.ok((await schedule.backgroundThreadIds()).has("live-nested"));
  const event = (method: string) => ({ type: "message", data: { method, params: { threadId: "chat-3" } } });
  assert.equal(schedule.hidesDiscoveryEvent(event("item/completed")), true);
  assert.equal(schedule.hidesDiscoveryEvent(event("thread/status/changed")), true);
  assert.equal(schedule.hidesDiscoveryEvent(event("item/commandExecution/requestApproval")), false);
  assert.equal(schedule.hidesDiscoveryEvent(event("turn/completed")), false);
  await schedule.remove(task.id);
  assert.deepEqual(await schedule.backgroundThreadIds(), new Set());
  await schedule.close();
  for (const invalid of ["{", "null", '{"automationId":42}', '{"automationId":"missing"}']) {
    await fs.writeFile(owner, invalid);
    schedule = createSchedule(options);
    assert.deepEqual((await schedule.list()).map(item => [item.id, item.background]), [[other.id, undefined]]);
    assert.deepEqual(await schedule.backgroundThreadIds(), new Set());
    await schedule.close();
  }
});

test("only a dedicated board job leaves chat discovery, and Scheduled keeps the run", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "elpis-board-job-"));
  const schedule = createSchedule({
    ...harness(at(2026, 11, 4)), file: path.join(dir, "tasks.json"), boardDirectory: dir,
  });
  t.after(async () => {
    await schedule.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const fields = { title: "Check", prompt: "Check", cwd: dir, target: "reuse", rule: rule("20261104T200000", "FREQ=DAILY") };
  const existing = "12345678-4321-4321-8321-000000000001";
  const reminder = await schedule.create({ ...fields, threadId: existing });
  const watch = await schedule.create(fields);
  await schedule.runNow(reminder.id);
  await schedule.runNow(watch.id);
  const rows = [{ id: existing }, { id: "chat-1" }];
  assert.deepEqual(await schedule.discoveryThreadIds(rows), new Set(["chat-1"]));
  assert.deepEqual(await schedule.backgroundThreadIds(rows), new Set());
  assert.equal((await schedule.list()).find(task => task.id === watch.id)?.threadId, "chat-1");
  const status = (threadId: string) => ({ type: "message", data: { method: "thread/status/changed", params: { threadId } } });
  assert.equal(schedule.hidesDiscoveryEvent(status("chat-1")), true);
  assert.equal(schedule.hidesDiscoveryEvent(status(existing)), false);
  await schedule.remove(watch.id);
  assert.deepEqual(await schedule.discoveryThreadIds(rows), new Set());
});

test("a pin reminder fires once after reopening, without a model, chat or Telegram check", async t => {
  const { callTool } = await import("./schedule-mcp.mts");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "elpis-notice-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const h = harness(at(2026, 11, 4, 8, 0));
  const file = path.join(dir, "tasks.json"), messages: [string, string | undefined][] = [];
  const owner = "12345678-4321-4321-8321-000000000001";
  const options = { client: h.client, file, now: h.now, timers: h.timers,
    queueNotice: async (message: string, source?: string) => { messages.push([message, source]); } };
  let schedule = createSchedule(options);
  t.after(() => schedule.close());
  const request = (async (_path: string, body: unknown, source?: string) => schedule.create(body, source)) as unknown as Parameters<typeof callTool>[3];
  const prompt = "Choose a topic for your evening stems.";
  await callTool("automation_create", {
    title: "Reflection", prompt, target: "matilda", rule: rule("20261104T200000", "FREQ=DAILY"),
  }, owner, request);
  const [task] = await schedule.list();
  await assert.rejects(schedule.update(task!.id, { sourceThreadId: owner }), /Unsupported/);
  await assert.rejects(schedule.update(task!.id, { model: "test" }), /Matilda/);
  assert.deepEqual(messages, []);
  await schedule.close();
  await h.advance(at(2026, 11, 6, 21));
  schedule = createSchedule(options);
  h.watch(schedule);
  await schedule.list();
  await h.advance(h.now());
  assert.deepEqual(messages, [[prompt, owner]]);
  assert.equal((await schedule.list())[0]!.nextRunAt, at(2026, 11, 7, 20));
  assert.deepEqual([h.reads, h.made, h.sent], [[], [], []]);
});

test("a completed private check stays quiet on restart and waits for the next scheduled occurrence", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "elpis-review-restart-"));
  const h = harness(at(2026, 11, 4, 8));
  const notices: string[] = [];
  const options = {
    file: path.join(directory, "tasks.json"), now: h.now, timers: h.timers,
    client: { ...h.client, async send(id: string, body: Parameters<typeof h.client.send>[1]) {
      await h.client.send(id, body);
      return { turn: { id: "check" } };
    } },
    queueNotice: async (message: string) => { notices.push(message); },
  };
  let schedule = createSchedule(options);
  t.after(async () => {
    await schedule.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const task = await schedule.create({
    title: "Check", prompt: "Review", target: "reuse", rule: rule("20261104T090000", "FREQ=HOURLY;INTERVAL=2"),
  });
  await schedule.close();
  await fs.mkdir(path.join(directory, "matilda-review"));
  await fs.writeFile(path.join(directory, "matilda-review", "owner.json"), JSON.stringify({ automationId: task.id }));
  schedule = createSchedule(options);
  h.watch(schedule);
  await schedule.list();
  await h.advance(at(2026, 11, 4, 9));
  await schedule.event({ method: "turn/completed", params: {
    threadId: "chat-1", turn: { id: "check", status: "completed" },
  } });
  await schedule.close();
  schedule = createSchedule(options);
  h.watch(schedule);
  const [restored] = await schedule.list();
  await h.advance(at(2026, 11, 4, 10));
  assert.equal(restored?.runs[0]?.result, "completed");
  assert.equal(restored?.nextRunAt, at(2026, 11, 4, 11));
  assert.deepEqual(await schedule.backgroundThreadIds(), new Set(["chat-1"]));
  assert.equal(h.sent.length, 1);
  assert.deepEqual(notices, []);
});

test("retrying a delivered pin reminder after a crash reuses the notice, but its next due time is distinct", async t => {
  const { createLoveSpot } = await import("./love-spot-store.cts");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "elpis-notice-retry-"));
  const file = path.join(directory, "tasks.json"), inbox = path.join(directory, "inbox");
  const h = harness(at(2026, 11, 4, 8));
  const store = createLoveSpot({ directory, screenshots: path.join(directory, "shots") });
  const options = { client: h.client, file, now: h.now, timers: h.timers, queueNotice: store.queueNotice };
  let schedule = createSchedule(options);
  t.after(async () => {
    await schedule.close();
    await store.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const source = "12345678-4321-4321-8321-000000000001";
  const prompt = "Choose a release day.";
  await schedule.create({
    title: "Decision", prompt, target: "matilda", rule: rule("20261104T200000", "FREQ=DAILY"),
  }, source);
  const pending = await fs.readFile(file);
  h.watch(schedule);
  await h.advance(at(2026, 11, 4, 20));
  await schedule.close();
  const first = await fs.readdir(inbox);
  assert.equal(first.length, 1);
  // A crash left the notice durable and the schedule still pointing at the same due time.
  await fs.writeFile(file, pending);
  schedule = createSchedule(options);
  h.watch(schedule);
  await schedule.list();
  await h.advance(at(2026, 11, 4, 21));
  assert.deepEqual(await fs.readdir(inbox), first);
  assert.equal((await store.noticeLookup())(first[0]!.slice(0, -4), prompt), source);
  await h.advance(at(2026, 11, 5, 20));
  assert.equal((await fs.readdir(inbox)).length, 2);
  assert.deepEqual([h.reads, h.made, h.sent], [[], [], []]);
});

test("Telegram uses the local check across pause, restart and retry without a chat or model", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "elpis-telegram-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const h = harness(at(2026, 11, 4, 8, 0));
  const options = { client: h.client, file: path.join(dir, "tasks.json"), now: h.now, timers: h.timers };
  let schedule = createSchedule(options);
  t.after(() => schedule.close());
  const task = await schedule.create({
    title: "Telegram", prompt: "Old chat instruction", target: "reuse", status: "paused",
    threadId: "12345678-4321-4321-8321-000000000001",
    rule: rule("20261104T080000", "FREQ=MINUTELY;INTERVAL=15"),
  });
  const local = await schedule.update(task.id, { target: "telegram", prompt: "Review previews" });
  assert.equal(local.threadId, null);
  assert.match((await schedule.runNow(task.id)).runs[0]!.error ?? "", /unavailable/);
  await schedule.close();
  let checks = 0;
  schedule = createSchedule({ ...options, reviewTelegram: async () => {
    if (++checks === 1) throw Error("Telegram is unavailable");
  } });
  h.watch(schedule);
  await schedule.update(task.id, { status: "active" });
  await h.advance(at(2026, 11, 4, 8, 15));
  const [failed] = await schedule.list();
  assert.equal(failed!.runs[0]!.error, "Telegram is unavailable");
  await h.advance(at(2026, 11, 4, 8, 30));
  const [ok] = await schedule.list();
  assert.equal(ok!.runs[0]!.error, null);
  assert.equal(ok!.runs[0]!.threadId, null);
  assert.equal(ok!.nextRunAt, at(2026, 11, 4, 8, 45));
  await schedule.update(task.id, { status: "paused" });
  await h.advance(at(2026, 11, 4, 8, 45));
  assert.equal(checks, 2);
  await assert.rejects(schedule.update(task.id, { model: "test" }), /Matilda/);
  assert.deepEqual([h.reads, h.made, h.sent], [[], [], []]);
});

test("a due task sends its prompt into one kept chat, and a missed stretch is one run", async () => {
  const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "elpis-schedule-")), "tasks.json");
  const h = harness(at(2026, 11, 4, 8, 0));
  const schedule = createSchedule({ client: h.client, file, now: h.now, timers: h.timers });
  const task = await schedule.create({
    title: "Morning check",
    prompt: "Check the build",
    rule: rule("20261101T090000", "FREQ=DAILY"),
    target: "reuse",
  });
  assert.equal(task.nextRunAt, at(2026, 11, 4, 9));
  await h.advance(at(2026, 11, 4, 8, 59));
  assert.equal(h.sent.length, 0, "nothing before its time");
  await h.advance(at(2026, 11, 4, 9, 0));
  assert.deepEqual(h.sent, [{ id: "chat-1", text: "Check the build", automatic: true }]);
  // Three days pass with the computer asleep: one run, then the next is tomorrow.
  await h.advance(at(2026, 11, 7, 12, 0));
  assert.deepEqual(
    h.sent.map(item => item.id),
    ["chat-1", "chat-1"],
    "the same chat, and one run for the missed days",
  );
  assert.equal(h.made.length, 1);
  const [saved] = await schedule.list();
  assert.equal(saved!.nextRunAt, at(2026, 11, 8, 9));
  assert.equal(saved!.runs.length, 2);
  await schedule.close();
  // Kept across restarts.
  const again = createSchedule({ client: h.client, file, now: h.now, timers: h.timers });
  assert.equal((await again.list())[0]!.threadId, "chat-1");
  await again.close();
});

test("a new chat every run, a one-time task ends, and a paused task does not run", async () => {
  const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "elpis-schedule-")), "tasks.json");
  const h = harness(at(2026, 11, 4, 8, 0));
  const schedule = createSchedule({ client: h.client, file, now: h.now, timers: h.timers });
  h.watch(schedule); // Run now below must not meet the timed run still writing its record ("running now").
  const once = await schedule.create({
    title: "Report",
    prompt: "Write the report",
    cwd: "/tmp",
    rule: rule("20261104T083000", "FREQ=DAILY;COUNT=1"),
    target: "new",
  });
  const paused = await schedule.create({
    title: "Quiet",
    prompt: "Never",
    rule: rule("20261104T080000", "FREQ=MINUTELY;INTERVAL=10"),
  });
  await schedule.update(paused.id, { status: "paused" });
  await h.advance(at(2026, 11, 4, 8, 45));
  assert.deepEqual(
    h.sent.map(item => item.text),
    ["Write the report"],
    "the paused task sent nothing",
  );
  assert.equal(h.made[0]!.cwd, "/tmp");
  assert.equal(h.made[0]!.name, "Workflows · Report");
  assert.equal((await schedule.list()).find(task => task.id === once.id)!.status, "ended");
  // Run now sends once and keeps the schedule.
  await schedule.runNow(once.id);
  assert.equal(h.made.length, 2, "a new chat again");
  await assert.rejects(
    schedule.create({ title: "Late", prompt: "x", rule: rule("20261104T080000", "FREQ=DAILY;COUNT=1") }),
    /already passed/,
  );
  await schedule.close();
});

// 12 Nov, Masih, setting his daily automations: "whichever but mostly codex models and never anthropic's", and Codex Sol
// for two of them. A task with a model starts its chat on it and never on the app's default of the day.
test("a task with a model starts its chat on that model and effort; a kept chat keeps its own model", async () => {
  const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "elpis-schedule-")), "tasks.json");
  const h = harness(at(2026, 11, 4, 8, 0), { models: { openai: ["gpt-6.1-sol", "gpt-6-luna"] } });
  const schedule = createSchedule({ client: h.client, file, now: h.now, timers: h.timers });
  const sol = { model: "gpt-6.1-sol", provider: "openai", effort: "high" };
  const fresh = await schedule.create({ title: "Jobs", prompt: "Find jobs", rule: rule("20261101T090000", "FREQ=DAILY"), target: "new", ...sol });
  assert.deepEqual([fresh.model, fresh.provider, fresh.effort], ["gpt-6.1-sol", "openai", "high"], "the task keeps its model");
  await schedule.runNow(fresh.id);
  assert.equal(h.made[0]!.model, "gpt-6.1-sol");
  assert.equal(h.made[0]!.provider, "openai");
  assert.equal(h.sends[0]!.effort, "high", "the first message carries the effort");

  const kept = await schedule.create({ title: "Outreach", prompt: "Write to one lab", rule: rule("20261101T090000", "FREQ=DAILY"), target: "reuse", ...sol });
  await schedule.runNow(kept.id);
  await schedule.runNow(kept.id);
  assert.equal(h.made.length, 2, "one chat for the kept task");
  assert.equal(h.made[1]!.model, "gpt-6.1-sol", "its first run starts the chat on the model");
  assert.equal(h.sends[2]!.effort, undefined, "a later run leaves the chat's model and effort alone");
  assert.equal(h.sends[2]!.model, undefined);

  // An agent's "remind me here": the chat already exists, so the run sends into it as it is.
  const here = await schedule.create({
    title: "Here",
    prompt: "Check in",
    rule: rule("20261101T090000", "FREQ=DAILY"),
    threadId: "00000000-0000-4000-8000-0000000000aa",
    ...sol,
  });
  await schedule.runNow(here.id);
  assert.equal(h.made.length, 2, "no new chat");
  assert.deepEqual([h.sends[3]!.model, h.sends[3]!.effort], [undefined, undefined]);

  // Clearing the model returns the task to the app's default.
  const cleared = await schedule.update(fresh.id, { model: null });
  assert.deepEqual([cleared.model, cleared.provider, cleared.effort], [null, null, null]);
  await schedule.close();
});

test("a task whose model cannot run records a failed run that names it, and starts no chat", async () => {
  const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "elpis-schedule-")), "tasks.json");
  const usage = [{ primary: { usedPercent: 100, resetsAt: null }, secondary: null, credits: null }];
  const h = harness(at(2026, 11, 4, 8, 0), {
    models: { "": ["claude/opus"], openai: ["gpt-6.1-sol"] },
    providers: { claude: { state: "connected", usage } },
  });
  const schedule = createSchedule({ client: h.client, file, now: h.now, timers: h.timers });
  const daily = rule("20261101T090000", "FREQ=DAILY");
  // Listed when he chose it, gone from the list by the time it runs.
  const gone = await schedule.create({ title: "Jobs", prompt: "Find jobs", rule: daily, target: "new", model: "gpt-6.1-sol", provider: "openai" });
  await fs.writeFile(file, (await fs.readFile(file, "utf8")).replace(/gpt-6\.1-sol/g, "gpt-5-retired"));
  const reread = createSchedule({ client: h.client, file, now: h.now, timers: h.timers });
  const failed = await reread.runNow(gone.id);
  assert.equal(
    failed.runs[0]!.error,
    "gpt-5-retired on ChatGPT did not run because it is not in the current model list; choose another model for this automation.",
  );
  assert.equal(failed.runs[0]!.threadId, null);
  // A subscription whose plan limit is reached: the line item 63 uses, not a run on another model.
  const opus = await reread.create({ title: "Review", prompt: "Review", rule: daily, target: "new", model: "claude/opus" });
  const stopped = await reread.runNow(opus.id);
  assert.equal(
    stopped.runs[0]!.error,
    "claude/opus on Claude did not run because the Claude usage limit is reached; wait for the reset, or choose another model for this automation.",
  );
  assert.equal(h.made.length, 0, "no chat was started on any model");
  assert.equal(h.sent.length, 0);
  // An agent's typo is refused when the task is made, with the reason.
  await assert.rejects(
    reread.create({ title: "x", prompt: "x", rule: daily, model: "codex-sol", provider: "openai" }),
    /codex-sol on ChatGPT .* not in the current model list/,
  );
  await assert.rejects(reread.create({ title: "x", prompt: "x", rule: daily, effort: "high" }), /Choose a model/);
  await schedule.close();
  await reread.close();
});

// 14 Nov: uni-assist and job hunter, missed overnight, ran as the app started, read the model list before Elpis had
// connected to its runtime, and failed as "not in the current model list (Elpis is disconnected)".
/** A Codex Sol task due at 07:00, saved while connected; then the app starts at 07:43 with `start`'s harness. */
async function missedAtStart(start: Parameters<typeof harness>[1]) {
  const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "elpis-schedule-")), "tasks.json");
  const before = harness(at(2026, 11, 13, 20, 0), { models: { "": ["gpt-6.1-sol"] } });
  const saved = createSchedule({ client: before.client, file, now: before.now, timers: before.timers });
  const sol = { model: "gpt-6.1-sol", effort: "high" };
  await saved.create({ title: "Uni-assist", prompt: "Brief me", rule: rule("20261101T070000", "FREQ=DAILY"), target: "new", ...sol });
  await saved.close();
  const h = harness(at(2026, 11, 14, 7, 43), start);
  const schedule = createSchedule({ client: h.client, file, now: h.now, timers: h.timers });
  h.watch(schedule);
  await schedule.list();
  await h.advance(h.now()); // the missed run starts
  return { h, schedule };
}
const latest = async (schedule: ReturnType<typeof createSchedule>) => (await schedule.list())[0]!.runs[0];

test("a run that starts before Elpis is connected waits for the model list, then runs on its own model", async () => {
  const { h, schedule } = await missedAtStart({ models: { "": ["gpt-6.1-sol", "gpt-6-luna"] }, offline: 3 });
  assert.equal(h.made.length, 0, "nothing starts while the list cannot be read");
  for (let second = 1; h.made.length === 0 && second < 60; second++) await h.advance(at(2026, 11, 14, 7, 43) + second * 1000);
  assert.equal(h.reads.length, 4, "three failed reads, then the list");
  assert.deepEqual([h.made[0]!.model, h.sends[0]!.effort], ["gpt-6.1-sol", "high"], "its own model, no other");
  assert.equal((await latest(schedule))!.error, null);
  await schedule.close();
});

test("a model absent from a list that was read still fails with the same line, and no chat starts", async () => {
  const { h, schedule } = await missedAtStart({ models: { "": ["gpt-6-luna"] }, offline: 2 });
  for (let second = 1; second < 10; second++) await h.advance(at(2026, 11, 14, 7, 43) + second * 1000);
  assert.equal(
    (await latest(schedule))!.error,
    "gpt-6.1-sol on ChatGPT did not run because it is not in the current model list; choose another model for this automation.",
  );
  assert.equal(h.made.length, 0);
  await schedule.close();
});

test("a run whose Elpis never connects fails after three minutes with that reason, never as an unlisted model", async () => {
  const { h, schedule } = await missedAtStart({ models: { "": ["gpt-6.1-sol"] }, offline: Infinity });
  await h.advance(at(2026, 11, 14, 7, 45));
  assert.equal(await latest(schedule), undefined, "still waiting after two minutes");
  for (let second = 120; second <= 200; second++) await h.advance(at(2026, 11, 14, 7, 43) + second * 1000);
  const run = (await latest(schedule))!;
  assert.equal(
    run.error,
    "gpt-6.1-sol on ChatGPT did not run because Elpis could not connect to its runtime within 3 minutes; press Run now to try again.",
  );
  assert.equal(run.scheduledFor, at(2026, 11, 14, 7, 0));
  assert.equal(h.made.length, 0);
  await schedule.close();
});

test("closing the app while a run waits for the connection leaves it to run at the next start", async () => {
  const { schedule } = await missedAtStart({ offline: Infinity });
  await schedule.close();
  const [task] = await schedule.list();
  assert.equal(task!.runs.length, 0, "no failed run recorded");
  assert.equal(task!.nextRunAt, at(2026, 11, 14, 7, 0), "still due");
});

test("a task saved before automations had a model still runs on the app's default", async () => {
  const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "elpis-schedule-")), "tasks.json");
  const old = {
    id: "11111111-1111-4111-8111-111111111111",
    title: "Morning check",
    prompt: "Check the build",
    cwd: null,
    rule: { kind: "daily", time: "09:00" },
    target: "new",
    status: "active",
    threadId: null,
    runs: [],
    lastRunAt: null,
    nextRunAt: at(2026, 11, 4, 9),
    createdAt: at(2026, 11, 1),
    updatedAt: at(2026, 11, 1),
  };
  await fs.writeFile(file, JSON.stringify({ version: 1, tasks: [old] }));
  const h = harness(at(2026, 11, 4, 8, 0));
  const schedule = createSchedule({ client: h.client, file, now: h.now, timers: h.timers });
  const ran = await schedule.runNow(old.id);
  assert.equal(ran.runs[0]!.error, null);
  assert.equal(ran.model ?? null, null);
  assert.equal("model" in h.made[0]!, false, "the chat starts on the app's default");
  assert.equal("effort" in h.sends[0]!, false);
  await schedule.close();
});

test("the agents' tools take a model, its provider and effort, and the list shows them", async () => {
  const { callTool, tools } = await import("./schedule-mcp.mts");
  const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "elpis-schedule-")), "tasks.json");
  const h = harness(at(2026, 11, 4, 8, 0), { models: { openai: ["gpt-6.1-sol", "gpt-6-luna"] } });
  const schedule = createSchedule({ client: h.client, file, now: h.now, timers: h.timers });
  const request = (async (route: string, body?: Record<string, unknown>) => {
    if (route === "/api/automations") return body ? schedule.create(body) : { data: await schedule.list() };
    const { action: _action, ...fields } = body!;
    return schedule.update(route.split("/").pop()!, fields);
  }) as unknown as Parameters<typeof callTool>[3];
  for (const name of ["automation_create", "automation_update"]) {
    const properties = tools.find(tool => tool.name === name)!.inputSchema.properties as Record<string, unknown>;
    assert.ok(properties.model && properties.provider && properties.effort, `${name} takes model, provider and effort`);
  }
  const { created } = await callTool(
    "automation_create",
    {
      title: "Jobs",
      prompt: "Find jobs",
      rule: rule("20261101T090000", "FREQ=DAILY"),
      target: "new_chat",
      model: "gpt-6.1-sol",
      provider: "openai",
      effort: "high",
    },
    undefined,
    request,
  );
  assert.deepEqual([created!.model, created!.provider, created!.effort], ["gpt-6.1-sol", "openai", "high"]);
  await callTool("automation_update", { id: created!.id, action: "update", model: "gpt-6-luna", provider: "openai", effort: "medium" }, undefined, request);
  const { automations } = await callTool("automation_list", {}, undefined, request);
  assert.deepEqual([automations![0]!.model, automations![0]!.provider, automations![0]!.effort], ["gpt-6-luna", "openai", "medium"]);
  await schedule.close();
});

test("a chat's one sentence becomes a task: the tools create into this chat, list, pause and delete", async () => {
  const { callTool } = await import("./schedule-mcp.mts");
  const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "elpis-schedule-")), "tasks.json");
  const h = harness(at(2026, 11, 4, 8, 0));
  const schedule = createSchedule({ client: h.client, file, now: h.now, timers: h.timers });
  // The app's routes, as bridge/server.mts maps them.
  const request = (async (route: string, body?: Record<string, unknown>) => {
    if (route === "/api/automations") return body ? schedule.create(body) : { data: await schedule.list() };
    const id = route.split("/").pop()!,
      { action, ...fields } = body!;
    return action === "delete" ? schedule.remove(id) : schedule.update(id, fields);
  }) as unknown as Parameters<typeof callTool>[3];
  const here = "00000000-0000-4000-8000-0000000000aa";
  const { created } = await callTool(
    "automation_create",
    {
      title: "Stand-up",
      prompt: "What changed since yesterday?",
      rule: rule("20261101T093000", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"),
      target: "this_chat",
    },
    here,
    request,
  );
  assert.ok(created);
  assert.equal(created.when, "Every weekday at 09:30 (UTC)");
  await h.advance(at(2026, 11, 4, 9, 30));
  assert.deepEqual(
    h.sent,
    [{ id: here, text: "What changed since yesterday?", automatic: true }],
    "sent into the chat that asked, without a new one",
  );
  assert.equal(h.made.length, 0);
  const listed = await callTool("automation_list", {}, here, request);
  assert.ok(listed.automations);
  assert.equal(listed.automations.length, 1);
  assert.equal(
    (await callTool("automation_update", { id: created.id, action: "pause" }, here, request)).updated!.status,
    "paused",
  );
  await callTool("automation_update", { id: created.id, action: "delete" }, here, request);
  assert.equal((await schedule.list()).length, 0);
  await assert.rejects(
    callTool(
      "automation_create",
      { title: "x", prompt: "x", rule: rule("20261101T090000", "FREQ=DAILY"), target: "this_chat" },
      undefined,
      request,
    ),
    /one_chat/,
  );
  await schedule.close();
});

test("the Automations key opens /api/automations and no other route", async t => {
  const { startDesktopServer } = await import("./server.mts");
  const { EventEmitter } = await import("node:events");
  const bus = new EventEmitter();
  const client = {
    connected: true,
    pendingApprovals: [],
    close() {},
    on: (n: string, l: (...args: unknown[]) => void) => bus.on(n, l),
    off: (n: string, l: (...args: unknown[]) => void) => bus.off(n, l),
    ragEnvironment: async () => ({}),
    async listThreads() {
      return { data: [], nextCursor: null };
    },
  };
  const automationsFile = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "elpis-schedule-")), "tasks.json");
  const app = await startDesktopServer({ client, staticDir: "/tmp", automationsFile });
  t.after(() => app.close());
  const { url, key } = app.automationAccess!;
  const headers = { "x-elpis-automations": key, "content-type": "application/json" };
  const made = await fetch(`${url}/api/automations`, {
    method: "POST",
    headers,
    body: JSON.stringify({ title: "T", prompt: "P", rule: rule("20261101T090000", "FREQ=DAILY") }),
  });
  assert.equal(made.status, 201);
  assert.equal((await (await fetch(`${url}/api/automations`, { headers })).json()).data.length, 1);
  assert.equal((await fetch(`${url}/api/threads`, { headers })).status, 401, "the key is not a session");
  assert.equal((await fetch(`${url}/api/automations`, { headers: { "x-elpis-automations": "wrong" } })).status, 401);
  const off = await startDesktopServer({ client, staticDir: "/tmp" });
  t.after(() => off.close());
  assert.equal(off.automationAccess, null, "without a file, a test or window has no automations");
});

test("a scheduled workflow is offered to the open windows: one claims it and reports its chat; unclaimed, it is missed", async t => {
  const { startDesktopServer } = await import("./server.mts");
  const { EventEmitter } = await import("node:events");
  const bus = new EventEmitter();
  const client = {
    connected: true,
    pendingApprovals: [],
    close() {},
    on: (n: string, l: (...args: unknown[]) => void) => bus.on(n, l),
    off: (n: string, l: (...args: unknown[]) => void) => bus.off(n, l),
    ragEnvironment: async () => ({}),
    async listThreads() {
      return { data: [], nextCursor: null };
    },
  };
  const automationsFile = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "elpis-schedule-")), "tasks.json");
  const app = await startDesktopServer({ client, staticDir: "/tmp", automationsFile, workflowClaimWait: 300 });
  t.after(() => app.close());
  const { url, key } = app.automationAccess!;
  const post = (route: string, body: unknown) =>
    fetch(`${url}${route}`, {
      method: "POST",
      headers: { "x-elpis-automations": key, "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then(response => response.json());
  // A window's event stream, as the page opens it.
  const token = new URLSearchParams(new URL(app.url).hash.slice(1)).get("token");
  const session = await fetch(`${url}/api/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ token }),
  });
  const cookie = session.headers.get("set-cookie")!.split(";")[0]!;
  const stream = await fetch(`${url}/api/events`, { headers: { Cookie: cookie } });
  const reader = stream.body!.getReader(),
    decoder = new TextDecoder();
  let buffered = "";
  const nextOffer = async () => {
    for (;;) {
      const match = /event: automationWorkflow\ndata: (.*)\n\n/.exec(buffered);
      if (match) {
        buffered = buffered.slice(match.index + match[0].length);
        return JSON.parse(match[1]!);
      }
      const { value } = await reader.read();
      buffered += decoder.decode(value);
    }
  };
  t.after(() => reader.cancel());
  const board = { name: "Review", nodes: [{ id: "m", type: "mother" }], edges: [] };
  const task = await post("/api/automations", {
    title: "Review",
    prompt: "Review the PRs",
    rule: rule("20261101T090000", "FREQ=DAILY"),
    workflow: { id: "wf-1", name: "Review", board },
  });
  assert.deepEqual(task.workflow, { id: "wf-1", name: "Review" }, "the list never carries the board");

  // Claimed by one window, which reports the run's chat; a second claim is refused.
  const ran = post(`/api/automations/${task.id}`, { action: "run" });
  const offer = await nextOffer();
  assert.deepEqual(offer.board, board, "the window receives the saved board");
  assert.equal(offer.request, "Review the PRs");
  assert.deepEqual(await post(`/api/automations/${task.id}`, { action: "claim", token: offer.token }), {
    granted: true,
  });
  assert.deepEqual(
    await post(`/api/automations/${task.id}`, { action: "claim", token: offer.token }),
    { granted: false },
    "one window runs it",
  );
  await post(`/api/automations/${task.id}`, { action: "result", token: offer.token, threadId: "root-chat-1" });
  assert.equal((await ran).runs[0].threadId, "root-chat-1");

  // Pausing a pending offer revokes it, even if the task is resumed before the window claims it.
  const pausedRun = post(`/api/automations/${task.id}`, { action: "run" });
  const pausedOffer = await nextOffer();
  await post(`/api/automations/${task.id}`, { action: "update", status: "paused" });
  await post(`/api/automations/${task.id}`, { action: "update", status: "active" });
  assert.deepEqual(await post(`/api/automations/${task.id}`, { action: "claim", token: pausedOffer.token }), { granted: false });
  assert.equal((await pausedRun).runs.length, 1, "revoked offer is not recorded as a failed run");

  // A workflow already claimed before a pause is allowed to report its result.
  const claimedRun = post(`/api/automations/${task.id}`, { action: "run" });
  const claimedOffer = await nextOffer();
  assert.deepEqual(await post(`/api/automations/${task.id}`, { action: "claim", token: claimedOffer.token }), { granted: true });
  await post(`/api/automations/${task.id}`, { action: "update", status: "paused" });
  await post(`/api/automations/${task.id}`, { action: "result", token: claimedOffer.token, threadId: "root-chat-2" });
  const claimed = await claimedRun;
  assert.equal(claimed.runs[0].threadId, "root-chat-2");
  assert.equal(claimed.status, "paused");
  await post(`/api/automations/${task.id}`, { action: "update", status: "active" });

  const failedRun = post(`/api/automations/${task.id}`, { action: "run" });
  const failedOffer = await nextOffer();
  assert.deepEqual(await post(`/api/automations/${task.id}`, { action: "claim", token: failedOffer.token }), { granted: true });
  await post(`/api/automations/${task.id}`, { action: "update", status: "paused" });
  await post(`/api/automations/${task.id}`, { action: "result", token: failedOffer.token, error: "Workflow start failed" });
  assert.equal((await failedRun).runs[0].error, "Workflow start failed");
  await post(`/api/automations/${task.id}`, { action: "update", status: "active" });

  const toDelete = await post("/api/automations", {
    title: "Delete pending", prompt: "Do not start", rule: rule("20261101T090000", "FREQ=DAILY"),
    workflow: { id: "wf-1", name: "Review", board },
  });
  const deletedRun = post(`/api/automations/${toDelete.id}`, { action: "run" });
  const deletedOffer = await nextOffer();
  await post(`/api/automations/${toDelete.id}`, { action: "delete" });
  assert.deepEqual(await post(`/api/automations/${toDelete.id}`, { action: "claim", token: deletedOffer.token }), { granted: false });
  await deletedRun;

  // Nobody claims it: the run is recorded as missed.
  const missed = post(`/api/automations/${task.id}`, { action: "run" });
  await nextOffer();
  assert.match((await missed).runs[0].error, /No Elpis window was open/);
});

// A due automation must not deliver after it is deleted or paused while the runtime reconnects.
async function reconnectingTask(t: import("node:test").TestContext, offline = 1) {
  const { createTestTempDir, removeTestTempDir } = await import("../tests/temp-root.cts");
  const root = createTestTempDir(path.join(os.homedir(), ".cache/elpis-tests/schedule-cancel-"));
  t.after(() => removeTestTempDir(root));
  const file = path.join(root, "tasks.json");
  const before = harness(at(2026, 11, 13, 20), { models: { "": ["gpt-6.1-sol"] } });
  const saved = createSchedule({ client: before.client, file, now: before.now, timers: before.timers });
  const task = await saved.create({ title: "Check", prompt: "Do the check", rule: rule("20261101T070000", "FREQ=DAILY"), target: "new", model: "gpt-6.1-sol" });
  await saved.close();
  const h = harness(at(2026, 11, 14, 7, 43), { models: { "": ["gpt-6.1-sol"] }, offline });
  const schedule = createSchedule({ client: h.client, file, now: h.now, timers: h.timers });
  h.watch(schedule);
  await schedule.list();
  await h.advance(h.now());
  assert.equal(h.reads.length, 1, "the overdue run is waiting for reconnection");
  return { h, schedule, id: task.id, file };
}

test("editing a waiting missed run preserves its due time across restart", async t => {
  const { schedule, id, file } = await reconnectingTask(t, Infinity);
  const due = at(2026, 11, 14, 7);
  await schedule.update(id, { title: "Renamed", rule: rule("20261101T070000", "FREQ=DAILY;INTERVAL=1;BYHOUR=7;BYMINUTE=0"), status: "active" });
  await schedule.close();
  const h = harness(at(2026, 11, 14, 7, 43), { models: { "": ["gpt-6.1-sol"] } });
  const reopened = createSchedule({ client: h.client, file, now: h.now, timers: h.timers });
  h.watch(reopened);
  try {
    assert.equal((await reopened.list())[0]!.nextRunAt, due);
    await h.advance(h.now());
    assert.equal(h.sent.length, 1);
    assert.equal((await latest(reopened))!.scheduledFor, due);
  } finally { await reopened.close(); }
});

test("changing a waiting task's rule recalculates its next time", async t => {
  const { schedule, id } = await reconnectingTask(t, Infinity);
  try {
    const changed = await schedule.update(id, { rule: rule("20261101T080000", "FREQ=DAILY") });
    assert.equal(changed.nextRunAt, at(2026, 11, 14, 8));
  } finally { await schedule.close(); }
});

test("pausing and resuming a waiting task schedules its next future time", async t => {
  const { schedule, id } = await reconnectingTask(t, Infinity);
  try {
    assert.equal((await schedule.update(id, { status: "paused" })).nextRunAt, null);
    assert.equal((await schedule.update(id, { status: "active" })).nextRunAt, at(2026, 11, 15, 7));
  } finally { await schedule.close(); }
});

test("deleting a missed automation while it waits prevents its delivery", async t => {
  const { h, schedule, id } = await reconnectingTask(t);
  try {
    await schedule.remove(id);
    await h.advance(h.now() + 1000);
    assert.equal(h.made.length, 0);
    assert.equal(h.sent.length, 0);
    assert.deepEqual(await schedule.list(), []);
  } finally { await schedule.close(); }
});

test("pausing a missed automation while it waits prevents its delivery, even if resumed before reconnect", async t => {
  const { h, schedule, id } = await reconnectingTask(t);
  try {
    await schedule.update(id, { status: "paused" });
    await schedule.update(id, { status: "active" });
    await h.advance(h.now() + 1000);
    assert.equal(h.made.length, 0);
    assert.equal(h.sent.length, 0);
    assert.equal((await schedule.list())[0]!.runs.length, 0);
  } finally { await schedule.close(); }
});

test("a missed automation that remains enabled delivers after reconnecting", async t => {
  const { h, schedule } = await reconnectingTask(t);
  try {
    await h.advance(h.now() + 1000);
    assert.equal(h.made.length, 1);
    assert.equal(h.sent.length, 1);
    assert.equal((await latest(schedule))!.error, null);
  } finally { await schedule.close(); }
});

test("a paused automation stops waiting even if the runtime stays disconnected", async t => {
  const { h, schedule, id } = await reconnectingTask(t, Infinity);
  try {
    await schedule.update(id, { status: "paused" });
    await h.advance(h.now() + 1000);
    assert.equal(schedule.busy(), false);
    assert.equal(h.made.length, 0);
    assert.equal((await schedule.list())[0]!.runs.length, 0);
  } finally { await schedule.close(); }
});

test("deletion while a chat is being created prevents the pending prompt from being sent", async t => {
  const { h, schedule, id } = await reconnectingTask(t);
  let release: () => void = () => {}, started: () => void = () => {};
  const wait = new Promise<void>(resolve => { release = resolve; });
  const creating = new Promise<void>(resolve => { started = resolve; });
  const original = h.client.createThread;
  h.client.createThread = async body => { started(); await wait; return original(body); };
  try {
    const advance = h.advance(h.now() + 1000);
    await creating;
    await schedule.remove(id);
    release();
    await advance;
    assert.equal(h.made.length, 1, "an already requested chat may have been created");
    assert.equal(h.sent.length, 0, "the prompt was not sent");
    assert.deepEqual(await schedule.list(), []);
  } finally { release(); await schedule.close(); }
});

test("pausing after a send starts keeps that delivery and does not rearm the paused task", async t => {
  const { h, schedule, id } = await reconnectingTask(t);
  let release: () => void = () => {}, started: () => void = () => {};
  const wait = new Promise<void>(resolve => { release = resolve; });
  const sending = new Promise<void>(resolve => { started = resolve; });
  const original = h.client.send;
  h.client.send = async (thread, body) => { started(); await wait; return original(thread, body); };
  try {
    const advance = h.advance(h.now() + 1000);
    await sending;
    await schedule.update(id, { status: "paused" });
    release();
    await advance;
    assert.equal(h.sent.length, 1, "an already started delivery is retained");
    const [task] = await schedule.list();
    assert.equal(task!.status, "paused");
    assert.equal(task!.nextRunAt, null);
    assert.equal(task!.runs.length, 1);
  } finally { release(); await schedule.close(); }
});

test("run history keeps independent chats by default and the failed delivery's own chat after a restart", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "elpis-run-history-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const h = harness(at(2026, 11, 4, 8));
  const options = { file: path.join(directory, "tasks.json"), now: h.now, timers: h.timers, client: h.client };
  const schedule = createSchedule(options);
  const task = await schedule.create({ title: "Report", prompt: "Check", rule: rule("20261101T090000", "FREQ=DAILY") });
  assert.equal(task.target, "new");
  await schedule.runNow(task.id);
  h.client.send = async () => { throw new Error("Send failed"); };
  await schedule.runNow(task.id);
  await schedule.update(task.id, { target: "matilda", title: "Reminder" });
  await schedule.close();
  const restored = createSchedule(options);
  t.after(() => restored.close());
  const [saved] = await restored.list();
  assert.deepEqual(saved!.runs.map(run => [run.title, run.target, run.threadId, run.error]), [
    ["Report", "new", "chat-2", "Send failed"],
    ["Report", "new", "chat-1", null],
  ]);
  assert.equal(saved!.nextRunAt, task.nextRunAt);
});

test("only the scheduled turn in a reused chat can settle its run, without saving reply content", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "elpis-run-result-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const h = harness(at(2026, 11, 4, 8));
  let sent = 0;
  const event = (threadId: string, id: string, status: string) => ({
    method: "turn/completed", params: { threadId, turn: { id, status, items: [{ text: "private reply" }] } },
  });
  const client = { ...h.client, async send(threadId: string): Promise<{ turn: { id: string } }> {
    const id = String(++sent);
    if (sent === 2) await schedule.event(event(threadId, id, "failed"));
    return { turn: { id } };
  } };
  const file = path.join(directory, "tasks.json");
  const schedule = createSchedule({ file, now: h.now, timers: h.timers, client });
  const task = await schedule.create({ title: "Report", prompt: "Check", target: "reuse", rule: rule("20261101T090000", "FREQ=DAILY") });
  await schedule.runNow(task.id);
  await schedule.runNow(task.id);
  await schedule.event(event("another-chat", "1", "completed"));
  await schedule.event(event("chat-1", "manual", "completed"));
  const history = async () => (await schedule.list())[0]!.runs.map(run => [run.threadId, run.result]);
  assert.deepEqual(await history(), [["chat-1", "failed"], ["chat-1", undefined]]);
  await schedule.event(event("chat-1", "1", "completed"));
  assert.deepEqual(await history(), [["chat-1", "failed"], ["chat-1", "completed"]]);
  await schedule.close();
  assert.doesNotMatch(await fs.readFile(file, "utf8"), /private reply/);
});

for (const [model, provider] of [
  ["openai-credits/gpt-6.3-astra", "openai"],
  ["gpt-6.3-astra", "openai-credits"],
  ["openai-credits/gpt-6.3-astra", "openai-credits"],
] as const) test(`Credits route via automation_update keeps ${model} on ${provider} across restart`, async t => {
  const { callTool } = await import("./schedule-mcp.mts");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "schedule-route-"));
  const file = path.join(directory, "tasks.json");
  const credits = "openai-credits/gpt-6.3-astra";
  const catalog = { "": ["gpt-6.3-astra", credits], openai: ["gpt-6.3-astra"] };
  const h = harness(at(2026, 11, 4), { models: catalog });
  const options = { ...h, file };
  let schedule = createSchedule(options);
  t.after(async () => { await schedule.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const task = await schedule.create({ title: "Check", prompt: "Sample", target: "new", rule: rule("20261101T090000", "FREQ=DAILY") });
  const post = (async (url: string, body: Record<string, unknown>) => {
    const { action, ...fields } = body;
    assert.equal(action, "update");
    return schedule.update(url.split("/").pop()!, fields);
  }) as unknown as Parameters<typeof callTool>[3];
  const { updated } = await callTool("automation_update", { id: task.id, action: "update", model, provider, effort: "high" }, undefined, post);
  assert.deepEqual([updated!.model, updated!.provider, updated!.effort], [credits, null, "high"]);
  await schedule.close();
  schedule = createSchedule(options);
  await schedule.runNow(task.id);
  assert.deepEqual(h.made.map(row => [row.model, row.provider]), [[credits, undefined]]);
  assert.deepEqual(h.sends.map(row => [row.model, row.effort]), [[credits, "high"]]);
  catalog[""].pop();
  await schedule.runNow(task.id);
  assert.equal(h.sent.length, 1, "the identically named subscription model is never a substitute");
  assert.equal(h.made.length, 1);
  await assert.rejects(schedule.update(task.id, { model: credits, provider: "custom" }), /[Cc]redits/);
  await assert.rejects(schedule.update(task.id, { model: "claude/other", provider: "openai-credits" }), /[Cc]redits/);
});

test("Credits route validates a reused conversation and never sends through a changed subscription", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "schedule-reuse-"));
  const credits = "openai-credits/gpt-6.3-astra";
  const h = harness(at(2026, 11, 4), { models: { "": [credits] } });
  let current = credits;
  const client = { ...h.client, readThreadMetadata: async (id: string) => ({ id, model: current }) };
  const schedule = createSchedule({ ...h, client, file: path.join(dir, "tasks.json") });
  t.after(async () => { await schedule.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const task = await schedule.create({
    title: "Keep chat", prompt: "Sample", target: "reuse", model: credits, effort: "high", rule: rule("20261101T090000", "FREQ=DAILY"),
  });
  await schedule.runNow(task.id);
  await schedule.runNow(task.id);
  assert.deepEqual(h.sends.map(row => [row.model, row.effort]), [[credits, "high"], [credits, undefined]]);
  current = "gpt-6.3-astra";
  await schedule.runNow(task.id);
  assert.equal(h.sent.length, 2);
  assert.equal(h.made.length, 1);
});

test("Credits route reaches both engine requests with the prefix even on a later catalog page", async t => {
  const { fixture } = await import("./bridge.fixtures.mts");
  const { socket, client, requirementsRead } = fixture();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "schedule-wire-"));
  const model = "openai-credits/gpt-6.3-astra";
  const send = socket.send;
  socket.send = raw => {
    const request = JSON.parse(raw);
    if (request.method !== "model/list") return send(raw);
    const second = request.params.cursor === "more";
    const value = second ? model : "gpt-6.3-astra";
    const result = { data: [{ id: value, model: value, displayName: value }], nextCursor: second ? null : "more" };
    socket.emit("message", JSON.stringify({ id: request.id, result }));
  };
  await client.initialize();
  const h = harness(at(2026, 11, 4));
  const schedule = createSchedule({ ...h, client, file: path.join(dir, "tasks.json") });
  t.after(async () => { await schedule.close(); client.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const task = await schedule.create({
    title: "Test", prompt: "Sample", target: "new", model, provider: "openai", effort: "high", rule: rule("20261101T090000", "FREQ=DAILY"),
  });
  await schedule.runNow(task.id);
  const started = socket.sent.filter(item => item.method === "thread/start" || item.method === "turn/start");
  assert.deepEqual(started.map(item => [item.method, item.params?.model, item.params?.modelProvider, item.params?.effort]), [
    ["thread/start", model, undefined, undefined], ["turn/start", model, undefined, "high"],
  ]);
  requirementsRead.requirements = { modelProvider: "openai" };
  await assert.rejects(schedule.update(task.id, { model }), /restricted/);
  await schedule.runNow(task.id);
  assert.equal(socket.sent.filter(item => item.method === "turn/start").length, 1);
});

test("Matilda shared effort follows only the linked chat during a scheduled re-use", async t => {
  const { createLoveSpot } = await import("./love-spot-store.cts");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "schedule-board-"));
  const store = createLoveSpot({ directory, screenshots: path.join(directory, "shots") });
  const id = "00000000-0000-4000-8000-0000000000a1";
  await store.chat(async () => id);
  await store.matildaSettings({ effort: "high" });
  const h = harness(at(2026, 11, 4));
  const schedule = createSchedule({ ...h, file: path.join(directory, "tasks.json"), linkedEffort: store.linkedEffort });
  t.after(async () => { await schedule.close(); await store.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const task = await schedule.create({ title: "Test", prompt: "Sample", threadId: id, rule: rule("20261101T090000", "FREQ=DAILY") });
  await schedule.runNow(task.id);
  await store.matildaSettings({ effort: "xhigh" });
  await schedule.runNow(task.id);
  await store.chat(async () => "another", id);
  await schedule.runNow(task.id);
  assert.deepEqual(h.sends.map(row => row.effort), ["high", "xhigh", undefined]);
  assert.equal((await store.matildaSettings()).effort, "xhigh");
});
