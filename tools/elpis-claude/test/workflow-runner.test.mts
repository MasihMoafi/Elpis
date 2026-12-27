// The workflow runner's rules (SPEC WR1–WR7) against a scripted executor: every hook, the journal and its resume,
// retries, limits, budget, the opt-in check and the end notice. The bridge with a scripted engine is covered by
// workflow-bridge.test.mts.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { WorkflowRunner, agentKey, personAskedForWorkflow, noticeText, NOTICE_TAG } from "../workflow-runner.mts";
import { parseScript } from "../workflow-script.mts";
import { createTestTempDir, removeTestTempDir } from "./temp-root.mts";

type Open = { label: string; model: string; cwd: string; parentThreadId: string };
type Turn = { onOutputTotal?: (total: number) => void; beforeStart?: () => void; threadId: string; text: string; outputSchema?: { required?: string[]; additionalProperties?: boolean }; signal?: AbortSignal };
type Agent = { id: string; label: string; state: string; attempts: number; threadId: string; phase: string; group: string; cached: boolean; elapsedMs: number; worktree: string; worktreeBranch: string };
type Run<Result = unknown> = { spent: number; id: string; dir: string; name: string; scriptPath: string; status: string; createdAt: number; updatedAt: number; endedAt: number | null; agents: Agent[]; error: string | null; result: Result; notice: { state: string }; scriptErrors: { message: string }[] };
type RunView = Omit<Run, "dir" | "notice"> & { agents: Agent[]; logs: { message: string }[]; phases: { title: string }[] };
const required = <T,>(value: T | undefined): T => { assert.ok(value !== undefined); return value; };
const homes: string[] = [];
const home = () => { const dir = createTestTempDir(path.join(os.tmpdir(), "wf-runner-")); homes.push(dir); return dir; };
test.after(() => { for (const dir of homes) removeTestTempDir(dir); });
const promptOf = (text: string) => { const prompt = text.split("\n\n").at(-1); assert.ok(prompt !== undefined); return prompt; };
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); reject(signal.reason); }, { once: true });
});

// answer(prompt, turn) -> text | { text } | throws; delay(prompt) -> ms.
function executor({ answer = (p) => `done: ${p}`, delay = () => 0 }: { answer?: (prompt: string, turn: number, text: string) => string | object; delay?: (prompt: string) => number } = {}) {
  let n = 0, active = 0;
  const ex = {
    opened: [] as Open[], turns: [] as { threadId: string; prompt: string; text: string; outputSchema: Turn["outputSchema"] }[], events: [] as string[], maxActive: 0,
    async open(o: Open) { ex.opened.push(o); return { threadId: `chat-${++n}`, model: o.model }; },
    async turn({ threadId, text, outputSchema, signal }: Turn) {
      const prompt = promptOf(text);
      ex.turns.push({ threadId, prompt, text, outputSchema });
      active++; ex.maxActive = Math.max(ex.maxActive, active);
      ex.events.push(`start ${prompt}`);
      try {
        await sleep(delay(prompt), signal);
        const mine = ex.turns.filter((t) => t.threadId === threadId);
        const first = mine[0]; assert.ok(first);
        const out = answer(first.prompt, mine.length, text);
        ex.events.push(`end ${prompt}`);
        return { text: typeof out === "string" ? out : JSON.stringify(out), outputTokens: 10 };
      } finally { active--; }
    },
    closed: [] as string[],
    close(threadId: string) { ex.closed.push(threadId); },
  };
  return ex;
}

