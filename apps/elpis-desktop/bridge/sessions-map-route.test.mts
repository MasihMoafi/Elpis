import { strict as assert } from "node:assert";
import { EventEmitter } from "node:events";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { mock, test } from "node:test";
import { followChats, handleWorkflowRoutes } from "./server-workflows.mts";
import type { SessionsGraph } from "../lib/sessions-map.ts";
import { startDesktopServer } from "./server.mts";
import { createTestTempDir, removeTestTempDir } from "../tests/temp-root.cts";

const mother = {
  sessionLinks: () => ({ enabled: true, threadId: "router", tickets: [{ title: "Ticket", threadId: "worker" }] }),
  list: async (threads: unknown[]) => threads,
};
const mapOf = async (client: object, query = "", home?: string) => {
  let output = "";
  const response = { writeHead() {}, end(value: string) { output = value; } };
  const handled = await handleWorkflowRoutes(
    { client, mother, options: home ? { elpisHome: home } : undefined } as never, {} as never, response as never, new URL(`http://localhost/api/sessions-map${query}`), "GET",
  );
  assert.equal(handled, true);
  return JSON.parse(output);
};

test("sessions map route joins owner records and excludes unrelated chats by default", async () => {
  const client = Object.assign(new EventEmitter(), {
    listThreads: async () => ({ data: [
      { id: "router" }, { id: "worker" }, { id: "chat" },
      { id: "agent", parentThreadId: "chat" }, { id: "other" },
    ], nextCursor: null }),
    workflowHistory: async () => ({ data: [{ id: "run", rootThreadId: "chat", status: "running" }] }),
  });
  const graph = await mapOf(client);
  assert(graph.edges.some((edge: { source: string; target: string }) => edge.source === "thread:router" && edge.target === "thread:worker"));
  assert(graph.edges.some((edge: { source: string; target: string }) => edge.source === "thread:chat" && edge.target === "thread:agent"));
  assert(!graph.edges.some((edge: { source: string }) => edge.source === "workflow:run"), "sharing a root does not imply membership");
  assert(!graph.nodes.some((node: { threadId?: string }) => node.threadId === "other"));
  assert((await mapOf(client, "?all=1")).nodes.some((node: { threadId?: string }) => node.threadId === "other"));
});

test("overlapping pages and a repeated cursor keep one current record for each agent", async () => {
  let olderRead = false;
  const client = Object.assign(new EventEmitter(), {
    listThreads: async ({ cursor }: { cursor?: string }) => {
      if (!cursor) return { data: [
        { id: "lead", parentThreadId: "project", name: "Review", status: { type: "idle" }, updatedAt: 20 },
      ], nextCursor: "older" };
      assert.equal(cursor, "older");
      assert.equal(olderRead, false, "do not request the same page twice");
      olderRead = true;
      return { data: [
        { id: "project" }, { id: "other" },
        { id: "lead", parentThreadId: "other", name: "Old name", status: { type: "active" }, updatedAt: 10 },
        { id: "leaf", parentThreadId: "lead", name: "Inspect imports" },
      ], nextCursor: "older" };
    },
    workflowHistory: async () => ({ data: [] }),
  });
  followChats(client as never);
  client.emit("event", { type: "message", data: { method: "thread/started", params: {
    thread: { id: "lead", parentThreadId: "project", name: "Starting", status: { type: "active" } },
  } } });
  const graph: SessionsGraph = await mapOf(client);
  assert.equal(graph.nodes.length, 3);
  assert.deepEqual(graph.edges, [
    { source: "thread:project", target: "thread:lead" },
    { source: "thread:lead", target: "thread:leaf" },
  ]);
  const lead = graph.nodes.find(node => node.threadId === "lead");
  assert.equal(lead?.title, "Review");
  assert.equal(lead?.state, "idle");
  assert.equal(lead?.updatedAt, 20);
});

