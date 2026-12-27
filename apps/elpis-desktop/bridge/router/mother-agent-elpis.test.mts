import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, existsSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { waitFor } from "./executor/fixtures.mts";
import { createServer } from "node:http";
import { once } from "node:events";
import type { StateView } from "./app/http.mts";
import { WebSocketServer } from "ws";
import { CHAT, panel, fixture, roles } from "./mother-agent.fixtures.mts";
import { elpisChatRefusal } from "./mother-agent.mts";

test("clear refreshes a stale catalog and preserves the exact saved choice", async () => {
  const h = fixture({ distinctChats: true }), mother = h.create();
  try {
    await h.client.initialize();
    await mother.save({ version: mother.snapshot().version, enabled: true });
    const list = h.client.models.bind(h.client);
    let refreshed = false;
    h.client.models = async options => {
      if (options && typeof options === "object" && "refresh" in options && options.refresh) refreshed = true;
      const page = await list(options);
      return refreshed ? page : { ...page, data: [] };
    };
    const result = await mother.clearChat(CHAT);
    assert.ok(refreshed);
    assert.equal(result.thread.previousElpisChatId, CHAT);
    assert.equal(h.calls.findLast(c => c.method === "thread/start")?.params.model, "chosen-main");
  } finally {
    await mother.close(); h.client.close(); rmSync(h.home, { recursive: true, force: true });
  }
});

test("clear replaces a retired router choice only when the previous chat and main setting agree", async () => {
  const h = fixture({ distinctChats: true }), mother = h.create();
  try {
    await h.client.initialize();
    await mother.save({ version: mother.snapshot().version, enabled: true });
    const dispatch = { provider: "openai", model: "retired", reasoningEffort: "medium" };
    const worker = roles("saved").worker;
    await mother.save({ version: mother.snapshot().version, roles: { dispatch, worker } });
    const read = h.client.readThreadMetadata.bind(h.client);
    let model = "chosen-background", modelProvider = "openai";
    h.client.readThreadMetadata = async id => ({ ...await read(id), model, modelProvider });
    await assert.rejects(mother.clearChat(CHAT), /retired is unavailable/);
    model = "chosen-main";
    modelProvider = "another-provider";
    await assert.rejects(mother.clearChat(CHAT), /retired is unavailable/);
    assert.deepEqual(mother.snapshot().roles, { dispatch, worker });
    assert.equal(h.calls.filter(c => c.method === "thread/start").length, 1);
    modelProvider = "openai";
    const result = await mother.clearChat(CHAT);
    assert.equal(result.thread.previousElpisChatId, CHAT);
    assert.equal(h.calls.findLast(c => c.method === "thread/start")?.params.model, "chosen-main");
    await mother.start();
    assert.deepEqual(mother.snapshot().roles, { dispatch: { ...dispatch, model }, worker });
  } finally {
    await mother.close(); h.client.close(); rmSync(h.home, { recursive: true, force: true });
  }
});

test("clear opens a new router chat and keeps the original transcript accessible", async () => {
  const h = fixture({ distinctChats: true }), mother = h.create();
  try {
    await h.client.initialize();
    await mother.save({ version: mother.snapshot().version, enabled: true });
    const dispatch = mother.snapshot().roles.dispatch;
    await h.client.appendUser(CHAT, { id: "original", text: "Earlier message" });
    const result = await mother.clearChat(CHAT);
    assert.notEqual(result.thread.id, CHAT);
    assert.equal(result.thread.motherAgent, true);
    assert.deepEqual(mother.snapshot().roles.dispatch, dispatch);
    assert.equal(result.thread.previousElpisChatId, CHAT);
    assert.equal((await h.client.readThread(result.thread.id, {})).data.length, 0);
    assert.equal((await h.client.readThread(CHAT, {})).data[0]?.item.id, "original");
    await assert.rejects(mother.clearChat(CHAT), /not the Elpis chat/);
    assert.equal(h.calls.some(call => call.method === "thread/archive" || call.method === "thread/delete"), false);
  } finally {
    await mother.close(); h.client.close(); rmSync(h.home, { recursive: true, force: true });
  }
});

test("restart guard follows real router sessions and delivery", async () => {
  const h = fixture(), mother = h.create();
  try {
    await h.client.initialize();
    await mother.save({ version: mother.snapshot().version, enabled: true });
    const app = (mother as unknown as { app: import("./app.mts").MotherApp }).app;
    const sessions = app.workers.sessions;
    assert.equal(mother.busy(), false);
    assert.equal(h.workers.connections.size, 0);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    h.workers.hold = async method => { if (method === "thread/start") await held; };
    const delivery = sessions.prompt(app.masterId, "held", "Inspect", "steer");
    try {
      await waitFor(() => assert.ok(h.workers.calls.some(call => call.method === "thread/start")));
      assert.equal(mother.busy(), true, "attaching the first session prevents restart");
    } finally {
      release();
      await delivery;
    }
    assert.equal(mother.busy(), true, "an active router session prevents restart");
    h.workers.finish(sessions.nativeId(app.masterId)!);
    await waitFor(() => assert.equal(mother.busy(), false, "a completed turn permits restart"));
  } finally {
    await mother.close(); h.client.close(); rmSync(h.home, { recursive: true, force: true });
  }
});

