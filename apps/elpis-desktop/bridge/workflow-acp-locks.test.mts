import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ROOT, fixture, task } from "./workflow-acp.fixtures.mts";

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
