import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { startDesktopServer } from "./server.mts";
import { required, ROOT, CHILD, CREATED, FORK, MODEL, fixture } from "./bridge.fixtures.mts";
import type { ApprovalEvent } from "./bridge.fixtures.mts";

async function session(t: import("node:test").TestContext, client: ReturnType<typeof fixture>["client"]) {
  const app = await startDesktopServer({ client });
  t.after(() => app.close());
  const url = new URL(app.url),
    origin = url.origin;
  const token = new URLSearchParams(url.hash.slice(1)).get("token");
  const auth = await fetch(origin + "/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ token }),
  });
  assert.equal(auth.status, 200);
  const cookie = required(required(auth.headers.get("set-cookie")).split(";")[0]);
  return { origin, cookie };
}

test("Stop reaches the named turn during a pending rename in this chat or another chat", async t => {
  const { client, socket, threads } = fixture();
  await client.initialize();
  required(threads.get(ROOT)).status = { type: "active" };
  const { origin, cookie } = await session(t, client);
  const post = (id: string, operation: string, body: object) => fetch(origin + `/api/threads/${id}/${operation}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  const send = socket.send;
  const rename = Promise.withResolvers<string>();
  socket.send = raw => {
    const request = JSON.parse(raw);
    if (request.method === "thread/name/set") return rename.resolve(raw);
    if (request.method === "turn/interrupt" && request.params.turnId === "finished-turn") {
      socket.sent.push(request);
      queueMicrotask(() => socket.emit("message", JSON.stringify({
        id: request.id, error: { code: -32600, message: "expected active turn id original-turn" },
      })));
      return;
    }
    send(raw);
  };
  const saving = post(ROOT, "rename", { name: "Revised title" });
  const held = await Promise.race([rename.promise, saving.then(() => assert.fail("Rename never reached the engine"))]);
  const beforeStop = socket.sent.length;
  try {
    assert.equal((await post(ROOT, "interrupt", { turnId: " " })).status, 400);
    assert.equal((await post(ROOT, "interrupt", { turnId: "finished-turn" })).ok, false);
    assert.equal(required(threads.get(ROOT)).status.type, "active", "a refused stale Stop leaves the successor running");
    assert.equal((await post(CHILD, "interrupt", { turnId: "child-turn" })).status, 200);
    assert.equal((await post(ROOT, "interrupt", { turnId: "original-turn" })).status, 200);
    assert.deepEqual(socket.sent.filter(row => row.method === "turn/interrupt").map(row => row.params), [
      { threadId: ROOT, turnId: "finished-turn" },
      { threadId: CHILD, turnId: "child-turn" },
      { threadId: ROOT, turnId: "original-turn" },
    ]);
    assert.ok(!socket.sent.slice(beforeStop).some(row => row.method === "thread/turns/list"), "a named Stop never looks for a replacement");
  } finally {
    send(held);
    await saving;
  }
  assert.equal((await saving).status, 200);
  assert.equal(required(threads.get(ROOT)).name, "Revised title");
});

test("Stop without a turn ID discovers the turn only after this chat's pending start", async t => {
  const { client, socket, threads } = fixture();
  t.after(() => client.close());
  await client.initialize();
  const send = socket.send;
  const start = Promise.withResolvers<string>();
  socket.send = raw => {
    if (JSON.parse(raw).method === "turn/start") start.resolve(raw);
    else send(raw);
  };
  const sending = client.send(ROOT, { text: "Begin" });
  const held = await Promise.race([start.promise, sending.then(() => assert.fail("Start never reached the engine"))]);
  const beforeStop = socket.sent.length;
  const stopping = client.interrupt(ROOT, {});
  await Promise.race([stopping.then(() => assert.fail("Stop finished before the pending start")), new Promise<void>(resolve => setImmediate(resolve))]);
  assert.ok(!socket.sent.slice(beforeStop).some(row => row.method === "thread/turns/list" || row.method === "turn/interrupt"));
  required(threads.get(ROOT)).status = { type: "active" };
  socket.emit("message", JSON.stringify({
    id: JSON.parse(held).id, result: { turn: { id: "running-turn", status: "inProgress", items: [] } },
  }));
  await Promise.all([sending, stopping]);
  assert.deepEqual(socket.sent.filter(row => row.method === "turn/interrupt").map(row => row.params), [
    { threadId: ROOT, turnId: "running-turn" },
  ]);
});

test("a message to a chat the app wrongly thinks busy is delivered, not refused as unavailable (A58)", async () => {
  const { client, socket } = fixture();
  await client.initialize();
  await client.models();
  await client.createThread({ model: MODEL });
  // As the engine: a steer naming any turn but the running one is refused.
  const send = socket.send;
  let running: string | null = null;
  socket.send = raw => {
    const request = JSON.parse(raw);
    const refusal =
      request.params?.input?.[0]?.text === "Review this"
        ? "active turn uses a different output schema"
        : request.params?.expectedTurnId === running
          ? null
          : running
            ? `expected active turn id \`${request.params?.expectedTurnId}\` but found \`${running}\``
            : "no active turn to steer";
    if (request.method !== "turn/steer" || !refusal) return send(raw);
    socket.sent.push(request);
    queueMicrotask(() =>
      socket.emit("message", JSON.stringify({ id: request.id, error: { code: -32600, message: refusal } })),
    );
  };
  // The turn the app saw has finished: the message starts a new turn.
  const restarted = await client.steer(CREATED, { text: "Are you there?", expectedTurnId: "finished-turn", effort: "high" });
  assert.ok(
    restarted &&
      typeof restarted === "object" &&
      "turn" in restarted &&
      restarted.turn &&
      typeof restarted.turn === "object" &&
      "id" in restarted.turn,
  );
  assert.equal(restarted.turn.id, "new-turn");
  assert.equal(socket.sent.findLast(row => row.method === "turn/start")?.params?.effort, "high");
  assert.equal(socket.sent.findLast(row => row.method === "turn/steer")?.params?.effort, undefined);
  assert.equal(
    required(required(required(required(socket.sent.findLast(row => row.method === "turn/start")).params).input)[0])
      .text,
    "Are you there?",
  );
  // Another turn replaced it: the message joins the running turn instead.
  running = "running-turn";
  const steered = await client.steer(CREATED, { text: "Also this", expectedTurnId: "new-turn" });
  assert.ok(steered && typeof steered === "object" && "turnId" in steered);
  assert.equal(steered.turnId, "running-turn");
  assert.equal(socket.sent.filter(row => row.method === "turn/start").length, 1);
  // Any other refusal keeps the engine's reason instead of a bare code.
  await assert.rejects(
    client.steer(CREATED, { text: "Review this", expectedTurnId: "running-turn" }),
    /different output schema/,
  );
});