test("restart guard holds through appended message intake", async () => {
  const h = fixture(), mother = h.create();
  let releaseRead!: () => void, reachedRead!: () => void;
  try {
    await h.client.initialize();
    await mother.save({ version: mother.snapshot().version, enabled: true });
    const originalRead = h.client.readThread.bind(h.client), originalAppend = h.client.appendUser.bind(h.client);
    let armed = false;
    const held = new Promise<void>(resolve => { releaseRead = resolve; });
    const reached = new Promise<void>(resolve => { reachedRead = resolve; });
    h.client.appendUser = async (...args) => { const entry = await originalAppend(...args); armed = true; return entry; };
    h.client.readThread = async (...args) => { if (armed) { reachedRead(); await held; } return originalRead(...args); };
    await mother.send(CHAT, { text: "Inspect this project" });
    await reached;
    assert.equal(mother.busy(), true, "the accepted message is still waiting for its history read");
    const status = mother.resumed(CHAT, { thread: { id: CHAT } }) as { activeTurnId?: string };
    assert.ok(status.activeTurnId, "the window already shows Working during intake");
    armed = false; releaseRead();
    await waitFor(() => assert.ok([...h.workers.threads.values()][0]?.turns.length));
    assert.equal(mother.busy(), true, "routing remains protected after intake");
  } finally {
    releaseRead?.(); await mother.close(); h.client.close(); rmSync(h.home, { recursive: true, force: true });
  }
});

test("restart guard holds while resend reads the original message", async () => {
  const h = fixture(), mother = h.create();
  let release!: () => void, reached!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const reading = new Promise<void>(resolve => { reached = resolve; });
  try {
    await h.client.initialize();
    await mother.save({ version: mother.snapshot().version, enabled: true });
    const originalRead = h.client.readThread.bind(h.client);
    h.client.readThread = async (...args) => { reached(); await held; return originalRead(...args); };
    const resend = mother.resend(CHAT, { beforeTurnId: "missing", text: "Try again" });
    await reading;
    assert.equal(mother.busy(), true);
    release();
    await assert.rejects(resend, /no longer/);
    assert.equal(mother.busy(), false);
  } finally {
    release(); await mother.close(); h.client.close(); rmSync(h.home, { recursive: true, force: true });
  }
});

test("an offline executor remains paused until Elpis is enabled, independently of the saved processing pause", async () => {
  const h = fixture(),
    mother = h.create();
  try {
    await h.client.initialize();
    assert.equal((await panel<StateView>(mother, "state")).paused, true);
    await panel(mother, "executor/pause", { paused: false }, "POST");
    assert.equal((await panel<StateView>(mother, "state")).paused, true);
    assert.equal(h.adapterStarts, 0);
    await mother.save({ version: mother.snapshot().version, enabled: true });
    assert.equal((await panel<StateView>(mother, "state")).paused, false);
    await panel(mother, "executor/pause", { paused: true }, "POST");
    assert.equal((await panel<StateView>(mother, "state")).paused, true);
    assert.ok(h.adapterStarts > 0);
  } finally {
    await mother.close();
    h.client.close();
    rmSync(h.home, { recursive: true, force: true });
  }
});

test("the panel reports off, missing model, running and disconnected states without inventing startup", async () => {
  const h = fixture(),
    mother = h.create();
  try {
    await h.client.initialize();
    await mother.start();
    const off = await panel<StateView>(mother, "state");
    assert.equal(off.health.runtime?.state, "paused");
    assert.match(off.health.runtime?.detail ?? "", /off/i);
    assert.equal(off.setup.accounts, null);
    assert.equal(h.adapterStarts, 0);
    h.unsetDefaults();
    await mother.save({ version: mother.snapshot().version, enabled: true });
    const missing = await panel<StateView>(mother, "state");
    assert.equal(missing.health.runtime?.state, "error");
    assert.match(missing.health.runtime?.detail ?? "", /model/i);
    await mother.save({ version: mother.snapshot().version, roles: roles("saved") });
    const running = await panel<StateView>(mother, "state");
    assert.equal(running.health.runtime?.state, "ready");
    h.client.close();
    const disconnected = await panel<StateView>(mother, "state");
    assert.equal(disconnected.health.runtime?.state, "error");
    assert.match(disconnected.health.runtime?.detail ?? "", /connect/i);
  } finally {
    await mother.close();
    h.client.close();
    rmSync(h.home, { recursive: true, force: true });
  }
});

test("Elpis starts with the native default when no model or provider was configured", async () => {
  const h = fixture(), mother = h.create();
  try {
    h.unsetDefaults();
    h.setNativeDefault("chosen-background");
    await h.client.initialize();
    await mother.save({ version: mother.snapshot().version, enabled: true });
    const state = await panel<StateView>(mother, "state");
    assert.equal(state.health.runtime?.state, "ready");
    assert.equal(mother.snapshot().threadId, CHAT);
    assert.deepEqual(mother.snapshot().roles, {
      dispatch: { provider: "openai", model: "chosen-background" },
      worker: { provider: "openai", model: "chosen-background" },
    });
    assert.equal(h.calls.find(call => call.method === "thread/start")?.params.model, "chosen-background");
    assert.equal(h.calls.find(call => call.method === "thread/start")?.params.modelProvider, undefined);
    await mother.send(CHAT, { text: "Check the selected model" });
    await waitFor(() => assert.ok([...h.workers.threads.values()][0]?.turns.length));
    assert.equal(h.workers.calls.find(call => call.method === "thread/start")?.params.model, "chosen-background");
    assert.equal(state.paused, false);
  } finally {
    await mother.close(); h.client.close(); rmSync(h.home, { recursive: true, force: true });
  }
});

