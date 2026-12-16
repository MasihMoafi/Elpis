import assert from "node:assert/strict";
import test from "node:test";
import { ledgerFlow, type LedgerFlowTask } from "../lib/ledger-flow.ts";
import { teamPlan } from "../lib/team-plan.ts";

function task(id: string, status = "Open", area = "Editor") {
  return { id, title: id, area, note: "", status, needs: [], priority: 1, scope: [id] };
}

const ids = (tasks: LedgerFlowTask[]) => tasks.map(task => task.id);

test("area lanes retain parents but only independent scoped leaves start together", () => {
  const plan = teamPlan(ledgerFlow({ tasks: [
    task("parent"), { ...task("child"), parent: "parent" },
    { ...task("overlap", "Open", "Tools"), scope: ["child/menu"] },
    { ...task("unscoped"), scope: [] }, task("docs", "Open", "Tools"),
    { ...task("later"), priority: 3 }, task("old", "Live", "Retired"),
  ] }), 4);
  assert.deepEqual(plan.lanes.map(lane => [lane.name, ids(lane.tasks)]), [
    ["Editor", ["parent", "child", "unscoped", "later"]], ["Tools", ["overlap", "docs"]],
  ]);
  assert.deepEqual(ids(plan.ready), ["child", "docs"]);
  assert.deepEqual(ids(plan.waiting), ["parent", "overlap", "unscoped", "later"]);
});

test("review and release respect unresolved prerequisites across installed work", () => {
  const plan = teamPlan(ledgerFlow({ tasks: [
    task("decision", "Decision"), { ...task("base", "Installed"), needs: ["decision"] },
    { ...task("check", "Verify"), needs: ["base"] },
    { ...task("ship", "Tested"), needs: ["check"] },
    task("review", "Verify"), task("release", "Tested"), task("held", "Blocked"), task("future", "Deferred"),
  ] }), 4);
  assert.deepEqual(plan.ready, []);
  assert.deepEqual(ids(plan.review), ["review"]);
  assert.deepEqual(ids(plan.release), ["release"]);
  assert.deepEqual(ids(plan.waiting), ["decision", "check", "ship", "held", "future"]);
  assert.deepEqual(plan.waiting[1]?.blockers, ["decision"]);
  assert.deepEqual(plan.waiting[2]?.blockers, ["check"]);
});

test("each unfinished task has one area and one queue across mixed project sizes", () => {
  const statuses = ["Live", "Open", "Verify", "Tested", "Blocked", "Installed", "Decision", "Deferred"];
  const areas = ["  ", "ویرایش", "Tools", " Tools "];
  for (const length of [0, 1, 2, 17, 100, 1500]) {
    const tasks = Array.from({ length }, (_, i) =>
      task(String(i), statuses[i % statuses.length], areas[Math.floor(i / 3) % areas.length]));
    const plan = teamPlan(ledgerFlow({ tasks }), 2);
    const expected = tasks.filter(t => !["Live", "Installed"].includes(t.status)).map(t => t.id).sort();
    assert.deepEqual(ids(plan.lanes.flatMap(lane => lane.tasks)).sort(), expected);
    assert.deepEqual(ids([...plan.ready, ...plan.review, ...plan.release, ...plan.waiting]).sort(), expected);
    assert.equal(new Set(plan.lanes.map(lane => lane.name)).size, plan.lanes.length);
    for (const lane of plan.lanes) {
      assert.ok(lane.tasks.length > 0);
      assert.ok(lane.tasks.every(t => (t.area.trim() || "Unassigned") === lane.name));
    }
  }
});