test("a message steered into a compaction is handed back for the queue, not refused or sent as a new turn", async () => {
  const { client, socket } = fixture();
  await client.initialize();
  await client.models();
  await client.createThread({ model: MODEL });
  // As the engine (codex-rs app-server turn_processor.rs): a compact turn cannot be steered.
  const send = socket.send;
  socket.send = raw => {
    const request = JSON.parse(raw);
    if (request.method !== "turn/steer") return send(raw);
    socket.sent.push(request);
    queueMicrotask(() =>
      socket.emit(
        "message",
        JSON.stringify({ id: request.id, error: { code: -32600, message: "cannot steer a compact turn" } }),
      ),
    );
  };
  assert.deepEqual(await client.steer(CREATED, { text: "After compacting", expectedTurnId: "compact-turn" }), {
    compacting: true,
  });
  assert.equal(
    socket.sent.filter(row => row.method === "turn/start").length,
    0,
    "nothing starts beside the compaction",
  );
  assert.equal(socket.sent.filter(row => row.method === "thread/turns/list").length, 0);
  // A review turn still says why it refuses.
  socket.send = raw => {
    const request = JSON.parse(raw);
    if (request.method !== "turn/steer") return send(raw);
    socket.sent.push(request);
    queueMicrotask(() =>
      socket.emit(
        "message",
        JSON.stringify({ id: request.id, error: { code: -32600, message: "cannot steer a review turn" } }),
      ),
    );
  };
  await assert.rejects(
    client.steer(CREATED, { text: "Review this", expectedTurnId: "review-turn" }),
    /cannot steer a review turn/,
  );
});