test("Elpis does not start on an arbitrary model when the native catalog has no default", async () => {
  const h = fixture(), mother = h.create();
  try {
    h.unsetDefaults();
    await h.client.initialize();
    await mother.save({ version: mother.snapshot().version, enabled: true });
    const state = await panel<StateView>(mother, "state");
    assert.equal(state.health.runtime?.state, "error");
    assert.match(state.health.runtime?.detail ?? "", /choose a model/i);
    assert.equal(mother.snapshot().threadId, null);
    assert.equal(h.calls.some(call => call.method === "thread/start"), false);
  } finally {
    await mother.close(); h.client.close(); rmSync(h.home, { recursive: true, force: true });
  }
});

test("saved router roles take precedence over the native default", async () => {
  const h = fixture(), mother = h.create();
  try {
    h.unsetDefaults();
    h.setNativeDefault("chosen-main");
    await h.client.initialize();
    await mother.save({ version: mother.snapshot().version, roles: roles("saved") });
    await mother.save({ version: mother.snapshot().version, enabled: true });
    assert.deepEqual(mother.snapshot().roles, roles("saved"));
    assert.equal(h.calls.find(call => call.method === "thread/start")?.params.model, "router-saved");
    assert.equal((await panel<StateView>(mother, "state")).health.runtime?.state, "ready");
  } finally {
    await mother.close(); h.client.close(); rmSync(h.home, { recursive: true, force: true });
  }
});

test("a router model saved in the agent panel replaces the running router session", async () => {
  const h = fixture({ fresh: true }),
    mother = h.create();
  try {
    await h.client.initialize();
    await mother.start();
    await mother.send(CHAT, { text: "Keep this goal through a router model change." });
    await waitFor(() => assert.ok([...h.workers.threads.values()][0]?.turns.length));
    const settings = await panel<{ blocks: { eval: { revision: number; value: object } } }>(mother, "settings");
    await panel(mother, "settings/eval", {
      revision: settings.blocks.eval.revision,
      value: { ...settings.blocks.eval.value, model: { provider: "openai", model: "router-saved" } },
    });
    await waitFor(() => assert.equal(h.workers.calls.filter(call => call.method === "thread/start").length, 2));
    assert.equal(h.workers.calls.findLast(call => call.method === "thread/start")?.params.model, "router-saved");
    assert.ok(h.workers.calls.some(call => call.method === "thread/archive"));
    await waitFor(() =>
      assert.match(
        JSON.stringify([...h.workers.threads.values()][1]?.turns),
        /Keep this goal through a router model change/,
      ),
    );
    await mother.start();
    assert.equal(
      h.workers.calls.filter(call => call.method === "turn/start").length,
      2,
      "A reconnect must not replay an already delivered candidate",
    );
  } finally {
    await mother.close();
    h.client.close();
    rmSync(h.home, { recursive: true, force: true });
  }
});

test("the router joins this profile’s explicit bridge socket and ignores another profile’s endpoint", async () => {
  const h = fixture({ fresh: true, native: true }),
    server = createServer(),
    sockets = new WebSocketServer({ server });
  const socketPath = join(h.home, "bridge.sock");
  const previous = { ELPIS_HOME: process.env.ELPIS_HOME, ELPIS_APP_BRIDGE_SOCKET: process.env.ELPIS_APP_BRIDGE_SOCKET };
  sockets.on("connection", socket => {
    const connection = h.workers.connect();
    connection.listeners.add(value => socket.send(JSON.stringify(value)));
    socket.on("close", () => connection.close());
    socket.on("message", raw => {
      const bytes = Buffer.isBuffer(raw) ? raw : Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw);
      const message = JSON.parse(bytes.toString("utf8")) as {
        id?: string | number;
        method?: string;
        params?: object;
        result?: object;
      };
      if (message.id === undefined) return;
      if (!message.method) {
        connection.respond?.(message.id, message.result ?? {});
        return;
      }
      const result =
        message.method === "initialize" ? Promise.resolve({}) : connection.call(message.method, message.params ?? {});
      void result.then(result => socket.send(JSON.stringify({ id: message.id, result })));
    });
  });
  server.listen(socketPath);
  await once(server, "listening");
  chmodSync(socketPath, 0o600);
  process.env.ELPIS_HOME = h.home;
  process.env.ELPIS_APP_BRIDGE_SOCKET = socketPath;
  let mother = h.create();
  try {
    await h.client.initialize();
    await mother.start();
    assert.equal(mother.snapshot().error, undefined);
    assert.equal(h.workers.connections.size, 0);
    await mother.send(CHAT, { text: "Check the bridge" });
    await waitFor(() => assert.ok([...h.workers.threads.values()][0]?.turns.length));
    assert.equal(h.workers.calls.filter(call => call.method === "thread/start").length, 1);
    await mother.close();
    process.env.ELPIS_HOME = join(h.home, "other-profile");
    mother = h.create();
    await mother.start();
    assert.match(mother.snapshot().error ?? "", /No running Elpis bridge/);
    await waitFor(() => assert.equal(h.workers.connections.size, 0));
  } finally {
    await mother.close();
    h.client.close();
    for (const socket of sockets.clients) socket.terminate();
    await new Promise<void>(resolve => sockets.close(() => server.close(() => resolve())));
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(h.home, { recursive: true, force: true });
  }
});

