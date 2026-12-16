import assert from "node:assert/strict";
import { test } from "node:test";
import { storedWorkflowTab } from "../lib/workflows-view.ts";
import { workflowBlockers } from "../lib/workflow-blockers.ts";
import type { WorkflowTask } from "../lib/workflow-identity.ts";

test("Workflows opens on the roadmap until he has chosen another view", () => {
  assert.equal(storedWorkflowTab(null), "roadmap");
  assert.equal(storedWorkflowTab(undefined), "roadmap");
  assert.equal(storedWorkflowTab("roadmap"), "roadmap");
});

test("Workflows reopens on the view he last used", () => {
  assert.equal(storedWorkflowTab("map"), "map");
  assert.equal(storedWorkflowTab("board"), "board");
  assert.equal(storedWorkflowTab("scheduled"), "scheduled");
});

test("a stored value that is not a view falls back to the roadmap", () => {
  assert.equal(storedWorkflowTab("canvas"), "roadmap");
  assert.equal(storedWorkflowTab(""), "roadmap");
});

test("a cascade opens the failed check or its sole writer when the check never opened a chat", () => {
  const writer = { id: "draft", kind: "implement", status: "succeeded", threads: ["old", "author"] };
  const check = {
    id: "inspect-links", title: "Inspect links", kind: "verify", status: "failed",
    dependsOn: [writer.id], routing: { attempts: [{ status: "failed" }] }, evidence: ["private report"],
  };
  const tasks = [
    { id: "publish", status: "blocked", dependsOn: ["assemble"] },
    { id: "assemble", status: "blocked", dependsOn: [writer.id, check.id] },
    writer,
    { id: "other", kind: "fix", status: "succeeded", assignedThreadId: "other-chat" },
  ];
  const run = { id: "revision", rootThreadId: "root", status: "failed" };
  const cases: [string, WorkflowTask][] = [
    ["author", check],
    ["reviewer", { ...check, assignedThreadId: "reviewer" }],
    ["root", { ...check, dependsOn: [writer.id, "other"] }],
  ];
  for (const [source, proof] of cases) {
    const blockers = workflowBlockers([{ ...run, tasks: [...tasks, proof] }]);
    assert.deepEqual([...blockers.values()], [{
      source, root: run.rootThreadId, runId: run.id, task: check.title,
      attempts: 1, evidence: 1, reason: "Prerequisite failed",
    }]);
  }
});
