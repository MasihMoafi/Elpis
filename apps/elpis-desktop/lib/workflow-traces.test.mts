// Grove's roadmap test: a few output checkpoints, their evidence, the exact failure point and one next step — never a
// second activity feed. The records below are the two shapes History already merges: desktop ACP runs and native graphs.
import test from "node:test";
import assert from "node:assert/strict";
import { projectWorkflowTraces } from "./workflow-traces.ts";

const soleTrace = (records: Parameters<typeof projectWorkflowTraces>[0]) => {
  const [trace] = projectWorkflowTraces(records);
  assert.ok(trace);
  return trace;
};

const writer = (overrides: Record<string, unknown> = {}) => ({
  id: "writer",
  kind: "implement",
  title: "Fix export",
  instruction: "Repair the export regression.",
  status: "succeeded",
  dependsOn: [],
  assignedThreadId: "writer-chat",
  acceptanceCriteria: ["Empty rows export correctly", "Existing imports still pass"],
  result: { summary: "Export fixed; focused regression test passes.", file: "reports/export-fix.md" },
  progress: [],
  ...overrides,
});
const check = (overrides: Record<string, unknown> = {}) => ({
  id: "writer-check",
  kind: "verify",
  title: "Check export fix",
  status: "succeeded",
  dependsOn: ["writer"],
  assignedThreadId: "check-chat",
  result: { summary: '{"passed":true,"summary":"Passed: empty rows and import regression checks."}' },
  ...overrides,
});
const run = (tasks: unknown[], overrides: Record<string, unknown> = {}) => ({
  id: "run-1",
  rootThreadId: "run-chat",
  name: "Export repair",
  goal: "Fix export without breaking import",
  status: "succeeded",
  startedAt: 1_000,
  endedAt: 2_000,
  tasks,
  ...overrides,
});

test("a checked writer becomes one lane with brief and work done, a claimed result and verified proof", () => {
  const trace = soleTrace([run([writer(), check()])]);
  assert.equal(trace.goal, "Fix export without breaking import");
  assert.equal(trace.lanes.length, 1, "the checker joins the writer's lane instead of becoming a parallel lane");
  const lane = trace.lanes[0]!;
  assert.equal(lane.title, "Fix export");
  assert.deepEqual(
    lane.checkpoints.map(point => [point.id, point.label, point.state, point.source]),
    [
      ["brief", "Brief", "done", "engine"],
      ["work", "Work", "done", "engine"],
      ["result", "Result", "claimed", "worker"],
      ["check", "Check", "verified", "verifier"],
    ],
  );
  assert.equal(lane.acceptanceCriteria.length, 2);
  assert.equal(lane.checkpoints[2]!.evidence[0]!.detail, "Export fixed; focused regression test passes.");
  assert.equal(lane.checkpoints[2]!.evidence[0]!.path, "reports/export-fix.md");
  assert.equal(lane.checkpoints[3]!.summary, "Passed: empty rows and import regression checks.");
  assert.equal(lane.checkpoints[3]!.evidence[0]!.label, "Verifier result");
  assert.deepEqual(trace.indicators, {
    lanes: 1,
    done: 1,
    active: 0,
    failed: 0,
    checkable: 1,
    verified: 1,
    repairs: 0,
  });
  assert.equal(trace.failure, undefined);
});

test("a failed check names the exact checkpoint, the evidence-backed reason and the chat to open", () => {
  const failedCheck = check({
    status: "failed",
    failureReason: "Check failed: empty rows still export as null",
    result: null,
  });
  const trace = soleTrace([
    run([writer(), failedCheck], { status: "failed", error: "Check failed: empty rows still export as null" }),
  ]);
  const lane = trace.lanes[0]!;
  assert.deepEqual(
    lane.checkpoints.map(point => point.state),
    ["done", "done", "claimed", "failed"],
  );
  assert.equal(lane.checkpoints[3]!.summary, "Check failed: empty rows still export as null");
  assert.equal(trace.failure?.laneTitle, "Fix export");
  assert.equal(trace.failure?.checkpoint, "Check");
  assert.match(trace.failure?.reason ?? "", /empty rows still export as null/);
  assert.equal(trace.failure?.action?.threadId, "check-chat");
  assert.equal(trace.indicators.verified, 0);
  assert.equal(trace.indicators.failed, 1);
});