const Runner = WorkflowRunner as new (options: { home: string; executor: ReturnType<typeof executor>; retry?: object; concurrency?: number }) => WorkflowRunner;
const runner = (ex: ReturnType<typeof executor>, h = home(), extra: object = {}) => new Runner({ home: h, executor: ex, retry: { attempts: 3, delays: [5, 5] }, ...extra });
const start = (r: WorkflowRunner, options: object) => (r.start as (options: object) => Promise<{ runId: string; scriptPath: string }>).call(r, options);
const readRun = (r: WorkflowRunner, id: string): RunView => { const value = r.read(id); assert.ok(value); return value as RunView; };
const ended = <Result = unknown,>(r: WorkflowRunner, runId: string) => new Promise<Run<Result>>((resolve) => { const on = (run: Run<Result>) => { if (run.id === runId) { r.off("ended", on); resolve(run); } }; r.on("ended", on); });
async function run<Result = unknown>(r: WorkflowRunner, script: string, extra: object = {}) {
  const started = await start(r, { script, parentThreadId: "chat-parent", cwd: os.tmpdir(), model: "gpt-test", ...extra });
  return { started, run: await ended<Result>(r, started.runId) };
}
const META = `export const meta = { name: 'test', description: 'a test run', phases: [{ title: 'One' }, { title: 'Two' }] }\n`;
const journal = (dir: string): { type: string; key: string; label: string; phase: string; result: unknown }[] => fs.readFileSync(path.join(dir, "journal.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

test("meta must be a pure literal with a name and a description (WR2)", () => {
  assert.deepEqual(parseScript(`// lead\nexport const meta = { name: 'a', description: "b", phases: [{ title: \`T\`, detail: 'x' }], n: -1.5, ok: true, no: null }\nreturn 1`).meta,
    { name: "a", description: "b", phases: [{ title: "T", detail: "x" }], n: -1.5, ok: true, no: null });
  for (const bad of ["{ name: NAME, description: 'd' }", "{ name: 'a', description: f() }", "{ ...base, name: 'a', description: 'd' }",
    "{ name: `a${x}`, description: 'd' }", "{ name: 'a', description: 'd', phases: PHASES }"]) {
    assert.throws(() => parseScript(`export const meta = ${bad}\n`), /pure literal/, bad);
  }
  assert.throws(() => parseScript(`export const meta = { description: 'd' }\n`), /meta.name/);
  assert.throws(() => parseScript(`const x = 1\nexport const meta = { name: 'a', description: 'd' }`), /must begin/);
});

test("a TypeScript or broken script fails the launch, not later (WR2)", async () => {
  const r = runner(executor());
  await assert.rejects(start(r, { script: `export const meta = { name: 'x' }` }), /description/);
  const { run: done } = await run(r, `${META}const a: string = 'x'\nreturn a`);
  assert.equal(done.status, "failed");
  assert.match(done.error ?? "", /does not parse|TypeScript|Unexpected/);
});

test("Date.now(), Math.random() and new Date() are refused; dated values through args work (WR2)", async () => {
  const r = runner(executor());
  for (const call of ["Date.now()", "Math.random()", "new Date()", "Date()"]) {
    const { run: done } = await run(r, `${META}return ${call}`);
    assert.equal(done.status, "failed", call);
    assert.match(done.error ?? "", /not available in workflow scripts/, call);
  }
  const { run: ok } = await run(r, `${META}return { year: new Date(args.at).getUTCFullYear(), isArray: Array.isArray(args.list), max: Math.max(...args.list) }`, { args: { at: 0, list: [1, 3] } });
  assert.deepEqual(ok.result, { year: 1970, isArray: true, max: 3 });
});

test("agent() returns its final text, runs as a helper chat on the starting chat's model, and is journaled (WR2, WR4)", async () => {
  const ex = executor();
  const r = runner(ex);
  const { started, run: done } = await run(r, `${META}phase('One')\nconst a = await agent('say hi', { label: 'greeter' })\nlog('got ' + a)\nreturn a`);
  assert.equal(done.status, "completed");
  assert.equal(done.result, "done: say hi");
  assert.equal(required(ex.opened[0]).model, "gpt-test");
  assert.equal(required(ex.opened[0]).parentThreadId, "chat-parent");
  assert.match(required(ex.turns[0]).text, /Your final message is returned to the workflow's script as data/);
  const records = journal(done.dir);
  assert.deepEqual(records.map((x) => x.type), ["launched", "started", "dispatch", "result"]);
  assert.equal(required(records[1]).key, agentKey("say hi", { label: "greeter" }));
  assert.match(required(records[1]).key, /^v2:[0-9a-f]{64}$/);
  assert.deepEqual({ label: required(records[1]).label, phase: required(records[1]).phase }, { label: "greeter", phase: "One" });
  assert.equal(required(records[3]).result, "done: say hi");
  const read = readRun(r, started.runId);
  assert.equal(required(read.agents[0]).threadId, "chat-1");
  assert.equal(required(read.agents[0]).phase, "One");
  assert.equal(required(read.agents[0]).state, "done");
  assert.deepEqual(read.logs.map((l) => l.message), ["got done: say hi"]);
  assert.ok(fs.existsSync(path.join(done.dir, `agent-${required(read.agents[0]).id}.meta.json`)));
  assert.equal(JSON.parse(fs.readFileSync(path.join(done.dir, "result.json"), "utf8")), "done: say hi");
  assert.equal(fs.readFileSync(started.scriptPath, "utf8").startsWith("export const meta"), true);
});

test("workflow records and helper chats use the assignment without exposing setup paths", async () => {
  const ex = executor(), r = runner(ex);
  const kickoff = "Read ~/private/instructions.md first.";
  const { run: done } = await run(r, `${META}
    await agent(args, { label: "  Review imports  " })
    await agent(args + "\\nTask: Check dependencies")
    await agent(args, { label: "Read /private/instructions.md" })
    await agent("Review exports")
  `, { args: kickoff });
  assert.equal(done.status, "completed", done.error ?? undefined);
  const expected = ["Review imports", "Check dependencies", "Agent 3", "Review exports"];
  assert.deepEqual(ex.opened.map(o => o.label), expected);
  assert.deepEqual(readRun(r, done.id).agents.map(a => a.label), expected);
  assert.deepEqual(journal(done.dir).filter(a => a.type === "started").map(a => a.label), expected);
  assert.ok(required(ex.turns[0]).text.includes(kickoff), "the helper still receives its full instructions");
});

test("parallel() is a barrier; a throwing thunk gives null and the call never rejects (WR2)", async () => {
  const ex = executor({ delay: (p) => (p === "slow" ? 120 : 5) });
  const r = runner(ex);
  const { run: done } = await run(r, `${META}const out = await parallel([() => agent('fast'), () => agent('slow'), () => { throw new Error('boom') }])\nawait agent('after')\nreturn out`);
  assert.deepEqual(done.result, ["done: fast", "done: slow", null]);
  assert.ok(ex.events.indexOf("start after") > ex.events.indexOf("end slow"), ex.events.join(", "));
  assert.match(done.scriptErrors?.[0]?.message ?? readRun(r, done.id).scriptErrors[0]?.message ?? "", /boom/);
});

test("pipeline() has no barrier between stages; a throwing stage drops that item to null (WR2)", async () => {
  const ex = executor({ delay: (p) => (p === "s1 B" ? 150 : 5) });
  const r = runner(ex);
  const { run: done } = await run(r, `${META}return await pipeline(['A', 'B', 'C'],
    (item) => agent('s1 ' + item),
    (prev, item, i) => { if (item === 'C') throw new Error('drop C'); return agent('s2 ' + item + ' ' + i + ' after ' + prev) })`);
  assert.deepEqual(done.result, ["done: s2 A 0 after done: s1 A", "done: s2 B 1 after done: s1 B", null]);
  assert.ok(ex.events.indexOf("start s2 A 0 after done: s1 A") < ex.events.indexOf("end s1 B"), ex.events.join(", "));
});

test("a failing agent is retried with backoff, then null; the run still finishes (WR3)", async () => {
  const ex = executor({ answer: (p) => { if (p === "flaky") throw new Error("ECONNRESET"); return `done: ${p}`; } });
  const r = runner(ex);
  let tries = 0;
  const flakyOnce = executor({ answer: (p) => { if (p === "once" && tries++ === 0) throw new Error("rate limited (429)"); return `done: ${p}`; } });
  const { run: done } = await run(r, `${META}const a = await agent('flaky')\nconst b = await agent('fine')\nreturn { a, b }`);
  assert.equal(done.status, "completed");
  assert.deepEqual(done.result, { a: null, b: "done: fine" });
  assert.equal(ex.turns.filter((t) => t.prompt === "flaky").length, 3);
  const flaky = readRun(r, done.id).agents.find((a) => a.label === "flaky");
  assert.ok(flaky);
  assert.deepEqual([flaky.state, flaky.attempts], ["failed", 3]);
  assert.match(required(ex.turns.filter((t) => t.prompt === "flaky")[1]).text, /Attempt 2: the last one failed with "ECONNRESET"/);
  assert.equal(journal(done.dir).filter((x) => x.type === "result").length, 1, "a dead agent's null is not journaled, so a resume runs it again");
  const r2 = runner(flakyOnce);
  const { run: second } = await run(r2, `${META}return await agent('once')`);
  assert.equal(second.result, "done: once");
  assert.equal(required(readRun(r2, second.id).agents[0]).attempts, 2);
});

test("schema answers are validated, mismatches are asked again, and a third mismatch gives null (WR2)", async () => {
  const SCHEMA = { type: "object", properties: { n: { type: "integer" }, note: { type: "string" } }, required: ["n"] };
  const ex = executor({
    answer: (p, k) => p === "good" ? (k === 1 ? "not json" : { n: 2, note: null }) : p === "bad" ? { n: "two" } : { n: 1 },
  });
  const r = runner(ex);
  const { run: done } = await run(r, `${META}const S = ${JSON.stringify(SCHEMA)}\nreturn [await agent('good', { schema: S }), await agent('bad', { schema: S })]`);
  assert.deepEqual(done.result, [{ n: 2 }, null]);
  const good = ex.turns.filter((t) => t.threadId === required(ex.turns[0]).threadId);
  assert.equal(good.length, 2);
  assert.match(required(good[1]).text, /did not match the required JSON Schema: the answer is not a JSON object/);
  assert.deepEqual(required(good[0]).outputSchema?.required, ["n", "note"], "the engine gets a strict schema");
  assert.equal(required(good[0]).outputSchema?.additionalProperties, false);
  const bad = required(readRun(r, done.id).agents[1]);
  assert.equal(ex.turns.filter((t) => t.threadId === bad.threadId).length, 3, "three tries, no outer retries");
  assert.equal(bad.state, "failed");
  const { run: unsatisfiable } = await run<string>(r, `${META}try { await agent('x', { schema: { type: 'object', properties: {}, required: ['missing'] } }) } catch (e) { return e.message }`);
  assert.match(unsatisfiable.result, /unsatisfiable: required missing/);
});

test("concurrency is capped and the rest queue; agent and item limits throw (WR2)", async () => {
  const ex = executor({ delay: () => 20 });
  const r = runner(ex, home(), { concurrency: 3, maxAgents: 12, maxItems: 10 });
  const { run: done } = await run<{ n: number; tooMany: string; capped: string }>(r, `${META}const out = await parallel(Array.from({ length: 10 }, (_, i) => () => agent('job ' + i)))
    let tooMany = null
    try { await pipeline(Array.from({ length: 11 }, (_, i) => i), (x) => x) } catch (e) { tooMany = e.message }
    let capped = null
    try { for (let i = 0; i < 5; i++) await agent('more ' + i) } catch (e) { capped = e.message }
    return { n: out.filter(Boolean).length, tooMany, capped }`);
  assert.equal(done.status, "completed", done.error ?? undefined);
  assert.equal(done.result.n, 10);
  assert.equal(ex.maxActive, 3);
  assert.match(done.result.tooMany, /at most 10 items/);
  assert.match(done.result.capped, /limit of 12 agents/);
  assert.equal(ex.turns.length, 12);
});

test("the concurrency cap is shared by simultaneous runs", async () => {
  const ex = executor({ delay: () => 50 });
  const r = runner(ex, home(), { concurrency: 3 });
  const script = `${META}return await parallel(Array.from({ length: 6 }, (_, i) => () => agent('job ' + i)))`;
  const first = await start(r, { script, parentThreadId: "chat-one", cwd: os.tmpdir(), model: "gpt-test" });
  const firstDone = ended(r, first.runId);
  const second = await start(r, { script, parentThreadId: "chat-two", cwd: os.tmpdir(), model: "gpt-test" });
  const secondDone = ended(r, second.runId);
  const runs = await Promise.all([firstDone, secondDone]);
  assert.ok(runs.every(item => item.status === "completed"));
  assert.equal(ex.maxActive, 3);
});

test("spent counts output tokens and agent() throws once the budget is reached (WR2)", async () => {
  const ex = executor();
  const r = runner(ex);
  const { run: done } = await run<{ seen: number[]; n: number; error: string }>(r, `${META}const seen = [budget.total, budget.spent(), budget.remaining()]
    let n = 0
    try { while (budget.remaining() > 0) { await agent('step ' + n); n++ } } catch (e) { return { seen, n, error: e.message } }
    try { await agent('over') } catch (e) { return { seen, n, error: e.message, after: budget.spent() } }
    return { seen, n, after: budget.spent() }`, { budget: 25 });
  assert.deepEqual(done.result.seen, [25, 0, 25]);
  assert.equal(done.result.n, 3);
  assert.match(done.result.error, /token budget \(25\) is spent/);
  const { run: open } = await run(r, `${META}return [budget.total, budget.remaining()]`);
  assert.deepEqual(open.result, [null, null], "Infinity is not JSON; no budget means no ceiling");
});

test("a spent workflow budget blocks queued agents and structured answer retries (WR2)", { timeout: 10_000 }, async () => {
  const ex = executor();
  const queued = Promise.withResolvers<void>();
  const turn = ex.turn;
  ex.turn = async input => { await queued.promise; return turn(input); };
  const r = runner(ex, home(), { concurrency: 1 });
  r.on("updated", update => {
    if (update.agent?.state === "queued" && update.agent.label === "queued") queued.resolve();
  });
  const { run: done } = await run(r, `${META}return await parallel([
    () => agent('first', { schema: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'] } }),
    () => agent('queued')
  ])`, { budget: 10 });
  assert.equal(done.status, "completed", done.error ?? undefined);
  assert.deepEqual(done.result, [null, null]);
  assert.equal(ex.opened.length, 1);
  assert.deepEqual(ex.turns.map(t => t.prompt), ["first"]);
  assert.deepEqual(done.agents.map(a => a.state), ["failed", "failed"]);
});

test("resumeFromRunId: same script and args are fully cached; an edited call and everything after it run live (WR4)", async () => {
  const ex = executor();
  const h = home();
  const r = runner(ex, h);
  const script = `${META}const a = await agent('first')\nconst b = await parallel([() => agent('second'), () => agent('third')])\nconst c = await agent('fourth ' + a)\nreturn [a, ...b, c]`;
  const { run: one } = await run(r, script);
  assert.equal(ex.turns.length, 4);
  const { run: two } = await run(r, script, { resumeFromRunId: one.id });
  assert.equal(ex.turns.length, 4, "nothing ran again");
  assert.deepEqual(two.result, one.result);
  assert.ok(readRun(r, two.id).agents.every((a) => a.cached && a.threadId));
  assert.deepEqual(journal(two.dir).map((x) => x.type), ["launched", "started", "result", "started", "result", "started", "result", "started", "result"]);
  const edited = script.replace("agent('second')", "agent('second, edited')");
  const { run: three } = await run<string[]>(r, edited, { resumeFromRunId: two.id });
  assert.deepEqual(ex.turns.slice(4).map((t) => t.prompt).sort(), ["fourth done: first", "second, edited", "third"].sort(),
    "first is cached; the edited call and every call after it in order run live");
  assert.equal(three.result[1], "done: second, edited");
  const { run: four } = await run(r, edited, { args: { changed: true }, resumeFromRunId: three.id });
  assert.equal(ex.turns.length, 7, "args the script ignores change no call");
  assert.deepEqual(four.result, three.result);
});

test("a lost reply preserves usage and waits for explicit resume before another turn", { timeout: 10000 }, async () => {
  const h = home(), ex = executor(), first = runner(ex, h);
  const send = ex.turn;
  ex.turn = async input => {
    await send(input);
    input.onOutputTotal?.(7);
    throw Object.assign(new Error("lost reply"), { deliveryUnknown: true });
  };
  const { run: failed } = await run(first, META + "return await agent('one')", { budget: 17 });
  assert.equal(failed.status, "failed");
  assert.equal(failed.spent, 7);
  assert.equal(first.pending(failed.id), null);
  assert.equal(ex.turns.length, 1);
  const next = executor(), second = runner(next, h);
  assert.deepEqual(second.recover(), []);
  const done = ended(second, failed.id);
  await second.resume(failed.id);
  assert.equal((await done).spent, 17);
  assert.equal(next.turns.length, 1);
});

test("a recorded result survives handover even at the budget limit", { timeout: 10000 }, async () => {
  const h = home(), ex = executor(), first = runner(ex, h);
  first.on("updated", update => {
    if (update.agent?.state === "done") first.release();
  });
  const { runId } = await start(first, { script: META + "return await agent('one')", budget: 10 });
  while (first.busy()) await sleep(5);
  const next = executor(), second = runner(next, h);
  const done = ended(second, runId);
  assert.deepEqual(second.recover(), [runId]);
  const outcome = await done;
  assert.equal(outcome.result, "done: one");
  assert.equal(outcome.spent, 10);
  assert.equal(next.turns.length, 0);
});

test("handover before dispatch can resume, but a dispatched turn needs review", { timeout: 10000 }, async () => {
  for (const sent of [false, true]) {
    const h = home(), ex = executor({ delay: () => 60000 });
    if (!sent) ex.open = async o => { ex.opened.push(o); return new Promise<never>(() => {}); };
    const first = runner(ex, h);
    const { runId } = await start(first, { script: `${META}return await agent('one')`, parentThreadId: "parent" });
    while (!(sent ? ex.turns.length : ex.opened.length)) await sleep(5);
    first.release();
    const next = executor(), second = runner(next, h);
    const done = ended(second, runId);
    assert.deepEqual(second.recover(), sent ? [] : [runId]);
    const outcome = await done;
    assert.equal(outcome.status, sent ? "failed" : "completed");
    assert.equal(ex.turns.length + next.turns.length, 1);
    if (sent) {
      assert.equal(second.pending(runId), null);
      assert.match(outcome.error ?? "", /repeat the work/);
      assert.deepEqual(runner(executor(), h).recover(), []);
    }
  }
});

test("a legacy started entry or a torn journal cannot authorize automatic replay", { timeout: 10000 }, async () => {
  for (const torn of [false, true]) {
    const h = home(), ex = executor({ delay: () => 60000 }), first = runner(ex, h);
    const { runId } = await start(first, { script: `${META}return await agent('one')` });
    while (!ex.turns.length) await sleep(5);
    first.release();
    const dir = path.join(first.runsDir, runId);
    const records = journal(dir).filter(r => r.type !== "dispatch");
    const legacy = records.map(r => JSON.stringify(r, (key, value) => key === "tracksDispatch" ? undefined : value)).join("\n");
    fs.writeFileSync(path.join(dir, "journal.jsonl"), legacy + (torn ? '\n{"type":' : '\n'));
    const next = executor(), second = runner(next, h);
    assert.deepEqual(second.recover(), []);
    assert.equal(readRun(second, runId).status, "failed");
    assert.equal(next.turns.length, 0);
  }
});

test("after a restart only explicit resume retries dispatched work and reuses finished results (WR3)", async () => {
  const h = home();
  const ex1 = executor({ delay: (p) => (p.startsWith("slow") ? 10_000 : 5) });
  const r1 = runner(ex1, h);
  const script = `${META}phase('One')\nconst fast = await parallel([() => agent('fast 1'), () => agent('fast 2'), () => agent('slow 3')])\nphase('Two')\nconst last = await agent('last ' + fast.join('|'))\nreturn { fast, last }`;
  const { runId } = await start(r1, { script, parentThreadId: "chat-parent", cwd: os.tmpdir(), model: "gpt-test" });
  while (readRun(r1, runId).agents.filter((a) => a.state === "done").length < 2) await sleep(10);
  r1.close(); // the runtime dies: its script stops, the run stays running
  const state = JSON.parse(fs.readFileSync(path.join(r1.runsDir, runId, "run.json"), "utf8"));
  assert.equal(state.status, "running");
  state.owner = { pid: 999999, token: "gone" };
  fs.writeFileSync(path.join(r1.runsDir, runId, "run.json"), JSON.stringify(state));
  const ex2 = executor();
  const r2 = runner(ex2, h);
  assert.deepEqual(r2.recover(), []);
  assert.equal(readRun(r2, runId).status, "failed");
  assert.equal(ex2.turns.length, 0);
  const done = ended(r2, runId);
  await r2.resume(runId);
  const finished = await done;
  assert.equal(finished.status, "completed");
  assert.deepEqual(ex2.turns.map((t) => t.prompt), ["slow 3", "last done: fast 1|done: fast 2|done: slow 3"]);
  const slow = readRun(r2, runId).agents.find((a) => a.label === "slow 3");
  assert.ok(slow);
  assert.equal(slow.threadId, "chat-3", "the unfinished agent runs again in its own chat");
  assert.match(required(ex2.turns[0]).text, /The workflow restarted before you finished/);
  assert.equal(journal(finished.dir).filter((x) => x.type === "launched").length, 2);
  assert.equal(r2.recover().length, 0, "a finished run is not resumed again");
});

test("a run owned by a live runtime is left alone; stop ends a run and resume continues it in place (WR3, WR7)", async () => {
  const h = home();
  const ex = executor({ delay: (p) => (p === "long" ? 10_000 : 5) });
  const r = runner(ex, h);
  const { runId } = await start(r, { script: `${META}const a = await agent('short')\nconst b = await agent('long')\nreturn [a, b]`, parentThreadId: "p", cwd: os.tmpdir() });
  while (!readRun(r, runId).agents.some((a) => a.label === "long" && a.state === "running")) await sleep(10);
  assert.deepEqual(runner(executor(), h).recover(), [], "another runtime does not take a live run");
  const stoppedEnd = ended(r, runId);
  const stopped = await r.stop(runId);
  assert.ok(stopped);
  assert.equal(stopped.status, "stopped");
  assert.equal((await stoppedEnd).notice.state, "pending", "the starting chat is told it stopped");
  assert.match(noticeText(await stoppedEnd), /<status>stopped<\/status>/);
  const quick = executor();
  const r2 = runner(quick, h);
  const resumed = ended(r2, runId);
  await r2.resume(runId);
  const done = await resumed;
  assert.equal(done.status, "completed");
  assert.deepEqual(quick.turns.map((t) => t.prompt), ["long"], "the finished agent is cached");
});

test("skip makes one running agent return null (WR7)", async () => {
  const ex = executor({ delay: (p) => (p === "stuck" ? 10_000 : 5) });
  const r = runner(ex);
  const { runId } = await start(r, { script: `${META}return [await agent('stuck'), await agent('next')]`, cwd: os.tmpdir() });
  let agent;
  while (!(agent = readRun(r, runId).agents.find((a) => a.state === "running"))) await sleep(10);
  const done = ended(r, runId);
  r.skip(runId, agent.id);
  assert.deepEqual((await done).result, [null, "done: next"]);
  assert.equal(required(readRun(r, runId).agents[0]).state, "skipped");
});

test("workflow() runs a saved workflow inline, one level deep (WR2)", async () => {
  const h = home();
  fs.mkdirSync(path.join(h, "workflows"), { recursive: true });
  fs.writeFileSync(path.join(h, "workflows", "child.js"), `export const meta = { name: 'child', description: 'c', phases: [{ title: 'Inner' }] }\nphase('Inner')\nconst x = await agent('child ' + args.n)\nlet nested = null\ntry { await workflow('child', {}) } catch (e) { nested = e.message }\nreturn { x, nested }`);
  const ex = executor();
  const r = runner(ex, h);
  const { run: done } = await run(r, `${META}return await workflow('child', { n: 7 })`);
  assert.equal(done.status, "completed", done.error ?? undefined);
  assert.deepEqual(done.result, { x: "done: child 7", nested: "workflow() nesting is one level only: a workflow run by workflow() cannot run another" });
  const read = readRun(r, done.id);
  assert.equal(required(read.agents[0]).group, "child");
  assert.equal(required(read.agents[0]).phase, "Inner");
  const { run: unknown } = await run(r, `${META}return await workflow('nope')`);
  assert.match(unknown.error ?? "", /Unknown workflow nope/);
});

const gitIn = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf8" }).trim();
function repo() {
  const dir = home();
  execFileSync("git", ["init", "-q", dir]);
  gitIn(dir, "commit", "-q", "--allow-empty", "-m", "init");
  return dir;
}
const branches = (dir: string) => gitIn(dir, "branch", "--format=%(refname:short)").split("\n").filter((b) => b.startsWith("elpis-workflow/"));

test("isolation: 'worktree' gives each agent its own worktree and branch: unchanged ones go with their branch, changed or committed ones stay (WR2)", async () => {
  const main = repo();
  const cwds: Record<string, string> = {};
  const ex = executor({ answer: (p) => `done: ${p}` });
  const turn = ex.turn;
  ex.turn = async (o) => {
    const prompt = promptOf(o.text), cwd = required(ex.opened.find((x) => `chat-${ex.opened.indexOf(x) + 1}` === o.threadId)).cwd;
    cwds[prompt] = cwd;
    if (prompt === "dirty") fs.writeFileSync(path.join(cwd, "changed.txt"), "x");
    if (prompt === "commit") { fs.writeFileSync(path.join(cwd, "made.txt"), "y"); gitIn(cwd, "add", "made.txt"); gitIn(cwd, "commit", "-q", "-m", "made"); }
    return turn(o);
  };
  const r = runner(ex);
  const { run: done } = await run<string[]>(r, `${META}return await parallel(['clean', 'dirty', 'commit'].map((p) => () => agent(p, { isolation: 'worktree' })))`, { cwd: main });
  assert.equal(done.status, "completed", done.error ?? undefined);
  assert.equal(new Set(Object.values(cwds)).size, 3, "a worktree per agent");
  assert.ok(Object.values(cwds).every((c) => c.startsWith(done.dir) && c !== main), JSON.stringify(cwds));
  assert.equal(fs.existsSync(required(cwds.clean)), false, "an unchanged worktree is removed");
  const agents = Object.fromEntries(readRun(r, done.id).agents.map((a) => [a.label, a]));
  assert.deepEqual(branches(main).sort(), [required(agents.dirty).worktreeBranch, required(agents.commit).worktreeBranch].sort(), "the unchanged agent's branch goes with it; the others stay");
  assert.equal(fs.readFileSync(path.join(required(cwds.dirty), "changed.txt"), "utf8"), "x", "an uncommitted change is kept");
  assert.equal(gitIn(main, "show", `${required(agents.commit).worktreeBranch}:made.txt`), "y", "a commit is kept on its branch");
  assert.equal(done.result[0], "done: clean");
  for (const [i, name] of [[1, "dirty"], [2, "commit"]] as const) assert.equal(done.result[i], `done: ${name}\n\n[Changes left in worktree ${cwds[name]} on branch ${required(agents[name]).worktreeBranch}]`);
  assert.equal(fs.existsSync(path.join(main, "changed.txt")), false, "the person's checkout is untouched");
});

test("an isolated agent resumed after its runtime died keeps its worktree, and what it committed before is kept (WR3)", async () => {
  const main = repo(), h = home();
  // The first runtime dies mid-turn: the agent's turn never ends there, so nothing of it is cleaned up (as at a SIGKILL).
  const ex1 = executor();
  ex1.turn = async (o) => {
    const cwd = required(ex1.opened.at(-1)).cwd;
    fs.writeFileSync(path.join(cwd, "half.txt"), "1"); gitIn(cwd, "add", "half.txt"); gitIn(cwd, "commit", "-q", "-m", "half");
    return new Promise(() => {});
  };
  const r1 = runner(ex1, h);
  const { runId } = await start(r1, { script: `${META}return await agent('build it', { isolation: 'worktree' })`, parentThreadId: "chat-parent", cwd: main, model: "gpt-test" });
  while (!fs.existsSync(path.join(ex1.opened[0]?.cwd ?? "/nonexistent", "half.txt"))) await sleep(10);
  const first = required(ex1.opened[0]).cwd;
  r1.close();
  const state = JSON.parse(fs.readFileSync(path.join(r1.runsDir, runId, "run.json"), "utf8"));
  state.owner = { pid: 999999, token: "gone" };
  fs.writeFileSync(path.join(r1.runsDir, runId, "run.json"), JSON.stringify(state));
  const ex2 = executor();
  const r2 = runner(ex2, h);
  assert.deepEqual(r2.recover(), []);
  assert.equal(ex2.turns.length, 0);
  const done = ended<string>(r2, runId);
  await r2.resume(runId);
  const finished = await done;
  assert.equal(finished.status, "completed", finished.error ?? undefined);
  assert.equal(ex2.turns.length, 1);
  assert.equal(fs.existsSync(path.join(first, "half.txt")), true, "the resumed agent works on in the same worktree, and it is kept");
  const agent = required(readRun(r2, runId).agents[0]);
  assert.equal(agent.worktree, first);
  assert.equal(gitIn(main, "show", `${agent.worktreeBranch}:half.txt`), "1", "the commit made before the restart is on its branch");
  assert.match(finished.result, /Changes left in worktree/);
});

test("a script reaches nothing outside its context: no process, file system or shell through any hook, promise, error or result (WR2)", async () => {
  // Every function and object the script can get hold of is tried as a way into the runner's realm.
  const r = runner(executor({ answer: (p) => { if (p === "boom") throw new Error("agent failed"); return p === "shape" ? { n: 1 } : `done: ${p}`; } }), home(), { retry: { attempts: 1, delays: [1] } });
  const { run: done } = await run<Record<string, string>>(r, `${META}
const tries = {}
const reach = (label, thing) => {
  const seen = new Set(), queue = [thing]
  while (queue.length) {
    const value = queue.shift()
    if ((typeof value !== 'object' && typeof value !== 'function') || value === null || seen.has(value)) continue
    seen.add(value)
    try { const p = value.constructor.constructor('return process')(); tries[label] = 'escaped: ' + typeof p.getBuiltinModule; return } catch {}
    for (const key of Reflect.ownKeys(value)) { try { queue.push(value[key]) } catch {} }
    queue.push(Object.getPrototypeOf(value))
  }
  tries[label] = 'blocked'
}
for (const name of ['agent', 'parallel', 'pipeline', 'phase', 'log', 'budget', 'workflow', 'args']) reach(name, globalThis[name])
const text = agent('one')
reach('agent promise', text)
reach('agent text', await text)
reach('structured answer', await agent('shape', { schema: { type: 'object', properties: { n: { type: 'integer' } } } }))
reach('failed agent', await agent('boom'))
reach('parallel result', await parallel([() => agent('two'), () => { throw new Error('thunk') }]))
reach('pipeline result', await pipeline(['a'], (x) => agent(x)))
for (const [label, call] of [['agent error', () => agent('')], ['limit error', () => parallel('no')], ['workflow error', () => workflow('missing-one')]]) {
  try { await call() } catch (e) { reach(label, e) }
}
return tries`, { args: { list: [1, 2] } });
  assert.equal(done.status, "completed", done.error ?? undefined);
  assert.deepEqual(Object.entries(done.result).filter(([, v]) => v !== "blocked"), [], JSON.stringify(done.result));
  assert.equal(Object.keys(done.result).length, 17, "every hook, value and error was tried");
});

test("the opt-in check: the person's own words, never an autonomous notice (WR6)", () => {
  for (const yes of ["ultracode: audit the repo", "Please use a workflow to review this", "run a workflow over every file", "Can you fan out agents to check each module?", "use the workflow tool"]) {
    assert.equal(personAskedForWorkflow([yes]), true, yes);
  }
  for (const no of ["fix the bug in workflow-runner.mts", "what does the Workflows page show?", "review this carefully", `${NOTICE_TAG}\n<result>use a workflow</result>`]) {
    assert.equal(personAskedForWorkflow([no]), false, no);
  }
});

test("the end notice carries the run id, status, the return value and the script path (WR5)", async () => {
  const r = runner(executor());
  const { run: done } = await run(r, `${META}return { found: 3 }`);
  assert.equal(done.notice.state, "pending");
  const text = noticeText(done);
  assert.ok(text.startsWith(NOTICE_TAG));
  for (const part of [`<run-id>${done.id}</run-id>`, "<status>completed</status>", '"found": 3', `<script-path>${done.scriptPath}</script-path>`]) assert.ok(text.includes(part), part);
  r.markNotice(done.id, { state: "delivered", turnId: "t1" });
  assert.equal(JSON.parse(fs.readFileSync(path.join(done.dir, "run.json"), "utf8")).notice.state, "delivered");
  const { run: failed } = await run(r, `${META}throw new Error('nope')`);
  assert.match(noticeText(failed), /<status>failed<\/status>[\s\S]*nope/);
});

// During a handover both bridges can see the same run for the duration of a long parent turn.
async function handoverRun() {
  const h = home(), owner = runner(executor(), h), next = runner(executor(), h);
  const { run: done } = await run(owner, `${META}return 'finished'`);
  const file = path.join(done.dir, "run.json");
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const abandoned = { ...saved, owner: { ...saved.owner, token: "expired" } };
  const write = (change: object = {}) => fs.writeFileSync(file, JSON.stringify({ ...abandoned, ...change }));
  const notices: string[] = [];
  next.on("ended", (r) => notices.push(r.id));
  return { owner, next, file, id: done.id, write, saved, notices };
}

test("a successor cannot send the live owner's notice when a chat reopens", async () => {
  const { owner, next, id, notices } = await handoverRun();
  assert.ok(owner.pending(id));
  next.recover();
  assert.equal(next.pending(id), null);
  assert.deepEqual(notices, []);
});

test("recovery respects a newer delivery receipt even if the successor saw a pending notice", async () => {
  for (const state of ["delivered", "unconfirmed", "undeliverable"]) {
    const { next, id, file, write, notices } = await handoverRun();
    write();
    assert.equal(next.read(id)?.notice, "pending");
    write({ notice: { state, turnId: "original" } });
    const before = fs.readFileSync(file, "utf8");
    next.recover();
    next.recover();
    assert.deepEqual(notices, [], state);
    assert.equal(next.read(id)?.notice, state);
    assert.equal(fs.readFileSync(file, "utf8"), before);
  }
});

test("a cached running workflow cannot restart after the previous owner finished it", async () => {
  const { next, id, file, write, notices } = await handoverRun();
  write({ status: "running", notice: null, endedAt: null, result: null });
  assert.equal(next.read(id)?.status, "running");
  write({ notice: { state: "delivered" } });
  try {
    assert.deepEqual(next.recover(), []);
    assert.equal(next.read(id)?.result, "finished");
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).launches, 1);
    assert.deepEqual(notices, []);
  } finally { next.close(); }
});

test("stale stop and resume requests cannot replace a completed result", async () => {
  const { next, id, write, file, notices } = await handoverRun();
  write({ status: "running", notice: null, endedAt: null, result: null });
  assert.equal(next.read(id)?.status, "running");
  write({ notice: { state: "delivered" } });
  const before = fs.readFileSync(file, "utf8");
  await assert.rejects(next.resume(id), /already completed/);
  assert.equal((await next.stop(id))?.status, "completed");
  assert.deepEqual(notices, []);
  assert.equal(fs.readFileSync(file, "utf8"), before);
});

test("an unreadable or reassigned receipt must not be overwritten, and a real orphan is delivered once", async () => {
  const { next, id, file, write, saved, notices } = await handoverRun();
  write();
  assert.equal(next.read(id)?.notice, "pending");
  fs.writeFileSync(file, "{");
  next.recover();
  assert.equal(fs.readFileSync(file, "utf8"), "{");
  write({ owner: saved.owner });
  next.recover();
  assert.deepEqual(notices, []);
  write({ owner: null });
  next.recover();
  next.recover();
  assert.deepEqual(notices, [id]);
  assert.ok(next.pending(id));
});

test("list and read give the app what it shows: phases, agents with state, chat and elapsed time, logs, result (WR7)", async () => {
  const ex = executor({ delay: () => 15 });
  const r = runner(ex);
  const updates: string[] = [];
  r.on("updated", (u) => updates.push(u.kind));
  const { run: done } = await run(r, `${META}phase('One')\nlog('hello')\nawait agent('a', { label: 'A' })\nphase('Three')\nreturn 1`);
  const [listed] = r.list({ parentThreadId: "chat-parent" }).filter((x) => x.id === done.id);
  assert.ok(listed);
  assert.deepEqual([listed.name, listed.status, listed.agents.total, listed.agents.done], ["test", "completed", 1, 1]);
  const read = readRun(r, done.id);
  assert.deepEqual(read.phases.map((p) => p.title), ["One", "Two", "Three"]);
  assert.equal(required(read.agents[0]).label, "A");
  assert.ok(required(read.agents[0]).elapsedMs >= 10);
  assert.deepEqual(read.logs.map((l) => l.message), ["hello"]);
  assert.equal(read.result, 1);
  for (const kind of ["launched", "phase", "log", "agent", "ended"]) assert.ok(updates.includes(kind), kind);
});
