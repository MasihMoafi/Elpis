import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { browserMcpConfig, desktopTransport, handleMcp, callBrowser } from "./browser-mcp.mts";
type Result = { page: string; session: string };
type Response = {
  result: { protocolVersion: string; tools: { name: string; description?: string }[]; content: { text: string }[]; isError: boolean };
  error: { code: number };
};
const browserResult = async (value: Promise<unknown>) => (await value) as Result;
const response = async (value: ReturnType<typeof handleMcp>) => (await value) as Response;
const { startBrowserAgentSocket } = createRequire(import.meta.url)("../desktop/browser-agent.cts");

test("socket capabilities bind concurrent calls to their own session and reject missing or foreign scopes", async () => {
  const endpoint = await startBrowserAgentSocket();
  try {
    const agents = new Map([
      ["a", { call: async () => ({ page: "A" }) }],
      ["b", { call: async () => ({ page: "B" }) }],
    ]);
    endpoint.setResolver((id: string) => agents.get(id));
    const a = endpoint.scope("a"),
      b = endpoint.scope("b");
    assert.notEqual(a, b);
    assert.deepEqual(
      await Promise.all([
        callBrowser(endpoint.path, "browser_tabs", {}, a),
        callBrowser(endpoint.path, "browser_tabs", {}, b),
      ]),
      [{ page: "A" }, { page: "B" }],
    );
    await assert.rejects(callBrowser(endpoint.path, "browser_tabs", {}), /session|capability/i);
    await assert.rejects(callBrowser(endpoint.path, "browser_tabs", {}, "guessed-token"), /session|capability/i);
    endpoint.rebind("a", "created-thread");
    agents.set("created-thread", agents.get("a")!);
    assert.equal((await browserResult(callBrowser(endpoint.path, "browser_tabs", {}, a))).page, "A");
    endpoint.revoke("created-thread");
    await assert.rejects(callBrowser(endpoint.path, "browser_tabs", {}, a), /session|capability/i);
    assert.equal((await browserResult(callBrowser(endpoint.path, "browser_tabs", {}, b))).page, "B");
  } finally {
    await endpoint.close();
  }
});

test("private reconnect record retains capabilities and host metadata isolates inherited MCP connections", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "browser-reconnect-")),
    connectionFile = path.join(root, "connection.json");
  let endpoint = await startBrowserAgentSocket({ connectionFile });
  const capability = endpoint.scope("parent");
  endpoint.rebind("parent", "actual-parent");
  const deleted = endpoint.scope("deleted");
  await endpoint.close();
  // Trash purging can finish after the socket closes. It must not revoke unrelated chats.
  endpoint.revoke("deleted");
  endpoint = await startBrowserAgentSocket({ connectionFile });
  await assert.rejects(callBrowser(endpoint.path, "browser_tabs", {}, deleted), /capability/i);
  try {
    assert.equal((await fs.stat(connectionFile)).mode & 0o777, 0o600);
    assert.equal(JSON.parse(await fs.readFile(connectionFile, "utf8")).socketPath, endpoint.path);
    assert.equal(endpoint.scope("actual-parent"), capability);
    endpoint.setResolver((id: string) => ({ call: async () => ({ session: id }) }));
    assert.equal(
      (await browserResult(callBrowser(endpoint.path, "browser_tabs", {}, capability))).session,
      "actual-parent",
    );
    assert.equal(
      (await browserResult(callBrowser(endpoint.path, "browser_tabs", {}, capability, "child"))).session,
      "child",
    );
    assert.equal(
      (
        await browserResult(
          callBrowser(endpoint.path, "browser_tabs", { sessionId: "foreign" }, capability, "actual-parent"),
        )
      ).session,
      "actual-parent",
      "tool arguments do not route the call",
    );
  } finally {
    await endpoint.close();
  }
});

test("MCP returns screenshots as images and failures as tool errors", async () => {
  assert.equal((await response(handleMcp(null, async () => {}))).error.code, -32600);
  const image = { content: [{ type: "image", mimeType: "image/jpeg", data: "anBlZw==" }] };
  const request = { id: 2, method: "tools/call", params: { name: "browser_screenshot", arguments: { tabId: "one" } } };
  assert.deepEqual((await response(handleMcp(request, async () => image))).result, image);
  assert.equal(
    (
      await response(
        handleMcp(request, async () => {
          throw Error("taken over");
        }),
      )
    ).result.isError,
    true,
  );
  assert.equal(
    (await response(handleMcp({ id: 3, method: "tools/call", params: { name: "unknown" } }, async () => {}))).result
      .isError,
    true,
  );
});

