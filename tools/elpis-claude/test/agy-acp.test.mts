import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { createProviderCatalog } from "../bridge-catalog.mts";
import { createLaneBuilder } from "../bridge-lane.mts";
import { recoveredProviderActiveTurn } from "../claude-turn-record.mts";

const AGY_ACP = fileURLToPath(new URL("../agy-acp.mts", import.meta.url));

type JsonMsg = { id?: string | number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message?: string } };

function startAgyAcp(t: TestContext, extraEnv: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "elpis-agy-test-"));
  const logFile = path.join(dir, "agy-calls.jsonl");
  const fakeAgy = path.join(dir, "fake-agy");
  fs.writeFileSync(fakeAgy, `#!/usr/bin/env node
const fs = require("node:fs");
const log = process.env.TEST_AGY_LOG;
if (process.argv[2] === "models") {
  fs.appendFileSync(log, JSON.stringify({ kind: "models", argv: process.argv.slice(2) }) + "\\n");
  console.log([
    "gemini-4-neon-high\\tGemini 4 Neon (High)",
    "gemini-4-neon-xhigh\\tGemini 4 Neon (XHigh)",
    "gemini-4-neon-medium\\tGemini 4 Neon (Medium)",
    "gemini-4-neon-low\\tGemini 4 Neon (Low)",
    "gemini-4-argon-low\\tGemini 4 Argon (Low)",
    "gemini-4-argon-medium\\tGemini 4 Argon (Medium)",
    "gemini-4-argon-high\\tGemini 4 Argon (High)",
    "gpt-oss-120b-medium\\tGPT-OSS 120B (Medium)",
  ].join("\\n"));
  process.exit(0);
}
fs.appendFileSync(log, JSON.stringify({ kind: "spawn", pid: process.pid, argv: process.argv.slice(2) }) + "\\n");
console.log(JSON.stringify({ event: "init", conversation_id: "conv-" + process.pid }));
let buf = "";
process.stdin.on("data", chunk => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    fs.appendFileSync(log, JSON.stringify({ kind: "prompt", argv: process.argv.slice(2) }) + "\\n");
    if (process.env.TEST_AGY_THINKING) {
      console.log(JSON.stringify({ event: "step_update", step_update: { step_type: "agent_thought", thinking_delta: "Checking plan. " } }));
    }
    console.log(JSON.stringify({ event: "step_update", step_update: { step_type: "agent_response", text_delta: "ok" } }));
    console.log(JSON.stringify({ event: "result", result: { status: "SUCCESS", usage: { input_tokens: 10, output_tokens: 2, cache_read_tokens: 0 } } }));
  }
});
`, { mode: 0o755 });

  const proc = spawn(process.execPath, [AGY_ACP], {
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      ELPIS_HOME: path.join(dir, ".elpis"),
      AGY_BIN: fakeAgy,
      AGY_DEFAULT_MODEL: "gemini-4-neon-medium",
      TEST_AGY_LOG: logFile,
      ...extraEnv,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  const updates: Record<string, unknown>[] = [];
  let nextId = 1;
  let buf = "";
  proc.stdout.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line) as JsonMsg;
      if (msg.method === "session/update" && msg.params?.update) {
        updates.push(msg.params.update as Record<string, unknown>);
      } else if (msg.id !== undefined && !msg.method) {
        const slot = pending.get(Number(msg.id));
        if (!slot) continue;
        pending.delete(Number(msg.id));
        if (msg.error) slot.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
        else slot.resolve(msg.result ?? {});
      }
    }
  });

  const call = (method: string, params: Record<string, unknown> = {}) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });

  const calls = () => {
    if (!fs.existsSync(logFile)) return [];
    return fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { kind: string; argv: string[] });
  };

  t.after(() => {
    proc.kill("SIGTERM");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  return { dir, call, calls, updates };
}

test("agy-acp groups effort families, supports effort changes, skips spawn on catalogOnly, and spawns once with initial choices", async (t) => {
  const { call, calls } = startAgyAcp(t, {});
  await call("initialize", { protocolVersion: 1 });

  // 1. catalogOnly: calls `agy models` ONLY, zero conversation spawns
  const catRes = await call("session/new", { cwd: process.cwd(), _meta: { elpis: { catalogOnly: true } } });
  const catOpts = (catRes.configOptions ?? []) as { id: string; currentValue?: string; options?: { value: string; name: string }[] }[];
  const modelOpt = catOpts.find((o) => o.id === "model");
  const effortOpt = catOpts.find((o) => o.id === "effort");
  assert.ok(modelOpt, "model configOption present");
  assert.ok(effortOpt, "effort configOption present for multi-variant family");
  assert.equal(modelOpt.currentValue, "gemini-4-neon");
  assert.deepEqual(modelOpt.options?.map((o) => o.value), ["gemini-4-neon", "gemini-4-argon", "gpt-oss-120b-medium"]);
  assert.equal(modelOpt.options?.find((o) => o.value === "gemini-4-neon")?.name, "Gemini 4 Neon");
  assert.deepEqual(effortOpt.options?.map((o) => o.value), ["low", "medium", "high", "xhigh"]);
  assert.equal(calls().filter((c) => c.kind === "spawn").length, 0, "catalogOnly must not spawn conversation process");
  await call("session/delete", { sessionId: catRes.sessionId });

  // 2. Single-spawn chat session with initialModel + initialMode + initialEffort
  const sessRes = await call("session/new", {
    cwd: process.cwd(),
    _meta: { elpis: { initialModel: "gemini-4-neon", initialMode: "bypassPermissions", initialEffort: "xhigh" } },
  });
  const sid = sessRes.sessionId as string;
  const sessOpts = (sessRes.configOptions ?? []) as { id: string; currentValue?: string }[];
  assert.equal(sessOpts.find((o) => o.id === "model")?.currentValue, "gemini-4-neon");
  assert.equal(sessOpts.find((o) => o.id === "effort")?.currentValue, "xhigh");
  assert.equal(calls().filter((c) => c.kind === "spawn").length, 1, "expected 1 agy spawn before first prompt");

  // First prompt reuses that exact process (NO kill + respawn)
  await call("session/prompt", { sessionId: sid, prompt: [{ type: "text", text: "first" }] });
  let spawns = calls().filter((c) => c.kind === "spawn");
  assert.equal(spawns.length, 1, "first prompt must reuse initial agy process");
  assert.ok(spawns[0]!.argv.includes("gemini-4-neon-xhigh"), `expected concrete variant, got ${spawns[0]!.argv.join(" ")}`);
  assert.ok(spawns[0]!.argv.includes("--effort") && spawns[0]!.argv.includes("xhigh"));
  assert.ok(spawns[0]!.argv.includes("--dangerously-skip-permissions"));

  // Changing effort updates configOptions and restarts worker with new variant on next prompt
  const updated = await call("session/set_config_option", { sessionId: sid, configId: "effort", value: "low" });
  const updatedOpts = (updated.configOptions ?? []) as { id: string; currentValue?: string }[];
  assert.equal(updatedOpts.find((o) => o.id === "effort")?.currentValue, "low");
  await call("session/prompt", { sessionId: sid, prompt: [{ type: "text", text: "second" }] });
  spawns = calls().filter((c) => c.kind === "spawn");
  assert.equal(spawns.length, 2, "effort change spawns new agy process on next turn");
  assert.ok(spawns[1]!.argv.includes("gemini-4-neon-low"));
  assert.ok(spawns[1]!.argv.includes("low"));

  // Legacy suffixed model selection maps cleanly back to family + effort
  const legacyRes = await call("session/set_config_option", { sessionId: sid, configId: "model", value: "gemini-4-argon-high" });
  const legacyOpts = (legacyRes.configOptions ?? []) as { id: string; currentValue?: string }[];
  assert.equal(legacyOpts.find((o) => o.id === "model")?.currentValue, "gemini-4-argon");
  assert.equal(legacyOpts.find((o) => o.id === "effort")?.currentValue, "high");

  // Standalone model exposes no effort option
  const soloRes = await call("session/set_config_option", { sessionId: sid, configId: "model", value: "gpt-oss-120b-medium" });
  const soloOpts = (soloRes.configOptions ?? []) as { id: string; currentValue?: string }[];
  assert.equal(soloOpts.find((o) => o.id === "model")?.currentValue, "gpt-oss-120b-medium");
  assert.equal(soloOpts.find((o) => o.id === "effort"), undefined);
});

test("agy-acp uses fresh AGY_CATALOG_FILE without calling agy models", async (t) => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "elpis-agy-cat-"));
  const catalogFile = path.join(cacheDir, "catalog-agy.json");
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  fs.writeFileSync(catalogFile, JSON.stringify({
    at: Date.now(),
    models: [{ value: "gemini-4-neon", name: "Gemini 4 Neon", description: "Cached" }],
    efforts: {
      "gemini-4-neon": {
        levels: [
          { reasoningEffort: "low", description: "Low" },
          { reasoningEffort: "medium", description: "Medium" },
          { reasoningEffort: "high", description: "High" },
        ],
        current: "medium",
      },
    },
    modes: ["default", "plan", "bypassPermissions"],
  }));

  const { call, calls } = startAgyAcp(t, { AGY_CATALOG_FILE: catalogFile });
  await call("initialize", { protocolVersion: 1 });
  const res = await call("session/new", {
    cwd: process.cwd(),
    _meta: { elpis: { initialModel: "gemini-4-neon", initialMode: "bypassPermissions", initialEffort: "high" } },
  });
  const opts = (res.configOptions ?? []) as { id: string; currentValue?: string }[];
  assert.equal(opts.find((o) => o.id === "model")?.currentValue, "gemini-4-neon");
  assert.equal(opts.find((o) => o.id === "effort")?.currentValue, "high");
  assert.equal(calls().filter((c) => c.kind === "models").length, 0, "fresh AGY_CATALOG_FILE must avoid `agy models` call");
  const spawns = calls().filter((c) => c.kind === "spawn");
  assert.equal(spawns.length, 1);
  assert.ok(spawns[0]!.argv.includes("gemini-4-neon-high"), "concrete variant resolved synchronously from disk cache");
});

