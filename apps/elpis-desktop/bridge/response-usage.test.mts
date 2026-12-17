import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { responseUsage } from "./response-usage.mts";

test("usage distinguishes unavailable, empty and recorded profiles and excludes cached input from fresh input", async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), "response-usage-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  assert.equal(await responseUsage(home), null);
  const db = new DatabaseSync(path.join(home, "state_5.sqlite"));
  try {
    assert.equal(await responseUsage(home), null);
    db.exec(await readFile(new URL("../../../codex-rs/state/migrations/0060_response_usage.sql", import.meta.url), "utf8"));
    assert.deepEqual(await responseUsage(home), []);
    const insert = db.prepare("INSERT INTO response_usage VALUES (?, unixepoch('2026-12-17 12:00','utc'), ?, ?, ?, ?)");
    insert.run("first", 0, 100, 80, 12);
    insert.run("second", 0, 50, 0, 6);
    insert.run("helper", 1, 200, 200, 4);
    assert.deepEqual(await responseUsage(home), [
      { day: "2026-12-17", agent: 0, requests: 2, cached: 80, fresh: 70, output: 18 },
      { day: "2026-12-17", agent: 1, requests: 1, cached: 200, fresh: 0, output: 4 },
    ]);
  } finally { db.close(); }
});