test("stdio MCP initializes, forwards tools over the socket, and fails closed when disconnected", async () => {
  const endpoint = await startBrowserAgentSocket();
  endpoint.setResolver(() => ({ call: async (name: string, args: unknown) => ({ name, args }) }));
  const capability = endpoint.scope("fixture");
  const config = browserMcpConfig(endpoint.path, process.execPath, capability)["mcp_servers.elpis_browser"];
  if (process.env.ELPIS_TEST_NATIVE_TOOLS) assert.equal(path.basename(config.command), "elpis-desktop-tool");
  assert.equal(config.env.ELPIS_BROWSER_SOCKET, endpoint.path);
  const child = spawn(config.command, config.args, {
    env: { ...process.env, ...config.env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map<number, (value: Response) => void>();
  let nextId = 0;
  const lines = createInterface({ input: child.stdout });
  lines.on("line", line => {
    const value = JSON.parse(line);
    pending.get(value.id)?.(value);
    pending.delete(value.id);
  });
  const rpc = (method: string, params?: unknown) =>
    new Promise<Response>(resolve => {
      const id = ++nextId;
      pending.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  try {
    const init = await rpc("initialize", { protocolVersion: "2024-11-05" });
    assert.equal(init.result.protocolVersion, "2024-11-05");
    const tools = (await rpc("tools/list")).result.tools;
    assert.deepEqual(tools, (await import("./browser-mcp.mts")).tools);
    assert.ok(tools.some(tool => tool.name === "document_read"));
    assert.match(tools.find(tool => tool.name === "session_start")?.description ?? "", /desktop.*sibling/i);
    assert.match(tools.find(tool => tool.name === "session_message")?.description ?? "", /session_status.*sibling.*peer.*child/);
    const call = await rpc("tools/call", {
      name: "browser_open",
      arguments: { url: "https://example.com" },
      _meta: { threadId: "fixture" },
    });
    assert.equal(JSON.parse(call.result.content[0]!.text).name, "browser_open");
    endpoint.setDocuments(async (id: string, name: string, args: { path: string }) => ({
      thread: id,
      name,
      path: args.path,
      ...(name === "document_read" ? { content: "Saved text — متن فارسی" } : {}),
    }));
    const document = await rpc("tools/call", {
      name: "document_open",
      arguments: { path: "/tmp/draft.md" },
      _meta: { threadId: "child" },
    });
    assert.deepEqual(JSON.parse(document.result.content[0]!.text), {
      thread: "child",
      name: "document_open",
      path: "/tmp/draft.md",
    });
    const read = await rpc("tools/call", {
      name: "document_read",
      arguments: { path: "/tmp/draft.md" },
      _meta: { threadId: "child" },
    });
    assert.equal(JSON.parse(read.result.content[0]!.text).content, "Saved text — متن فارسی");
    const image = {
      content: [{ type: "image", mimeType: "image/jpeg", data: Buffer.from("external page").toString("base64") }],
    };
    endpoint.setScreenCapture(async (id: string, name: string, args: unknown) => {
      assert.equal(id, "fixture");
      assert.equal(name, "screen_screenshot");
      assert.deepEqual(args, {});
      return image;
    });
    assert.deepEqual(
      (await rpc("tools/call", { name: "screen_screenshot", arguments: {}, _meta: { threadId: "fixture" } })).result,
      image,
    );
    await assert.rejects(
      callBrowser(endpoint.path, "screen_screenshot", {}, "foreign-screenshot-token"),
      /capability/i,
    );
    endpoint.setResolver(() => null);
    assert.equal(
      (await rpc("tools/call", { name: "browser_tabs", arguments: {}, _meta: { threadId: "fixture" } })).result.isError,
      true,
    );
  } finally {
    child.stdin.end();
    child.kill();
    lines.close();
    await endpoint.close();
  }
  await assert.rejects(callBrowser(endpoint.path, "browser_tabs", {}));
});

async function browserStdio(t: TestContext, command: string) {
  const endpoint = await startBrowserAgentSocket();
  t.after(() => endpoint.close());
  const config = browserMcpConfig(endpoint.path, process.execPath, endpoint.scope("owner"))["mcp_servers.elpis_browser"];
  // Keep the host's ELPIS_THREAD_ID and connection record out of both transports.
  const child = spawn(command, config.args, { env: config.env, stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout });
  const replies = lines[Symbol.asyncIterator]();
  t.after(() => {
    lines.close();
    child.stdin.end();
    child.kill();
  });
  const send = (line: string) => child.stdin.write(line + "\n");
  const call = (id: string | number, params: object) =>
    send(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "browser_tabs", ...params } }));
  const read = async () => {
    const line = await replies.next();
    assert.ok(!line.done, "browser transport exited before replying");
    return JSON.parse(line.value) as Response & { id: unknown; jsonrpc: string };
  };
  return { endpoint, send, call, read };
}

// The packaged Linux run exercises the same contract against both executables.
for (const command of new Set([process.execPath, desktopTransport(process.execPath)])) {
  const transport = path.basename(command);
  test(`${transport} returns overlapping browser calls in completion order with their own ids and sessions`, { timeout: 10000 }, async t => {
    const { endpoint, call, read } = await browserStdio(t, command);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    t.after(() => release.resolve());
    endpoint.setResolver((session: string) => ({
      call: async () => {
        if (session === "slow") {
          started.resolve();
          await release.promise;
        }
        return { session };
      },
    }));
    call("1", { _meta: { threadId: "slow" } });
    await started.promise;
    call(1, { _meta: { threadId: "fast" } });
    const fast = await read();
    assert.equal(fast.id, 1);
    assert.deepEqual(JSON.parse(fast.result.content[0]!.text), { session: "fast" });
    release.resolve();
    const slow = await read();
    assert.equal(slow.id, "1");
    assert.deepEqual(JSON.parse(slow.result.content[0]!.text), { session: "slow" });
  });

  test(`${transport} rejects malformed input and missing host metadata, then accepts a valid call`, { timeout: 10000 }, async t => {
    const { endpoint, send, call, read } = await browserStdio(t, command);
    const sessions: string[] = [];
    endpoint.setResolver((session: string) => {
      sessions.push(session);
      return { call: async () => ({ session }) };
    });
    const oversized = JSON.stringify({ id: 0, method: "ping", pad: "x".repeat(70000) });
    for (const [line, code] of [
      ["{", -32700],
      ["null", -32600],
      [oversized, -32700],
    ] as const) {
      send(line);
      const reply = await read();
      assert.equal(reply.jsonrpc, "2.0");
      assert.equal(reply.id, null);
      assert.equal(reply.error.code, code);
    }
    call(2, { arguments: { sessionId: "owner", threadId: "owner" } });
    const denied = await read();
    assert.equal(denied.id, 2);
    assert.equal(denied.result.isError, true);
    assert.match(denied.result.content[0]!.text, /host-owned session metadata/i);
    assert.deepEqual(sessions, []);
    call(3, { _meta: { threadId: "child" } });
    const accepted = await read();
    assert.equal(accepted.id, 3);
    assert.deepEqual(JSON.parse(accepted.result.content[0]!.text), { session: "child" });
    assert.deepEqual(sessions, ["child"]);
  });
}

test("the same schedule tool follows a desktop restart and rejects a different chat or revoked scope", { timeout: 10000 }, async () => {
  const { scheduleMcpConfig, tools } = await import("./schedule-mcp.mts");
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "schedule-reconnect-"));
  const connectionFile = path.join(home, "connection.json");
  let endpoint = await startBrowserAgentSocket({ connectionFile });
  const config = scheduleMcpConfig(connectionFile, endpoint.scope("chat"), process.execPath)["mcp_servers.elpis_automations"];
  if (process.env.ELPIS_TEST_NATIVE_TOOLS) assert.equal(path.basename(config.command), "elpis-desktop-tool");
  const child = spawn(config.command, config.args, { env: config.env, stdio: ["pipe", "pipe", "pipe"] });
  const lines = createInterface({ input: child.stdout });
  const replies = lines[Symbol.asyncIterator]();
  let id = 0;
  const call = async (threadId = "chat", name = "automation_list") => {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, _meta: { threadId } } }) + "\n");
    const reply = JSON.parse((await replies.next()).value as string) as Response;
    return reply.result;
  };
  try {
    if (process.env.ELPIS_TEST_NATIVE_TOOLS) {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/list" }) + "\n");
      const listed = JSON.parse((await replies.next()).value as string) as Response;
      assert.deepEqual(listed.result.tools, tools);
    }
    endpoint.setSchedules(() => ({ automations: ["first"] }));
    assert.deepEqual(JSON.parse((await call()).content[0]!.text), { automations: ["first"] });
    await endpoint.close();
    assert.equal((await call()).isError, true);
    endpoint = await startBrowserAgentSocket({ connectionFile });
    const calls: string[] = [];
    endpoint.setSchedules((owner: string) => { calls.push(owner); return { automations: ["second"] }; });
    assert.deepEqual(JSON.parse((await call()).content[0]!.text), { automations: ["second"] });
    assert.equal((await call("other")).isError, true);
    assert.equal((await call("chat", "session_message")).isError, true);
    endpoint.revoke("chat");
    assert.equal((await call()).isError, true);
    assert.deepEqual(calls, ["chat"]);
  } finally {
    child.stdin.end();
    child.kill();
    lines.close();
    await endpoint.close();
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("existing chats exchange attributed mail through the desktop without starting a turn", async t => {
  const { sessionMail, inboxNotice } = await import("./session-mail.mts");
  const { messagePage } = await import("./roadmap-messages.mts");
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "chat-inbox-"));
  const endpoint = await startBrowserAgentSocket();
  t.after(async () => { await endpoint.close(); await fs.rm(home, { recursive: true, force: true }); });
  const a = "12345678-0000-7000-8000-0123456789ab", b = "12345678-0000-7000-8000-0123456789ac";
  let subagents = false, archived = false, active = false, writable = true;
  const notices: string[] = [];
  let model = "native";
  const wake: string[][] = [];
  endpoint.setMail(sessionMail({
    requestInboxReply: async (to, from, id) => {
      wake.push([to, from, id]);
      if (wake.length === 3) throw Error("Lost receipt");
      return wake.length === 1 ? "reply-turn" : null;
    },
    contextSwitches: async () => ({ subagents }),
    readThreadMetadata: async id => ({ id, archived, model, status: { type: active ? "active" : "idle" }, desktopAccess: { writable } }),
    notifyActiveInbox: async id => {
      notices.push(id);
      if (notices.length === 2) throw Error("Notification outcome unknown");
    },
  }, home));
  const cap = endpoint.scope("pending");
  endpoint.rebind("pending", a);
  const post = (body: object, id = a) => callBrowser(endpoint.path, "session_message", body, cap, id);
  const read = (id: string) => callBrowser(endpoint.path, "session_inbox", {}, endpoint.scope(id), id);
  const note = { to: b, text: "Which checkpoint is next?" };
  await assert.rejects(post({ ...note, delivery: "request_reply" }), /off/);
  await assert.rejects(post(note, b), /own mailbox/);
  await assert.rejects(post({ ...note, from: b }), /fields/);
  await assert.rejects(post({ ...note, to: a }), /another chat/);
  archived = true;
  await assert.rejects(post(note), /unavailable/);
  archived = false;
  assert.deepEqual((await messagePage(home)).messages, []);
  assert.equal((await post(note) as { startedTurn: boolean }).startedTurn, false);
  assert.match(inboxNotice(home, b), /session_inbox/);
  assert.equal(inboxNotice(home, a), "");
  assert.equal((await messagePage(home)).messages[0]?.opened, false);
  assert.deepEqual((await read(a) as { messages: unknown[] }).messages, []);
  assert.equal((await read(b) as { messages: { text: string }[] }).messages[0]?.text, note.text);
  assert.equal(inboxNotice(home, b), "");
  const message = (await messagePage(home)).messages[0];
  assert.deepEqual([message?.from, message?.to, message?.text, message?.opened], [a, b, note.text, true]);
  assert.deepEqual(wake, []);
  await assert.rejects(post({ ...note, delivery: "force" }), /delivery/);
  const request = async () => await post({ ...note, delivery: "request_reply" }) as { id: string; startedTurn: boolean | null; turnId?: string };
  subagents = true;
  const sent = await request();
  assert.deepEqual(wake, [[b, a, sent.id]]);
  assert.equal(sent.turnId, "reply-turn");
  assert.equal(sent.startedTurn, true);
  assert.equal((await request()).startedTurn, false);
  assert.equal((await request()).startedTurn, null);
  assert.equal((await messagePage(home)).messages.length, 4, "a lost start receipt never duplicates the note");
  subagents = false;
  await assert.rejects(request(), /off/);
  const reply = await callBrowser(endpoint.path, "session_message", { to: a, text: "Review first.", delivery: "inbox" }, endpoint.scope(b), b);
  assert.equal((reply as { startedTurn: boolean }).startedTurn, false);
  assert.equal((await read(a) as { messages: { text: string }[] }).messages[0]?.text, "Review first.");
  assert.equal((await messagePage(home)).messages.length, 5, "blocked requests leave no hidden note");
  assert.equal(wake.length, 3, "the same connection stops starting replies as soon as the switch is off");
  active = true;
  const deliver = async () => await post(note) as { id: string; notice: string; startedTurn: boolean };
  const lookup = async (id: string, owner = a) => await callBrowser(
    endpoint.path, "session_inbox", { receipt: id }, endpoint.scope(owner), owner,
  ) as { receipt: { status: string; opened: number | null } };
  const first = await deliver();
  assert.equal(first.notice, "queued");
  assert.equal(first.startedTurn, false);
  assert.equal((await lookup(first.id)).receipt.status, "delivered");
  await assert.rejects(lookup(first.id, b), /unavailable/);
  const second = await deliver();
  assert.equal(second.notice, "unconfirmed");
  assert.match(inboxNotice(home, b), /session_inbox/);
  const page = await read(b) as { messages: { item: string; opened: number }[]; unread: number };
  assert.equal(page.unread, 0);
  assert.ok(page.messages[0]?.opened);
  for (const sent of [first, second]) {
    const opened = (await lookup(sent.id)).receipt;
    assert.equal(opened.status, "opened");
    assert.equal(opened.opened, page.messages.find(row => row.item === sent.id)?.opened);
  }
  writable = false;
  assert.equal((await deliver()).notice, "inbox_only");
  writable = true;
  for (model of ["claude/sonnet", "agy/gemini"]) {
    assert.equal((await deliver()).notice, "inbox_only");
  }
  assert.deepEqual(notices, [b, b]);
  assert.equal(wake.length, 3);
  assert.equal((await messagePage(home)).messages.length, 10, "a lost notice never duplicates a note");
});