test("live agents hide kickoff text and leave the Map when closed, archived or deleted", async () => {
  const client = Object.assign(new EventEmitter(), {
    listThreads: async () => ({ data: [{ id: "project" }], nextCursor: null }),
    workflowHistory: async () => ({ data: [] }),
  });
  followChats(client as never);
  const message = (method: string, params: object) => client.emit("event", { type: "message", data: { method, params } });
  for (const id of ["visible", "closed", "archived", "deleted"]) {
    message("thread/started", { thread: {
      id, parentThreadId: "project", agentNickname: "Ada", name: "PRIVATE_KICKOFF", preview: "PRIVATE_KICKOFF",
    } });
    if (id !== "visible") message(`thread/${id}`, { threadId: id });
  }
  const graph: SessionsGraph = await mapOf(client);
  assert.deepEqual(graph.nodes.map(node => node.threadId), ["project", "visible"]);
  assert.equal(graph.nodes.find(node => node.threadId === "visible")?.title, "Ada");
  assert.doesNotMatch(JSON.stringify(graph), /PRIVATE_KICKOFF/);
});

test("the Map keeps a burst of previewless agents and their teams until the chat list catches up", async () => {
  const client = Object.assign(new EventEmitter(), {
    listThreads: async () => ({ data: [{ id: "project" }], nextCursor: null }),
    workflowHistory: async () => ({ data: [] }),
  });
  followChats(client as never);
  const start = (thread: object) => client.emit("event", {
    type: "message", data: { method: "thread/started", params: { thread: { preview: "", status: { type: "idle" }, ...thread } } },
  });
  start({ id: "unused" });
  const expected = new Map<string, string>();
  for (let i = 0; i < 203; i++) {
    const id = `lead-${i}`;
    start({ id, parentThreadId: "project", agentNickname: `Reviewer ${i}` });
    expected.set(`thread:${id}`, "thread:project");
    if (i >= 5) continue;
    for (let j = 0; j < 9; j++) {
      const child = `leaf-${i}-${j}`;
      const spawn = { parent_thread_id: id, agent_path: `/root/lead_${i}/check_${j}` };
      start({ id: child, source: { subagent: { thread_spawn: spawn } } });
      expected.set(`thread:${child}`, `thread:${id}`);
    }
  }
  const graph: SessionsGraph = await mapOf(client, "?all=1");
  assert.equal(graph.nodes.length, 249);
  assert.equal(graph.edges.length, expected.size);
  assert.deepEqual(new Map(graph.edges.map(({ source, target }) => [target, source])), expected);
  assert.equal(graph.nodes.find(node => node.threadId === "lead-0")?.title, "Reviewer 0");
  assert.equal(graph.nodes.find(node => node.threadId === "leaf-0-0")?.state, "idle");
  assert(!graph.nodes.some(node => node.threadId === "unused"));
});

// W1: an older run that recorded no root chat was dropped by the route, so it and its agents were missing from the Map.
test("a workflow run with no recorded root chat is its own group; a run with one stays joined to it", async () => {
  const client = Object.assign(new EventEmitter(), {
    listThreads: async () => ({ data: [{ id: "chat" }, { id: "joined" }, { id: "alone" }], nextCursor: null }),
    workflowHistory: async () => ({ data: [
      { id: "old", name: "Manual review", status: "succeeded", tasks: [{ title: "Read", assignedThreadId: "alone" }] },
      { id: "new", name: "Count", rootThreadId: "chat", status: "succeeded", tasks: [{ title: "Do", assignedThreadId: "joined" }] },
      { id: "empty", name: "Nothing listed", status: "succeeded", tasks: [{ title: "Gone", assignedThreadId: "deleted" }] },
    ] }),
  });
  const graph = await mapOf(client);
  const node = (id: string) => graph.nodes.find((item: { id: string }) => item.id === id);
  const edge = (source: string, target: string) =>
    graph.edges.some((item: { source: string; target: string }) => item.source === source && item.target === target);
  assert.equal(node("workflow:old")?.title, "Manual review");
  assert.equal(node("workflow:old")?.threadId, undefined, "a run without its chat opens nothing it cannot prove");
  assert.equal(node("thread:alone")?.title, "Read");
  assert(edge("workflow:old", "thread:alone"), "the run's agent is joined to the run");
  assert(!graph.edges.some((item: { target: string }) => item.target === "workflow:old"), "the run is joined to nothing");
  assert.equal(node("workflow:new")?.threadId, "chat");
  assert(edge("workflow:new", "thread:joined"));
  assert.equal(node("workflow:empty"), undefined, "a finished run with nothing to open is not a card");
});