test("a fresh install starts Elpis and its pinned chat without any setting", async () => {
  const h = fixture({ fresh: true }),
    { client, create } = h;
  const elpis = create();
  try {
    await client.initialize();
    await elpis.start();
    const on = elpis.snapshot();
    assert.equal(on.enabled, true);
    assert.equal(on.error, undefined);
    assert.ok(on.threadId);
    assert.ok(h.adapterStarts > 0);
    assert.equal(
      (elpis.resumed(on.threadId!, { thread: { id: on.threadId! } }).thread as { model?: string }).model,
      "chosen-main",
    );
    await elpis.chooseRouter({ model: "router-saved", effort: "high" });
    assert.deepEqual(elpis.snapshot().roles?.dispatch, {
      provider: "openai",
      model: "router-saved",
      reasoningEffort: "high",
    });
  } finally {
    await elpis.close();
    client.close();
    rmSync(h.home, { recursive: true, force: true });
  }
});

test("changing the router model replaces its session and the sidebar never lists it", async () => {
  const h = fixture({ fresh: true }),
    { client, workers } = h,
    elpis = h.create();
  try {
    await client.initialize();
    await elpis.start();
    await elpis.send(CHAT, { text: "Keep this request through a model change" });
    await waitFor(() => assert.ok([...workers.threads.values()][0]?.turns.length));
    const first = workers.calls.filter(call => call.method === "thread/start").length;
    await elpis.save({ version: elpis.snapshot().version, roles: roles("router-saved") });
    const starts = workers.calls.filter(call => call.method === "thread/start");
    assert.equal(starts.length, first + 1);
    assert.ok(workers.calls.some(call => call.method === "thread/archive"));
    const router = { id: "replaced-router", cwd: join(h.home, "router") } as never,
      worker = { id: "worker", cwd: join(h.home, "work") } as never;
    assert.deepEqual(
      (await elpis.list([router, worker], {})).map(thread => thread.id).filter(id => id !== CHAT),
      ["worker"],
    );
  } finally {
    await elpis.close();
    client.close();
    rmSync(h.home, { recursive: true, force: true });
  }
});

test("Tidy goes to the configured Elpis chat and can be retried after enabling it", async () => {
  const h = fixture(), mother = h.create();
  try {
    await h.client.initialize();
    await mother.start();
    await assert.rejects(mother.tidy(), /Turn Elpis on/);
    assert.equal(h.adapterStarts, 0);
    await mother.save({ version: mother.snapshot().version, enabled: true });
    assert.equal((await mother.tidy()).routed, true);
    await waitFor(() => assert.ok([...h.workers.threads.values()][0]?.turns.length));
    const main = [...h.workers.threads.keys()][0]!;
    const input = h.workers.threads.get(main)!.turns[0]!.items[0] as { content: { text: string }[] };
    const request = input.content[0]!.text;
    assert.match(request, /Tidy my chats/);
    assert.match(request, /Archive only confirmed clutter/);
    assert.match(request, /Keep chat names, project placements and nesting unchanged/);
    assert.match(request, /Being outside a project is never a reason to archive/);
    assert.match(request, /Leave my chat named mother alone/);
    assert.doesNotMatch(request, /file clear project matches|group task chats/i);
  } finally {
    await mother.close();
    h.client.close();
    rmSync(h.home, { recursive: true, force: true });
  }
});

test("Tidy during startup waits for the enabled Elpis router and delivers once", async () => {
  const h = fixture({ fresh: true }), mother = h.create();
  try {
    await assert.rejects(mother.tidy(), /reconnect/i);
    assert.equal(h.adapterStarts, 0);
    await h.client.initialize();
    const [, result] = await Promise.all([mother.start(), mother.tidy()]);
    assert.equal(result.routed, true);
    assert.equal(h.calls.filter(call => call.method === "thread/start").length, 1);
    await waitFor(() => assert.ok([...h.workers.threads.values()][0]?.turns.length));
    const main = [...h.workers.threads.keys()][0]!;
    await waitFor(() => assert.equal(h.workers.threads.get(main)?.turns.length, 1));
  } finally {
    await mother.close();
    h.client.close();
    rmSync(h.home, { recursive: true, force: true });
  }
});

