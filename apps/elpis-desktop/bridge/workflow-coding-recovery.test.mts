import { randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createMemoryBudget } from "./memory-budget.mts";
import { createWorkflowRuns } from "./workflow-acp.mts";
import type { WorkflowOptions } from "./workflow-acp/types.mts";
import { required, logPrompt, task, until, fixture, routes } from "./workflow-coding.fixtures.mts";

test("a rejected Mother choice leaves the project and run journal untouched before a fresh start", async t => {
  const selected = { model: "m-slow", provider: "openai", reasoningEffort: "medium" };
  const choices: unknown[] = [];
  const f = fixture(t, {
    runner: {
      modelDefaults: async choice => {
        choices.push(choice);
        if (choice?.provider) throw new Error("Selected model is unavailable");
        return { child: null, mother: selected, motherFallback: null };
      },
    },
  });
  const tasks = [task("writer", { writeScopes: ["new-folder"] })];
  await assert.rejects(f.start(tasks, { motherModel: selected }), /Selected model is unavailable/);
  assert.deepEqual(choices, [selected]);
  assert.equal(fs.existsSync(path.join(f.cwd, "new-folder")), false);
  assert.equal(fs.existsSync(f.runnerOptions.stateDir), false);
  assert.equal(f.log("writer").length, 0);
  const started = await f.start(tasks);
  const finished = await f.finished(started.graphId);
  assert.equal(finished.status, "succeeded");
  assert.deepEqual(choices, [selected, undefined]);
  assert.deepEqual(finished.defaults?.mother, selected);
  assert.equal(finished.motherModel, undefined);
  const choice = { model: selected.model, reasoningEffort: "high" };
  const explicit = await f.start(tasks, {
    motherModel: choice,
    next: { status: "waiting", tasks: [task("follow-up")], motherModel: choice },
  });
  const retained = await f.finished(explicit.graphId);
  assert.deepEqual(retained.motherModel, { ...choice, provider: selected.provider });
  assert.deepEqual(retained.next?.motherModel, retained.motherModel);
  assert.deepEqual(choices, [selected, undefined, choice]);
});

test("manual isolation defers Mother selection until merge without rerunning the writer", async t => {
  const unavailable = "Mother is unavailable on the selected subscription.";
  let connected = false;
  const f = fixture(t, {
    env: { writer: { FAKE_ACP_WRITE: JSON.stringify({ file: "src/result", text: "pending review" }) } },
    runner: {
      modelDefaults: (_choice, requireMother) => {
        if (!requireMother) return { child: null, mother: null, motherFallback: null, motherUnavailable: unavailable };
        if (!connected) throw new Error(unavailable);
        return {
          child: { model: "m-slow", provider: "openai" },
          mother: { model: "m-fast", provider: "openai" },
          motherFallback: null,
        };
      },
    },
  });
  const { graphId } = await f.start([task("writer", { writeScopes: ["src"] })], { isolation: "worktree" });
  const ready = await f.finished(graphId);
  assert.equal(ready.review?.status, "ready");
  assert.equal(ready.defaults?.motherUnavailable, unavailable);
  await assert.rejects(f.runs.merge(graphId), { message: unavailable });
  assert.equal(f.log("Mother agent").length, 0);
  assert.equal(fs.existsSync(path.join(f.cwd, "src/result")), false);
  connected = true;
  const restored = f.restore();
  t.after(() => restored.close());
  assert.equal((await restored.merge(graphId)).review.status, "merged");
  const merged = required((await restored.list()).find(run => run.id === graphId));
  assert.equal(merged.defaults?.child, null);
  assert.equal(merged.defaults?.motherUnavailable, undefined);
  assert.equal(f.log("writer").filter(row => row.method === "session/prompt").length, 1);
  assert.equal(f.log("Mother agent").filter(row => row.method === "session/prompt").length, 1);
  assert.equal(fs.readFileSync(path.join(f.cwd, "src/result"), "utf8"), "pending review");
});

