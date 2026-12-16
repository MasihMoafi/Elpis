import assert from "node:assert/strict";
import test from "node:test";
import { firstImplementation, implementationBatch, ledgerFlow, ledgerWithRuns, parallelTasks } from "../lib/ledger-flow.ts";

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

test("the next batch fills free slots around a running team, including paths from its old assignment", () => {
  const flow = ledgerFlow({ tasks: [
    task("active"), { ...task("overlap"), scope: ["old/path/file"] }, task("a"), task("b"), task("c"),
  ] });
  const held = ledgerWithRuns(flow, "/demo", [
    { projectCwd: "/demo", status: "running", tasks: [
      { ledgerTaskId: "active", status: "pending", writeScopes: ["old/path"] },
    ] },
    { projectCwd: "/demo/nested", status: "running", tasks: [{ ledgerTaskId: "a", writeScopes: ["b"] }] },
  ]);
  assert.deepEqual(implementationBatch(held, undefined, 2).map(item => item.id), ["a", "b"]);
  assert.deepEqual(implementationBatch(held, flow.tasks[0]), []);
  assert.deepEqual(held.groups.find(group => group.id === "blocked")?.tasks.map(item => item.id), ["active", "overlap"]);
  assert.match(held.tasks[1]?.holdReason ?? "", /running team/);
  assert.equal(firstImplementation(ledgerWithRuns(flow, "/demo", []))?.id, "active");
});

test("unknown effects hold the entire run while a confirmed failure can be retried", () => {
  const flow = ledgerFlow({ tasks: [task("unknown"), task("peer"), task("retry"), task("independent")] });
  const held = ledgerWithRuns(flow, "/demo", [
    { projectCwd: "/demo", status: "blocked", tasks: [
      { ledgerTaskId: "unknown", status: "failed", ledgerOutcomeUnknown: true },
      { ledgerTaskId: "peer", status: "cancelled" },
    ] },
    { projectCwd: "/demo", status: "failed", tasks: [{ ledgerTaskId: "retry", status: "failed" }] },
  ]);
  assert.deepEqual(implementationBatch(held).map(item => item.id), ["retry", "independent"]);
  assert.match(held.tasks[0]?.holdReason ?? "", /unknown outcome/);
  assert.match(held.tasks[1]?.holdReason ?? "", /unknown outcome/);
});

test("success holds an unchanged or ambiguous assignment and releases a demonstrably revised one", () => {
  const assignment = '{"id":"edit","title":"edit","note":"","needs":["base"],"scope":["edit"]}';
  const base = task("base", "Installed");
  const edit = task("edit", "Open", ["base"]);
  const plan = (instruction: string, current = edit) => ledgerWithRuns(
    ledgerFlow({ tasks: [{ ...base, receipt: "new evidence" }, current, task("other")] }), "/demo",
    [{ projectCwd: "/demo", status: "failed", tasks: [{ ledgerTaskId: "edit", status: "succeeded", instruction }] }],
  );
  for (const instruction of ["", "{}", "{invalid", "Implement this task.\n" + assignment, assignment + "\n" + assignment]) {
    const held = plan(instruction);
    assert.deepEqual(implementationBatch(held).map(item => item.id), ["other"]);
    assert.match(held.tasks[1]?.holdReason ?? "", /already succeeded/);
  }
  for (const current of [{ ...edit, note: "Preserve edits" }, { ...edit, scope: ["new"] }, { ...edit, needs: [] }]) {
    assert.deepEqual(implementationBatch(plan("Implement this task.\n" + assignment, current)).map(item => item.id),
      ["edit", "other"]);
  }
});

test("a failed check holds its writer and successors while an independent assignment can start", () => {
  const flow = ledgerFlow({ tasks: [task("edit"), task("next", "Open", ["edit"]), task("peer"), task("other")] });
  const held = ledgerWithRuns(flow, "/demo", [{ projectCwd: "/demo", status: "failed", tasks: [
    { id: "check", kind: "verify", dependsOn: ["writer"], status: "failed" },
    { id: "writer", ledgerTaskId: "edit", status: "succeeded" },
    { id: "second", ledgerTaskId: "peer", status: "succeeded" },
    { id: "second-check", kind: "verify", dependsOn: ["second"], status: "succeeded" },
  ] }]);
  assert.match(held.tasks[0]?.holdReason ?? "", /verification failed/i);
  assert.equal(held.tasks[0]?.status, "Open");
  assert.deepEqual(held.tasks[1]?.blockers, ["edit"]);
  assert.match(held.tasks[2]?.holdReason ?? "", /already succeeded/);
  assert.deepEqual(implementationBatch(held).map(item => item.id), ["other"]);
  assert.equal(firstImplementation(flow)?.id, "edit");
});

test("a failed check stays with the saved assignment and run even when writer ids repeat", () => {
  const flow = ledgerFlow({ tasks: [task("edit")] });
  const writer = { id: "writer", ledgerTaskId: "edit", status: "succeeded" };
  const stale = { projectCwd: "/demo", status: "failed", tasks: [
    { ...writer, instruction: '{"id":"edit","title":"edit","note":"","needs":[],"scope":["old"]}' },
    { kind: "verify", dependsOn: ["writer"], status: "failed" },
  ] };
  assert.equal(firstImplementation(ledgerWithRuns(flow, "/demo", [stale]))?.id, "edit");
  const current = { projectCwd: "/demo", status: "succeeded", tasks: [writer] };
  assert.match(ledgerWithRuns(flow, "/demo", [stale, current]).tasks[0]?.holdReason ?? "", /already succeeded/);
});

test("unknown outcomes and running reservations take precedence over past checks in either order", () => {
  const flow = ledgerFlow({ tasks: [task("edit")] });
  const failed = { projectCwd: "/demo", status: "failed", tasks: [
    { id: "writer", ledgerTaskId: "edit", status: "completed" },
    { kind: "verify", dependsOn: ["writer"], status: "failed" },
  ] };
  const active = { projectCwd: "/demo", status: "running", tasks: [{ ledgerTaskId: "edit" }] };
  const unknown = { projectCwd: "/demo", status: "blocked", tasks: [
    { ledgerTaskId: "other", ledgerOutcomeUnknown: true, writeScopes: ["edit/file"] },
  ] };
  for (const runs of [[failed, active], [active, failed]]) {
    assert.match(ledgerWithRuns(flow, "/demo", runs).tasks[0]?.holdReason ?? "", /running team/);
    for (const records of [[...runs, unknown], [unknown, ...runs]]) {
      assert.match(ledgerWithRuns(flow, "/demo", records).tasks[0]?.holdReason ?? "", /unknown outcome/);
    }
  }
});
