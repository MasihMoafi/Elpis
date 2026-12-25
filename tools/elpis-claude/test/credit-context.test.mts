import assert from "node:assert/strict";
import { test } from "node:test";
import { creditContext, readCreditParts } from "../credit-context.mts";
import { createLaneBuilder } from "../bridge-lane.mts";
import { createUsageTracker } from "../bridge-usage.mts";
import type { ResponseInputItem } from "openai/resources/responses/responses";

test("a resumed credit chat attributes large results to tools through the final usage notice", () => {
  const history: ResponseInputItem[] = [
    { role: "user", content: "Read the file" },
    { type: "function_call", name: "read_file", arguments: "{}", call_id: "call" },
    { type: "function_call_output", output: "a".repeat(400000), call_id: "call" },
  ];
  const count = creditContext("abcd", [{ name: "read_file" }]);
  const first = count(history);
  history.push({ role: "assistant", content: "done" });
  const parts = count(history);
  assert.equal(first.agentMessages, 0);
  assert.equal(parts.agentMessages, 1);
  assert.equal(parts.toolResults, 100000);
  const notices: unknown[] = [];
  const notify = (_: string, params: Record<string, unknown>) => { notices.push(params.tokenUsage); };
  const tracker = createUsageTracker({ sessions: new Map(), threadCwd: new Map(), notify,
    claudeAccounts: { configDir: () => "" } });
  const lane = createLaneBuilder({ ...tracker, notify, now: Date.now })("chat", "turn", "/", true);
  lane.update({ sessionUpdate: "usage_update", used: 102000, size: 800000,
    _meta: { "elpis/contextWindow": { actual: true }, "elpis/creditParts": parts } });
  tracker.sendUsage("chat", "turn", { input: 200000, output: 10, cachedRead: 0, cachedWrite: 0, total: 200010 });
  assert.equal(notices.length, 2);
  for (const notice of notices) {
    const { contextAttribution: split } = notice as { contextAttribution: Record<string, number> };
    assert.equal(split.systemInstructions, 1);
    assert.equal(split.toolResults, 100000);
    assert.equal(split.estimatedTotal, 102000);
    assert.equal(Object.values(split).reduce((a, b) => a + b), 204000);
    assert.ok(split.unrecognizedItems! > 0);
  }
});

test("encoded images are not text and invalid counts do not cross the bridge", () => {
  const parts = creditContext("", [])([{ role: "user", content: [
    { type: "input_image", detail: "auto", image_url: "data:image/png;base64," + "x".repeat(200000) },
  ] }]);
  assert.equal(parts.userMessages, Math.ceil(7373 / 4));
  assert.equal(readCreditParts({ ...parts, systemInstructions: -1 }), undefined);
  assert.equal(readCreditParts({ ...parts, toolCalls: Infinity }), undefined);
  assert.deepEqual(readCreditParts({ ...parts, extra: "ignored" }), parts);
});