test(
  "isolated workflow recovery keeps successful candidate commits and reuses the failed workspace",
  { timeout: 20000 },
  async t => {
    const env: Record<string, NodeJS.ProcessEnv> = {},
      f = fixture(t, { env }),
      offline = path.join(f.home, "offline");
    fs.writeFileSync(offline, "offline");
    env.writer = { FAKE_ACP_WRITE: JSON.stringify({ file: "src/preserved", text: "preserved candidate evidence" }) };
    env.check = { FAKE_ACP_ANSWER: JSON.stringify({ passed: true, summary: "Observed preserved candidate evidence" }) };
    env.second = { FAKE_ACP_OFFLINE: offline };
    const started = await f.start(
      [
        task("writer", { kind: "implement", writeScopes: ["src"] }),
        task("check", { kind: "verify", dependsOn: ["writer"] }),
        task("second", { dependsOn: ["check"] }),
      ],
      { isolation: "worktree" },
    );
    const failed = await f.finished(started.graphId);
    assert.equal(failed.status, "failed");
    const candidate = required(required(failed.tasks[0]).result).candidateCommit,
      workspace = required(failed.tasks.find(node => node.id === "second")).cwd;
    const calls = f.log("writer").filter(row => row.method === "session/prompt").length;
    execFileSync("gio", ["trash", offline]);
    const resumed = await f.runs.resume(started.graphId, { cwd: f.cwd, model: "m-fast", modelProvider: "openai" });
    assert.equal(resumed.graphId, started.graphId);
    const completed = await f.finished(started.graphId);
    assert.equal(completed.status, "succeeded", completed.error ?? undefined);
    assert.equal(required(required(completed.tasks[0]).result).candidateCommit, candidate);
    assert.equal(
      required(completed.tasks.find(node => node.id === "second")).cwd,
      workspace,
      "the failed node continues in its existing worktree",
    );
    assert.equal(
      f.log("writer").filter(row => row.method === "session/prompt").length,
      calls,
      "successful writers are never replayed",
    );
    assert.equal(
      fs.readFileSync(path.join(required(required(completed.review).path), "src/preserved"), "utf8"),
      "preserved candidate evidence",
    );
    assert.equal(fs.existsSync(path.join(f.cwd, "src/preserved")), false, "recovery still waits for a verified merge");
  },
);

test("legacy later-round recovery refuses missing feedback evidence without changing saved work", async t => {
  const f = fixture(t),
    id = randomUUID();
  const retained = {
    id,
    rootThreadId: randomUUID(),
    status: "failed",
    round: 2,
    roundLimit: 3,
    tasks: [task("legacy", { status: "failed" })],
  };
  const file = path.join(f.home, "state", `${id}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(retained));
  const before = fs.readFileSync(file, "utf8");
  const restored = createWorkflowRuns({ stateDir: path.dirname(file) });
  await assert.rejects(restored.resume(id, { cwd: f.cwd }, {}), /earlier-round evidence/);
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.equal(f.log("legacy").length, 0, "no node is replayed with missing feedback");
});

test("recovery refuses an independently resumed assigned agent without changing the saved run", async t => {
  const f = fixture(t),
    id = randomUUID(),
    rootThreadId = randomUUID(),
    childId = randomUUID();
  const retained = {
    id,
    rootThreadId,
    status: "failed",
    round: 1,
    projectCwd: f.cwd,
    tasks: [task("evidence", { assignedThreadId: childId, status: "failed" })],
  };
  const file = path.join(f.home, "state", `${id}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(retained));
  const before = fs.readFileSync(file, "utf8");
  const restored = createWorkflowRuns({
    ...f.runnerOptions,
    observeThread: async threadId => ({ id: threadId, status: { type: threadId === childId ? "active" : "idle" } }),
  });
  t.after(() => restored.close());
  await assert.rejects(restored.resume(id, { cwd: f.cwd }), /already working/);
  assert.equal(fs.readFileSync(file, "utf8"), before, "status and recovery model remain untouched");
  assert.equal(f.log("evidence").length, 0, "recovery does not start another agent");
});