// W8: with the Map open the bridge paged every chat each 5 s. Over 15 s of no change it pages the list once; a chat
// that starts working is read again at once, so the Map's next refresh (within 5 s) shows it working.
test("the open Map pages the chat list once in 15 s unless a chat changed", async () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  try {
    let reads = 0,
      status = "idle";
    const client = Object.assign(new EventEmitter(), {
      listThreads: async ({ cursor }: { cursor?: string }) => {
        reads++;
        return cursor
          ? { data: [{ id: "agent", parentThreadId: "chat" }], nextCursor: null }
          : { data: [{ id: "chat", name: "Fix login", status: { type: status } }], nextCursor: "page-2" };
      },
      workflowHistory: async () => ({ data: [] }),
    });
    const chatState = async () =>
      (await mapOf(client)).nodes.find((node: { threadId?: string }) => node.threadId === "chat")?.state;
    assert.equal(await chatState(), "idle");
    assert.equal(reads, 2, "the first reading pages the whole list");
    for (const step of [5_000, 5_000, 4_900]) {
      mock.timers.tick(step);
      assert.equal(await chatState(), "idle");
    }
    assert.equal(reads, 2, "14.9 s of refreshes with no change: one full read");

    status = "active";
    client.emit("event", { type: "message", data: { method: "thread/status/changed", params: { threadId: "chat" } } });
    mock.timers.tick(2_000);
    assert.equal(await chatState(), "working", "a chat that starts working shows at the next refresh");
    assert.equal(reads, 4);

    // A notice about something else (a streamed delta) is no reason to page again; 15 s is the longest a list is kept.
    client.emit("event", { type: "message", data: { method: "item/agentMessage/delta", params: { threadId: "chat" } } });
    mock.timers.tick(5_000);
    await chatState();
    assert.equal(reads, 4);
    mock.timers.tick(10_000);
    await chatState();
    assert.equal(reads, 6, "after 15 s the list is paged again");
  } finally {
    mock.timers.reset();
  }
});

// W2 (12 Nov, his real app): the engine lists a chat only once its first turn has written its record, so a brand-new
// chat was missing from the Map while it worked and appeared 14 s later as idle. The bridge hears it start and work.
test("a new chat the list does not hold yet is on the Map with its live state, and nothing is paged for it", async () => {
  mock.timers.enable({ apis: ["Date"], now: 2_000_000 });
  try {
    let reads = 0,
      recorded = false;
    const client = Object.assign(new EventEmitter(), {
      listThreads: async () => {
        reads++;
        const old = [{ id: "router" }, { id: "chat", name: "Older chat" }];
        return { data: recorded ? [...old, { id: "plain", name: "Plain", status: { type: "idle" } },
          { id: "worker", status: { type: "idle" } }] : old, nextCursor: null };
      },
      workflowHistory: async () => ({ data: [] }),
    });
    const message = (method: string, params: object) => client.emit("event", { type: "message", data: { method, params } });
    const node = async (threadId: string, query = "") =>
      (await mapOf(client, query)).nodes.find((item: { threadId?: string }) => item.threadId === threadId);
    assert.equal(await node("plain", "?all=1"), undefined);

    // Created, never given a message: it does not have to appear, and does not.
    message("thread/started", { thread: { id: "empty", status: { type: "idle" } } });
    for (const id of ["plain", "worker"]) {
      message("thread/started", { thread: { id, name: id === "plain" ? "Plain" : null, status: { type: "idle" } } });
      message("thread/status/changed", { threadId: id, status: { type: "active", activeFlags: [] } });
      message("turn/started", { threadId: id, turn: { id: "t1", status: "inProgress" } });
    }
    mock.timers.tick(2_000);
    assert.equal((await node("plain", "?all=1"))?.state, "working", "a plain chat shows working in Show all chats");
    assert.equal((await node("worker"))?.state, "working", "the router's new worker shows working by default");
    assert.equal((await node("worker"))?.title, "Ticket");
    assert.equal(await node("empty", "?all=1"), undefined, "a chat that never got a message stays off the Map");
    assert.equal(await node("plain"), undefined, "the default view still leaves plain chats out");
    const pagedWhileWorking = reads;

    // The turn ends before the engine's list holds the chat: its end state shows.
    message("turn/completed", { threadId: "plain", turn: { id: "t1", status: "failed" } });
    message("thread/status/changed", { threadId: "plain", status: { type: "systemError" } });
    mock.timers.tick(2_000);
    assert.equal((await node("plain", "?all=1"))?.state, "failed");
    // Then the list holds both; the listed record wins.
    recorded = true;
    message("thread/status/changed", { threadId: "worker", status: { type: "idle" } });
    mock.timers.tick(2_000);
    assert.equal((await node("plain", "?all=1"))?.state, "idle");
    assert.equal((await node("worker"))?.state, "idle");
    assert(reads <= pagedWhileWorking + 4, "only the events that already re-page the list cause reads");
  } finally {
    mock.timers.reset();
  }
});