test("approvals are only forwarded for owned roots and only accept exact offered decisions, including amendments", async () => {
  const { client, socket } = fixture();
  await client.initialize();
  await client.createThread({});
  const events: ApprovalEvent[] = [];
  client.on("event", event => events.push(event));
  const always = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["git", "diff"] } };
  const approval = (threadId: string) => ({
    id: "approval-native",
    method: "item/commandExecution/requestApproval",
    params: { threadId, turnId: "turn1", command: "echo hello", availableDecisions: ["accept", always, "decline"] },
  });
  socket.emit("message", JSON.stringify(approval(ROOT)));
  assert.equal(events.length, 0);
  socket.emit("message", JSON.stringify(approval(CREATED)));
  const first = required(events[0]);
  assert.ok(first.type === "approval");
  const visible = first.data;
  assert.equal(visible.wireId, undefined);
  assert.throws(() => client.answerApproval(visible.id, { decision: "rm -rf" }), /Unsupported/);
  assert.throws(() => client.answerApproval(visible.id, { decision: "acceptForSession" }), /not offered/);
  assert.throws(
    () =>
      client.answerApproval(visible.id, {
        decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["rm"] } },
      }),
    /not offered/,
  );
  client.answerApproval(visible.id, { decision: always });
  assert.deepEqual(socket.sent.at(-1), { id: "approval-native", result: { decision: always } });
  assert.throws(() => client.answerApproval(visible.id, { decision: "accept" }), /no longer pending/);
  socket.emit(
    "message",
    JSON.stringify({ id: "future", method: "future/requestApproval", params: { threadId: CREATED } }),
  );
  assert.equal(required(required(socket.sent.at(-1)).error).code, -32601);
  // 10 Nov: a router tool call on the same engine was answered "unsupported" here, which failed the router's tool and
  // showed Masih an error. Only the connection that registered the tool answers it.
  const sent = socket.sent.length;
  socket.emit(
    "message",
    JSON.stringify({ id: "tool", method: "item/tool/call", params: { threadId: CREATED, tool: "x", arguments: {} } }),
  );
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(socket.sent.length, sent, "a dynamic tool call is left to its own connection");
  client.close();
});

test("worker approvals follow recorded ancestry and name the requester; resolved requests cannot reappear", async () => {
  const { client, socket, threads } = fixture();
  await client.initialize();
  await client.resume(ROOT, {});
  const grandchild = "00000000-0000-0000-0000-000000000005";
  threads.set(grandchild, {
    id: grandchild,
    name: "Review worker",
    parentThreadId: CHILD,
    source: { subAgent: { other: "work_graph:fixture:review" } },
    status: { type: "active" },
  });
  const events: ApprovalEvent[] = [];
  client.on("event", event => events.push(event));
  const request = (id: string, wire: string) =>
    socket.emit(
      "message",
      JSON.stringify({
        id: wire,
        method: "item/commandExecution/requestApproval",
        params: {
          threadId: id,
          turnId: "worker-turn",
          command: "inspect evidence",
          availableDecisions: ["accept", "decline"],
        },
      }),
    );
  request(grandchild, "worker-approval");
  await new Promise(resolve => setImmediate(resolve));
  const approval = events.find(event => event.type === "approval")?.data;
  assert.ok(approval, "owned-root descendant request must be visible");
  assert.equal(approval.ownerThreadId, ROOT);
  assert.equal(approval.thread.name, "Review worker");
  assert.equal(approval.params.threadId, grandchild);
  client.answerApproval(approval.id, { decision: "accept" });
  assert.deepEqual(socket.sent.at(-1), { id: "worker-approval", result: { decision: "accept" } });
  const unrelated = "00000000-0000-0000-0000-000000000006";
  threads.set(unrelated, { id: unrelated, name: "Unrelated root", status: { type: "active" } });
  request(unrelated, "unrelated-approval");
  request(CHILD, "already-resolved");
  socket.emit(
    "message",
    JSON.stringify({ method: "serverRequest/resolved", params: { threadId: CHILD, requestId: "already-resolved" } }),
  );
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.filter(event => event.type === "approval").length, 1);
  assert.equal(client.pendingApprovals.length, 0);
  request(ROOT, "root-resolved-elsewhere");
  const last = required(events.filter(event => event.type === "approval").at(-1)).data;
  socket.emit(
    "message",
    JSON.stringify({
      method: "serverRequest/resolved",
      params: { threadId: ROOT, requestId: "root-resolved-elsewhere" },
    }),
  );
  assert.ok(events.some(event => event.type === "approvalResolved" && event.data.id === last.id));
  assert.equal(client.pendingApprovals.length, 0);
  client.close();
});