for (const failure of [
  "failed verification",
  "invalid verification",
  "corrected verification",
  "out-of-scope candidate",
])
  test(`Mother agent supervises ${failure} with one visible corrective decision`, { timeout: 20000 }, async t => {
    const env: Record<string, NodeJS.ProcessEnv> = {},
      f = fixture(t, { env });
    env.evidence =
      failure === "out-of-scope candidate"
        ? { FAKE_ACP_WRITE: JSON.stringify({ file: "outside-report", text: "Preserve this rejected candidate" }) }
        : {
            FAKE_ACP_ANSWER:
              failure === "failed verification"
                ? JSON.stringify({ passed: false, summary: "Required evidence is missing" })
                : "No structured verification evidence",
          };
    if (failure === "corrected verification") {
      let attempts = 0;
      Object.defineProperty(env, "evidence", {
        get: () => ({
          FAKE_ACP_ANSWER: JSON.stringify({
            passed: ++attempts > 1,
            summary: "Observed the requested evidence after focused correction",
          }),
        }),
      });
    }
    env["Mother agent"] = {
      FAKE_ACP_ANSWER: JSON.stringify({
        action: "retry",
        taskId: "evidence",
        instruction: "Inspect the failed evidence and correct only the existing scope.",
        reason: "The retained result needs one focused correction.",
      }),
    };
    // Since 1 Nov a new file outside the folders is moved in by Elpis itself; changing an existing one still needs the Mother.
    if (failure === "out-of-scope candidate") {
      fs.writeFileSync(path.join(f.cwd, "outside-report"), "base");
      f.git("add", "outside-report");
      f.git("commit", "-qm", "existing outside file");
    }
    const started = await f.start(
      [
        task("evidence", {
          kind: failure === "out-of-scope candidate" ? "explore" : "verify",
          writeScopes: failure === "out-of-scope candidate" ? ["src"] : [],
        }),
      ],
      failure === "out-of-scope candidate" ? { isolation: "worktree" } : {},
    );
    const completed = await f.finished(started.graphId);
    assert.equal(completed.status, failure === "corrected verification" ? "succeeded" : "failed");
    assert.equal(
      completed.mother?.decisions.length,
      1,
      "Mother agent makes a single bounded decision even if the correction also fails",
    );
    assert.equal(required(required(completed.mother).decisions[0]).decision, "retry");
    assert.equal(f.log("Mother agent").filter(row => row.method === "session/prompt").length, 1);
    assert.equal(
      f.log("evidence").filter(row => row.method === "session/prompt").length,
      2,
      "the correction executes exactly once",
    );
    if (failure === "corrected verification") {
      assert.equal(
        required(completed.tasks[0]).failureReason,
        null,
        "a corrected task cannot retain a current failure",
      );
      assert.match(required(required(completed.tasks[0]).result).summary, /Observed the requested evidence/);
      assert.match(
        logPrompt(f.log("evidence").filter(row => row.method === "session/prompt")[1]),
        /Mother agent's corrective guidance/,
      );
    } else {
      assert.match(
        required(required(completed.tasks[0]).failureReason),
        failure === "out-of-scope candidate" ? /outside its write scopes/ : /Check failed/,
      );
      assert.equal(required(completed.tasks[0]).result, null);
    }
    if (failure === "out-of-scope candidate") {
      assert.equal(
        fs.readFileSync(path.join(required(required(completed.tasks[0]).cwd), "outside-report"), "utf8"),
        "Preserve this rejected candidate",
      );
      assert.equal(
        fs.readFileSync(path.join(f.cwd, "outside-report"), "utf8"),
        "base",
        "rejected work never reaches the source checkout",
      );
    }
  });