test("real bridge chat storage stays offline until enabled, then routes persisted input and reopens one Elpis chat", async () => {
  const h = fixture(),
    { home, workers, calls, client, create } = h;
  let mother = create();
  try {
    await client.initialize();
    await mother.start();
    const off = mother.snapshot();
    assert.equal(off.enabled, false);
    assert.equal(off.threadId, null);
    assert.equal(h.adapterStarts, 0);
    assert.equal(existsSync(join(home, "router", "orchestrator.sqlite")), false);
    const on = await mother.save({ version: off.version, enabled: true });
    assert.equal(on.error, undefined);
    assert.equal(on.threadId, CHAT);
    assert.equal(h.name, "Elpis");
    assert.equal(mother.decorate({ id: CHAT }).motherAgent, true);
    assert.equal(
      (await mother.list([], {}))[0]?.id,
      CHAT,
      "A Elpis chat without native turns still appears in the sidebar",
    );
    assert.deepEqual(await mother.list([], { archived: true }), []);
    assert.equal(calls.find(call => call.method === "thread/start")?.params.model, "chosen-main");
    await assert.rejects(mother.save({ version: off.version, enabled: false }), /changed elsewhere/);
    const sent = await mother.send(CHAT, { text: "Inspect this project" });
    assert.equal(sent.routed, true);
    await waitFor(() => assert.ok([...workers.threads.values()][0]?.turns.length));
    const main = [...workers.threads.keys()][0]!;
    const input = workers.threads.get(main)!.turns[0]!.items[0] as { content: { text: string }[] };
    const message = input.content[0]!.text;
    const candidate = JSON.parse(message.slice(message.indexOf("\n") + 1)) as { trigger_id: string };
    const silent = await workers.tool(main, "orchestrator_route", {
      decisions: [{ kind: "ignore", trigger_id: candidate.trigger_id, reason: "no request" }],
    });
    assert.match(JSON.stringify(silent.value), /always gets an answer/, "The Elpis chat never goes silent");
    const routed = await workers.tool(main, "orchestrator_route", {
      decisions: [
        {
          kind: "accept",
          trigger_id: candidate.trigger_id,
          title: "Inspect files",
          worktree_name: "inspect-files",
          acknowledgement: "I will inspect the files.",
        },
      ],
    });
    assert.equal(routed.success, true);
    const ticketId = (routed.value as { results: { ticket: { ticket_id: string } }[] }).results[0]!.ticket.ticket_id;
    await waitFor(() => assert.equal(workers.calls.filter(call => call.method === "thread/start").length, 2));
    assert.equal(workers.calls.find(call => call.method === "thread/start")?.params.model, "chosen-main");
    assert.equal(
      calls.some(call => call.method === "turn/start"),
      false,
      "Input must not run another native turn in the source chat",
    );
    await mother.close();
    mother = create();
    await mother.start();
    const worker = [...workers.threads.keys()][1]!;
    assert.equal(
      (
        await workers.tool(worker, "orchestrator_report", {
          state: "ready",
          summary: "Inspected the files; focused checks passed.",
        })
      ).success,
      true,
    );
    assert.equal(
      (
        await workers.tool(main, "orchestrator_reply", {
          ticket_id: ticketId,
          purpose: "result",
          text: "Inspected the files; focused checks passed.",
        })
      ).success,
      true,
    );
    let history = await client.readThread(CHAT);
    await waitFor(async () => {
      history = await client.readThread(CHAT);
      assert.equal(history.data.filter(entry => entry.item.type === "agentMessage").length, 2);
    });
    assert.equal(history.data[0]?.item.text, "Inspected the files; focused checks passed.");
    await mother.close();
    mother = create();
    await mother.start();
    history = await client.readThread(CHAT);
    assert.equal(history.data.filter(entry => entry.item.type === "agentMessage").length, 2);
    assert.equal(calls.filter(call => call.method === "thread/start").length, 1);
    assert.equal(workers.calls.filter(call => call.method === "thread/start").length, 2);
    const disabled = await mother.save({ version: mother.snapshot().version, enabled: false });
    assert.equal(disabled.enabled, false);
    await assert.rejects(mother.send(CHAT, { text: "Do more" }), /Turn Elpis on/);
  } finally {
    await mother.close();
    client.close();
    rmSync(home, { recursive: true, force: true });
  }
  assert.equal(workers.connections.size, 0);
});

test("persisted explicit role models start a fresh Elpis without global defaults", async () => {
  const h = fixture();
  let mother = h.create();
  try {
    await h.client.initialize();
    await mother.save({ version: mother.snapshot().version, roles: roles("saved") });
    await mother.close();
    h.unsetDefaults();
    mother = h.create();
    const on = await mother.save({ version: mother.snapshot().version, enabled: true });
    assert.equal(on.error, undefined);
    assert.equal(h.calls.find(call => call.method === "thread/start")?.params.model, "router-saved");
    await mother.send(CHAT, { text: "Check the selected model" });
    await waitFor(() => assert.ok([...h.workers.threads.values()][0]?.turns.length));
    assert.equal(h.workers.calls.find(call => call.method === "thread/start")?.params.model, "router-saved");
  } finally {
    await mother.close();
    h.client.close();
    rmSync(h.home, { recursive: true, force: true });
  }
});

test("two Elpis settings windows cannot overwrite role models with a stale version", async () => {
  const h = fixture(),
    mother = h.create();
  try {
    const original = mother.snapshot();
    const saved = await mother.save({ version: original.version, roles: roles("first") });
    assert.notEqual(saved.version, original.version);
    await assert.rejects(
      mother.save({ version: original.version, roles: roles("stale"), enabled: true }),
      /changed elsewhere/,
    );
    assert.deepEqual(mother.snapshot().roles, roles("first"));
    assert.equal(mother.snapshot().enabled, false);
    await mother.save({ version: saved.version, roles: roles("new") });
    assert.deepEqual(mother.snapshot().roles, roles("new"));
  } finally {
    await mother.close();
    h.client.close();
    rmSync(h.home, { recursive: true, force: true });
  }
});