// W2, his usual order: he asks Elpis for work (a worker chat starts), then opens the Map. Chats were followed only from
// the Map's first read, so that worker was missing for its whole first turn.
test("a chat that started working before the Map was first read is on the Map as working on that first read", async t => {
  const home = createTestTempDir(path.join(os.tmpdir(), "sessions-map-route-"));
  const client = Object.assign(new EventEmitter(), {
    close() {},
    listThreads: async () => ({ data: [], nextCursor: null }),
    workflowHistory: async () => ({ data: [] }),
  });
  const app = await startDesktopServer({ client, elpisHome: home, trashFile: path.join(home, "trash.json") });
  t.after(async () => {
    await app.close();
    removeTestTempDir(home);
  });
  const message = (method: string, params: object) => client.emit("event", { type: "message", data: { method, params } });
  message("thread/started", { thread: { id: "early", name: "Early", status: { type: "idle" } } });
  message("thread/status/changed", { threadId: "early", status: { type: "active", activeFlags: [] } });

  const launch = new URL(app.url);
  const session = await fetch(launch.origin + "/api/session", {
    method: "POST",
    headers: { Origin: launch.origin, "Content-Type": "application/json" },
    body: JSON.stringify({ token: launch.hash.slice(7) }),
  });
  const cookie = session.headers.get("set-cookie")!.split(";")[0]!;
  const response = await fetch(launch.origin + "/api/sessions-map?all=1", { headers: { Origin: launch.origin, Cookie: cookie } });
  const graph = await response.json();
  const node = graph.nodes.find((item: { threadId?: string }) => item.threadId === "early");
  assert.equal(node?.state, "working");
});

test("message history survives restart and ignores delegation, failed sends and uncorroborated commands", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const { messagePage } = await import("./roadmap-messages.mts");
  const home = createTestTempDir(path.join(os.tmpdir(), "roadmap-"));
  t.after(() => removeTestTempDir(home));
  const db = new DatabaseSync(path.join(home, "thread_history_1.sqlite"));
  db.exec("CREATE TABLE thread_items(thread_id,turn_id,item_id,item_type,item_json,created_at_ms,started_at_ms,completed_at_ms)");
  const insert = db.prepare("INSERT INTO thread_items VALUES(?,?,?,?,?,?,?,?)");
  const from = "12345678-0000-7000-8000-0123456789ab", to = "12345678-0000-7000-8000-0123456789ac";
  const send = { type: "collabAgentToolCall", senderThreadId: from, receiverThreadIds: [to], prompt: "Check the build", status: "completed" };
  for (const [tool, status] of [["sendMessage", "completed"], ["spawnAgent", "completed"], ["sendInput", "failed"]] as const)
    insert.run(from, "turn", tool, send.type, JSON.stringify({ ...send, tool, status }), 1, 1, 2);
  const command = "const c=await DesktopClient.connect();await c.steer('" + to + "',{text:\"Ready?\"})";
  const item = { type: "commandExecution", command, status: "completed", aggregatedOutput: 'sent [ "turnId" ]' };
  insert.run(from, "other-turn", "call", item.type, JSON.stringify(item), 5, 5, 7);
  const receipt = (at: number, text: string) => insert.run(to, "turn2", "item" + at, "userMessage", JSON.stringify({ content: [{ text }] }), at, at, at);
  receipt(3, "Ready?");
  receipt(6, "Different message");
  const first = await messagePage(home);
  assert.deepEqual(first.messages, [{ from, to, at: 1, text: send.prompt, item: "sendMessage", turn: "turn", source: "sendMessage" }]);
  receipt(7, "Ready?");
  db.close();
  const after = await messagePage(home);
  assert.equal(after.messages.length, 2);
  assert.deepEqual(after.messages[0], { from, to, at: 7, text: "Ready?", item: "call", turn: "other-turn", source: "steer",
    receipt: { turn: "turn2", item: "item7" } });
  assert.deepEqual(await messagePage(home), after);
});

