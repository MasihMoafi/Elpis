import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshot } from "./snapshot.mts";

const workspace = {
  "elpis-projects-v1": JSON.stringify({ projects: [{ id: "p", name: "Library", cwd: "/library" }] }),
  "elpis-project-chats-v1": JSON.stringify({ a: "p", b: "p", c: "p", d: "p", e: "removed" }),
};

test("a snapshot follows membership across folders and pages, without transcript text or duplicate chats", async () => {
  const a = { id: "a", cwd: "/other", name: "Review", preview: "private", status: { type: "idle" } };
  const rows = await snapshot(workspace, async cursor => cursor
    ? { data: [a, { id: "b", name: "Ask", status: { type: "active", activeFlags: ["waitingOnUserInput"] } }] }
    : { data: [a, { id: "c", name: "Hidden", archivedAt: 1 }, { id: "d", name: "Router", motherAgent: true },
        { id: "e", name: "Removed" }, { id: "f", name: "Unassigned", cwd: "/library" }], nextCursor: "next" });
  assert.deepEqual(rows, [
    { project: "Library", name: "Review", status: "idle" },
    { project: "Library", name: "Ask", status: "waiting" },
  ]);
});

test("incomplete or invalid sources do not masquerade as an empty project", async () => {
  await assert.rejects(snapshot(workspace, async () => ({ data: [], nextCursor: "again" })), /did not advance/);
  await assert.rejects(snapshot({ "elpis-projects-v1": "{" }, async () => ({ data: [] })), SyntaxError);
  assert.deepEqual(await snapshot({}, async () => ({ data: [] })), []);
});

test("the snapshot separates plan decisions from unread replies without exporting turn identifiers", async () => {
  const attention = JSON.stringify({ version: 2, chats: {
    a: { plan: "proposal", replies: { proposal: false } },
    b: { replies: { response: false } },
    c: { plan: "pending" },
    d: { plan: "failed" },
  } });
  const result = await snapshot({ ...workspace, "elpis-chat-attention-v1": attention }, async () => ({ data: [
    { id: "a", name: "Proposal", status: { type: "idle" } },
    { id: "b", name: "Note", status: { type: "idle" } },
    { id: "c", name: "Permission", status: { type: "active", activeFlags: ["waitingOnApproval"] } },
    { id: "d", name: "Failure", status: { type: "systemError" } },
  ] }));
  assert.deepEqual(result, [
    { project: "Library", name: "Proposal", status: "plan" },
    { project: "Library", name: "Note", status: "unread" },
    { project: "Library", name: "Permission", status: "waiting" },
    { project: "Library", name: "Failure", status: "error" },
  ]);
});