test("the bound Elpis chat respects archive, trash exclusions, undo and permanent deletion", async () => {
  const h = fixture();
  let mother = h.create();
  try {
    await h.client.initialize();
    await mother.save({ version: mother.snapshot().version, enabled: true });
    assert.equal(mother.snapshot().health?.runtime?.state, "ready");
    h.archiveExternally();
    assert.deepEqual(await mother.list([], {}), [], "Native archive paths exclude a chat archived by another client");
    await mother.close();
    mother = h.create();
    await mother.start();
    assert.equal(mother.snapshot().health?.runtime?.state, "paused", "An externally archived Elpis must stay stopped after restart");
    await mother.mutate(CHAT, "unarchiveThread", () => h.client.unarchiveThread(CHAT, {}));
    assert.equal((await mother.list([], {}))[0]?.id, CHAT);
    await assert.rejects(
      mother.mutate(CHAT, "archiveThread", async () => {
        throw new Error("Archive unavailable");
      }),
      /Archive unavailable/,
    );
    assert.equal(mother.snapshot().health?.runtime?.state, "ready", "A failed archive must leave Elpis running");
    await mother.mutate(CHAT, "archiveThread", () => h.client.archiveThread(CHAT, {}));
    assert.equal(mother.snapshot().health?.runtime?.state, "paused");
    assert.deepEqual(await mother.list([], {}), []);
    await mother.mutate(CHAT, "unarchiveThread", () => h.client.unarchiveThread(CHAT, {}));
    assert.equal(mother.snapshot().health?.runtime?.state, "ready");
    assert.equal((await mother.list([], {}))[0]?.id, CHAT);
    assert.deepEqual(await mother.list([], {}, id => id === CHAT), []);
    const started = () => h.calls.filter(call => call.method === "thread/start").length;
    const before = started();
    // The fixture gives every chat one id, so the trash's archive is played by the engine alone here.
    await mother.mutate(CHAT, "trashThread", () => {
      h.archiveExternally();
      return Promise.resolve({ archived: true });
    });
    assert.equal(mother.snapshot().error, undefined);
    assert.equal(started(), before + 1, "Delete in the sidebar clears the Elpis chat: a fresh one starts at once");
    assert.equal(mother.snapshot().health?.runtime?.state, "ready", "The router carries on in the fresh chat without an app restart");
    await mother.mutate(CHAT, "deleteThread", () => h.client.deleteThread(CHAT, {}));
    assert.equal(mother.snapshot().error, undefined);
    assert.equal(mother.snapshot().threadId, CHAT, "Deleting it for good also leaves a fresh chat");
    assert.equal(mother.snapshot().health?.runtime?.state, "ready");
    assert.equal(started(), before + 2);
  } finally {
    await mother.close();
    h.client.close();
    rmSync(h.home, { recursive: true, force: true });
  }
});

test("live updates about the router's own Sessions never reach the sidebar; its workers' do", async () => {
  const h = fixture();
  const mother = h.create();
  const started = (id: string, cwd: string) => ({
    type: "message",
    data: { method: "thread/started", params: { thread: { id, cwd } } },
  });
  const changed = (id: string) => ({
    type: "message",
    data: { method: "thread/status/changed", params: { threadId: id } },
  });
  try {
    assert.equal(mother.hides(changed("session")), false, "A Session is unknown until it is seen in the router's folder");
    assert.equal(mother.hides(started("session", join(h.home, "router"))), true);
    assert.equal(mother.hides(changed("session")), true, "Its later updates stay hidden too");
    assert.equal(mother.hides(started("worker", join(h.home, "router", "work", "count-lines-1"))), false);
    assert.equal(mother.hides(started("chat", "/home/u/project")), false);
    assert.equal(mother.hides({ type: "connection", data: { connected: true } }), false);
  } finally {
    await mother.close();
    h.client.close();
    rmSync(h.home, { recursive: true, force: true });
  }
});

test("the Elpis chat shows the Working mark while the router works for him, and drops it when the work ends", async () => {
  const h = fixture();
  const mother = h.create();
  const turns: { method: string; id: string; status: string; threadId: string }[] = [];
  h.client.on("event", (event: { type?: string; data?: { method?: string; params?: { threadId: string; turn: { id: string; status: string } } } }) => {
    const { method, params } = event.data ?? {};
    if (params && (method === "turn/started" || method === "turn/completed"))
      turns.push({ method, id: params.turn.id, status: params.turn.status, threadId: params.threadId });
  });
  const beat = () => (mother as unknown as { beat(): void }).beat();
  const app = () => (mother as unknown as { app: { working(): boolean } }).app;
  try {
    await h.client.initialize();
    await mother.save({ version: mother.snapshot().version, enabled: true });
    beat();
    assert.equal(turns.length, 0, "A resting router shows nothing");
    let working = true;
    app().working = () => working;
    beat();
    beat();
    assert.equal(turns.length, 1, "One start, however long the work lasts");
    const [started] = turns as [(typeof turns)[number]];
    assert.deepEqual({ ...started, id: "" }, { method: "turn/started", id: "", status: "inProgress", threadId: CHAT });
    const reopened = mother.resumed(CHAT, { thread: { id: CHAT } }) as { activeTurnId?: string };
    assert.equal(reopened.activeTurnId, started.id, "Reopening the chat keeps the mark");
    working = false;
    beat();
    assert.deepEqual(turns.at(-1), { method: "turn/completed", id: started.id, status: "completed", threadId: CHAT });
    assert.equal((mother.resumed(CHAT, { thread: { id: CHAT } }) as { activeTurnId?: string }).activeTurnId, undefined);
  } finally {
    await mother.close();
    h.client.close();
    rmSync(h.home, { recursive: true, force: true });
  }
});