for (const activeMember of ["nested", "next-stage", "earlier", "unobserved", "unrelated"])
  test(`recovery checks paginated ${activeMember} work before starting an agent`, async t => {
    const cleanup: { run?: ReturnType<typeof createWorkflowRuns> } = {};
    t.after(async () => {
      const active = cleanup.run;
      if (!active) return;
      active.close();
      await until(
        () => active.list(),
        list => list.every(record => record.status !== "running"),
      );
    });
    const f = fixture(t),
      id = randomUUID(),
      rootThreadId = randomUUID(),
      childId = randomUUID(),
      earlierId = randomUUID(),
      nextId = randomUUID();
    const retained = {
      id,
      rootThreadId,
      status: "failed",
      round: 1,
      projectCwd: f.cwd,
      tasks: [task("evidence", { assignedThreadId: childId, threads: [earlierId, childId], status: "failed" })],
      next: { threadId: randomUUID(), tasks: [task("next", { assignedThreadId: nextId, status: "failed" })] },
    };
    const file = path.join(f.home, "state", `${id}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(retained));
    const before = fs.readFileSync(file, "utf8"),
      pages: Parameters<NonNullable<WorkflowOptions["listThreadDescendants"]>>[0][] = [];
    const restored = createWorkflowRuns({
      ...f.runnerOptions,
      observeThread: async threadId => {
        if (activeMember === "unobserved" && threadId === earlierId) return null;
        const active =
          threadId === "foreign" ||
          (activeMember === "earlier" && threadId === earlierId) ||
          (activeMember === "next-stage" && threadId === nextId) ||
          (activeMember === "nested" && threadId === "grandchild");
        return { id: threadId, status: { type: active ? "active" : "idle" } };
      },
      listThreadDescendants: async options => {
        pages.push(options);
        return options.cursor
          ? {
              data: [
                {
                  id: "grandchild",
                  source: { subAgent: { thread_spawn: { parent_thread_id: childId } } },
                  status: { type: activeMember === "nested" ? "active" : "idle" },
                },
                { id: "foreign", parentThreadId: rootThreadId, status: { type: "active" } },
              ],
              nextCursor: null,
            }
          : {
              data: [
                { id: childId, parentThreadId: rootThreadId, status: { type: "idle" } },
                { id: nextId, parentThreadId: retained.next.threadId, status: { type: "idle" } },
              ],
              nextCursor: "second",
            };
      },
    });
    cleanup.run = restored;
    if (activeMember !== "unrelated") {
      await assert.rejects(
        restored.resume(id, { cwd: f.cwd }),
        activeMember === "unobserved" ? /Could not check/ : /already working/,
      );
      assert.equal(fs.readFileSync(file, "utf8"), before, "refused recovery preserves the saved run and model");
      assert.equal(f.log("evidence").length, 0);
    } else {
      await restored.resume(id, { cwd: f.cwd });
      await until(
        () => restored.list(),
        list => list.every(record => record.status !== "running"),
      );
      assert.ok(
        f.log("evidence").some(row => row.method === "session/prompt"),
        "unrelated live work cannot block recovery",
      );
      assert.deepEqual(
        pages.map(page => page.cursor ?? null),
        [null, "second"],
      );
    }
  });

test(
  "a run whose steps succeed never asks Mother agent, even after their tools and long reports",
  { timeout: 20000 },
  async t => {
    const env: Record<string, NodeJS.ProcessEnv> = {},
      f = fixture(t, { env, runner: { modelRoutes: routes } });
    env.live = { FAKE_ACP_ANSWER: "A long report. ".repeat(40) };
    env["Mother agent"] = { FAKE_ACP_ANSWER: JSON.stringify({ action: "continue", reason: "should not be asked" }) };
    const completed = await f.finished((await f.start([task("live")])).graphId);
    assert.equal(completed.status, "succeeded", completed.error ?? undefined);
    assert.equal(
      f.log("Mother agent").filter(row => row.method === "session/prompt").length,
      0,
      "Mother agent was never asked",
    );
    assert.equal(completed.mother?.decisions?.length ?? 0, 0);
  },
);

const ledgerWriter = (id: string, scope: string) =>
  task(id, { kind: "implement", ledgerTaskId: id, writeScopes: [scope], unchecked: true });

function pendingLedgerRun(f: ReturnType<typeof fixture>) {
  const id = randomUUID();
  const file = path.join(f.runnerOptions.stateDir, `${id}.json`);
  const run = {
    id,
    rootThreadId: randomUUID(),
    name: "Ledger",
    ownerPid: 2147483647,
    status: "running",
    round: 1,
    projectCwd: f.cwd,
    ledgerScopes: [path.join(f.cwd, "src")],
    tasks: [{ ...ledgerWriter("writer", "src"), status: "pending" }],
  };
  fs.mkdirSync(f.runnerOptions.stateDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(run));
  return { id, file, run };
}

test("a Ledger launch without a receipt stays blocked even in a window with older history", async t => {
  const f = fixture(t);
  const { id, file, run } = pendingLedgerRun(f);
  await f.runs.list();
  required(run.tasks[0]).status = "running";
  const interrupted = JSON.stringify(run);
  fs.writeFileSync(file, interrupted);
  const restored = f.restore();
  t.after(() => restored.close());
  const record = required((await restored.list())[0]);
  assert.equal(record.status, "blocked");
  assert.equal(required(record.tasks[0]).ledgerOutcomeUnknown, true);
  assert.match(record.error ?? "", /writer.*unknown/);
  for (const window of [restored, f.runs])
    await assert.rejects(window.resume(id, { cwd: f.cwd }), { status: 409, message: /writer.*unknown/ });
  assert.equal(fs.readFileSync(file, "utf8"), interrupted);
  assert.equal(f.log("writer").length, 0);
});

for (const interruption of ["cancel", "timeout"])
  test(`Ledger tool ${interruption} without a receipt holds the task and folder after reopening`, async t => {
    const env: Record<string, NodeJS.ProcessEnv> = {};
    const f = fixture(t, { env });
    env.writer = { FAKE_ACP_HOLD_TOOL: "1", FAKE_ACP_TOOL_RELEASE: path.join(f.home, "release") };
    const { graphId, threadId } = await f.start(
      [ledgerWriter("writer", "src")],
      interruption === "timeout" ? { maxRuntimeSeconds: 2 } : {},
    );
    await until(
      () => f.record(graphId),
      run => run.tasks[0]?.progress?.some(entry => entry.kind === "tool" && entry.status === "in_progress"),
    );
    if (interruption === "cancel") assert.equal(f.runs.cancel(threadId), true);
    const stopped = await f.finished(graphId);
    if (interruption === "cancel") assert.equal(stopped.status, "cancelled");
    assert.equal(required(stopped.tasks[0]).ledgerOutcomeUnknown, true);
    assert.equal(f.log("Mother agent").length, 0, "an unknown effect cannot be sent for automatic retry");
    const restored = f.restore();
    t.after(() => restored.close());
    for (const window of [f.runs, restored])
      await assert.rejects(window.resume(graphId, { cwd: f.cwd }), { status: 409, message: /writer.*unknown/ });
    for (const writer of [ledgerWriter("writer", "other"), ledgerWriter("replacement", "src")])
      await assert.rejects(f.start([writer], { rootThreadId: "another" }), /Ledger.*already/);
    assert.equal(f.log("writer").filter(row => row.method === "session/prompt").length, 1);
    assert.equal(f.log("replacement").length, 0);
  });

test("manual recovery remains available after the last Ledger tool confirmed completion", async t => {
  const env: Record<string, NodeJS.ProcessEnv> = {};
  const f = fixture(t, { env });
  const release = path.join(f.home, "release");
  env.writer = {
    FAKE_ACP_HOLD_TOOL: "1",
    FAKE_ACP_TOOL_RELEASE: release,
    FAKE_ACP_HOLD_TURN: "1",
    FAKE_ACP_RELEASE: path.join(f.home, "finish"),
  };
  const { graphId, threadId } = await f.start([ledgerWriter("writer", "src")]);
  await until(() => f.log("writer"), rows => rows.some(row => row.toolStarted));
  fs.writeFileSync(release, "");
  await until(
    () => f.record(graphId),
    run => run.tasks[0]?.progress?.some(entry => entry.kind === "tool" && entry.status === "completed"),
  );
  assert.equal(f.runs.cancel(threadId), true);
  assert.equal((await f.finished(graphId)).status, "cancelled");
  delete env.writer;
  await f.runs.resume(graphId, { cwd: f.cwd, model: "m-fast", modelProvider: "openai" });
  assert.equal((await f.finished(graphId)).status, "succeeded");
  assert.equal(f.log("writer").filter(row => row.method === "session/prompt").length, 2);
});

test("a Ledger writer still pending at shutdown can start once on recovery", async t => {
  const f = fixture(t);
  const { id } = pendingLedgerRun(f);
  await f.runs.resume(id, { cwd: f.cwd, model: "m-fast", modelProvider: "openai" });
  assert.equal((await f.finished(id)).status, "succeeded");
  assert.equal(f.log("writer").filter(row => row.method === "session/prompt").length, 1);
});

test("Ledger recovery keeps a writer’s saved receipt without sending a second prompt", async t => {
  const f = fixture(t);
  const { id, file, run } = pendingLedgerRun(f);
  const stale = f.restore();
  t.after(() => stale.close());
  await stale.list();
  const receipt = { summary: "Updated the project" };
  fs.writeFileSync(file, JSON.stringify({
    ...run,
    tasks: [{ ...run.tasks[0], status: "succeeded", result: receipt }],
  }));
  await assert.rejects(stale.resume(id, { cwd: f.cwd }), { status: 409 });
  await f.runs.resume(id, { cwd: f.cwd });
  const finished = await f.finished(id);
  assert.equal(finished.status, "succeeded");
  assert.deepEqual(required(finished.tasks[0]).result, receipt);
  assert.equal(f.log("writer").length, 0);
});

test("two Ledger windows admit one writer and hold overlapping folders across runner instances", async t => {
  const env: Record<string, NodeJS.ProcessEnv> = {};
  const budget = createMemoryBudget({ env: {}, cap: 2, available: async () => 64, app: async () => 0 });
  const f = fixture(t, { env, runner: { budget } });
  const release = path.join(f.home, "release");
  env.one = { FAKE_ACP_HOLD_TOOL: "1", FAKE_ACP_TOOL_RELEASE: release };
  const other = f.restore();
  t.after(() => other.close());
  await other.list();
  fs.symlinkSync(f.cwd, path.join(f.home, "alias"), "dir");
  fs.symlinkSync("src", path.join(f.cwd, "linked"), "dir");
  const starts = await Promise.allSettled(
    ["first", "second"].map(rootThreadId => f.start([ledgerWriter("one", "src")], { rootThreadId })),
  );
  const admitted = starts.filter(result => result.status === "fulfilled");
  assert.equal(admitted.length, 1);
  assert.match(String(starts.find(result => result.status === "rejected")?.reason), /Ledger.*already/);
  const started = required(admitted[0]).value;
  await until(() => f.log("one"), rows => rows.some(row => row.toolStarted));
  for (const writer of [ledgerWriter("one", "other"), ledgerWriter("two", "linked/nested")]) {
    await assert.rejects(
      other.start({ rootThreadId: "third", name: "Renamed", tasks: [writer] }, { cwd: path.join(f.home, "alias") }),
      /Ledger.*already/,
    );
  }
  assert.equal(f.log("one").filter(row => row.method === "session/prompt").length, 1);
  assert.equal(f.log("two").length, 0);
  const independent = await f.start([ledgerWriter("two", "src-other")], { rootThreadId: "third" });
  assert.equal((await f.finished(independent.graphId)).status, "succeeded");
  assert.equal((await f.record(started.graphId)).status, "running");
  fs.writeFileSync(release, "");
  assert.equal((await f.finished(started.graphId)).status, "succeeded");
});

test("Ledger recovery claims the failed writer again only when its folder is free", async t => {
  const env: Record<string, NodeJS.ProcessEnv> = {};
  const f = fixture(t, { env });
  env.first = { FAKE_ACP_PROMPT_ERROR: "offline" };
  const first = await f.start([ledgerWriter("first", "src")]);
  assert.equal((await f.finished(first.graphId)).status, "failed");
  delete env.first;
  const release = path.join(f.home, "release");
  env.second = { FAKE_ACP_HOLD_TOOL: "1", FAKE_ACP_TOOL_RELEASE: release };
  const second = await f.start([ledgerWriter("second", ".")], { rootThreadId: "other" });
  await assert.rejects(f.runs.resume(first.graphId, { cwd: f.cwd }), /Ledger.*already/);
  assert.equal((await f.record(first.graphId)).status, "failed");
  fs.writeFileSync(release, "");
  await f.finished(second.graphId);
  const resumed = await f.runs.resume(first.graphId, { cwd: f.cwd, model: "m-fast", modelProvider: "openai" });
  assert.equal(resumed.graphId, first.graphId);
  assert.equal((await f.finished(first.graphId)).status, "succeeded");
});
