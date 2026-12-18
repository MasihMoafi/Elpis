import { randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { workflowModelRoutes } from "./workflow-models.mts";
import { required, TEST_ROOT, FAKE, task, until, fixture, passingReview, leftovers, NOTHING, ROOT, desktopClient } from "./workflow-coding.fixtures.mts";

test(
  "isolated results expose commits and diff; final review merges only a successful run into its unchanged clean source",
  { timeout: 20000 },
  async t => {
    for (const mode of ["merge", "dirty", "advanced", "failed"]) {
      const f = fixture(t, {
        env: {
          writer: { FAKE_ACP_WRITE: JSON.stringify({ file: "src/result", text: "planted review evidence\n" }) },
          check: { FAKE_ACP_ANSWER: JSON.stringify({ passed: true, summary: "Observed planted review evidence" }) },
        },
      });
      const baseline = f.git("rev-parse", "HEAD");
      const started = await f.start(
        [
          task("writer", {
            kind: "implement",
            writeScopes: ["src"],
            ...(mode === "failed" ? { instruction: "[crash]" } : {}),
          }),
          task("check", { kind: "verify", dependsOn: ["writer"] }),
        ],
        { isolation: "worktree" },
      );
      const result = await f.finished(started.graphId);
      assert.equal(f.git("rev-parse", "HEAD"), baseline, "source never changes before review");
      assert.equal(fs.existsSync(path.join(f.cwd, "src/result")), false);
      if (mode === "failed") {
        await assert.rejects(f.runs.merge(started.graphId), /successful|succeeded/i);
        continue;
      }
      assert.equal(required(result.review).status, "ready");
      const changes = required(required(result.tasks[0]).result);
      assert.ok(changes.diff);
      assert.ok(changes.candidateCommit);
      assert.ok(changes.commits);
      assert.match(changes.diff, /\+planted review evidence/);
      assert.match(changes.candidateCommit, /^[a-f0-9]{40}$/);
      assert.ok(changes.commits.some(commit => commit.sha === changes.candidateCommit));
      if (mode === "dirty") fs.writeFileSync(path.join(f.cwd, "src/seed"), "user edit");
      if (mode === "advanced") {
        fs.writeFileSync(path.join(f.cwd, "src/seed"), "new commit");
        f.git("add", "src/seed");
        f.git("commit", "-qm", "source advanced");
      }
      // A restarted bridge can merge the persisted candidate, without rerunning any model.
      const restored = f.restore();
      if (mode !== "merge") {
        const head = f.git("rev-parse", "HEAD");
        await assert.rejects(restored.merge(started.graphId), /project changed|not merged/i);
        assert.equal(f.git("rev-parse", "HEAD"), head);
        assert.equal(fs.existsSync(path.join(f.cwd, "src/result")), false);
        assert.equal(
          fs.readFileSync(path.join(f.cwd, "src/seed"), "utf8"),
          mode === "dirty" ? "user edit" : "new commit",
        );
      } else {
        const merged = await restored.merge(started.graphId);
        assert.equal(required(merged.review).status, "merged");
        assert.deepEqual(leftovers(f, started.graphId), NOTHING, "a merged run leaves no worktree, branch or folder");
        assert.equal(fs.readFileSync(path.join(f.cwd, "src/result"), "utf8"), "planted review evidence\n");
        const head = f.git("rev-parse", "HEAD");
        await restored.merge(started.graphId);
        assert.equal(f.git("rev-parse", "HEAD"), head, "merge retries are idempotent");
      }
    }
  },
);

test("a declined candidate returns to its writer and checker without repeating the rest or applying new bytes", { timeout: 30000 }, async t => {
  let declineCompletion = false;
  const env: Record<string, NodeJS.ProcessEnv> = {
    writer: { FAKE_ACP_WRITE: JSON.stringify({ file: "src/result", text: "Type a question." }) },
    check: { FAKE_ACP_ANSWER: JSON.stringify({ passed: true, summary: "Read src/result." }) },
  };
  const f = fixture(t, { env, nodeSpec(node, spec) {
    if (node.name !== "Mother agent") return spec;
    const answer = node.prompt.includes("every result and its acceptance criteria")
      ? declineCompletion ? { decision: "reject", why: "Recheck the combined guide" }
        : { decision: "approve", checked: ["writer", "check", "reader"], why: "All three reports present" }
      : { decision: "continue", why: "Checks cover the changes" };
    return { ...spec, env: { FAKE_ACP_ANSWER: JSON.stringify(answer), ...spec.env, FAKE_ACP_EFFORTS: "high,persistent" } };
  } });
  const baseline = f.git("rev-parse", "HEAD");
  const { graphId } = await f.start([
    task("writer", { kind: "implement", writeScopes: ["src"] }),
    task("check", { kind: "verify", dependsOn: ["writer"] }),
    task("reader"),
  ], { isolation: "worktree", replan: true, motherModel: { model: "m-fast", provider: "openai", reasoningEffort: "persistent" } });
  const run = await f.finished(graphId);
  assert.equal(run.status, "succeeded", run.error ?? undefined);
  const commit = required(run.review?.commit);
  const root = { cwd: f.cwd, model: "m-fast", modelProvider: "openai" };
  const finding = "Add the missing send step to src/result";
  env["Mother agent"] = { FAKE_ACP_ANSWER: JSON.stringify({ passed: false, reviewedCommit: commit, summary: finding }) };
  await assert.rejects(f.runs.merge(graphId), /missing send step/);
  await assert.rejects(f.runs.merge(graphId), /Fix the review finding/);
  await assert.rejects(f.runs.resume(graphId, root, { repairCommit: baseline }), /review changed/);
  const writerFile = path.join(required(run.tasks[0]?.worktree).path, "src/result");
  fs.appendFileSync(writerFile, "Unreviewed edit.");
  await assert.rejects(f.runs.resume(graphId, root, { repairCommit: commit }), /writer's files changed/);
  assert.match(fs.readFileSync(writerFile, "utf8"), /Unreviewed edit/);
  fs.writeFileSync(writerFile, "Type a question.");
  delete env["Mother agent"];
  env.writer = { FAKE_ACP_WRITE: JSON.stringify({ file: "src/result", text: "Send your question." }) };
  declineCompletion = true;
  await f.runs.resume(graphId, root, { repairCommit: commit });
  const held = await f.finished(graphId);
  assert.equal(held.status, "failed");
  assert.match(held.error ?? "", /Recheck the combined guide/);
  assert.equal(held.review, undefined);
  const reviewFolder = () => required(f.log("Mother agent").filter(row => row.method === "session/new").at(-1)?.params?.cwd);
  assert.equal(reviewFolder(), run.review?.path);
  assert.equal(fs.readFileSync(path.join(reviewFolder(), "src/result"), "utf8"), "Send your question.");
  assert.equal(f.git("rev-parse", "HEAD"), baseline);
  await assert.rejects(f.runs.merge(graphId));
  declineCompletion = false;
  await f.runs.resume(graphId, root);
  const revised = await f.finished(graphId);
  assert.equal(revised.status, "succeeded", revised.error ?? undefined);
  assert.equal(revised.review?.status, "ready");
  assert.notEqual(revised.review?.commit, commit);
  assert.equal(revised.rootThreadId, run.rootThreadId);
  assert.ok(revised.mother?.decisions.some(item => item.decision === "repair" && item.reviewedCommit === commit));
  const calls = (name: string) => f.log(name).filter(entry => entry.method === "session/prompt");
  const evidence = required(calls("Mother agent").at(-1)?.params?.prompt?.[0]?.text);
  assert.equal(reviewFolder(), revised.review?.path);
  assert.ok(evidence.includes(required(revised.review?.commit)));
  assert.equal(revised.mother?.decisions.at(-1)?.reviewedCommit, revised.review?.commit);
  for (const role of revised.tasks) {
    const route = required(role.routing?.actual);
    assert.ok(evidence.includes(JSON.stringify({ id: role.id, actual: route, candidate: role.result?.candidateCommit })));
  }
  assert.deepEqual(["writer", "check", "reader"].map(name => calls(name).length), [2, 2, 1]);
  assert.match(JSON.stringify(calls("writer").at(-1)), /missing send step/);
  assert.equal(f.git("rev-parse", "HEAD"), baseline);
  await f.runs.merge(graphId);
  assert.equal(fs.readFileSync(path.join(f.cwd, "src/result"), "utf8"), "Send your question.");
});

test("a completion check cannot change the files and then certify them", { timeout: 20000 }, async t => {
  const f = fixture(t, { env: {
    writer: { FAKE_ACP_WRITE: JSON.stringify({ file: "src/result", text: "Submitted by writer" }) },
    check: { FAKE_ACP_ANSWER: JSON.stringify({ passed: true, summary: "Checked src/result." }) },
  }, nodeSpec(node, spec) {
    if (node.name !== "Mother agent") return spec;
    const completion = node.prompt.includes("every result and its acceptance criteria");
    return { ...spec, env: {
      ...spec.env, FAKE_ACP_EFFORTS: "high,persistent",
      FAKE_ACP_ANSWER: JSON.stringify(completion
        ? { decision: "approve", checked: ["writer", "check"], why: "Both reports present." }
        : { decision: "continue", why: "Check the change." }),
      ...(completion ? { FAKE_ACP_WRITE: JSON.stringify({ file: "src/result", text: "Changed after check" }) } : {}),
    } };
  } });
  const { graphId } = await f.start([
    task("writer", { kind: "implement", writeScopes: ["src"] }),
    task("check", { kind: "verify", dependsOn: ["writer"] }),
  ], { isolation: "worktree", replan: true, motherModel: { model: "m-fast", provider: "openai", reasoningEffort: "persistent" } });
  const stopped = await f.finished(graphId);
  assert.equal(stopped.status, "failed");
  assert.match(stopped.error ?? "", /candidate changed during the completion check/);
  assert.equal(stopped.review, undefined);
  assert.ok(!stopped.mother?.decisions.some(item => item.decision === "approve"));
  await assert.rejects(f.runs.merge(graphId));
  assert.equal(f.git("status", "--porcelain"), "");
  assert.equal(fs.existsSync(path.join(f.cwd, "src/result")), false);
});

test("empty, summary-only or stale approval leaves the candidate ready and the project untouched", { timeout: 20000 }, async t => {
  const env: Record<string, NodeJS.ProcessEnv> = {
    writer: { FAKE_ACP_WRITE: JSON.stringify({ file: "src/result", text: "pending review" }) },
  };
  const f = fixture(t, { env });
  const baseline = f.git("rev-parse", "HEAD");
  const run = await f.start([task("writer", { writeScopes: ["src"] })], { isolation: "worktree" });
  const candidate = required((await f.finished(run.graphId)).review);
  assert.equal(candidate.status, "ready");
  const review = passingReview(required(candidate.commit));
  const { original, variation } = review.observations;
  for (const [verdict, reason] of [
    [{ ...review, summary: "  " }, /summary/i],
    [{ passed: true, summary: "Looks good", reviewedCommit: candidate.commit }, /observation/i],
    [{ ...review, observations: { original, variation } }, /protected observation/i],
    [{ ...review, observations: { ...review.observations, variation: original } }, /repeated input/i],
    [{ ...review, reviewedCommit: baseline }, /reviewed commit/i],
  ] as const) {
    env["Mother agent"] = { FAKE_ACP_ANSWER: JSON.stringify(verdict) };
    await assert.rejects(f.runs.merge(run.graphId), reason);
    const refused = await f.record(run.graphId);
    assert.equal(refused.mother?.status, "failed");
    assert.equal(refused.mother?.result?.reviewedCommit, undefined, "a refusal cannot certify the candidate");
    assert.equal(refused.review?.status, "ready");
    assert.equal(refused.review?.commit, candidate.commit);
    assert.equal(f.git("rev-parse", "HEAD"), baseline);
    assert.equal(fs.existsSync(path.join(f.cwd, "src/result")), false);
  }
  env["Mother agent"] = { FAKE_ACP_ANSWER: JSON.stringify(review) };
  assert.equal(required((await f.runs.merge(run.graphId)).review).status, "merged");
  const accepted = await f.record(run.graphId);
  assert.equal(accepted.mother?.result?.reviewedCommit, candidate.commit);
  assert.equal(accepted.mother?.failureReason, undefined);
  assert.equal(fs.readFileSync(path.join(f.cwd, "src/result"), "utf8"), "pending review");
});

// Masih, 29 Oct: "so leftovers don't exist". A run's worktrees and branches end when its work has reached the project.
test(
  "a run whose work reached the project, or that had none, leaves no worktree, branch or folder",
  { timeout: 20000 },
  async t => {
    const f = fixture(t, {
      env: { writer: { FAKE_ACP_WRITE: JSON.stringify({ file: "src/result", text: "merged evidence\n" }) } },
    });
    const empty = await f.finished((await f.start([task("reader")], { isolation: "worktree" })).graphId);
    assert.equal(empty.status, "succeeded", empty.error ?? undefined);
    assert.equal(required(empty.review).status, "empty");
    assert.ok(required(empty.worktrees).length, "the run had a worktree to free");
    assert.deepEqual(leftovers(f, empty.id), NOTHING, "an empty run leaves nothing");
    const merged = await f.finished(
      (await f.start([task("writer", { writeScopes: ["src"] })], { isolation: "worktree", autoMerge: true })).graphId,
    );
    assert.equal(merged.status, "succeeded", merged.error ?? undefined);
    assert.equal(required(merged.review).status, "merged");
    assert.equal(fs.readFileSync(path.join(f.cwd, "src/result"), "utf8"), "merged evidence\n");
    assert.equal(required(merged.worktrees).length, 2, "a task worktree and the integration worktree");
    assert.deepEqual(leftovers(f, merged.id), NOTHING, "a merged run leaves nothing");
  },
);

test(
  "failed and cancelled runs keep their worktrees until they leave History; only their own are freed, and a failed removal retries",
  { timeout: 30000 },
  async t => {
    const f = fixture(t),
      elpis = `${f.cwd}-elpis`,
      other = randomUUID(),
      otherPath = path.join(elpis, "workflows", other, "x-r1");
    const failed = await f.finished(
      (
        await f.start([task("broken", { writeScopes: ["src"], instruction: "[crash]" })], {
          isolation: "worktree",
          rootThreadId: ROOT,
        })
      ).graphId,
    );
    assert.equal(failed.status, "failed");
    const waiting = await f.start([task("waiter", { writeScopes: ["src"], instruction: "[hang]" })], {
      isolation: "worktree",
      rootThreadId: ROOT,
    });
    await until(
      () => f.log("waiter"),
      log => log.some(row => row.method === "session/prompt"),
    );
    f.runs.cancel(ROOT);
    const cancelled = await f.finished(waiting.graphId);
    assert.equal(cancelled.status, "cancelled");
    for (const run of [failed, cancelled]) {
      assert.equal(required(run.worktrees).length, 1);
      const kept = leftovers(f, run.id);
      assert.ok(
        kept.folder && fs.existsSync(required(required(run.worktrees)[0]).path),
        `a ${run.status} run keeps its worktree, so it can resume`,
      );
      assert.deepEqual(kept.branches, [required(required(run.worktrees)[0]).branch]);
      assert.equal(required(kept.worktrees).length, 1);
    }
    // Another run's worktree, and branches that only look like this run's, are not this run's to free. A record that
    // lists paths outside its own folder cannot reach them either.
    f.git("worktree", "add", "-q", "-b", `elpis/${other}/x`, otherPath);
    for (const branch of ["elpis-other", `elpis/${failed.id}-copy/x`]) f.git("branch", branch);
    const file = path.join(f.runnerOptions.stateDir, `${failed.id}.json`),
      saved = JSON.parse(fs.readFileSync(file, "utf8"));
    saved.worktrees.push({ path: otherPath, branch: `elpis/${other}/x` }, { path: f.cwd, branch: "elpis-other" });
    fs.writeFileSync(file, JSON.stringify(saved));
    f.git("worktree", "lock", required(required(cancelled.worktrees)[0]).path);
    const { client } = desktopClient(f);
    await client.initialize();
    t.after(() => client.close());
    // A removal that Git refuses still removes the run from History, and is recorded.
    assert.deepEqual(await client.removeWorkflowHistory(cancelled.id, {}), { removed: cancelled.id, canUndo: true });
    assert.ok(fs.existsSync(required(required(cancelled.worktrees)[0]).path));
    assert.match((await client.workflowRun(cancelled.id)).run.cleanup?.error ?? "", /locked/);
    assert.ok(fs.existsSync(required(required(failed.worktrees)[0]).path), "removing one run frees nothing of another");
    f.git("worktree", "unlock", required(required(cancelled.worktrees)[0]).path);
    await client.removeWorkflowHistory(failed.id, {});
    for (const run of [failed, cancelled])
      assert.deepEqual(
        { ...leftovers(f, run.id), elpis: false },
        NOTHING,
        `the removed ${run.status} run is freed, on retry too`,
      );
    assert.ok(fs.existsSync(path.join(otherPath, "src/seed")), "another run keeps its worktree");
    assert.ok(fs.existsSync(path.join(f.cwd, "src/seed")));
    for (const branch of [`elpis/${other}/x`, "elpis-other", `elpis/${failed.id}-copy/x`])
      assert.equal(f.git("branch", "--list", branch).trim().replace(/^\+ /, ""), branch);
    // Undo brings back the record only; its resume says plainly why it cannot continue.
    assert.equal((await client.undoWorkflowHistory({})).restored, failed.id);
    assert.ok((await client.workflowHistory()).data.some(run => run.id === failed.id));
    await assert.rejects(client.resumeWorkflow(failed.id, {}), /worktrees were removed.*cannot resume/i);
  },
);

test(
  "Default workflow nodes stop on an exhausted subscription and never move to another (E17)",
  { timeout: 20000 },
  async t => {
    const routes = [
      { model: "claude/opus", provider: "claude", exhausted: true, reason: "Weekly usage limit reached" },
      { model: "m-fast", provider: "openai", exhausted: false },
    ];
    const f = fixture(t, { runner: { modelRoutes: async () => routes } });
    const run = await f.runs.start(
      { rootThreadId: "root", name: "Quota routing", tasks: [task("default-node")] },
      { cwd: f.cwd, model: "claude/opus", modelProvider: "claude" },
    );
    const completed = await f.finished(run.graphId);
    assert.equal(completed.status, "failed");
    const routing = required(required(completed.tasks[0]).routing);
    assert.deepEqual(routing.requested, { model: "claude/opus", provider: "claude" });
    assert.equal(routing.actual, null, "no route ran: not Claude, and not ChatGPT in its place");
    assert.deepEqual(
      routing.attempts.map(attempt => [attempt.provider, attempt.status]),
      [["claude", "skipped"]],
    );
    assert.equal(f.log("default-node").length, 0, "no agent starts on any subscription");
    assert.match(required(required(routing.attempts[0]).reason), /Weekly/);
    assert.match(required(completed.error), /^claude\/opus on Claude did not run because the Claude usage limit/);
  },
);

test(
  "resume preserves successful nodes and the same run while retrying a failed dependent",
  { timeout: 20000 },
  async t => {
    const offline = path.join(TEST_ROOT, `workflow-offline-${process.pid}-${Date.now()}`);
    fs.writeFileSync(offline, "offline");
    t.after(() => {
      if (fs.existsSync(offline)) execFileSync("gio", ["trash", offline]);
    });
    const f = fixture(t, { env: { second: { FAKE_ACP_OFFLINE: offline } } });
    const run = await f.start([task("first"), task("second", { dependsOn: ["first"] })]);
    const failed = await f.finished(run.graphId);
    assert.equal(failed.status, "failed");
    const original = required(failed.tasks[0]).result,
      before = f.log("first").filter(row => row.method === "session/prompt").length;
    execFileSync("gio", ["trash", offline]);
    const resumed = await f.runs.resume(run.graphId, { cwd: f.cwd, model: "m-fast", modelProvider: "openai" }, {});
    assert.equal(resumed.graphId, run.graphId, "recovery keeps the original workflow");
    const completed = await f.finished(run.graphId);
    assert.equal(completed.status, "succeeded", completed.error ?? undefined);
    assert.deepEqual(required(completed.tasks[0]).result, original, "successful evidence stays byte-for-byte");
    assert.equal(
      f.log("first").filter(row => row.method === "session/prompt").length,
      before,
      "the successful node is not replayed",
    );
    assert.equal(f.log("second").filter(row => row.method === "session/prompt").length, 2);
  },
);

test("subscription recovery routes exclude API billing, expired limits and managed-provider escapes", () => {
  const models = ["m-fast", "claude/opus", "agy/gemini-4-argon-high"].map(model => ({ model }));
  const providers = {
    openai: { auth: { state: "signedIn", method: "API key" }, usage: [] },
    claude: { state: "connected", usage: [{ secondary: { usedPercent: 100, resetsAt: Date.now() / 1000 - 60 } }] },
    gemini: { state: "connected", usage: [] },
    openrouter: [{ keySet: true }],
  };
  const routes = workflowModelRoutes(models, providers, {});
  assert.deepEqual(
    routes.map(route => route.provider),
    ["claude", "agy"],
    "a stored API key never authorizes automatic paid fallback",
  );
  assert.ok(routes[0]);
  assert.equal(routes[0].exhausted, false, "an expired usage window does not block a fresh allowance");
  assert.deepEqual(
    workflowModelRoutes(models, providers, { modelProvider: "claude" }).map(route => route.provider),
    ["claude"],
    "managed connection restrictions apply before routing",
  );
  assert.deepEqual(
    workflowModelRoutes(
      models,
      { ...providers, claude: { state: "notConnected", signedOut: true }, gemini: { state: "notConnected" } },
      {},
    ),
    [],
    "signed-out subscriptions are unavailable",
  );
});

// E17: a quota error stops the agent on its own subscription with one plain line (before, it moved to ChatGPT and
// succeeded there). Unrelated failures keep their own message; neither is replayed.
for (const [error, kind, quota] of [
  ["Weekly usage limit reached", "usage_limit_reached", true],
  ["Claude (ACP) error: You have hit your weekly limit.", "provider_error", true],
  ["Weekly report failed because the file is missing", "provider_error", false],
  ["Please review the weekly limit documentation", "provider_error", false],
] as const)
  test(`"${error}" ${quota ? "stops the agent on its own subscription" : "keeps its own message"}`, { timeout: 20000 }, async t => {
    const preservesPartialWork = error === "Claude (ACP) error: You have hit your weekly limit.";
    const f: ReturnType<typeof fixture> = fixture(t, {
      runner: {
        modelRoutes: async () => [
          { model: "claude/opus", provider: "claude" },
          { model: "m-fast", provider: "openai" },
        ],
        nodeSpec: node => ({
          name: node.name,
          command: process.execPath,
          args: [FAKE],
          model: node.model.replace(/^(claude|agy)\//, ""),
          env: {
            FAKE_ACP_NAME: `${node.provider}-${node.name}`,
            FAKE_ACP_MODELS: "opus,m-fast",
            FAKE_ACP_LOG: path.join(f.home, `${node.name}.jsonl`),
            ...(node.provider === "claude"
              ? {
                  ...(preservesPartialWork
                    ? {
                        FAKE_ACP_WRITE: JSON.stringify({
                          file: "src/quota-partial",
                          text: "work from the exhausted subscription",
                        }),
                        FAKE_ACP_PROMPT_ERROR_AFTER_WRITE: error,
                      }
                    : { FAKE_ACP_PROMPT_ERROR: error }),
                  FAKE_ACP_ERROR_KIND: kind,
                }
              : {}),
          },
        }),
      },
    });
    const started = await f.start([task("limited", { model: "claude/opus", provider: "claude" })]);
    const completed = await f.finished(started.graphId),
      node = required(completed.tasks[0]);
    const routing = required(node.routing);
    assert.equal(completed.status, "failed");
    assert.deepEqual(
      routing.attempts.map(attempt => [attempt.provider, attempt.status]),
      [["claude", "failed"]],
      "no attempt on another subscription",
    );
    assert.deepEqual(routing.actual, { model: "claude/opus", provider: "claude" });
    assert.ok(required(required(routing.attempts[0]).reason).includes(error));
    assert.equal(f.log("limited").filter(row => row.method === "session/prompt").length, 1, "nothing is replayed");
    if (quota) {
      assert.equal(
        node.failureReason,
        "claude/opus on Claude stopped because the Claude usage limit was reached during its work; wait for the reset, or choose another model for this agent and resume.",
      );
      assert.equal(completed.mother, undefined, "a quota stop does not ask the Mother");
    } else assert.ok(required(node.failureReason).includes(error), "an unrelated failure keeps its own message");
    if (preservesPartialWork)
      assert.equal(
        fs.readFileSync(path.join(f.cwd, "src/quota-partial"), "utf8"),
        "work from the exhausted subscription",
        "the stopped agent's partial work stays in its workspace",
      );
  });

test(
  "Mother agent actually steers a running sibling after a node fails without blindly replaying the failed operation",
  { timeout: 20000 },
  async t => {
    const env: Record<string, NodeJS.ProcessEnv> = {},
      f = fixture(t, { env });
    const offline = path.join(f.home, "offline"),
      release = path.join(f.home, "tool-release"),
      finish = path.join(f.home, "finish");
    fs.writeFileSync(offline, "offline");
    env.bad = { FAKE_ACP_OFFLINE: offline };
    env.live = {
      FAKE_ACP_TOOL_RELEASE: release,
      FAKE_ACP_HOLD_TOOL: "1",
      FAKE_ACP_RELEASE: finish,
      FAKE_ACP_HOLD_TURN: "1",
    };
    env["Mother agent"] = {
      FAKE_ACP_ANSWER: JSON.stringify({
        action: "steer",
        taskId: "live",
        message: "Include MOTHER_GUIDANCE_2710 in your final evidence.",
        reason: "The independent sibling can finish while the unavailable node waits for manual recovery.",
      }),
    };
    const started = await f.start([
      task("seed"),
      task("live", { instruction: "Continue the independent work." }),
      task("bad", { dependsOn: ["seed"] }),
    ]);
    await until(
      () => f.log("Mother agent"),
      log => log.some(row => row.method === "session/prompt"),
    );
    assert.equal(
      f.log("live").some(row => row.method === "_session/steering"),
      false,
      "Mother agent waits for a foreground tool before steering",
    );
    fs.writeFileSync(release, "done");
    await until(
      () => f.record(started.graphId),
      record =>
        record.mother?.decisions?.some(
          decision => decision.decision === "steer" && decision.delivery === "currentTurn",
        ),
    );
    fs.writeFileSync(finish, "done");
    const completed = await f.finished(started.graphId);
    assert.equal(completed.status, "failed", "the genuinely failed node remains visible for recovery");
    assert.match(
      required(required(completed.tasks.find(node => node.id === "live")).result).summary,
      /MOTHER_GUIDANCE_2710/,
    );
    const decision = required(required(completed.mother).decisions.find(decision => decision.decision === "steer"));
    assert.equal(decision.taskId, "live");
    assert.equal(decision.delivery, "currentTurn");
    assert.equal(
      f.log("Mother agent").filter(row => row.method === "session/prompt").length,
      1,
      "supervision is one bounded actual ACP decision",
    );
    assert.equal(
      f.log("bad").filter(row => row.method === "session/prompt").length,
      1,
      "a generic provider failure never blindly replays the operation",
    );
  },
);
