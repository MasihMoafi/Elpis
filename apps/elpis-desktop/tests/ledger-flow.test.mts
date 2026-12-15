import assert from "node:assert/strict";
import test from "node:test";
import { firstImplementation, implementationBatch, ledgerFlow, parallelTasks } from "../lib/ledger-flow.ts";

function task(id: string, status = "Open", needs: string[] = [], priority = 1) {
  return { id, title: id, area: "Editor", note: "", status, needs, priority, scope: [id] };
}

test("priority orders each stage without turning ownership into a prerequisite", () => {
  const flow = ledgerFlow({ tasks: [
    task("later", "Open", [], 3), task("group", "Decision"),
    { ...task("child", "Open", ["base"], 0), parent: "group" },
    task("base", "Installed"), task("checked", "Live"), task("review", "Verify"),
    task("release", "Tested"), task("waiting", "Blocked"), task("future", "Deferred"),
    task("unknown", "Proposed"), task("peer", "Open", [], 0),
  ] });
  assert.deepEqual(Object.fromEntries(flow.groups.map(group => [group.id, group.tasks.map(t => t.id)])), {
    ready: ["child", "peer", "later"], review: ["review"], release: ["release"],
    decision: ["group"], blocked: ["waiting"], other: ["future", "unknown"], done: ["base", "checked"],
  });
  assert.equal(flow.tasks.find(t => t.id === "child")?.priorityLabel, "Critical");
  assert.deepEqual(ledgerFlow({ tasks: [] }).tasks, []);
});

test("unfinished work holds back later stages even across a recorded installation", () => {
  const { tasks } = ledgerFlow({ tasks: [
    task("last", "Tested", ["middle"]), task("middle", "Installed", ["first"]),
    task("first", "Verify"), task("next", "Open", ["first"]), task("choice", "Decision", ["first"]),
  ] });
  assert.deepEqual(tasks.filter(t => t.group === "blocked").map(t => [t.id, t.blockers]),
    [["last", ["first"]], ["next", ["first"]]]);
  assert.equal(tasks.find(t => t.id === "choice")?.group, "decision");
});

test("a parallel batch excludes shared history, overlapping paths, groups and unknown scope", () => {
  const flow = ledgerFlow({ tasks: [
    task("base", "Live"), task("editor", "Open", ["base"]), task("shared", "Verify", ["base"]),
    { ...task("nested"), scope: ["editor/input"] }, task("group"),
    { ...task("unsafe"), scope: ["../file"] }, { ...task("unknown"), scope: [] },
    { ...task("child", "Tested"), parent: "group", scope: ["docs/guide"] },
    task("docs"), task("editorial"), task("hold", "Decision"), task("waiting", "Open", ["editor"]),
  ] });
  const selected = flow.tasks.find(t => t.id === "editor");
  assert.ok(selected);
  assert.deepEqual(parallelTasks(flow, selected).map(t => t.id), ["child", "editorial"]);
  for (const t of flow.tasks.filter(t => ["group", "unknown", "waiting", "unsafe"].includes(t.id))) {
    assert.deepEqual(parallelTasks(flow, t), []);
  }
});

test("invalid project data cannot produce a ready assignment", () => {
  for (const tasks of [
    [task("a"), task("a")], [task("a", "Open", ["missing"])],
    [task("a", "Open", ["b"]), task("b", "Open", ["a"])],
    [{ ...task("a"), parent: "a" }], [{ ...task("a"), parent: "missing" }],
    [task("a", "Open", [], 4)], [task("a", "Open", ["b", "b"]), task("b")],
  ]) assert.throws(() => ledgerFlow({ tasks }));
});

test("the Board starts with the selected implementation task and reserves no paths for review or release", () => {
  const flow = ledgerFlow({ tasks: [
    { ...task("review", "Verify"), scope: ["docs"] }, task("release", "Tested"),
    task("docs"), task("group"), { ...task("selected", "Open", [], 3), parent: "group" },
    { ...task("collision"), scope: ["selected/theme"] }, task("waiting", "Open", ["selected"]),
    { ...task("unknown"), scope: [] }, task("choice", "Decision"), task("held", "Blocked"),
  ] });
  for (const t of flow.tasks) {
    if (t.id === "selected") assert.deepEqual(implementationBatch(flow, t).map(item => item.id), ["selected", "docs"]);
    else if (!["docs", "collision"].includes(t.id)) assert.deepEqual(implementationBatch(flow, t), []);
  }
});

test("a single eligible assignment can seed the Board and a stale choice cannot bypass a new block", () => {
  const flow = ledgerFlow({ tasks: [task("solo")] });
  const selected = flow.tasks[0];
  assert.ok(selected);
  assert.deepEqual(implementationBatch(flow, selected), [selected]);
  assert.deepEqual(implementationBatch(ledgerFlow({ tasks: [task("solo", "Blocked")] }), selected), []);
});

test("initial selection skips unscoped work and parent groups before choosing the highest priority ready assignment", () => {
  const tasks = [task("group"), { ...task("unknown"), scope: [] }, task("verify", "Verify")];
  const child = { ...task("child"), parent: "group" };
  assert.equal(firstImplementation(ledgerFlow({ tasks: [...tasks, task("later", "Open", [], 3), child] }))?.id, "child");
  assert.equal(firstImplementation(ledgerFlow({ tasks: [...tasks, { ...child, scope: ["../path"] }] })), undefined);
});

test("manual selection keeps the chosen writer first and shares completed prerequisites within capacity", () => {
  const flow = ledgerFlow({ tasks: [
    task("base", "Installed"), task("first", "Open", ["base"]), task("second", "Open", ["base"]),
    { ...task("conflict"), priority: 0, scope: ["second/menu"] }, task("third"),
    task("polish", "Open", [], 3),
  ] });
  const selected = flow.tasks.find(task => task.id === "second");
  assert.ok(selected);
  assert.deepEqual(implementationBatch(flow, selected, 2).map(task => task.id), ["second", "first"]);
  assert.deepEqual(implementationBatch(flow, selected).map(task => task.id), ["second", "first", "third"]);
  assert.deepEqual(implementationBatch(flow, selected, 0), []);
});

test("Later work needs an explicit pick while functional work waits for review", () => {
  const flow = ledgerFlow({ tasks: [
    task("review", "Verify"), task("polish", "Open", [], 3), task("extra", "Open", [], 3),
  ] });
  const selected = flow.tasks.find(task => task.id === "polish");
  assert.ok(selected);
  assert.equal(firstImplementation(flow), undefined);
  assert.deepEqual(implementationBatch(flow, selected), [selected]);
});
