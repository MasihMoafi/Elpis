import assert from "node:assert/strict";
import { test } from "node:test";
import { workspaceTools } from "../openai-credits-workspace.mts";
import { toolItem } from "../bridge-transcript.mts";
import type { ToolState } from "../bridge-types.mts";

const tools = workspaceTools({ cwd: process.cwd(), sandbox: "danger-full-access", readOnly: false, disabled: false });
const bash = tools.find(tool => tool.definition.name === "bash")!;
function item(response: ToolState["response"], status: string) {
  return toolItem("call", { name: "Bash", title: null, raw: {}, response, text: null, diffs: [], status,
    declined: false, shown: true, start: 0, end: 1 }, process.cwd());
}

test("the command card matches the shell result sent to the credit model", async () => {
  for (const code of [0, 1, 7, 127]) {
    const result = await bash.prepare({ command: `echo detail >&2; exit ${code}` }).run(new AbortController().signal);
    const card = item(result.toolResponse!, result.failed ? "failed" : "completed");
    assert.equal(card.exitCode, code);
    assert.equal(card.exitCode, JSON.parse(result.output).exitCode);
    assert.equal(card.aggregatedOutput, "detail");
  }
});

test("a failed tool without a process result has no invented exit code", () => {
  assert.equal(item(null, "failed").exitCode, null);
  assert.equal(item(null, "declined").exitCode, null);
});

test("a signal is reported as a signal rather than exit 1", async () => {
  const result = await bash.prepare({ command: "kill -TERM $$" }).run(new AbortController().signal);
  assert.equal(result.failed, true);
  const card = item(result.toolResponse!, "failed");
  assert.equal(card.exitCode, null);
  assert.match(card.aggregatedOutput!, /SIGTERM/);
});

test("search treats an empty result as data, not an execution failure", async () => {
  const search = tools.find(tool => tool.definition.name === "grep_search")!;
  const run = (pattern: string) => search.prepare({ pattern, path: "tools/elpis-claude/package.json" }).run(new AbortController().signal);
  assert.match((await run("elpis-claude")).output, /elpis-claude/);
  const empty = await run("--missing-pattern");
  assert.equal(empty.failed, false);
  assert.equal(empty.text, "No matches");
  await assert.rejects(run("["));
});

test("an MCP error keeps its real result, never a shell command or an exit code", () => {
  const result = { content: [{ type: "text", text: "Session not found." }], isError: true };
  const card = toolItem("call", { name: "MCP", title: "elpis-agents / session_status", raw: {}, response: null,
    text: JSON.stringify(result), diffs: [], status: "failed", declined: false, shown: true, start: 0, end: 1 }, "/project");
  assert.equal(card.type, "mcpToolCall");
  assert.equal(card.tool, "session_status");
  assert.deepEqual(card.result, result);
  assert.equal(card.status, "failed");
  assert.ok(!("exitCode" in card) && !("command" in card));
});