test("bridge-catalog invalidates ungrouped multi-variant catalog-agy.json even with partial efforts", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "elpis-cat-stale-"));
  const catalogFile = path.join(dir, "catalog-agy.json");
  try {
    fs.writeFileSync(catalogFile, JSON.stringify({
      at: 1000,
      models: [
        { value: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
        { value: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
      ],
      efforts: { "gemini-4-neon-low": { levels: [], current: null } },
      modes: ["default"],
    }));
    const calls: string[] = [];
    const fakeAcp = {
      discovering: 0,
      dead: undefined,
      closing: false,
      call: async (method: string, params: Record<string, unknown>) => {
        calls.push(method);
        if (method === "session/new") {
          assert.equal((params._meta as { elpis?: { catalogOnly?: boolean } })?.elpis?.catalogOnly, true);
          return {
            sessionId: "s1",
            configOptions: [
              { id: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }] },
              { id: "effort", currentValue: "medium", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
            ],
            modes: { availableModes: [{ id: "default" }, { id: "bypassPermissions" }] },
          };
        }
        return {};
      },
    };
    const getCatalog = createProviderCatalog({
      readJson: async (p) => JSON.parse(fs.readFileSync(p, "utf8")),
      ensureAcp: async () => fakeAcp as never,
      now: () => 2000,
      log: () => {},
    });
    const res = await getCatalog({
      key: "agy",
      speaker: "Gemini",
      prefix: "agy/",
      label: "Antigravity",
      description: "",
      adapter: "",
      env: {},
      catalogFile,
      limits: async () => [],
    });
    assert.deepEqual(calls, ["session/new", "session/delete"]);
    assert.deepEqual(res.models.map((m) => m.value), ["gemini-4-neon"]);
    assert.deepEqual(res.efforts["gemini-4-neon"]?.levels.map((l) => l.reasoningEffort), ["low", "high"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("recoveredProviderActiveTurn restores interrupted non-Claude turns from checkpointed items", () => {
  const savedReply = recoveredProviderActiveTurn(
    {
      agent: "agy",
      active: {
        turnId: "t1",
        startedAt: 100,
        startedAtMs: 100_000,
        pid: 999999,
        userItems: [{ type: "userMessage", id: "u1", content: [{ type: "text", text: "hi" }] }],
        items: [{ type: "agentMessage", id: "a1", text: "Working answer" }],
      },
    },
    () => false,
    125,
  );
  assert.equal(savedReply?.id, "t1");
  assert.equal(savedReply?.status, "completed");
  assert.deepEqual(savedReply?.items.map((i) => i.id), ["u1", "a1"]);

  const partial = recoveredProviderActiveTurn(
    {
      agent: "agy",
      active: {
        turnId: "t2",
        startedAt: 200,
        pid: 999999,
        userItems: [{ type: "userMessage", id: "u2", content: [{ type: "text", text: "prompt only" }] }],
      },
    },
    () => false,
    210,
  );
  assert.equal(partial?.status, "interrupted");
  assert.deepEqual(partial?.items.map((i) => i.id), ["u2"]);
  assert.equal(recoveredProviderActiveTurn({ agent: "agy", active: { turnId: "t3", startedAt: 1, pid: 123 } }, () => true, 2), null);
  assert.equal(recoveredProviderActiveTurn({ agent: "claude", active: { turnId: "t4", startedAt: 1, pid: 999 } }, () => false, 2), null);
});

test("agy-acp forwards thinking_delta as agent_thought_chunk updates", async (t) => {
  const { call, updates } = startAgyAcp(t, { TEST_AGY_THINKING: "1" });
  await call("initialize", { protocolVersion: 1 });
  const created = await call("session/new", { cwd: process.cwd() });
  await call("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "think" }] });
  const kinds = updates.map((u) => u.sessionUpdate);
  assert.ok(kinds.includes("agent_thought_chunk"), `expected agent_thought_chunk in ${kinds.join(", ")}`);
  const thought = updates.find((u) => u.sessionUpdate === "agent_thought_chunk") as { content?: { text?: string } };
  assert.equal(thought.content?.text, "Checking plan. ");
  assert.ok(kinds.indexOf("agent_thought_chunk") < kinds.indexOf("agent_message_chunk"));
});

test("createLaneBuilder streams reasoning summary deltas and persists reasoning items", () => {
  const events: { method: string; params: Record<string, unknown> }[] = [];
  const charTotals = new Map<string, number>();
  const newLane = createLaneBuilder({
    notify: (method, params) => events.push({ method, params: params as Record<string, unknown> }),
    addChars: (_id, part, n) => charTotals.set(part, (charTotals.get(part) ?? 0) + n),
    lastContext: new Map(),
    sendUsage: () => {},
    now: () => 1000,
  });
  const lane = newLane("th-1", "turn-1", "/tmp", true);
  lane.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Step A. " } });
  lane.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Step B." } });
  lane.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } });
  lane.closeMessage();
  assert.equal(charTotals.get("reasoning"), 15);
  assert.deepEqual(events.map((e) => e.method), [
    "item/started",
    "item/reasoning/summaryTextDelta",
    "item/reasoning/summaryTextDelta",
    "item/completed",
    "item/started",
    "item/agentMessage/delta",
    "item/completed",
  ]);
  const deltas = events.filter((e) => e.method === "item/reasoning/summaryTextDelta");
  assert.equal(deltas[0]?.params.summaryIndex, 0);
  assert.equal(lane.items.length, 2);
  assert.equal(lane.items[0]?.type, "reasoning");
  assert.deepEqual(lane.items[0]?.summary, ["Step A. Step B."]);
  assert.equal(lane.items[1]?.type, "agentMessage");
});