test("a failed check sent back for repair is a repair signal, not a finished lane", () => {
  const repairing = writer({
    status: "running",
    result: null,
    fixed: true,
    supervisorInstruction: "Your check found a problem: empty rows still export as null\nFix exactly that.",
    progress: [{ at: 1_500, title: "Editing exporter", text: "" }],
  });
  const waitingCheck = check({ status: "pending", result: null, assignedThreadId: null });
  const trace = soleTrace([run([repairing, waitingCheck], { status: "running", endedAt: undefined })]);
  const lane = trace.lanes[0]!;
  assert.equal(lane.repairCount, 1);
  assert.equal(lane.repairSummary, "empty rows still export as null");
  assert.equal(lane.current, "Editing exporter");
  assert.deepEqual(
    lane.checkpoints.map(point => point.state),
    ["done", "current", "waiting", "waiting"],
  );
  assert.equal(trace.failure, undefined, "an actively repaired run needs monitoring, not a failure alert");
  assert.equal(trace.indicators.repairs, 1);
  assert.equal(trace.indicators.active, 1);
});

test("native work-graph tasks use dependencies, report fields and evidence, and missing proof stays visible", () => {
  const native = {
    id: "graph-1",
    rootThreadId: "root-chat",
    chatHosted: true,
    name: "Native repair",
    status: "succeeded",
    tasks: [
      {
        id: "patch",
        kind: "implement",
        title: "Patch parser",
        status: "succeeded",
        dependencies: [],
        assignedThreadId: "patch-chat",
        result: {
          summary: "Parser patch is in place.",
          changed_files: ["src/parser.rs"],
          checks: ["cargo test parser"],
          what_i_did_not_check: ["full workspace test"],
        },
        evidence: ["cargo test parser: 12 passed", "src/parser.rs"],
        failureReason: null,
      },
    ],
  };
  const trace = soleTrace([native]);
  assert.equal(trace.origin, "work-graph");
  const lane = trace.lanes[0]!;
  assert.equal(lane.threadId, "patch-chat");
  assert.deepEqual(
    lane.checkpoints.map(point => point.id),
    ["brief", "work", "result", "check"],
  );
  assert.equal(lane.checkpoints[2]!.summary, "Parser patch is in place.");
  assert.ok(lane.checkpoints[2]!.evidence.some(item => item.detail === "cargo test parser: 12 passed"));
  assert.equal(lane.checkpoints[3]!.state, "skipped");
  assert.match(lane.checkpoints[3]!.summary ?? "", /no independent check/i);
  assert.equal(trace.indicators.checkable, 1);
  assert.equal(trace.indicators.verified, 0, "missing verification must not count as quality evidence");
});

test("Mother's fallback decision keeps its stored reason and invalid replan answers stay out of the roadmap", () => {
  const trace = soleTrace([
    run([writer()], {
      status: "failed",
      mother: {
        decisions: [
          { at: 1_100, kind: "replan", decision: "invalid", summary: "Ignored her answer — her answer was not JSON" },
          {
            at: 1_200,
            taskId: "writer",
            decision: "stop",
            reasons: "Mother agent could not give a valid recovery decision. Choose a model and resume the failed nodes.",
          },
          { at: 1_300, kind: "replan", decision: "invalid", summary: "Ignored her answer — her answer was not JSON" },
        ],
      },
    }),
  ]);
  assert.equal(
    trace.latestDecision?.summary,
    "stop: Mother agent could not give a valid recovery decision. Choose a model and resume the failed nodes.",
  );
  assert.equal(trace.latestDecision?.count, 1);
});

test("Mother cancellation is skipped work and her latest decision is one concise course correction", () => {
  const cancelled = writer({
    status: "cancelled",
    cancelledBy: "mother",
    result: null,
    assignedThreadId: "writer-chat",
  });
  const trace = soleTrace([
    run([cancelled], {
      status: "succeeded",
      mother: {
        decisions: [
          { at: 1_100, decision: "retry", reasons: "first route failed" },
          { at: 1_900, kind: "replan", summary: "Cancelled the duplicate writer and kept the narrower patch." },
        ],
      },
    }),
  ]);
  const lane = trace.lanes[0]!;
  assert.equal(lane.status, "skipped");
  assert.equal(lane.checkpoints[1]!.state, "skipped");
  assert.equal(trace.latestDecision?.summary, "Cancelled the duplicate writer and kept the narrower patch.");
  assert.equal(trace.latestDecision?.count, 2);
  assert.equal(trace.indicators.done, 1, "work the Mother intentionally cancelled is settled, not attention");
});
