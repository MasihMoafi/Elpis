import assert from "node:assert/strict";
import { readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createBridgeStore } from "../bridge-store.mts";
import { createTestTempDir, removeTestTempDir } from "./temp-root.mts";

test("saved history survives concurrent listing, replay and an unrelated save", async t => {
  const root = createTestTempDir(path.join(os.tmpdir(), "bridge-history-"));
  t.after(() => removeTestTempDir(root));
  const file = path.join(root, "sessions.json");
  const reply = "فارسی⚡\n".repeat(12_000) + "\ud800";
  const output = "command output\n".repeat(9_000);
  const items = [{ type: "agentMessage", text: reply }, { type: "commandExecution", aggregatedOutput: output }];
  const saved = { prior: { model: "example", turns: [{ id: "turn", items }] } };
  await writeFile(file, JSON.stringify(saved));
  const bridge = createBridgeStore(file, new Set(), () => {});
  const [list, replay] = await Promise.all([bridge.loadStore(), bridge.loadStoreSnapshot()]);
  assert.equal(list.prior?.model, "example");
  assert.equal(list.prior?.turns?.length, 1);
  assert.ok(await bridge.updateStore(store => { store.other = { model: "second" }; }));
  assert.deepEqual(replay.prior?.turns?.[0]?.items, items);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { ...saved, other: { model: "second" } });
  assert.equal((await bridge.loadStore()).other?.model, "second");
  assert.deepEqual(JSON.parse(JSON.stringify((await bridge.loadStore()).prior)), saved.prior);
});

test("revisiting an old chat after many large replies restores exact text and preserves local edits", async t => {
  const root = createTestTempDir(path.join(os.tmpdir(), "bridge-revisit-"));
  t.after(() => removeTestTempDir(root));
  const file = path.join(root, "sessions.json");
  const items = Array.from({ length: 80 }, (_, i) => ({
    type: "agentMessage", text: i + "متن".repeat(7000) + "\ud800",
  }));
  await writeFile(file, JSON.stringify({ chat: { turns: [{ items }] } }));
  const bridge = createBridgeStore(file, new Set(), () => {});
  const history = (await bridge.loadStoreSnapshot()).chat!.turns![0]!.items;
  assert.equal(history[0]!.text, items[0]!.text);
  history[0]!.text = "edited";
  for (let i = 1; i < history.length; i++) assert.equal(history[i]!.text, items[i]!.text);
  assert.equal(history[0]!.text, "edited");
  assert.equal(history[1]!.text, items[1]!.text);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).chat.turns[0].items, items);
});

test("replaced histories invalidate earlier snapshots and malformed data is never overwritten", async t => {
  const root = createTestTempDir(path.join(os.tmpdir(), "bridge-replace-"));
  t.after(() => removeTestTempDir(root));
  const file = path.join(root, "sessions.json");
  const bridge = createBridgeStore(file, new Set(), () => {});
  for (const letter of ["A", "B"]) {
    const text = letter.repeat(100_000);
    await writeFile(file + ".next", JSON.stringify({ chat: { turns: [{ items: [{ type: "agentMessage", text }] }] } }));
    await rename(file + ".next", file);
    assert.equal((await bridge.loadStore()).chat?.turns?.[0]?.items[0]?.text, text);
  }
  const bad = '{"chat":{"turns":[{"items":[{"type":"agentMessage","text":9}]}]}}';
  await writeFile(file, bad);
  await assert.rejects(bridge.loadStore(), /invalid saved session records/);
  assert.equal(await bridge.updateStore(store => { store.other = {}; }), false);
  assert.equal(await readFile(file, "utf8"), bad);
});