test("Stop in the Elpis chat stops his running jobs, and is quiet when there is none", async () => {
  const h = fixture();
  const mother = h.create();
  try {
    assert.deepEqual(await mother.interrupt(), { interrupted: false }, "A router that is off has nothing to stop");
    await h.client.initialize();
    await mother.save({ version: mother.snapshot().version, enabled: true });
    const app = (mother as unknown as { app: { stopChatWork(): number } }).app;
    assert.equal(app.stopChatWork(), 0, "No job of his is running");
    assert.deepEqual(await mother.interrupt(), { interrupted: false });
    app.stopChatWork = () => 2;
    assert.deepEqual(await mother.interrupt(), { interrupted: true });
  } finally {
    await mother.close();
    h.client.close();
    rmSync(h.home, { recursive: true, force: true });
  }
});

// 11 Nov, Masih: "I tried to go back and it didn't work": Edit in the Elpis chat failed with "The complete input for
// this turn is unavailable". Its messages are the router's, not the engine's turns, so the engine had nothing to replace.
test("an edited message of the Elpis chat is sent again as a new message with what it carried, and nothing above it goes", async () => {
  const h = fixture();
  const mother = h.create();
  try {
    await h.client.initialize();
    await mother.save({ version: mother.snapshot().version, enabled: true });
    const url = "data:image/png;base64,iVBORw0KGgo=";
    const first = await mother.send(CHAT, {
      text: "send it this",
      attachments: [{ id: "shot", name: "shot.png", type: "image", mimeType: "image/png", dataUrl: url }],
    });
    const again = await mother.resend(CHAT, { beforeTurnId: first.turn.id, text: "send the note chat this" });
    assert.equal(again.routed, true);
    assert.equal(again.kept, true, "the window keeps the messages above");
    const mine = (await h.client.readThread(CHAT)).data
      .filter(entry => entry.item.type === "userMessage")
      .map(entry => (entry.item as { content: { type: string; text?: string; url?: string }[] }).content)
      .map(content => content.map(part => part.text ?? part.url));
    assert.deepEqual(
      mine.sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      [
        ["send it this", url],
        ["send the note chat this", url],
      ],
      "both wordings are in the chat, each with the picture",
    );
    await assert.rejects(mother.resend(CHAT, { beforeTurnId: "router-gone", text: "again" }), /no longer in the Elpis chat/);
    await assert.rejects(mother.resend(CHAT, { beforeTurnId: again.turn.id, text: "  " }), /Write a message/);
  } finally {
    await mother.close();
    h.client.close();
    rmSync(h.home, { recursive: true, force: true });
  }
});

test("the router refuses integrations it cannot activate, before saving a message", async () => {
  const h = fixture(), mother = h.create();
  try {
    await h.client.initialize();
    await mother.save({ version: mother.snapshot().version, enabled: true });
    const before = (await h.client.readThread(CHAT)).data.length;
    for (const mention of [
      { name: "writer", path: "/skills/writer/SKILL.md", kind: "skill" },
      { name: "plugin", path: "plugin://plugin@catalog" },
      { name: "server", path: "mcp://server" },
      { name: "app", path: "app://app-id" },
    ]) await assert.rejects(mother.send(CHAT, { text: "Use it", mentions: [mention] }), /cannot activate.*regular chat/i);
    assert.equal((await h.client.readThread(CHAT)).data.length, before);
    const stored = await h.client.appendUser(CHAT, { id: "old-skill", text: "Use writer", content: [
      { type: "text", text: "Use writer" }, { type: "skill", name: "writer", path: "/skills/writer/SKILL.md" },
    ] });
    await assert.rejects(mother.resend(CHAT, { beforeTurnId: stored.turnId, text: "Use it again" }), /cannot activate.*regular chat/i);
    assert.equal((await h.client.readThread(CHAT)).data.length, before + 1, "resend cannot silently flatten a stored skill");
    const accepted = await mother.send(CHAT, { text: "Look at the file", mentions: [{ name: "file", path: "/project/file" }] });
    assert.equal(accepted.routed, true);
  } finally {
    await mother.close(); h.client.close(); rmSync(h.home, { recursive: true, force: true });
  }
});

test("what the Elpis chat does not do is refused in words, and a request it has never heard of is refused too", () => {
  for (const done of ["turns", "steer", "interrupt", "effort", "revert", "rename", "archive", "unarchive", "delete"])
    assert.equal(elpisChatRefusal(done), undefined, done);
  for (const refused of ["rewind", "fork", "compact", "review", "permissions", "service-tier", "folder", "shell", "side-chat"])
    assert.match(elpisChatRefusal(refused) ?? "", /^[A-Z].+\.$/, refused);
  assert.match(elpisChatRefusal("rewind") ?? "", /Edit a message to send it again/);
  assert.match(elpisChatRefusal("something-new") ?? "", /does not take this/);
});

