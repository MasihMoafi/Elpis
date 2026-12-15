import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createWorkflowRuns } from "./workflow-acp.mts";
import { ROOT, FAKE, fixture, pause, task } from "./workflow-acp.fixtures.mts";

for (const initial of ["missing", "dead"]) {
  test(`two windows starting with a ${initial} conversation lock admit just one workflow`, { timeout: 20000 }, async t => {
    const first = fixture(t);
    const stateDir = path.join(first.dir, "state");
    const lock = path.join(stateDir, `${ROOT}.lock`);
    const windows = [first, fixture(t, { stateDir })];
    await Promise.all(windows.map(f => f.client.initialize()));
    fs.mkdirSync(stateDir, { recursive: true });
    if (initial === "dead") fs.writeFileSync(lock, "2147483647");
    const starts = await Promise.allSettled(windows.map(f => f.run([task("hold", [], "[hang]")])));
    try {
      assert.equal(starts.filter(result => result.status === "fulfilled").length, 1);
      const rejected = starts.find(result => result.status === "rejected");
      assert.ok(rejected);
      assert.equal(rejected.reason.status, 409);
      assert.match(rejected.reason.message, /already running in this conversation/);
      assert.equal(fs.readFileSync(lock, "utf8"), String(process.pid));
      assert.equal(fs.readdirSync(stateDir).filter(name => name.endsWith(".json")).length, 1);
    } finally {
      for (const [index, result] of starts.entries()) {
        if (result.status !== "fulfilled") continue;
        const winner = windows[index]!;
        await winner.client.interrupt(ROOT, {});
        await winner.finished(result.value.graphId);
      }
    }
  });
}

test("an unreadable workflow owner cannot be mistaken for a dead process", async t => {
  const f = fixture(t);
  await f.client.initialize();
  const stateDir = path.join(f.dir, "state");
  const lock = path.join(stateDir, `${ROOT}.lock`);
  fs.mkdirSync(stateDir, { recursive: true });
  for (const owner of ["", "broken", "0", "1e5", "4294967297"]) {
    fs.writeFileSync(lock, owner);
    await assert.rejects(f.run([task("unexpected")]), { status: 409, message: /Cannot verify the workflow owner/ });
    assert.equal(fs.readFileSync(lock, "utf8"), owner);
  }
  assert.deepEqual((await f.client.workflows(ROOT)).data, []);
});

test("an open window and a restart both hold a Ledger writer after its runner dies", { timeout: 20000 }, async t => {
  const f = fixture(t);
  const stateDir = path.join(f.dir, "state");
  const root = { cwd: f.dir, model: "m-fast", modelProvider: "openai" };
  const writer = {
    ...task("writer", [], "[hang]"), kind: "implement", ledgerTaskId: "A-1", writeScopes: ["src"], unchecked: true,
  };
  const params = { rootThreadId: ROOT, name: "Ledger", tasks: [writer] };
  const spec = {
    name: "writer", command: process.execPath, args: [FAKE], model: "m-fast",
    env: { FAKE_ACP_LOG: path.join(f.dir, "writer.jsonl"), FAKE_ACP_MODELS: "m-fast" },
  };
  const runner = new URL("./workflow-acp.mts", import.meta.url);
  const open = createWorkflowRuns({ stateDir, nodeSpec: () => spec });
  assert.deepEqual(await open.list(), []);
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { createWorkflowRuns } from ${JSON.stringify(runner.href)};
    const { stateDir, spec, params, root } = JSON.parse(process.argv[1]);
    const budget = { acquire: async () => () => {} };
    await createWorkflowRuns({ stateDir, nodeSpec: () => spec, budget }).start(params, root);
  `, JSON.stringify({ stateDir, spec, params, root })], { stdio: ["ignore", "ignore", "inherit"] });
  const exited = once(child, "exit");
  const prompts = () => f.log("writer").filter(row => row.method === "session/prompt").length;
  const restarted = createWorkflowRuns({ stateDir, nodeSpec: () => spec });
  try {
    for (let n = 0; n < 500 && !prompts() && child.exitCode === null; n++) await pause(20);
    assert.equal(prompts(), 1);
    let [live] = await open.list();
    for (let n = 0; n < 100 && !live?.tasks[0]?.sessionId; n++) {
      await pause(20);
      [live] = await open.list();
    }
    assert.ok(live);
    assert.equal(live.status, "running");
    assert.equal(live.ownerPid, child.pid);
    assert.equal(open.cancel(ROOT), false);
    const session = live.tasks[0]?.sessionId;
    assert.ok(session);
    await open.noteManualSteer(session);
    assert.equal((await open.list())[0]?.tasks[0]?.manualRevision, undefined);
    child.kill("SIGKILL");
    await exited;
    for (const window of [open, restarted]) {
      const [run] = await window.list();
      assert.equal(run?.id, live.id);
      assert.equal(run?.status, "blocked");
      assert.equal(run?.tasks[0]?.ledgerOutcomeUnknown, true);
      assert.equal(run?.tasks[0]?.manualRevision, undefined);
      assert.match(run?.error ?? "", /A-1.*unknown/);
      await assert.rejects(window.resume(live.id, root), { status: 409 });
      await assert.rejects(window.start(params, root), { status: 409 });
    }
    assert.equal(prompts(), 1);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
    open.close();
    restarted.close();
  }
});
