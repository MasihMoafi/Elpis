import { createTestTempDir, removeTestTempDir } from './temp-root.mts';
// Real bridges and launcher, private homes/sockets, deterministic engine; no provider calls.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import WebSocket, { WebSocketServer } from "ws";
import { startToken } from "../shared-runtime.mts";
import { createDrainServer, requestIdleRetirement } from "../runtime-transport.mts";

const self = fileURLToPath(import.meta.url);
const source = fileURLToPath(new URL("..", import.meta.url));
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
type Trace = { held?: boolean; method?: string; params?: { text?: string }; engine?: number };
type Frame = { id?: number | string; method?: string; params?: { turn?: { id: string } }; result?: { thread?: { turns?: { items?: { text?: string }[] }[] }; data?: { id?: string }[] } };
type EngineRequest = { id?: number | string; method?: string; params?: { stream?: boolean; hold?: boolean; delay?: number; statusOnly?: boolean } };
type Identity = { pid: number; token: string };
type CapturedChild = ChildProcessByStdio<null, Readable, Readable> & { output: string; errors: string };

if (process.argv.includes("--elpis-local-bridge")) {
  // The shell wrapper's terminal executable, using the real bridge endpoint it selected.
  const remote = process.argv[process.argv.indexOf("--remote") + 1]; assert.ok(remote !== undefined);
  const endpoint = remote.replace(/^unix:\/\//, "");
  const ws = new WebSocket(`ws+unix://${endpoint}:/`);
  ws.on("open", () => ws.send(JSON.stringify({ id: 1, method: "initialize", params: { clientInfo: { name: "idle-terminal" }, capabilities: {} } })));
  ws.on("message", data => {
    const msg: Frame = JSON.parse(String(data));
    if (msg.id === 1) ws.send(JSON.stringify({ id: 2, method: "thread/read", params: { threadId: "chat", includeTurns: true } }));
    if (msg.id === 2) { process.stdout.write(JSON.stringify(msg) + "\n"); ws.close(); }
  });
  ws.on("close", () => process.exit(0));
} else if (process.argv.includes("app-server")) {
  if (process.env.IDLE_STDERR) {
    const text = process.env.IDLE_STDERR;
    process.stderr.write(text.slice(0, 12));
    setTimeout(() => process.stderr.write(text.slice(12) + "\n"), 20);
  }
  const traceFile = process.env.IDLE_TRACE; assert.ok(traceFile !== undefined);
  const trace = (msg: object) => fs.appendFileSync(traceFile, JSON.stringify({ ...msg, engine: process.pid }) + "\n");
  // As the engine: a thread's turn events reach every connection subscribed to it.
  const subscribers = new Set<WebSocket>();
  const loaded = new Set<string>();
  const server = http.createServer();
  const wss = new WebSocketServer({ server });
  wss.on("connection", ws => ws.on("message", data => {
    const msg: EngineRequest = JSON.parse(String(data));
    trace(msg);
    const marked = ws as WebSocket & { unsubscribed?: boolean };
    const send = (message: object) => { if (ws.readyState === 1) ws.send(JSON.stringify(message)); };
    if (msg.id === undefined) return;
    if (msg.method === "fixture/turn" || msg.method === "thread/resume") {
      subscribers.add(ws);
      loaded.add("chat");
    }
    if (msg.method === "fixture/turn") {
      const params = msg.params; assert.ok(params);
      send({ method: "turn/started", params: { threadId: "chat", turn: { id: "running" } } });
      if (params.stream) { const timer = setInterval(() => { for (const peer of subscribers) if (peer.readyState === 1) peer.send(JSON.stringify({ method: "item/agentMessage/delta", params: { threadId: "chat", turnId: "running", itemId: "answer", delta: "word " } })); }, 200); setTimeout(() => clearInterval(timer), params.delay); }
      if (params.stream) setTimeout(() => { for (const peer of subscribers) if (peer.readyState === 1) peer.send(JSON.stringify({ method: "turn/completed", params: { threadId: "chat", turn: { id: "running" } } })); }, params.delay);
      else {
      const complete = () => send(marked.unsubscribed
        ? { method: "thread/closed", params: { threadId: "chat" } }
        : params.statusOnly
        ? { method: "thread/status/changed", params: { threadId: "chat", status: { type: "idle" } } }
        : { method: "turn/completed", params: { threadId: "chat", turn: { id: "running" } } });
        if (params.hold) {
          const release = process.env.IDLE_RELEASE; assert.ok(release);
          const watcher = fs.watch(path.dirname(release), () => {
            if (!fs.existsSync(release)) return;
            watcher.close(); complete();
          });
          trace({ held: true });
        } else setTimeout(complete, params.delay);
      }
    }
    if (msg.method === "thread/unsubscribe") marked.unsubscribed = true;
    if (msg.method === "fixture/plan") send({ method: "turn/plan/updated", params: { threadId: "chat", turnId: "saved-turn", plan: [{ step: "preserved plan", status: "completed" }] } });
    if (process.env.IDLE_HOLD === msg.method) return;
    let result = {};
    if (msg.method === "thread/read" || msg.method === "thread/resume") result = { thread: { id: "chat", cwd: process.env.HOME, turns: [], status: { type: "idle" } } };
    if (msg.method === "thread/list") result = { data: [{ id: "chat", cwd: process.env.HOME, preview: "saved native chat" }], nextCursor: null };
    if (msg.method === "thread/loaded/list" && !process.env.IDLE_INCOMPLETE_INVENTORY) result = { data: [...loaded], nextCursor: null };
    if (msg.method === "thread/turns/list") result = { data: [], nextCursor: null };
    if (msg.method === "configRequirements/read") result = { requirements: null };
    const answer = () => send({ id: msg.id, result });
    if (process.env.IDLE_DELAY === msg.method) setTimeout(answer, 600);
    else answer();
  }));
  const listen = process.argv[process.argv.indexOf("--listen") + 1]; assert.ok(listen !== undefined);
  server.listen(listen.replace(/^unix:\/\//, ""));
  process.on("SIGTERM", () => process.exit(0));
} else {
  async function until(predicate: () => unknown, label: string, ms = 5000) {
    const deadline = Date.now() + ms;
    while (!predicate()) { assert(Date.now() < deadline, label); await pause(20); }
  }

  test("the socket is already private before the listening callback runs", async () => {
    const root = createTestTempDir(path.join(os.tmpdir(), "ebs-"));
    const saved = process.env.ELPIS_BRIDGE_SOCKET;
    const mask = process.umask(0o022);
    try {
      process.env.ELPIS_BRIDGE_SOCKET = path.join(root, "bridge.sock");
      const drain = createDrainServer();
      try {
        const mode = fs.lstatSync(drain.sock).mode & 0o777;
        const restored = process.umask();
        await drain.listening;
        assert.equal(mode, 0o600);
        assert.equal(restored, 0o022);
        assert.equal(fs.lstatSync(drain.sock).mode & 0o777, 0o600);
      } finally {
        drain.close();
      }
    } finally {
      process.umask(mask);
      if (saved === undefined) delete process.env.ELPIS_BRIDGE_SOCKET;
      else process.env.ELPIS_BRIDGE_SOCKET = saved;
      removeTestTempDir(root);
    }
  });

  const roots: string[] = []; // every temp home of this run; the last test checks nothing started in one outlives it
  // The pids this run's processes recorded in `name` files (state.json for bridges, engine.json for engines) under root.
  const recorded = (root: string, name: string, key = "pid", token = "token"): Identity[] => {
    const dir = path.join(root, "elpis-bridge");
    let files: string[] = [];
    try { files = fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).filter(file => path.basename(file) === name); } catch { return []; }
    return files.flatMap(file => { try { const info = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")); return [{ pid: info[key], token: info[token] }]; } catch { return []; } });
  };
  async function setup(t: TestContext, extra: NodeJS.ProcessEnv = {}, bundleSource = process.env.ELPIS_IDLE_TEST_BUNDLE ?? source) {
    const root = createTestTempDir(path.join(os.tmpdir(), "ebi-"));
    roots.push(root);
    const env = { PATH: process.env.PATH, HOME: root, ELPIS_HOME: root, CODEX_HOME: root, CODEX_AUTH_HOME: root,
      XDG_RUNTIME_DIR: root, TMPDIR: root, ELPIS_NO_AGY: "1", ACP_BRIDGE_NO_AGENTS: "1",
      ACP_BRIDGE_STORE: path.join(root, "chats.json"), ACP_BRIDGE_LOG: path.join(root, "bridge.log"),
      IDLE_TRACE: path.join(root, "trace"), IDLE_RELEASE: path.join(root, "release"), ELPIS_ENGINE_BIN: path.join(root, "engine"), ...extra };
    fs.writeFileSync(env.IDLE_TRACE, "");
    fs.writeFileSync(env.ELPIS_ENGINE_BIN, `#!${process.execPath}\nimport ${JSON.stringify(self)};\n`, { mode: 0o755 });
    const saved = { chat: { providerHistory: true, turns: [{ id: "saved-turn", startedAt: 1, items: [{ type: "agentMessage", text: "preserve this answer" }] }] } };
    fs.writeFileSync(env.ACP_BRIDGE_STORE, JSON.stringify(saved));
    const bundle = (name: string, from = source) => {
      const dir = path.join(root, name); fs.mkdirSync(dir);
      for (const file of fs.readdirSync(from).filter(file => (file.endsWith(".mjs") || file.endsWith(".mts")) || ["elpis-claude", "package.json", "package-lock.json"].includes(file))) fs.copyFileSync(path.join(from, file), path.join(dir, file));
      fs.symlinkSync(path.join(source, "node_modules"), path.join(dir, "node_modules"));
      return dir;
    };
    const first = bundle("a", bundleSource);
    const children: CapturedChild[] = [], sockets: WebSocket[] = [];
    let endpoint: string | undefined;
    const run = (file: string, args: string[] = [], overrides: NodeJS.ProcessEnv = {}, executable = process.execPath) => {
      const child = Object.assign(spawn(executable, [file, ...args], { env: { ...env, ...overrides }, stdio: ["ignore", "pipe", "pipe"] }), { output: "", errors: "" });
      child.stdout.on("data", data => { child.output += data; }); child.stderr.on("data", data => { child.errors += data; });
      children.push(child); return child;
    };
    const launch = async (dir: string, overrides: NodeJS.ProcessEnv = {}, terminal = false) => {
      const child = terminal ? run(path.join(dir, "elpis-claude"), [], overrides, "/bin/bash")
        : run(path.join(dir, "shared-runtime.mts"), [path.join(dir, "acp-bridge.mts")], overrides);
      await once(child, "exit");
      if (child.exitCode === 0 && !terminal) { const first = child.output.split("\n")[0]; assert.ok(first !== undefined); endpoint = first.trim().replace(/^unix:\/\//, ""); }
      return child;
    };
    t.after(async () => {
      for (const socket of sockets) socket.terminate();
      // Only children/state of this test's private home are ever signalled.
      for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      // Bridges and the engines they started (engine.json): an engine left running holds ~40 MB until reboot.
      const owned = [...recorded(root, "state.json"), ...recorded(root, "engine.json")].filter(p => startToken(p.pid) === p.token);
      for (const p of owned) { try { process.kill(p.pid, "SIGTERM"); } catch {} }
      const deadline = Date.now() + 3000;
      while (owned.some(p => startToken(p.pid) === p.token) && Date.now() < deadline) await pause(50);
      for (const p of owned) if (startToken(p.pid) === p.token) { try { process.kill(p.pid, "SIGKILL"); } catch {} }
      removeTestTempDir(root);
    });
    const connect = async () => {
      assert.ok(endpoint !== undefined);
      const ws = new WebSocket(`ws+unix://${endpoint}:/`); sockets.push(ws); await once(ws, "open");
      let seq = 0; const frames: Frame[] = [];
      ws.on("message", data => frames.push(JSON.parse(String(data))));
      const send = (method: string, params: object = {}) => { const id = ++seq; ws.send(JSON.stringify({ id, method, params })); return id; };
      const call = async (method: string, params: object = {}) => { const id = send(method, params); await until(() => frames.some(msg => msg.id === id), `${method} reply`); const frame = frames.find(msg => msg.id === id); assert.ok(frame); return frame; };
      await call("initialize", { clientInfo: { name: "idle-fixture" }, capabilities: {} });
      return { ws, send, call, frames };
    };
    const records = (): Trace[] => fs.readFileSync(env.IDLE_TRACE, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
    const start = async () => {
      // Accelerate only the existing idle grace timer, without a production test setting.
      const preload = path.join(root, "timer.mjs");
      fs.writeFileSync(preload, "const original = globalThis.setTimeout; globalThis.setTimeout = (fn, ms, ...args) => original(fn, ms === 30_000 ? 200 : ms, ...args);\n");
      const socketPath = path.join(root, "elpis-bridge", "direct.sock"); endpoint = socketPath; fs.mkdirSync(path.dirname(socketPath), { mode: 0o700 });
      const child = run(path.join(first, "acp-bridge.mts"), [], { ELPIS_SHARED_BRIDGE: "1", ELPIS_BRIDGE_SOCKET: socketPath, NODE_OPTIONS: `--import=${preload}` });
      await until(() => fs.existsSync(socketPath), "private bridge starts");
      return child;
    };
    return { root, env, saved, first, bundle, run, launch, connect, records, start };
  }

  test("bridge request and daemon logs redact secrets while the engine sees real requests", async t => {
    const fixtures: { input: string; expected: string }[] = JSON.parse(fs.readFileSync(new URL("./fixtures/log-secrets.json", import.meta.url), "utf8"));
    const f = await setup(t, { IDLE_STDERR: fixtures.map(f => f.input).join("\n"), ACP_BRIDGE_DEBUG: "all" });
    assert.equal((await f.launch(f.first)).exitCode, 0);
    const c = await f.connect();
    for (const [index, fixture] of fixtures.entries()) {
      await c.call("fixture/secret", { text: fixture.input });
      const forwarded = f.records().filter(record => record.method === "fixture/secret").at(-1);
      assert.ok(forwarded?.params?.text === fixture.input, `engine gets real fixture ${index}`);
      const lines = fs.readFileSync(f.env.ACP_BRIDGE_LOG, "utf8").split("\n");
      const request = lines.filter(line => line.includes('"method":"fixture/secret"')).at(-1);
      assert.ok(request);
      assert.ok(JSON.parse(request.slice(request.indexOf("{"))).params.text === fixture.expected, `bridge stores safe fixture ${index}`);
    }
    const daemonFile = fs.readdirSync(path.join(f.root, "elpis-bridge"), { recursive: true, encoding: "utf8" }).find(file => file.endsWith("daemon.log"));
    assert.ok(daemonFile);
    const daemon = fs.readFileSync(path.join(f.root, "elpis-bridge", daemonFile), "utf8");
    for (const [index, fixture] of fixtures.entries()) {
      if (fixture.input !== fixture.expected) assert.ok(!daemon.includes(fixture.input), `daemon removes fixture ${index}`);
    }
    assert.ok(daemon.includes("[redacted:anthropic]"), "split stderr credential is redacted");
    assert.ok(daemon.includes("[redacted:env]"), "opaque stderr credentials are redacted before log prefixes");
  });

  for (const method of ["thread/start", "thread/resume", "thread/read"]) test(`detached unanswered ${method} bookkeeping cannot hold the bridge forever`, async t => {
    const f = await setup(t, { IDLE_HOLD: method }); const child = await f.start(); const c = await f.connect();
    c.send(method, { threadId: "chat", includeTurns: true, cwd: f.root, ...(method === "thread/start" ? { model: "claude/sonnet" } : {}) });
    await until(() => f.records().some(msg => msg.method === method), "engine received pending request");
    c.ws.close(); await once(c.ws, "close");
    await until(() => child.exitCode === 0, "unattached bookkeeping releases idle bridge", 1800);
  });

  test("idle is checked again after an internal read finishes after turn completion", async t => {
    const f = await setup(t, { IDLE_DELAY: "thread/read" }); const child = await f.start(); const c = await f.connect();
    await c.call("fixture/turn", { delay: 400 });
    c.send("thread/read", { threadId: "chat", includeTurns: true });
    await until(() => f.records().some(msg => msg.method === "thread/read"), "read started");
    c.ws.close(); await once(c.ws, "close");
    await until(() => child.exitCode === 0, "finished read triggers idle check", 1800);
  });

  for (const statusOnly of [false, true]) test(`detached native/background work survives until ${statusOnly ? "idle status" : "completion"}`, async t => {
    const f = await setup(t); const child = await f.start(); const c = await f.connect();
    await c.call("fixture/turn", { hold: true, statusOnly });
    await until(() => f.records().some(record => record.held), "fixture work is held");
    c.ws.close(); await once(c.ws, "close");
    await until(() => fs.readFileSync(f.env.ACP_BRIDGE_LOG, "utf8").includes("tui disconnected"), "the bridge sees its last viewer leave");
    assert.ok(child.pid);
    const token = startToken(child.pid); assert.ok(token);
    assert.equal(await requestIdleRetirement(path.join(f.root, "elpis-bridge", "direct.sock"), child.pid, token), false,
      "the real owner cannot retire while detached work is held");
    assert.equal(child.exitCode, null, "running work keeps bridge alive after disconnect");
    fs.writeFileSync(path.join(f.root, "release"), "release");
    await until(() => child.exitCode === 0, "work completion releases idle bridge", 1800);
  });

  test("an unsubscribed native turn releases engineTurns on the engine's thread/closed broadcast", async t => {
    const f = await setup(t); const child = await f.start(); const c = await f.connect();
    await c.call("fixture/turn", { hold: true });
    await until(() => f.records().some(record => record.held), "fixture work is held");
    await c.call("thread/unsubscribe", { threadId: "chat" });
    c.ws.close(); await once(c.ws, "close");
    assert.equal(child.exitCode, null, "unsubscribed background work still runs");
    fs.writeFileSync(path.join(f.root, "release"), "release");
    await until(() => child.exitCode === 0, "thread/closed clears the otherwise stranded engineTurns entry", 1800);
  });

  // 1 Nov, Masih, after "an Elpis bridge … is already running with a different configuration, so this terminal was not
  // started": "I hate such errs. I don't like to get them any longer." Proxy settings alone never refuse a start.
  test("a launch whose proxy settings differ joins a busy bridge, and replaces an idle one", async t => {
    const f = await setup(t);
    const statePid = () => {
      const file = fs.readdirSync(path.join(f.root, "elpis-bridge"), { recursive: true, encoding: "utf8" }).find(name => name.endsWith("state.json"));
      assert.ok(file);
      return JSON.parse(fs.readFileSync(path.join(f.root, "elpis-bridge", file), "utf8")).pid;
    };
    assert.equal((await f.launch(f.first, { HTTP_PROXY: "http://127.0.0.1:1" })).exitCode, 0);
    const before = statePid(), c = await f.connect();
    const joined = await f.launch(f.first, { HTTP_PROXY: "http://127.0.0.1:2" });
    assert.equal(joined.exitCode, 0, joined.errors);
    assert.equal(statePid(), before, "a bridge in use is joined, not stopped");
    const bridgeLog = path.join(f.root, 'bridge.log'), offset = fs.statSync(bridgeLog).size;
    c.ws.close(); await once(c.ws, "close");
    await until(() => fs.readFileSync(bridgeLog, 'utf8').slice(offset).includes('tui disconnected'), 'bridge observes the client disconnect');
    const replaced = await f.launch(f.first, { HTTP_PROXY: "http://127.0.0.1:3" });
    assert.equal(replaced.exitCode, 0, replaced.errors);
    assert.notEqual(statePid(), before, "an idle bridge restarts with this launch's proxy settings");
  });

  test("two private bundles hand over gracefully and reopen saved chats", async t => {
    const f = await setup(t, {}, process.env.ELPIS_IDLE_OLD_BUNDLE ?? source);
    const second = f.bundle("b");
    // Started as the desktop app and the shell launcher start it, with NODE_USE_ENV_PROXY=1: a bridge whose settings
    // differ is deliberately not stopped (handover-claude.test.mts, "mixed configuration changes").
    assert.equal((await f.launch(f.first, { NODE_USE_ENV_PROXY: "1" })).exitCode, 0);
    const c = await f.connect();
    assert.equal((await c.call("thread/read", { threadId: "chat", includeTurns: true })).result?.thread?.turns?.[0]?.items?.[0]?.text, "preserve this answer");
    // A bridge-owned write, beyond the already saved transcript, must survive stopBridge.
    await c.call("fixture/plan");
    await until(() => JSON.parse(fs.readFileSync(f.env.ACP_BRIDGE_STORE, "utf8")).chat.plan?.plan?.[0]?.step === "preserved plan", "bridge saves its plan");
    c.ws.close(); await once(c.ws, "close");
    const result = await f.launch(second, {}, true);
    assert.equal(result.exitCode, 0, result.errors);
    assert.match(result.output, /preserve this answer/, "shell launcher started a terminal on the replacement bridge");
    const reopened = await f.connect();
    assert.equal((await reopened.call("thread/list", {})).result?.data?.[0]?.id, "chat");
    assert.equal((await reopened.call("thread/read", { threadId: "chat", includeTurns: true })).result?.thread?.turns?.[0]?.items?.[0]?.text, "preserve this answer");
    assert.deepEqual(JSON.parse(fs.readFileSync(f.env.ACP_BRIDGE_STORE, "utf8")).chat.turns, f.saved.chat.turns);
    assert.equal(JSON.parse(fs.readFileSync(f.env.ACP_BRIDGE_STORE, "utf8")).chat.plan.plan[0].step, "preserved plan");
  });

  test("a terminal from a different bundle joins the busy running one with that bundle's engine, which then hands over", async t => {
    const f = await setup(t, {}, process.env.ELPIS_IDLE_OLD_BUNDLE ?? source); const second = f.bundle("b");
    // As the desktop and the shell launcher both start it: with NODE_USE_ENV_PROXY=1.
    assert.equal((await f.launch(f.first, { NODE_USE_ENV_PROXY: "1" })).exitCode, 0); const c = await f.connect();
    await c.call("fixture/turn", { delay: 8000 });
    const entry = fs.readdirSync(path.join(f.env.XDG_RUNTIME_DIR, "elpis-bridge"))[0]; assert.ok(entry);
    const stateFile = path.join(f.env.XDG_RUNTIME_DIR, "elpis-bridge", entry, "state.json");
    const running = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    const result = await f.launch(second, { NODE_USE_ENV_PROXY: "1" });
    assert.equal(result.exitCode, 0, result.errors);
    assert.deepEqual(result.output.trim().split("\n").slice(1), [`engine ${running.engine}`], "the launcher names the running installation's engine");
    assert.match(result.errors, /using the Elpis already running/);
    // The shell launcher runs that engine, not this installation's (which would fail loudly here).
    const wrong = path.join(f.root, "wrong-engine"); fs.writeFileSync(wrong, "#!/bin/sh\necho WRONG_ENGINE; exit 3\n", { mode: 0o755 });
    const terminal = await f.launch(second, { ELPIS_ENGINE_BIN: wrong }, true);
    assert.equal(terminal.exitCode, 0, terminal.errors); assert.doesNotMatch(terminal.output, /WRONG_ENGINE/); assert.match(terminal.output, /preserve this answer/);
    assert.equal(startToken(running.pid), running.token, "the running bridge is kept while it works");
    assert.ok((await c.call("thread/list", {})).result?.data?.length);
    // It gives the newer bundle new connections at once and its clients reconnect to that one.
    const state = () => { try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { return {}; } };
    let switched = state();
    await until(() => {
      const current = state();
      if (!current.pid || current.pid === running.pid || !fs.existsSync(path.join(path.dirname(stateFile), "bridge.sock"))) return false;
      switched = current;
      return true;
    }, "the newer bundle takes over", 25000);
    assert.equal(switched.script, fs.realpathSync(path.join(second, "acp-bridge.mts")));
    await until(() => c.ws.readyState !== WebSocket.OPEN, "the old bridge's clients were disconnected");
    assert.equal((await (await f.connect()).call("thread/read", { threadId: "chat", includeTurns: true })).result?.thread?.turns?.[0]?.items?.[0]?.text, "preserve this answer");
  });

  test("an incomplete loaded chat inventory keeps the running bridge and reply intact", async t => {
    const f = await setup(t, { IDLE_INCOMPLETE_INVENTORY: "1" });
    assert.equal((await f.launch(f.first)).exitCode, 0);
    const [running] = recorded(f.root, "state.json"); assert.ok(running);
    const c = await f.connect();
    await c.call("thread/resume", { threadId: "chat" });
    await c.call("fixture/turn", { hold: true });
    await until(() => f.records().some(record => record.held), "the original engine holds the turn");
    const joined = await f.launch(f.bundle("b"));
    assert.equal(joined.exitCode, 0, joined.errors);
    await until(() => fs.readFileSync(f.env.ACP_BRIDGE_LOG, "utf8").includes("handover deferred: Incomplete loaded chat inventory"),
      "the bridge refuses to transfer an unknown set of writers");
    assert.deepEqual(recorded(f.root, "state.json"), [running]);
    assert.equal(startToken(running.pid), running.token);
    assert.equal(c.ws.readyState, WebSocket.OPEN);
    assert.ok((await c.call("thread/list")).result?.data?.length);
    fs.writeFileSync(f.env.IDLE_RELEASE, "release");
    await until(() => c.frames.some(m => m.method === "turn/completed" && m.params?.turn?.id === "running"), "the original client receives the reply");
    assert.equal(c.frames.filter(m => m.method === "turn/completed").length, 1);
    assert.equal(f.records().filter(m => m.method === "fixture/turn").length, 1);
  });

  test("a newer bundle takes over within seconds while a turn streams; the turn finishes on the old bridge and reaches the client", { timeout: 60000 }, async t => {
    const f = await setup(t, {}, process.env.ELPIS_IDLE_OLD_BUNDLE ?? source); const second = f.bundle("b");
    assert.equal((await f.launch(f.first)).exitCode, 0);
    const c = await f.connect();
    await c.call("thread/resume", { threadId: "chat" });
    await c.call("fixture/turn", { delay: 12000, stream: true });
    const entry = fs.readdirSync(path.join(f.env.XDG_RUNTIME_DIR, "elpis-bridge"))[0]; assert.ok(entry);
    const dir = path.join(f.env.XDG_RUNTIME_DIR, "elpis-bridge", entry);
    const state = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")); } catch { return {}; } };
    const running = state(), alive = () => startToken(running.pid) === running.token;
    const installedAt = Date.now();
    assert.equal((await f.launch(second)).exitCode, 0); // the install: a launcher of the newer bundle
    let switched = state();
    await until(() => {
      const current = state();
      if (!current.pid || current.pid === running.pid) return false;
      switched = current;
      return true;
    }, "the newer bundle serves new connections while the turn runs", 10000);
    t.diagnostic(`hand-over took ${Date.now() - installedAt} ms`);
    assert.equal(switched.script, fs.realpathSync(path.join(second, "acp-bridge.mts")));
    assert.ok(alive(), "the old bridge keeps running its turn");
    await until(() => c.ws.readyState !== WebSocket.OPEN, "the old bridge's client is asked to reconnect");
    // The reconnecting client follows the running chat through the newer bridge and gets the turn's end.
    const d = await f.connect();
    await d.call("thread/resume", { threadId: "chat" });
    await until(() => d.frames.some(m => m.method === "item/agentMessage/delta"), "the turn keeps streaming to the reconnected client", 5000);
    await until(() => d.frames.some(m => m.method === "turn/completed" && m.params?.turn?.id === "running"), "the turn's end reaches the client", 15000);
    await until(() => !alive(), "the old bridge exits once its turn is done", 10000);
    assert.equal([...c.frames, ...d.frames].filter(m => m.method === "turn/completed").length, 1, "its end arrives once across reconnect");
    assert.equal(f.records().filter(m => m.method === "fixture/turn").length, 1, "reconnecting never repeats the turn");
    // The chat now runs on the newer bridge's engine.
    const e = await f.connect();
    await e.call("thread/resume", { threadId: "chat" });
    await e.call("fixture/turn", { delay: 50 });
    const engines = new Set(f.records().filter(m => m.method === "fixture/turn").map(m => m.engine));
    assert.equal(engines.size, 2, "the next turn runs on the newer engine");
  });

  // Proxy-only differences no longer refuse (1 Nov, test above); another setting, such as the Claude account, still does.
  test("configuration differences alone keep the existing refusal", async t => {
    const f = await setup(t);
    assert.equal((await f.launch(f.first)).exitCode, 0);
    const result = await f.launch(f.first, { CLAUDE_CONFIG_DIR: path.join(f.root, "other-account") });
    assert.equal(result.exitCode, 1); assert.match(result.errors, /different configuration/);
    assert.ok((await (await f.connect()).call("thread/list", {})).result?.data?.length);
  });

  test("missing or stale owner information cannot retire an idle bridge", async t => {
    const f = await setup(t);
    const launch = await f.launch(f.first);
    assert.equal(launch.exitCode, 0, launch.errors);
    const socket = launch.output.trim().replace(/^unix:\/\//, "");
    const stateFile = path.join(path.dirname(socket), "state.json");
    const original = fs.readFileSync(stateFile, "utf8");
    const owner: Identity = JSON.parse(original);
    assert.equal(await requestIdleRetirement(socket, owner.pid, owner.token + "-stale"), false);
    // The launcher can establish liveness without a start token, but cannot prove ownership.
    const uncertain = JSON.stringify({ ...JSON.parse(original), token: null });
    fs.writeFileSync(stateFile, uncertain);
    try {
      const result = await f.launch(f.first, { HTTP_PROXY: "http://127.0.0.1:1" });
      assert.equal(result.exitCode, 0, result.errors);
      assert.match(result.errors, /joining the running Elpis bridge/);
      assert.equal(startToken(owner.pid), owner.token);
      assert.equal(fs.readFileSync(stateFile, "utf8"), uncertain);
      assert.ok((await (await f.connect()).call("thread/list", {})).result?.data?.length);
    } finally {
      if (fs.existsSync(stateFile) && fs.readFileSync(stateFile, "utf8") === uncertain) fs.writeFileSync(stateFile, original);
    }
  });

  // 1 Nov, Masih: "make such leftovers don't appear again". The memory guard kills a bridge with SIGKILL; its engine
  // must not live on, holding memory, until Elpis is next launched in the same home.
  test("an engine exits within seconds when its bridge is killed with SIGKILL", async t => {
    const f = await setup(t);
    assert.equal((await f.launch(f.first)).exitCode, 0);
    assert.ok((await (await f.connect()).call("thread/list", {})).result?.data?.length);
    const [engine] = recorded(f.root, "engine.json"), [bridge] = recorded(f.root, "engine.json", "bridgePid", "bridgeToken");
    assert.ok(engine && bridge);
    assert.equal(startToken(engine.pid), engine.token, "the engine runs");
    process.kill(bridge.pid, "SIGKILL");
    await until(() => startToken(engine.pid) !== engine.token, "the engine is gone within 5 s of its bridge", 5000);
  });

  // Four engines from this file once outlived their deleted homes. Nothing a test here started may survive the run.
  test("no process started in this run's temp homes survives", async () => {
    const survivors = () => fs.readdirSync("/proc").filter(pid => /^\d+$/.test(pid) && Number(pid) !== process.pid).flatMap(pid => {
      try { const args = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " "); return roots.some(root => args.includes(root)) ? [`${pid}: ${args}`] : []; } catch { return []; }
    });
    const deadline = Date.now() + 5000;
    while (survivors().length && Date.now() < deadline) await pause(100);
    assert.deepEqual(survivors(), []);
  });
}
