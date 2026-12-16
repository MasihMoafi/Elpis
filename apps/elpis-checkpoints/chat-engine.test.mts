import assert from "node:assert/strict";
import { test } from "node:test";
import { chatEngine } from "./chat-engine.mts";

function fixture(options: { ephemeral?: boolean; start?: () => Promise<unknown> } = {}) {
  const calls: { method: string; params: object }[] = [];
  const events: unknown[] = [];
  let threads = 0, turns = 0;
  const chat = chatEngine(async (method, params) => {
    calls.push({ method, params });
    switch (method) {
      case "config/read": return { config: { mcp_servers: { external: {} } } };
      case "thread/start": return {
        thread: { id: String(++threads), ephemeral: options.ephemeral ?? true },
        sandbox: { type: "readOnly" }, approvalPolicy: "never",
      };
      case "turn/start": return options.start ? options.start() : { turn: { id: String(++turns) } };
      case "turn/interrupt": return {};
      default: throw Error(method);
    }
  }, event => events.push(event));
  const send = (id: string) => chat.input({ op: "send", id, text: "Hello" });
  const delta = (threadId: string, turnId: string, delta: string) => chat.notify({
    method: "item/agentMessage/delta", params: { threadId, turnId, itemId: "i", delta },
  });
  const complete = (threadId: string, id: string, status = "completed") => chat.notify({
    method: "turn/completed", params: { threadId, turn: { id, status } },
  });
  return { ...chat, calls, events, send, delta, complete };
}

test("only explicit sends create temporary restricted chats and each pane keeps its own conversation", async () => {
  const f = fixture();
  await f.send("existing-user-chat");
  await f.input({ op: "send", id: "a", text: "  " });
  assert.deepEqual(f.calls, []);
  await f.send("a");
  await f.send("a");
  await f.send("b");
  assert.deepEqual(f.calls.map(c => c.method), ["config/read", "thread/start", "turn/start", "config/read", "thread/start", "turn/start"]);
  assert.partialDeepStrictEqual(f.calls[1]?.params, {
    ephemeral: true, approvalPolicy: "never", permissions: ":read-only",
    config: { "features.shell_tool": false, mcp_servers: { external: { enabled: false } } },
  });
  f.delta("other", "1", "private");
  f.delta("1", "2", "wrong turn");
  f.delta("2", "2", "B");
  f.delta("1", "1", "A");
  f.notify({ method: "item/completed", params: { threadId: "1", turnId: "1", item: { type: "agentMessage", id: "i", text: "A" } } });
  f.complete("1", "1");
  await f.send("a");
  f.complete("1", "1");
  f.delta("1", "3", "next");
  assert.deepEqual(f.events, [
    { type: "delta", id: "b", text: "B" }, { type: "delta", id: "a", text: "A" },
    { type: "done", id: "a" }, { type: "delta", id: "a", text: "next" },
  ]);
  assert.deepEqual(f.calls.at(-1), { method: "turn/start", params: {
    threadId: "1", approvalPolicy: "never", permissions: ":read-only", elpisPermissionSource: "chat",
    input: [{ type: "text", text: "Hello", text_elements: [] }],
  } });
});

test("stop during startup targets the acknowledged turn once and suppresses late text", async () => {
  const ack = Promise.withResolvers<unknown>(), starting = Promise.withResolvers<void>();
  const f = fixture({ start: () => { starting.resolve(); return ack.promise; } });
  const sending = f.send("b");
  await starting.promise;
  await f.input({ op: "stop", id: "b" });
  f.delta("1", "turn", "late");
  ack.resolve({ turn: { id: "turn" } });
  await sending;
  await f.input({ op: "stop", id: "b" });
  assert.deepEqual(f.calls.slice(3), [{ method: "turn/interrupt", params: { threadId: "1", turnId: "turn" } }]);
  f.complete("1", "turn", "interrupted");
  assert.deepEqual(f.events, [{ type: "done", id: "b" }]);
});

test("disconnect ends both replies and never replays requests", async () => {
  const f = fixture();
  await Promise.all([f.send("a"), f.send("b")]);
  f.disconnect();
  f.complete("1", "1");
  await f.send("a");
  assert.equal(f.calls.length, 6);
  assert.deepEqual(f.events, ["a", "b", "a"].map(id => ({ type: "error", id, text: "Elpis disconnected." })));
});

test("a persistent thread never receives the prompt", async () => {
  const f = fixture({ ephemeral: false });
  await f.send("a");
  assert.deepEqual(f.calls.map(c => c.method), ["config/read", "thread/start"]);
  assert.partialDeepStrictEqual(f.events, [{ type: "error", id: "a" }]);
});
