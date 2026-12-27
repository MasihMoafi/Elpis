import assert from "node:assert/strict";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import WebSocket, { WebSocketServer } from "ws";
import { drainProxy, trackRequests } from "../handover.mts";
import { startToken } from "../shared-runtime.mts";

type Request = { id?: number; method: string; params?: { threadId?: string } };
type Response = { id: number; result?: { followingLive?: boolean; thread: { id: string } }; error?: { message: string } };

test("old-drain subscription falls back to one read, while other results stay exact", async (t) => {
  const base = path.join(os.homedir(), ".cache", "elpis-tests");
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, "follow-drain-"));
  const previousSocket = process.env.ELPIS_BRIDGE_SOCKET;
  process.env.ELPIS_BRIDGE_SOCKET = path.join(root, "bridge.sock");
  const drainSocket = path.join(root, "drain.sock");
  const threads = ["legacy", "read-fails", "modern", "broken", "wrong-error"];
  const token = startToken(process.ppid);
  assert(token, "the old bridge identity is available");
  fs.writeFileSync(path.join(root, "drain.json"), JSON.stringify({ pid: process.ppid, token, sock: drainSocket, threads }));
  const server = http.createServer();
  const upstream = new WebSocketServer({ server });
  const seen: Request[] = [];
  upstream.on("connection", (socket) => socket.on("message", (data) => {
    const request: Request = JSON.parse(String(data));
    seen.push(request);
    if (request.method === "initialize") return socket.send(JSON.stringify({ id: request.id, result: {} }));
    const id = request.params?.threadId;
    if (request.method === "thread/fork") {
      if (id === "broken") return socket.send(JSON.stringify({ id: request.id, error: { code: -32603, message: "no copy" } }));
      return socket.send(JSON.stringify({ id: request.id, result: { thread: { id: `copy-${id}` } } }));
    }
    if (request.method === "thread/name/set" && id === "legacy") return socket.terminate();
    if (request.method === "thread/name/set" || request.method === "thread/archive" || request.method === "thread/revert")
      return socket.send(JSON.stringify({ id: request.id, result: {} }));
    if (request.method === "thread/subscribe") {
      if (id === "legacy" || id === "read-fails") return socket.send(JSON.stringify({ id: request.id, error: { code: -32600, message: "Invalid request: unknown variant `thread/subscribe`, expected another method" } }));
      if (id === "broken") return socket.send(JSON.stringify({ id: request.id, error: { code: -32603, message: "engine failed" } }));
      if (id === "wrong-error") return socket.send(JSON.stringify({ id: request.id, error: { code: -32600, message: "Invalid request: another error" } }));
      return socket.send(JSON.stringify({ id: request.id, result: { thread: { id, status: { type: "active" } } } }));
    }
    if (request.method === "thread/read") {
      if (id === "read-fails") return socket.send(JSON.stringify({ id: request.id, error: { code: -32603, message: "history failed" } }));
      return socket.send(JSON.stringify({ id: request.id, result: { thread: { id, status: { type: "active" } } } }));
    }
  }));
  server.listen(drainSocket);
  await once(server, "listening");
  const received: Response[] = [], closed: (number | string)[][] = [];
  const viewer = { readyState: WebSocket.OPEN as number, pending: new Set(), sendWire: (line: string) => received.push(JSON.parse(line)), close: (...args: (number | string)[]) => { closed.push(args); viewer.readyState = WebSocket.CLOSED; } };
  const proxy = drainProxy(viewer);
  t.after(async () => {
    proxy.close();
    for (const socket of upstream.clients) socket.terminate();
    await new Promise(resolve => server.close(resolve));
    if (previousSocket === undefined) delete process.env.ELPIS_BRIDGE_SOCKET; else process.env.ELPIS_BRIDGE_SOCKET = previousSocket;
    const trash = spawnSync("gio", ["trash", root]);
    assert.equal(trash.status, 0, String(trash.stderr));
  });
  proxy.take({ method: "initialize", params: { clientInfo: { name: "test", version: "1" }, capabilities: { experimentalApi: true } } });
  assert.equal(proxy.take({ id: 100, method: "smartPrune/log/list", params: {} }), false);
  assert.equal(proxy.take({ id: 101, method: "smartPrune/log/read", params: { threadId: "legacy", attemptId: "attempt" } }), false);
  for (const [index, threadId] of threads.entries()) assert.equal(proxy.take({ id: index + 1, method: "thread/subscribe", params: { threadId, includeTurns: false } }), true);
  assert.equal(proxy.take({ id: 102, method: "smartPrune/log/read", params: { threadId: "legacy", attemptId: "attempt" } }), false);
  assert.equal(proxy.take({ id: 99, method: "thread/subscribe", params: { threadId: "new-runtime" } }), false);
  const until = async (predicate: () => boolean, message: string) => {
    const end = Date.now() + 5000;
    while (Date.now() < end) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 20)); }
    assert.fail(message);
  };
  await until(() => received.length === threads.length, "all responses arrive");
  const response = (id: number) => { const found = received.find(message => message.id === id); assert.ok(found); return found; };
  const legacy = response(1).result, modern = response(3).result;
  assert.ok(legacy && modern);
  assert.equal(legacy.followingLive, false);
  assert.equal(legacy.thread.id, "legacy");
  assert.equal(response(2).error?.message, "history failed");
  assert.equal(modern.followingLive, undefined);
  assert.equal(response(4).error?.message, "engine failed");
  assert.equal(response(5).error?.message, "Invalid request: another error");
  assert.deepEqual(seen.filter(request => request.method === "thread/read").map(request => request.params?.threadId).sort(), ["legacy", "read-fails"]);
  assert.equal(seen.some(request => request.method.startsWith("smartPrune/log/")), false);
  assert.equal(seen.some(request => ["thread/resume", "thread/settings/update", "turn/start"].includes(request.method)), false);
  await t.test("the backup for either edit stays with its writer across connections and changes to the drain list", async () => {
    const other = drainProxy({ ...viewer, close: () => {} });
    try {
      for (const [index, original] of ["legacy", "modern"].entries()) {
        const id = 200 + index * 10, copy = `copy-${original}`;
        assert.equal(proxy.take({ id, method: "thread/fork", params: { threadId: original } }), true);
        await until(() => received.some(r => r.id === id), "backup is returned");
        assert.equal(response(id).result?.thread.id, copy);
        assert.equal(proxy.take({ id: id + 1, method: "thread/name/set", params: { threadId: copy } }), true);
        await until(() => received.some(r => r.id === id + 1), "backup is named by its writer");
        fs.writeFileSync(path.join(root, "drain.json"), JSON.stringify({ pid: process.ppid, token, sock: drainSocket, threads: [...threads, `held-${index}`] }));
        await new Promise(resolve => setTimeout(resolve, 270));
        assert.equal(other.take({ id: id + 2, method: "thread/archive", params: { threadId: copy } }), true);
        await until(() => received.some(r => r.id === id + 2), "another connection can archive the backup");
        assert.equal(proxy.take({ id: id + 3, method: "thread/revert", params: { threadId: original } }), true);
        await until(() => received.some(r => r.id === id + 3), "revert reaches the original writer");
        assert.deepEqual(seen.filter(r => r.params?.threadId === copy).map(r => r.method), ["thread/name/set", "thread/archive"]);
      }
      assert.equal(proxy.take({ id: 220, method: "thread/fork", params: { threadId: "broken" } }), true);
      await until(() => received.some(r => r.id === 220), "the failed fork is reported");
      assert.equal(response(220).error?.message, "no copy");
      assert.equal(other.take({ id: 221, method: "thread/archive", params: { threadId: "copy-broken" } }), false);
      assert.equal(other.take({ id: 222, method: "thread/archive", params: { threadId: "unrelated" } }), false);
    } finally { other.close(); }
  });
  await t.test("a lost drain reply allows reconnect after the successor answers its own request", async () => {
    const client = Object.assign(new WebSocket(`ws+unix://${drainSocket}:/`), {
      pending: new Set<string | number>(),
      sendWire: (line: string) => received.push(JSON.parse(line)),
    });
    await once(client, "open");
    const track = trackRequests(client);
    const handoff = drainProxy(client);
    const closed = once(client, "close");
    try {
      const local = { id: 300, method: "thread/read", params: { threadId: "new-runtime" } };
      const write = { id: 301, method: "thread/name/set", params: { threadId: "legacy", name: "once" } };
      track(local);
      assert.equal(handoff.take(local), false);
      track(write);
      assert.equal(handoff.take(write), true);
      const writes = () => seen.filter(r => r.method === write.method && r.params?.threadId === "legacy");
      await until(() => writes().length > 0, "old writer received the edit");
      assert.equal(client.readyState, WebSocket.OPEN);
      client.sendWire(JSON.stringify({ id: local.id, result: { thread: { id: "new-runtime" } } }));
      await until(() => client.readyState === WebSocket.CLOSED, "lost requests do not block reconnect");
      assert.equal((await closed)[0], 1012);
      assert.equal(response(local.id).result?.thread.id, "new-runtime");
      assert.equal(writes().length, 1);
      assert.ok(!received.some(r => r.id === write.id), "no invented confirmation");
    } finally {
      handoff.close();
      client.terminate();
    }
  });
  for (const socket of upstream.clients) socket.send(JSON.stringify({ method: "bridge/released", params: { threadId: "legacy" } }));
  await until(() => closed.length === 1, "the viewer reconnects when the old child finishes");
  assert.equal(closed[0]?.[0], 1012);
});