test("a cold Map restores previewless families through the engine, including grandchildren and later pages", async t => {
  const home = createTestTempDir(path.join(os.tmpdir(), "map-history-"));
  t.after(() => removeTestTempDir(home));
  const db = new DatabaseSync(path.join(home, "state_5.sqlite"));
  try {
    db.exec(`
      CREATE TABLE threads(id TEXT PRIMARY KEY, archived INTEGER);
      CREATE TABLE thread_spawn_edges(parent_thread_id TEXT, child_thread_id TEXT);
      INSERT INTO threads VALUES ('root',0),('lead',0),('child',0),('other',0),('saved',0),('gone',1),
        ('hidden',0),('private',0),('blocked',0),('unavailable',0);
      INSERT INTO thread_spawn_edges VALUES ('root','lead'),('lead','child'),('other','saved'),
        ('other','gone'),('hidden','private'),('blocked','unavailable');
    `);
  } finally { db.close(); }
  const calls: string[] = [];
  const client = Object.assign(new EventEmitter(), {
    listThreads: async ({ ancestorThreadId: id, cursor }: { ancestorThreadId?: string; cursor?: string }) => {
      if (!id) return { data: [{ id: "root" }, { id: "other" }, { id: "saved", parentThreadId: "other" }, { id: "blocked" }] };
      calls.push(id + (cursor ?? ""));
      if (id === "blocked") throw new Error("unavailable");
      if (!cursor) return { data: [{ id: "lead", parentThreadId: "root" }], nextCursor: "next" };
      return { data: [{ id: "child", parentThreadId: "lead" }], nextCursor: "next" };
    },
    workflowHistory: async () => ({ data: [] }),
  });
  const result: SessionsGraph = await mapOf(client, "", home);
  assert.deepEqual(calls.sort(), ["blocked", "root", "rootnext"]);
  assert.deepEqual(result.edges.map(edge => edge.source + "/" + edge.target).sort(),
    ["thread:lead/thread:child", "thread:other/thread:saved", "thread:root/thread:lead"]);
  await mapOf(client, "?all=1", home);
  assert.equal(calls.length, 3, "the two views share the same reading");
});