test("only Matilda can write short sidebar summaries for ordinary chats across desktop restarts", async t => {
  const { matildaSummaries } = await import("./matilda-summaries.mts");
  const { summaryKey } = await import("../lib/matilda-summary.mts");
  const { createStateStore }: typeof import("../desktop/state.cts") = createRequire(import.meta.url)("../desktop/state.cts");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "chat-summaries-"));
  const file = path.join(root, "workspace.json");
  const workspace = createStateStore(file);
  const endpoint = await startBrowserAgentSocket();
  t.after(async () => {
    await endpoint.close();
    await fs.rm(root, { force: true, recursive: true });
  });
  const id = "11111111-1111-4111-8111-111111111110";
  const chat = { id, source: "vscode", preview: "Fix the scrolling bug", desktopAccess: { mode: "direct" } };
  const chats = [
    chat,
    { ...chat, id: id.slice(0, -1) + "1", name: "Love Spot" },
    { ...chat, id: id.slice(0, -1) + "2", preview: "File: private.txt\nprivate note" },
    { ...chat, id: id.slice(0, -1) + "3", parentThreadId: id },
    { ...chat, id: id.slice(0, -1) + "4", source: "exec" },
    { ...chat, id: id.slice(0, -1) + "5" },
    { ...chat, id: id.slice(0, -1) + "6" },
    { ...chat, id: id.slice(0, -1) + "7" },
  ];
  await workspace.set("elpis-preferences-v1", JSON.stringify({ loveChatCharacters: JSON.stringify({ [chats[7]!.id]: "custom-one" }) }));
  endpoint.setSummaries(matildaSummaries({
    workspace,
    companion: async () => "pin",
    outreach: async () => chats[5]!.id,
    hidden: async () => new Set([chats[6]!.id]),
    list: async () => ({ data: chats }),
    read: async target => chats.find(row => row.id === target)!,
  }));
  const call = (args: object, owner = "pin", from = owner) =>
    callBrowser(endpoint.path, "matilda_chat_summaries", args, endpoint.scope(owner), from);
  await assert.rejects(call({}, "other"), /Only Matilda/);
  await assert.rejects(call({}, "pin", "child"), /unavailable/);
  assert.deepEqual(await call({}), { chats: [{ id, topic: chat.preview }], untrusted: true });
  for (const blocked of chats.slice(1))
    await assert.rejects(call({ id: blocked.id, summary: "Private details" }), /ordinary user chat/);
  for (const summary of ["", "a b c d", "x".repeat(41), "one\ntwo", "File: private.txt", "sk-fakecredential"])
    await assert.rejects(call({ id, summary }), /three words/);
  const changes: string[] = [];
  workspace.subscribe(change => changes.push(change.key));
  await call({ id, summary: "Repair sidebar scrolling" });
  await call({ id, summary: "اصلاح پیمایش" });
  assert.deepEqual(changes, [summaryKey, summaryKey]);
  assert.deepEqual(JSON.parse(createStateStore(file).snapshot().values![summaryKey]!), { [id]: "اصلاح پیمایش" });
});