test("finished shared prerequisites permit independent writers up to capacity in priority order", () => {
  const flow = ledgerFlow({ tasks: [
    task("base", "Installed"), { ...task("shared", "Live"), needs: ["base"] },
    { ...task("ancestor"), scope: ["src"] },
    { ...task("first"), priority: 0, needs: ["shared"], scope: ["src/a", "docs"] },
    { ...task("equal"), scope: ["docs"] },
    { ...task("second"), needs: ["shared"], scope: ["src/ab"] },
    { ...task("third"), needs: ["base"] },
    { ...task("dependent"), needs: ["first"] },
    { ...task("invalid"), scope: ["../src"] },
  ] });
  assert.deepEqual(ids(teamPlan(flow, 0).ready), []);
  assert.deepEqual(ids(teamPlan(flow, 1).ready), ["first"]);
  const plan = teamPlan(flow, 2);
  assert.deepEqual(ids(plan.ready), ["first", "second"]);
  assert.deepEqual(ids(plan.waiting), ["ancestor", "equal", "third", "dependent", "invalid"]);
  assert.deepEqual(ids(teamPlan(flow, flow.tasks.length).ready), ["first", "second", "third"]);
});

test("Later work waits for unfinished functional leaves but grouping parents do not hold it back", () => {
  const later = { ...task("polish"), priority: 3, parent: "group" };
  for (const status of ["Blocked", "Verify", "Tested", "Decision"]) {
    const plan = teamPlan(ledgerFlow({ tasks: [task("feature", status), task("group"), later] }), 1);
    assert.deepEqual(plan.ready, []);
  }
  const plan = teamPlan(ledgerFlow({ tasks: [task("feature", "Installed"), task("group"), later] }), 1);
  assert.deepEqual(ids(plan.ready), ["polish"]);
});

test("a report directory or an unsafe path never becomes a Ledger assignment", () => {
  const paths = ["agents", "agents/a", "C:/work", ".git/config", "/outside", " ../notes", "src/../other", " ok"];
  const flow = ledgerFlow({ tasks: paths.map((path, i) => ({ ...task(String(i)), scope: [path] })) });
  assert.deepEqual(teamPlan(flow, 8).ready, []);
});

test("an alternative can replace two conflicting assignments without making held tasks runnable", () => {
  const flow = ledgerFlow({ tasks: [
    task("parent"), { ...task("first"), parent: "parent", scope: ["src/a"] },
    { ...task("second"), scope: ["src/b"] }, { ...task("alternative"), scope: ["src"] },
    { ...task("unknown"), scope: [] }, { ...task("dependent"), needs: ["first"] },
  ] });
  const plan = teamPlan(flow, 4);
  assert.deepEqual(ids(plan.batch), ["first", "second"]);
  assert.match(plan.hints.get("alternative")!, /Overlaps first/);
  const alternative = teamPlan(flow, 4, flow.tasks.find(task => task.id === "alternative"));
  assert.deepEqual(ids(alternative.ready), ["alternative"]);
  assert.deepEqual(ids(alternative.batch), ["alternative"]);
  assert.match(alternative.hints.get("second")!, /Overlaps alternative/);
  assert.equal(alternative.suggested?.id, "first");
  for (const id of ["parent", "unknown", "dependent"]) {
    const held = teamPlan(flow, 4, flow.tasks.find(task => task.id === id));
    assert.deepEqual(held.batch, []);
    assert.deepEqual(ids(held.ready), ["first", "second"]);
  }
});

test("reopening a shared prerequisite suspends a saved pick until fresh delivery", () => {
  const snapshot = (status: string) => ledgerFlow({ tasks: [
    task("base", status),
    { ...task("left", "Installed"), needs: ["base"] },
    { ...task("right", "Live"), needs: ["base"] },
    { ...task("child"), needs: ["left", "right"] },
    task("independent"),
  ] });
  const selected = teamPlan(snapshot("Live"), 2).suggested;
  assert.equal(selected?.id, "child");
  for (const status of ["Blocked", "Verify", "Tested"]) {
    const held = teamPlan(snapshot(status), 2, selected);
    assert.deepEqual(held.batch, []);
    assert.deepEqual(ids(held.ready), ["independent"]);
    assert.deepEqual(held.waiting.find(item => item.id === "child")?.blockers, ["base"]);
  }
  assert.deepEqual(ids(teamPlan(snapshot("Installed"), 2, selected).batch), ["child", "independent"]);
});