test("prompt index route pages the full thread and returns ordered, bounded prompt and reply previews", async t => {
  const prompt = (turnId: string, content: object[]) => ({
    turnId,
    item: { id: `u-${turnId}`, type: "userMessage", content },
  });
  const promptPages = {
    start: {
      data: [
        { turnId: "t5", item: { id: "reply-later", type: "agentMessage", text: "Later fifth answer" } },
        { turnId: "t5", item: { id: "reply", type: "agentMessage", text: "Fifth answer" } },
        prompt("t5", [{ type: "text", text: "Fifth prompt" }]),
        prompt("t4", [{ type: "text", text: "Fourth prompt" }]),
      ],
      nextCursor: "middle",
    },
    middle: {
      data: [
        {
          turnId: "t3",
          item: { id: "reply-3", type: "agentMessage", content: [{ type: "text", text: "Third answer" }] },
        },
        prompt("t3", [{ type: "text", text: "Third prompt" }]),
        { turnId: "t2", item: { id: "reply-2", type: "agentMessage", text: "B".repeat(700) } },
        prompt("t2", [{ type: "text", text: "Second prompt" }]),
      ],
      nextCursor: "oldest",
    },
    oldest: {
      data: [
        prompt("t1", [
          { type: "text", text: "A".repeat(240) },
          { type: "image", image: "not text" },
        ]),
      ],
      nextCursor: null,
    },
  };
  const { client, socket } = fixture({ promptPages });
  await client.initialize();
  const { origin, cookie } = await session(t, client);
  const route = `/api/threads/${ROOT}/prompts`;
  const response = await fetch(origin + route, { headers: { Cookie: cookie } });
  assert.equal(response.status, 200);
  const result: { data: { turnId: string; itemId: string; text: string; reply: string }[] } = await response.json();
  assert.deepEqual(
    result.data.map(row => row.turnId),
    ["t1", "t2", "t3", "t4", "t5"],
  );
  assert.deepEqual(
    result.data.map(row => row.itemId),
    ["u-t1", "u-t2", "u-t3", "u-t4", "u-t5"],
  );
  assert.equal(required(result.data[0]).text, "A".repeat(200));
  assert.deepEqual(
    result.data.slice(1).map(row => row.text),
    ["Second prompt", "Third prompt", "Fourth prompt", "Fifth prompt"],
  );
  assert.deepEqual(
    result.data.map(row => row.reply),
    ["", "B".repeat(600), "Third answer", "", "Fifth answer"],
  );
  assert.doesNotMatch(JSON.stringify(result), /not text/);
  assert.deepEqual(
    socket.sent.filter(row => row.method === "thread/items/list").map(row => required(row.params).cursor ?? null),
    [null, "middle", "oldest"],
  );
  assert.equal(
    (
      await fetch(origin + route, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
        body: "{}",
      })
    ).status,
    405,
  );
});

test("the prompt index keeps the original item ID when a turn spans pages of steering messages (A98)", async () => {
  const prompt = (itemId: string, text: string) => ({
    turnId: "long-turn",
    item: { id: itemId, type: "userMessage", content: [{ type: "text", text }] },
  });
  const { client, socket } = fixture({
    promptPages: {
      start: { data: [prompt("last-steer", "Later steering")], nextCursor: "middle" },
      middle: { data: [prompt("earlier-steer", "Earlier steering")], nextCursor: "oldest" },
      oldest: { data: [prompt("original", "The original prompt")], nextCursor: null },
    },
  });
  try {
    await client.initialize();
    const [first, second] = await Promise.all([client.readPrompts(ROOT), client.readPrompts(ROOT)]);
    assert.deepEqual(first, second);
    assert.deepEqual(first.data, [
      { turnId: "long-turn", itemId: "original", text: "The original prompt", reply: "" },
    ]);
    assert.equal(socket.sent.filter(row => row.method === "thread/read").length, 1, "read chat metadata once across all index pages");
    assert.equal(socket.sent.filter(row => row.method === "thread/items/list").length, 3, "concurrent readers share one scan");
    await client.readPrompts(ROOT);
    assert.equal(socket.sent.filter(row => row.method === "thread/items/list").length, 6, "a later reader gets fresh history");
  } finally {
    client.close();
  }
});