test("Map pairs actual sibling receipts, keeps reports separate and never exposes sealed text", async t => {
  const { writeFileSync, mkdirSync } = await import("node:fs");
  const { messagePage, siblingDetails } = await import("./roadmap-messages.mts");
  const home = createTestTempDir(path.join(os.tmpdir(), "map-pair-"));
  t.after(() => removeTestTempDir(home));
  mkdirSync(path.join(home, "sessions"));
  const state = new DatabaseSync(path.join(home, "state_5.sqlite"));
  state.exec("CREATE TABLE threads(id,name,archived,agent_nickname,agent_path,rollout_path); CREATE TABLE thread_spawn_edges(parent_thread_id,child_thread_id)");
  const history = new DatabaseSync(path.join(home, "thread_history_1.sqlite"));
  history.exec("CREATE TABLE thread_items(thread_id,turn_id,item_id,item_type,item_json,created_at_ms,started_at_ms,completed_at_ms,rollout_ordinal)");
  const a = "11111111-1111-4111-8111-111111111111", b = "22222222-2222-4222-8222-222222222222";
  const root = "33333333-3333-4333-8333-333333333333";
  const file = (id: string) => path.join(home, "sessions", "rollout-sample-" + id + ".jsonl");
  const when = (ms: number) => new Date(ms).toISOString();
  const entry = (ms: number, payload: object) => JSON.stringify({ type: "response_item", timestamp: when(ms), payload });
  const call = (ms: number, id: string, target: string, message: string) => entry(ms, {
    type: "function_call", call_id: id, name: "send_message", arguments: JSON.stringify({ target, message }),
  });
  const note = (ms: number, author: string, recipient: string, body: object) => entry(ms, {
    type: "agent_message", author, recipient, content: [{ type: "input_text", text: "Message Type: MESSAGE\n" }, body],
  });
  const add = state.prepare("INSERT INTO threads VALUES(?,?,0,?,?,?)");
  add.run(root, "Publish", null, "/root", "");
  for (const [id, route] of [[a, "/root/check"], [b, "/root/write"]] as const) {
    add.run(id, null, route.slice(6), route, file(id));
    state.prepare("INSERT INTO thread_spawn_edges VALUES(?,?)").run(root, id);
  }
  const header = (id: string, agent_path: string) => JSON.stringify({
    type: "session_meta", payload: { id, agent_path, parent_thread_id: root },
  });
  const sealed = "opaque-value-must-stay-private";
  const readable = "I restored the example.";
  const check = "/root/check", write = "/root/write";
  writeFileSync(file(a), [header(a, check), call(1000, "one", write, sealed),
    note(3300, write, check, { type: "input_text", text: readable }), call(4000, "lost", write, "unconfirmed-only")].join("\n"));
  writeFileSync(file(b), [header(b, write), note(1100, check, write, { type: "encrypted_content", encrypted_content: sealed }),
    call(3000, "two", check, readable), note(4200, "/root/other", write, { type: "input_text", text: "unconfirmed-only" })].join("\n"));
  const put = history.prepare("INSERT INTO thread_items VALUES(?,?,?,?,?,?,?,?,?)");
  const send = (id: string, from: string, to: string, route: string, at: number) =>
    put.run(from, "turn", id, "subAgentActivity", JSON.stringify({ type: "subAgentActivity", kind: "interacted", id,
      agentThreadId: to, agentPath: route }), at, at, at, at);
  send("one", a, b, write, 1000);
  send("two", b, a, check, 3000);
  send("lost", a, b, write, 4000);
  send("parent", a, root, "/root", 4100);
  send("wrong-path", b, a, "/root/other", 4200);
  for (const [turn, phase] of [["turn", "commentary"], ["turn", "analysis"], ["later-turn", "final_answer"]]) {
    const value = { type: "agentMessage", phase, text: phase === "commentary" ? "Example checked." : "private or unrelated" };
    put.run(a, turn!, "status-" + phase, value.type, JSON.stringify(value), 1200, 1200, 1200, 1200);
  }
  history.close();
  t.after(() => state.close());
  const page = await messagePage(home);
  assert.deepEqual(page.messages.map(m => m.item), ["lost", "two", "one"]);
  const received = await siblingDetails(home, b, a);
  assert.deepEqual(received.messages, [
    { from: a, item: "one", sent: 1000, delivered: 1100, encrypted: true },
    { from: b, item: "two", sent: 3000, delivered: 3300, text: readable },
    { from: a, item: "lost", sent: 4000 },
  ]);
  assert.deepEqual(received.reports.map(r => r.text), ["Example checked."]);
  assert.doesNotMatch(JSON.stringify([page, received]), /opaque-value|unconfirmed-only|private or unrelated|rollout-sample/);
  state.prepare("UPDATE threads SET archived=1 WHERE id=?").run(a);
  assert.deepEqual((await messagePage(home)).messages, []);
  assert.deepEqual(await siblingDetails(home, a, b), { messages: [], reports: [] });
});