test("desktop peer starts only after consent, keeps credits and never resends on a lost reply", async t => {
  const { sessionMail } = await import("./session-mail.mts");
  const endpoint = await startBrowserAgentSocket();
  t.after(() => endpoint.close());
  const from = "12345678-0000-7000-8000-0123456789ab", peer = "12345678-0000-7000-8000-0123456789ac";
  const model = "openai-credits/gpt-6.3-astra", cwd = "/project", text = "Measure build time";
  let consent = false, routed = model, count = 0, sends = 0, child = false;
  endpoint.setMail(sessionMail({
    contextSwitches: async () => ({ subagents: true }),
    readThreadMetadata: async id => ({ id, cwd, parentThreadId: child ? peer : null, desktopAccess: { writable: true } }),
    notifyActiveInbox: async () => assert.fail(), requestInboxReply: async () => assert.fail(),
    createThread: async body => {
      assert.deepEqual(body, { model, cwd, permissions: "ask" });
      count++;
      return { thread: { id: peer, model: routed } };
    },
    send: async (id, body) => {
      assert.equal(id, peer);
      assert.deepEqual(body, { model, text, permissions: "ask" });
      if (++sends === 2) throw Error("lost reply");
      return { turn: { id: "turn" } };
    },
  }, os.tmpdir(), async request => { assert.deepEqual(request, { model, text, cwd }); return consent; }));
  const cap = endpoint.scope(from);
  const start = (id = from) => callBrowser(endpoint.path, "session_start", { model, text }, cap, id);
  await assert.rejects(start(peer), /own mailbox/);
  assert.deepEqual(await start(), { status: "cancelled", startedTurn: false });
  consent = true;
  child = true;
  await assert.rejects(start(), /writable desktop/);
  child = false;
  assert.equal(count, 0);
  const receipt = { id: peer, relationship: "peer", model };
  assert.deepEqual(await start(), { ...receipt, startedTurn: true, turnId: "turn" });
  assert.equal((await start() as { startedTurn: unknown }).startedTurn, null);
  routed = "gpt-6.3-astra";
  assert.equal((await start() as { startedTurn: unknown }).startedTurn, false);
  assert.equal(sends, 2);
});