test("provider history cursors fit the HTTP query and stay bound to their chat (A98)", async t => {
  // providerPage records consumed native item IDs. A valid 100-item continuation
  // already exceeds pageQuery's 4096-character HTTP limit.
  const cursor =
    "acp-page:" +
    Buffer.from(JSON.stringify({ nativeSeen: Array.from({ length: 100 }, () => randomUUID()) })).toString("base64url");
  assert.ok(cursor.length > 4096);
  const prompt = (turnId: string) => ({
    turnId,
    item: { id: turnId, type: "userMessage", content: [{ type: "text", text: turnId }] },
  });
  const { client, socket } = fixture({
    promptPages: {
      start: { data: [prompt("newest")], nextCursor: cursor },
      [cursor]: { data: [prompt("oldest")], nextCursor: null },
    },
  });
  await client.initialize();
  const { origin, cookie } = await session(t, client);
  const headers = { Cookie: cookie };
  const read = (id: string, after?: string) =>
    fetch(`${origin}/api/threads/${id}?limit=100${after ? "&cursor=" + encodeURIComponent(after) : ""}`, { headers });
  const first = await (await read(ROOT)).json();
  assert.ok(first.nextCursor.length <= 4096, `HTTP cursor is ${first.nextCursor.length} characters`);
  assert.equal((await (await read(ROOT)).json()).nextCursor, first.nextCursor, "repeated pages share a continuation");
  const wrongChat = await read(CHILD, first.nextCursor);
  assert.equal(wrongChat.status, 400);
  const count = socket.sent.filter(row => row.method === "thread/items/list").length;
  const stale = await read(ROOT, "desktop-page:unknown");
  assert.equal(stale.status, 400);
  assert.match((await stale.json()).error, /history|conversation/i);
  assert.equal(
    socket.sent.filter(row => row.method === "thread/items/list").length,
    count,
    "unknown continuations never reach the engine",
  );
  const second = await read(ROOT, first.nextCursor);
  assert.equal(second.status, 200);
  assert.deepEqual(
    (await second.json()).data.map((row: { turnId: string }) => row.turnId),
    ["oldest"],
  );
  assert.equal(
    required(required(socket.sent.filter(row => row.method === "thread/items/list").at(-1)).params).cursor,
    cursor,
    "the engine receives its original cursor",
  );
  const index = await (await fetch(`${origin}/api/threads/${ROOT}/prompts`, { headers })).json();
  assert.deepEqual(
    index.data.map((row: { turnId: string }) => row.turnId),
    ["oldest", "newest"],
  );
});

function mailboxCalls(socket: ReturnType<typeof fixture>["socket"]) {
  const call = (id: string, threadId: string, turnId: string, tool = "session_inbox", namespace: string | null = null) =>
    socket.emit("message", JSON.stringify({ id, method: "item/tool/call", params: {
      threadId, turnId, callId: "call-" + id, namespace, tool, arguments: tool === "session_message" ? { message: "private" } : {},
    } }));
  const replies = () => socket.sent.filter(row => !row.method && row.id !== undefined);
  const refusal = (id: string) => ({ id, result: {
    success: false, contentItems: [{ type: "inputText", text: "Sibling mailbox unavailable." }],
  } });
  return { call, replies, refusal };
}

