import assert from "node:assert/strict";
import { test } from "node:test";
import { storedWorkflowTab } from "../lib/workflows-view.ts";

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
