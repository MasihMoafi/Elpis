import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ROOT, task, fixture, fatherPart } from "./workflow-acp.fixtures.mts";

const prerequisite = {
  id: "base", title: "Base", area: "App", priority: 1, note: "", needs: [], status: "Installed", receipt: "build-1",
};
const assignment = {
  id: "A-1", title: "Writer", note: "Fix the issue", needs: ["base"], scope: ["src"],
};
const entry = { ...assignment, area: "App", priority: 1, status: "Open" };
const ledgerWriter = {
  ...task("writer", [], JSON.stringify(assignment)), kind: "implement", writeScopes: ["src", "agents/writer"], ledgerTaskId: "A-1",
};
const ledgerCheck = { ...task("check", ["writer"]), kind: "verify", writeScopes: ["agents/writer/check"] };
function writeLedger(dir: string, ...tasks: object[]) {
  fs.writeFileSync(path.join(dir, ".elpis-ledger.json"), JSON.stringify({ tasks }));
}

test("Ledger starts require a ready, unchanged assignment and a checked writer", async t => {
  const f = fixture(t);
  await f.client.initialize();
  const writer = ledgerWriter;
  await assert.rejects(f.run([{ ...writer, ledgerTaskId: "../other" }]), /Invalid Ledger writer/);
  await assert.rejects(f.run([{ ...task("reader"), ledgerTaskId: "A-1" }]), /Invalid Ledger writer/);
  const team = [writer, ledgerCheck];
  await assert.rejects(f.run([{ ...writer, ledgerRevision: "forged" }, ledgerCheck]), { status: 400 });
  await assert.rejects(f.run(team), { status: 409 });
  writeLedger(f.dir, { ...prerequisite, status: "Verify" }, entry);
  await assert.rejects(f.run(team), { status: 409 });
  writeLedger(f.dir, prerequisite, { ...entry, note: "A different task" });
  await assert.rejects(f.run(team), { status: 409 });
  writeLedger(f.dir, prerequisite, entry);
  await assert.rejects(f.run([{ ...writer, unchecked: true }, ledgerCheck]), { status: 409 });
  await assert.rejects(f.run([{ ...writer, writeScopes: ["src", "other"] }, ledgerCheck]), { status: 409 });
  await assert.rejects(f.run([...team, task("extra")]), { status: 409 });
  await assert.rejects(f.run(team, { replan: true }), { status: 409 });
  await assert.rejects(f.run([writer, { ...ledgerCheck, writeScopes: ["src"] }]), { status: 409 });
  await assert.rejects(f.run([task("first")], { next: { ...fatherPart, tasks: team } }), { status: 409 });
  assert.equal(fs.existsSync(path.join(f.dir, "src")), false);
  assert.equal(f.log("writer").length, 0);
  assert.equal((await f.client.workflows(ROOT)).data.length, 0);
  const completed = await f.finished((await f.run(team)).graphId);
  assert.equal(completed.status, "succeeded", completed.error ?? undefined);
  assert.equal(completed.tasks[0]?.ledgerTaskId, "A-1");
  assert.ok(completed.tasks[0]?.ledgerRevision);
});

test("Ledger recovery rejects changed prerequisite evidence before retrying a failed check", async t => {
  // The fake runner uses session names that the conversation API cannot read as thread identifiers.
  const options = { env: {}, observeThread: async () => ({ status: { type: "idle" } }) };
  const f = fixture(t, options);
  await f.client.initialize();
  writeLedger(f.dir, prerequisite, entry);
  const failed = await f.finished((await f.run([ledgerWriter, { ...ledgerCheck, instruction: "[fail-check]" }])).graphId);
  assert.equal(failed.status, "failed");
  const attempts = f.log("check").length;
  assert.ok(attempts > 0);
  writeLedger(f.dir, { ...prerequisite, receipt: "build-2" }, entry);
  await assert.rejects(f.client.resumeWorkflow(failed.id, {}), { status: 409 });
  assert.equal(f.log("check").length, attempts);
  assert.equal((await f.client.workflowRun(failed.id)).run.resumedAt, undefined);
  writeLedger(f.dir, prerequisite, entry, { ...entry, id: "unrelated" });
  await f.client.resumeWorkflow(failed.id, {});
  await f.finished(failed.id);
  assert.ok(f.log("check").length > attempts);
});

test("a legacy Ledger journal cannot authorize a new launch", async t => {
  const f = fixture(t);
  const state = path.join(f.dir, "state");
  fs.mkdirSync(state, { recursive: true });
  const id = "00000000-0000-0000-0000-000000000022";
  fs.writeFileSync(path.join(state, id + ".json"), JSON.stringify({
    id, rootThreadId: ROOT, name: "Legacy", status: "cancelled", projectCwd: f.dir, round: 1,
    tasks: [ledgerWriter, ledgerCheck].map(task => ({ ...task, status: "cancelled" })),
  }));
  writeLedger(f.dir, prerequisite, entry);
  await f.client.initialize();
  await assert.rejects(f.client.resumeWorkflow(id, {}), { status: 409 });
  assert.equal(f.log("writer").length, 0);
  assert.equal(fs.existsSync(path.join(f.dir, "src")), false);
});