test("an unusable native desktop tool falls back before any call and a repaired binary is rechecked", {
  skip: process.platform !== "linux" || process.arch !== "x64",
}, async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "desktop-probe-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const file = path.join(home, "tool");
  const script = path.join(home, "bridge/browser-mcp.mts");
  const catalog = [{ name: "fixture" }];
  const select = () => desktopTransport(process.execPath, script, catalog, undefined, file);
  const write = async (body: string) => {
    await fs.writeFile(file + ".new", "#!/bin/sh\n" + body, { mode: 0o755 });
    await fs.rename(file + ".new", file);
  };
  assert.equal(select(), process.execPath, "absent");
  await write("exit 3");
  assert.equal(select(), process.execPath, "incompatible");
  await write("echo invalid");
  assert.equal(select(), process.execPath, "invalid response");
  const serve = (name: string) => [
    'test -z "$ELPIS_BROWSER_CAPABILITY$ELPIS_BROWSER_SOCKET$ELPIS_BROWSER_CONNECTION" || exit 4',
    'read -r init && read -r list || exit 5',
    'case "$init$list" in *tools/call*) exit 6 ;; esac',
    'echo \'{"id":1,"result":{"protocolVersion":"2024-11-05"}}\'',
    `echo '{"id":2,"result":{"tools":[{"name":"${name}"}]}}'`,
    'echo checked >> "$0.count"',
  ].join("\n");
  await write(serve("wrong"));
  assert.equal(select(), process.execPath, "wrong tool catalog");
  await write(serve("fixture"));
  assert.equal(select(), file);
  assert.equal(select(), file);
  assert.equal(await fs.readFile(file + ".count", "utf8"), "checked\nchecked\n", "one probe for each version");
});
