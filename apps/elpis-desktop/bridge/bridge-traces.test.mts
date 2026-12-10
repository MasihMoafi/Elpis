// The Traces route and client projection use the same workflow records History owns: native graph discovery comes from
// the shared chat list, and close-together page refreshes share one read instead of paging again.
import { strict as assert } from "node:assert";
import { EventEmitter } from "node:events";
import { mock, test } from "node:test";
import { fixture, required, ROOT, CHILD } from "./bridge.fixtures.mts";
import type { FixtureGraph } from "./bridge.fixtures.mts";
import { handleWorkflowRoutes } from "./server-workflows.mts";

test("the client projects native work graphs discovered through the shared thread list", async () => {
  const f = fixture();
  const child = required(f.threads.get(CHILD));
  child.source = { subAgent: { other: `work_graph:graph-1:patch` } };
  f.workflowRecords.push({
    id: "graph-1",
    rootThreadId: ROOT,
    name: "Native repair",
    status: "succeeded",
    tasks: [
      {
        id: "patch",
        title: "Patch parser",
        kind: "implement",
        status: "succeeded",
        dependencies: [],
        assignedThreadId: CHILD,
        result: { summary: "Parser patch is in place.", changed_files: ["src/parser.rs"], checks: ["cargo test parser"] },
        evidence: ["cargo test parser: 12 passed"],
      },
    ],
  } as FixtureGraph);
  try {
    await f.client.initialize();
    const result = await f.client.traces();
    assert.equal(result.data.length, 1);
    assert.equal(result.data[0]!.origin, "work-graph");
    assert.equal(result.data[0]!.lanes[0]!.threadId, CHILD);
    assert.deepEqual(
      result.data[0]!.lanes[0]!.checkpoints.map(point => point.id),
      ["brief", "work", "result", "check"],
    );
    assert.equal(typeof result.generatedAt, "number");
  } finally {
    f.client.close();
  }
});

const traceOf = async (client: object) => {
  let output = "";
  const response = { writeHead() {}, end(value: string) { output = value; } };
  const handled = await handleWorkflowRoutes(
    { client, mother: { sessionLinks: () => ({ enabled: false, tickets: [] }), list: async (threads: unknown[]) => threads } } as never,
    {} as never,
    response as never,
    new URL("http://localhost/api/traces"),
    "GET",
  );
  assert.equal(handled, true);
  return JSON.parse(output);
};

test("the Traces route passes the paged chat list to the projection and shares close-together reads", async () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  try {
    let listReads = 0,
      traceReads = 0;
    const client = Object.assign(new EventEmitter(), {
      listThreads: async () => {
        listReads++;
        return { data: [{ id: "root" }, { id: "agent", parentThreadId: "root" }], nextCursor: null };
      },
      traces: async (options: { threads?: { id: string }[] }) => {
        traceReads++;
        assert.deepEqual(options.threads?.map(thread => thread.id), ["root", "agent"]);
        return { data: [], generatedAt: Date.now() };
      },
    });
    assert.deepEqual(await traceOf(client), { data: [], generatedAt: 1_000_000 });
    await traceOf(client);
    assert.equal(listReads, 1, "the second close refresh reuses the paged chat list");
    assert.equal(traceReads, 1, "the second close refresh reuses the trace read");
    mock.timers.tick(1_600);
    await traceOf(client);
    assert.equal(traceReads, 2, "the next real poll reads fresh records");
    assert.equal(listReads, 1, "the unchanged chat list itself is still shared for fifteen seconds");
  } finally {
    mock.timers.reset();
  }
});
