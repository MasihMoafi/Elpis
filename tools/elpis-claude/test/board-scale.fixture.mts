import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createMemoryBudget } from "../../../apps/elpis-desktop/bridge/memory-budget.mts";
import { fixture, task, required, leftovers, NOTHING } from "../../../apps/elpis-desktop/bridge/workflow-coding.fixtures.mts";

test("five parallel branches retain all 50 assignments when a handoff disconnects and one delivery is declined", { timeout: 125000 }, async t => {
  const lanes = [0, 1, 2, 3, 4];
  const writers = lanes.map(i => task("draft-" + i, { kind: "implement", writeScopes: ["part-" + i] }));
  const checks = writers.map(({ id }, i) => task("check-" + i, { kind: "verify", dependsOn: [id] }));
  const sources = lanes.map(i => task("source-" + i));
  const reads = lanes.map(i => Array.from({ length: 6 }, (_, index) =>
    task("read-" + i + "-" + index, { dependsOn: [sources[i]!.id] })));
  const reports = lanes.map(i => task("report-" + i, { dependsOn: reads[i]!.map(row => row.id) }));
  // The last handoff waits for all other branches. The first pair remains an independent leaf.
  reports[4]!.dependsOn.push(...reports.slice(0, 4).map(row => row.id), ...checks.slice(1).map(row => row.id));
  const steps = [...sources, ...writers, ...reads.flat(), ...checks, ...reports];
  const ids = steps.map(row => row.id);
  assert.equal(new Set(ids).size, 50);
  const env: Record<string, NodeJS.ProcessEnv> = {};
  // Hold all five sources at once even on a two-slot CI host. Only the scripted peers use this test budget.
  const budget = createMemoryBudget({ env: {}, cap: 5, available: async () => 16, app: async () => 1 });
  const f = fixture(t, { env, runner: { budget }, nodeSpec(node, spec) {
    if (node.name !== "Mother agent") return spec;
    const completion = node.prompt.includes("every result and its acceptance criteria");
    const answer = completion
      ? { decision: "approve", checked: ids, why: "Each required report is present." }
      : { decision: "continue", why: "Follow the declared dependencies." };
    return { ...spec, env: { FAKE_ACP_ANSWER: JSON.stringify(answer), ...spec.env, FAKE_ACP_EFFORTS: "high,persistent" } };
  } });
  const calls = (id: string) => f.log(id).filter(e => e.method === "session/prompt");
  const source = f.git("rev-parse", "HEAD");
  const root = { cwd: f.cwd, model: "m-fast", modelProvider: "openai" };
  const gate = path.join(f.home, "input-ready"), outage = path.join(f.home, "disconnected");
  const edit = (i: number, text: string) => ({ FAKE_ACP_WRITE: JSON.stringify({ file: "part-" + i + "/result", text }), FAKE_ACP_ANSWER: "Written " + i });
  for (const id of ids) env[id] = { FAKE_ACP_ANSWER: "Evidence for " + id };
  for (const i of lanes) {
    Object.assign(env["source-" + i]!, { FAKE_ACP_HOLD_TURN: "1", FAKE_ACP_RELEASE: gate });
    env["draft-" + i] = edit(i, "Revision " + i);
    env["check-" + i] = { FAKE_ACP_ANSWER: JSON.stringify({ passed: true, summary: "Inspected " + i }) };
  }
  fs.writeFileSync(outage, "offline");
  env["report-4"]!.FAKE_ACP_OFFLINE = outage;
  const { graphId } = await f.start(steps, {
    isolation: "worktree", replan: true, maxConcurrency: 5,
    motherModel: { model: "m-fast", provider: "openai", reasoningEffort: "persistent" },
  });
  const settled = async () => {
    for (let n = 0; n < 180; n++) {
      const row = await f.record(graphId);
      if (row.status !== "running") return row;
      await delay(215);
    }
    throw Error("The run never settled");
  };
  try {
    for (let attempt = 0; attempt < 75 && sources.some(row => calls(row.id).length !== 1); attempt++) await delay(100);
    assert.deepEqual(sources.map(row => calls(row.id).length), [1, 1, 1, 1, 1]);
    assert.ok(reads.flat().every(row => calls(row.id).length === 0));
  } finally { fs.writeFileSync(gate, "go"); }
  const interrupted = await settled();
  assert.equal(interrupted.status, "failed", interrupted.error ?? "");
  assert.equal(interrupted.tasks.filter(row => row.status === "succeeded").length, 49, interrupted.error ?? "");
  assert.equal(interrupted.tasks.find(row => row.id === "report-4")?.status, "failed");
  assert.equal(f.git("rev-parse", "HEAD"), source);
  const completed = ids.filter(id => id !== "report-4");
  const attempted = calls("report-4").length;
  assert.ok(attempted > 0);
  assert.ok(completed.every(id => calls(id).length === 1));
  fs.renameSync(outage, outage + "-resolved");
  assert.equal((await f.runs.resume(graphId, root)).graphId, graphId);
  const recovered = await settled();
  assert.equal(recovered.status, "succeeded", recovered.error ?? "");
  assert.equal(recovered.tasks.filter(row => row.status === "succeeded").length, 50);
  assert.equal(calls("report-4").length, attempted + 1);
  assert.ok(completed.every(id => calls(id).length === 1));
  const rejected = required(recovered.review?.commit);
  env["Mother agent"] = { FAKE_ACP_ANSWER: JSON.stringify({
    passed: false, reviewedCommit: rejected, repairTaskId: "draft-0", summary: "Correct part-0/result",
  }) };
  await assert.rejects(f.runs.merge(graphId), /Correct part-0/);
  assert.equal(f.git("rev-parse", "HEAD"), source);
  assert.equal(fs.existsSync(path.join(f.cwd, "part-0/result")), false);
  delete env["Mother agent"];
  env["draft-0"] = edit(0, "Corrected");
  await f.runs.resume(graphId, root, { repairCommit: rejected });
  const repaired = await settled();
  assert.equal(repaired.status, "succeeded", repaired.error ?? "");
  assert.equal(repaired.rootThreadId, interrupted.rootThreadId);
  assert.equal(repaired.review?.status, "ready");
  assert.notEqual(repaired.review?.commit, rejected);
  assert.equal(f.git("rev-parse", "HEAD"), source);
  for (const id of completed) assert.equal(calls(id).length, id === "draft-0" || id === "check-0" ? 2 : 1, id);
  assert.equal(calls("report-4").length, attempted + 1);
  assert.equal((await f.runs.merge(graphId)).review.status, "merged");
  assert.equal(f.git("rev-parse", "HEAD"), repaired.review?.commit);
  assert.deepEqual(f.git("diff", "--name-only", source, "HEAD").split("\n"), lanes.map(i => "part-" + i + "/result"));
  for (const i of lanes) {
    const bytes = fs.readFileSync(path.join(f.cwd, "part-" + i + "/result"), "utf8");
    assert.equal(bytes, i === 0 ? "Corrected" : "Revision " + i);
  }
  assert.equal(f.git("status", "--porcelain"), "");
  assert.deepEqual(leftovers(f, graphId), NOTHING);
  t.diagnostic("5 held sources, 30 dependent reads, 5 reports, 5 writers, 5 independent checks. 49 retained after an outage, one pair revised and 5 files verified.");
});