/** His message as the router's main Session received it: the Session's id and the candidate's trigger. */
async function candidateOf(h: ReturnType<typeof fixture>) {
  await waitFor(() => assert.ok([...h.workers.threads.values()][0]?.turns.length));
  const main = [...h.workers.threads.keys()][0]!;
  const input = h.workers.threads.get(main)!.turns[0]!.items[0] as { content: { text: string }[] };
  const message = input.content[0]!.text;
  return { main, trigger: (JSON.parse(message.slice(message.indexOf("\n") + 1)) as { trigger_id: string }).trigger_id };
}
const replies = async (h: ReturnType<typeof fixture>) =>
  (await h.client.readThread(CHAT)).data
    .filter(entry => entry.item.type === "agentMessage")
    .map(entry => String((entry.item as { text?: string }).text));

// R9, 11 Nov: "nothing waits silently". A message the router's model never decided (no answer in time, or an error)
// showed only as a problem in the settings panel: his chat stayed on Working and then went quiet.
test("a message of his that got no decision is said in his chat in one plain line, once", async () => {
  const h = fixture();
  const mother = h.create();
  try {
    await h.client.initialize();
    await mother.save({ version: mother.snapshot().version, enabled: true });
    await mother.send(CHAT, { text: "Fix the failing login test in the desktop app" });
    const { trigger } = await candidateOf(h);
    const app = (mother as unknown as { app: { engine: { decide(id: string, outcome: object): unknown }; pump(): Promise<void> } }).app;
    app.engine.decide(trigger, { kind: "unavailable", reason: { code: "timeout" } });
    await app.pump();
    await waitFor(async () => assert.equal((await replies(h)).length, 1));
    await app.pump();
    assert.deepEqual(await replies(h), [
      "I could not act on \u201cFix the failing login test in the desktop app\u201d: the model did not answer in time. " +
        "Send it again, or choose another model for Elpis in the message box.",
    ]);
  } finally {
    await mother.close();
    h.client.close();
    rmSync(h.home, { recursive: true, force: true });
  }
});

/** The router's own model fails the way the engine reports it: an `error` notice it will not retry, then the failed turn. */
function failMainTurn(h: ReturnType<typeof fixture>, main: string, error: { message: string; codexErrorInfo: unknown }) {
  const turn = h.workers.threads.get(main)!.turns.findLast(turn => turn.status === "inProgress")!;
  h.workers.emit(main, "error", { error, willRetry: false, turnId: turn.id });
  Object.assign(turn, { status: "failed", error });
  h.workers.emit(main, "turn/completed", { turn });
}
async function afterModelFailure(error: { message: string; codexErrorInfo: unknown }) {
  const h = fixture();
  const mother = h.create();
  try {
    await h.client.initialize();
    await mother.save({ version: mother.snapshot().version, enabled: true });
    await mother.send(CHAT, { text: "Fix the failing login test in the desktop app" });
    const { main } = await candidateOf(h);
    const app = (mother as unknown as { app: { working(): boolean; pump(): Promise<void> } }).app;
    assert.equal(app.working(), true, "his message awaits its decision");
    failMainTurn(h, main, error);
    await waitFor(async () => assert.equal((await replies(h)).length, 1));
    await app.pump();
    return { lines: await replies(h), working: app.working() };
  } finally {
    await mother.close();
    h.client.close();
    rmSync(h.home, { recursive: true, force: true });
  }
}

// R9: a usage-limit error of the router's model waited out the decision's deadline in silence (two re-sends of 120 s
// each), and then said "the model did not answer in time", which is not why.
test("a usage-limit error of the router's model is said in his chat in one line, and the chat is not left working", async () => {
  const { lines, working } = await afterModelFailure({
    message: "You've hit your usage limit. Try again at 3:00 PM.",
    codexErrorInfo: "usageLimitExceeded",
  });
  assert.deepEqual(lines, [
    "I could not act on “Fix the failing login test in the desktop app”: the model for Elpis reached its usage limit " +
      "(You've hit your usage limit. Try again at 3:00 PM.). Wait for the limit to reset, or choose another model for Elpis in the message box.",
  ]);
  assert.equal(working, false);
});

test("another error of the router's model is said in his chat in one line, and the chat is not left working", async () => {
  const { lines, working } = await afterModelFailure({
    message: "unexpected status 400 Bad Request: The requested model does not exist.",
    codexErrorInfo: "badRequest",
  });
  assert.deepEqual(lines, [
    "I could not act on “Fix the failing login test in the desktop app”: the model for Elpis failed " +
      "(unexpected status 400 Bad Request: The requested model does not exist.). Send it again, or choose another model for Elpis in the message box.",
  ]);
  assert.equal(working, false);
});

test("Stop also stops a message that still awaits its decision, says so, and the Working mark ends", async () => {
  const h = fixture();
  const mother = h.create();
  try {
    await h.client.initialize();
    await mother.save({ version: mother.snapshot().version, enabled: true });
    await mother.send(CHAT, { text: "Count the lines of readme.md" });
    await candidateOf(h);
    const app = (mother as unknown as { app: { working(): boolean } }).app;
    assert.equal(app.working(), true, "his message awaits its decision");
    assert.deepEqual(await mother.interrupt(), { interrupted: true });
    assert.equal(app.working(), false, "nothing is left to wait for");
    await waitFor(async () => assert.deepEqual(await replies(h), ["Stopped: I will not act on \u201cCount the lines of readme.md\u201d."]));
    assert.deepEqual(await mother.interrupt(), { interrupted: false }, "a second Stop has nothing to stop");
  } finally {
    await mother.close();
    h.client.close();
    rmSync(h.home, { recursive: true, force: true });
  }
});