test("a resumed desktop turn refuses inherited mail tools and leaves watched helpers and router calls alone", async t => {
  const { client, socket } = fixture();
  t.after(() => client.close());
  const { call, replies, refusal } = mailboxCalls(socket);
  await client.initialize();
  const watched = await client.resume(CHILD, {});
  assert.equal(watched.activeTurnId, "running-turn");
  await client.resume(ROOT, {});
  await client.send(ROOT, { text: "Continue the saved chat" });
  socket.emit("message", JSON.stringify({ method: "turn/started", params: {
    threadId: CHILD, turn: { id: "running-turn", model: MODEL },
  } }));
  call("watched", CHILD, "running-turn", "session_message");
  call("wrong-thread", CHILD, "new-turn");
  call("wrong-turn", ROOT, "another-turn");
  call("router", ROOT, "new-turn", "router_tool");
  call("namespace", ROOT, "new-turn", "session_inbox", "router");
  call("read", ROOT, "new-turn");
  call("post", ROOT, "new-turn", "session_message");
  assert.deepEqual(replies(), [refusal("read"), refusal("post")]);
  socket.emit("message", JSON.stringify({ method: "turn/completed", params: {
    threadId: ROOT, turn: { id: "new-turn", status: "completed" },
  } }));
  call("finished", ROOT, "new-turn");
  assert.deepEqual(replies(), [refusal("read"), refusal("post")]);
  assert.equal(client.pendingApprovals.length, 0);
});

test("only the correct desktop start receipt settles early mailbox calls, even with another start pending", async t => {
  const { client, socket, threads } = fixture();
  t.after(() => client.close());
  await client.initialize();
  required(threads.get(CHILD)).status = { type: "idle" };
  const { call, replies, refusal } = mailboxCalls(socket);
  const fork = Promise.withResolvers<string>(), other = Promise.withResolvers<string>();
  const send = socket.send;
  socket.send = raw => {
    const request = JSON.parse(raw);
    if (request.method !== "turn/start") return send(raw);
    (request.params.threadId === FORK ? fork : other).resolve(request.id);
  };
  const sending = client.send(ROOT, { text: "Other pending work" });
  const otherRequest = await Promise.race([other.promise, sending.then(() => assert.fail("Missing ordinary start"))]);
  const continuing = client.send(CHILD, { text: "Continue", continueAs: "Saved helper" });
  const forkRequest = await Promise.race([fork.promise, continuing.then(() => assert.fail("Missing fork start"))]);
  required(threads.get(FORK)).status = { type: "active" };
  call("pending", ROOT, "fork-turn");
  call("foreign", FORK, "other-turn");
  call("closed", FORK, "fork-turn");
  socket.emit("message", JSON.stringify({ method: "serverRequest/resolved", params: { threadId: FORK, requestId: "closed" } }));
  call("early", FORK, "fork-turn", "session_message");
  socket.emit("message", JSON.stringify({ method: "turn/completed", params: { threadId: FORK, turn: { id: "older-turn" } } }));
  assert.deepEqual(replies(), []);
  socket.emit("message", JSON.stringify({ id: forkRequest, result: { turn: { id: "fork-turn", status: "inProgress" } } }));
  await continuing;
  assert.deepEqual(replies(), [refusal("early")]);
  const failed = assert.rejects(sending, /refused/);
  socket.emit("message", JSON.stringify({ id: otherRequest, error: { code: -32600, message: "start refused" } }));
  await failed;
  call("refused", ROOT, "fork-turn");
  call("still-live", FORK, "fork-turn");
  assert.deepEqual(replies(), [refusal("early"), refusal("still-live")]);
});

test("releasing a subscription and disconnecting both forget desktop mailbox ownership", async t => {
  const { client, socket, threads } = fixture();
  t.after(() => client.close());
  const { call, replies, refusal } = mailboxCalls(socket);
  await client.initialize();
  await client.createThread({});
  await client.send(CREATED, { text: "First task" });
  call("initial", CREATED, "new-turn");
  required(threads.get(CREATED)).status = { type: "idle" };
  await client.resume(ROOT, {});
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(socket.sent.some(row => row.method === "thread/unsubscribe" && row.params?.threadId === CREATED));
  call("released", CREATED, "new-turn");
  await client.send(ROOT, { text: "Second task" });
  call("current", ROOT, "new-turn");
  socket.emit("close");
  call("disconnected", ROOT, "new-turn");
  assert.deepEqual(replies(), [refusal("initial"), refusal("current")]);
});
