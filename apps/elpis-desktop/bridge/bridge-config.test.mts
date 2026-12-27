import test from "node:test";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import { sessionMail, inboxRoute } from "./session-mail.mts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { compileFunction } from "node:vm";
import { DesktopClient } from "./client.mts";
import { startDesktopServer } from "./server.mts";
import { isAgentRun } from "../lib/agent-runs.mts";
import { required, ROOT, CREATED, MODEL, FORK, fixture } from "./bridge.fixtures.mts";

test("LEDGER uses native marketplace/catalog/plugin methods and versioned plugin config; rejects forged or stale changes", async () => {
  const f = fixture();
  const plugin = { id: "docs@ledger", name: "docs", installed: false, enabled: false, installPolicy: "AVAILABLE" };
  const marketplace = { name: "ledger", path: "/catalog/.claude-plugin/marketplace.json", plugins: [plugin] };
  const send = f.socket.send;
  let rejectInstall = false;
  f.socket.send = raw => {
    const request = JSON.parse(raw);
    let result;
    if (request.method === "skills/list") result = { data: [] };
    else if (request.method === "plugin/list") result = { marketplaces: [marketplace] };
    else if (request.method === "plugin/installed")
      result = { marketplaces: [{ ...marketplace, plugins: plugin.installed ? [plugin] : [] }] };
    else if (request.method === "plugin/search")
      result = { data: [{ plugin, marketplaceName: "ledger", marketplacePath: marketplace.path }], nextCursor: "next" };
    else if (request.method === "plugin/install") {
      if (!rejectInstall) {
        plugin.installed = true;
        plugin.enabled = true;
      }
      result = { appsNeedingAuth: [{ name: "Calendar", secret: "private" }] };
    } else if (request.method === "plugin/uninstall") {
      plugin.installed = false;
      result = {};
    } else if (request.method === "marketplace/add" || request.method === "marketplace/remove") result = {};
    else return send(raw);
    f.socket.sent.push(request);
    queueMicrotask(() =>
      f.socket.emit(
        "message",
        JSON.stringify(
          rejectInstall && request.method === "plugin/install"
            ? { id: request.id, error: { code: -32602, message: "Plugin blocked by policy" } }
            : { id: request.id, result },
        ),
      ),
    );
  };
  f.client.close();
  // Give customize the same isolated GitHub connector used by production, without invoking a command.
  f.socket.closed = false;
  const client = new DesktopClient(f.socket, {
    githubConnector: { snapshot: async () => ({ name: "GitHub", transport: "gh", enabled: false }) },
  });
  await client.initialize();
  try {
    const last = (method: string) => f.socket.sent.findLast(row => row.method === method)?.params;
    for (const source of [
      "owner/repo",
      "https://example.org/catalog.git",
      "git@example.org:owner/catalog.git",
      "/catalog",
    ]) {
      await client.changeMarketplace({ action: "add", source });
      assert.deepEqual(last("marketplace/add"), { source });
    }
    const found = await client.pluginCatalog({ cwd: "/workspace", search: "docs", cursor: "old-page" });
    assert.equal(found.nextCursor, "next");
    assert.deepEqual(last("plugin/search"), {
      cwds: ["/workspace"],
      searchTerm: "docs",
      cursor: "old-page",
      limit: 50,
    });
    const result = await client.changePlugin({ action: "install", id: plugin.id });
    assert.deepEqual(last("plugin/install"), { pluginName: "docs", marketplacePath: marketplace.path });
    assert.deepEqual(result.appsNeedingAuth, [{ name: "Calendar" }]);
    assert.equal(result.plugins.version, "user-version");
    await client.changePlugin({ action: "enable", id: plugin.id, enabled: false, version: "user-version" });
    assert.deepEqual(last("config/batchWrite"), {
      expectedVersion: "user-version",
      reloadUserConfig: true,
      edits: [{ keyPath: 'plugins."docs@ledger".enabled', value: false, mergeStrategy: "replace" }],
    });
    const writes = () =>
      f.socket.sent.filter(
        row =>
          row.method !== undefined &&
          ["plugin/install", "plugin/uninstall", "config/batchWrite", "marketplace/add"].includes(row.method ?? ""),
      ).length;
    const before = writes();
    await assert.rejects(
      client.changePlugin({ action: "enable", id: plugin.id, enabled: false, version: "stale" }),
      /changed in another client/,
    );
    await assert.rejects(
      client.changePlugin({ action: "enable", id: "forged@market", enabled: false, version: "user-version" }),
      /not installed/,
    );
    await assert.rejects(
      client.changePlugin({ action: "enable", id: plugin.id, enabled: "false", version: "user-version" }),
      /on or off/,
    );
    await assert.rejects(
      client.changeMarketplace({ action: "add", source: "/catalog", cwd: "relative" }),
      /project folder/,
    );
    await assert.rejects(client.changePlugin({ action: "install", id: "forged@market" }), /not listed/);
    assert.equal(writes(), before);
    await client.changePlugin({ action: "uninstall", id: plugin.id });
    assert.deepEqual(last("plugin/uninstall"), { pluginId: plugin.id });
    plugin.installPolicy = "NOT_AVAILABLE";
    await assert.rejects(client.changePlugin({ action: "install", id: plugin.id }), /Installation unavailable/);
    plugin.installPolicy = "AVAILABLE";
    rejectInstall = true;
    await assert.rejects(client.changePlugin({ action: "install", id: plugin.id }), /Plugin blocked by policy/);
    await client.changeMarketplace({ action: "remove", name: "ledger" });
    assert.deepEqual(last("marketplace/remove"), { marketplaceName: "ledger" });
  } finally {
    client.close();
  }
});

test("conversation pages keep a full page of chats when recent agent runs outnumber them", async () => {
  const f = fixture({ threadListPaging: true });
  f.threads.clear();
  const chats = [];
  for (let i = 0; i < 120; i++) {
    const chat = { id: randomUUID(), name: `Synthetic chat ${i}`, source: "vscode", status: { type: "idle" } };
    chats.push(chat);
    f.threads.set(chat.id, chat);
    for (let j = 0; j < 2; j++) {
      const run = {
        id: randomUUID(),
        source: j ? { subAgent: { thread_spawn: {} } } : "exec",
        parentThreadId: chat.id,
        status: { type: "idle" },
      };
      f.threads.set(run.id, run);
    }
  }
  const { transpileModule, ModuleKind } = (await import("@typescript/typescript6")).default;
  const source = await fs.readFile(new URL("../lib/conversation-page.ts", import.meta.url), "utf8");
  const compiled = transpileModule(source, { compilerOptions: { module: ModuleKind.CommonJS } }).outputText;
  const loaded = {} as typeof import("../lib/conversation-page.ts");
  compileFunction(compiled, ["exports", "require"])(loaded, (id: string) => {
    assert.equal(id, "./api");
    return { isAgentRun };
  });
  const olderPin = required(chats.at(-1)).id;
  const archived = randomUUID();
  f.threads.set(archived, { ...required(chats[0]), id: archived, archived: true });
  const pins = [required(chats[0]).id, olderPin, olderPin, archived, randomUUID()];
  const server = await startDesktopServer({
    client: f.client,
    workspaceStore: {
      snapshot: () => ({ values: { "elpis-pinned-chats-v1": JSON.stringify(pins) }, revision: 1 }),
      patch: async () => { throw Error("Listing must not change pins"); },
    },
  });
  try {
    const url = new URL(server.url),
      origin = url.origin;
    const token = new URLSearchParams(url.hash.slice(1)).get("token");
    const session = await fetch(`${origin}/api/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ token }),
    });
    assert.equal(session.status, 200);
    const setCookie = session.headers.get("set-cookie");
    assert.ok(setCookie);
    const cookie = required(setCookie.split(";")[0]);
    const request = async (route: string) => {
      const response = await fetch(`${origin}/api${route}`, { headers: { Cookie: cookie } });
      assert.equal(response.status, 200);
      return response.json();
    };
    const first = await loaded.loadConversationPage(request);
    assert.deepEqual(
      first.data.filter(thread => !isAgentRun(thread)).map(thread => thread.id),
      [...chats.slice(0, 100).map(thread => thread.id), olderPin],
      "restore an older pin once without displacing recent chats or reviving archived or missing pins",
    );
    assert.ok(first.data.some(isAgentRun), "recent background runs remain available in their own section");
    assert.equal(first.nextCursor, "100");
    const plain = await request("/threads?limit=1");
    assert.deepEqual(plain.data.map((row: { id: string }) => row.id), [required(chats[0]).id]);
    const second = await loaded.loadConversationPage(request, first.nextCursor);
    assert.deepEqual(
      second.data.map(thread => thread.id),
      chats.slice(100).map(thread => thread.id),
    );
    assert.equal(second.nextCursor, null);
    required(f.threads.get(required(chats[0]).id)).ephemeral = true;
    const afterHidden = await request("/threads?limit=1");
    assert.deepEqual(afterHidden.data.map((row: { id: string }) => row.id), [required(chats[1]).id],
      "a filtered-out page must not strand older chats");
    assert.equal(afterHidden.nextCursor, "2");
    const queries = f.socket.sent.filter(request => request.method === "thread/list");
    assert.equal(
      queries.filter(
        request =>
          !required(request.params).sourceKinds?.length || required(request.params).sourceKinds?.includes("exec"),
      ).length,
      1,
      "background runs are refreshed separately from chat pagination",
    );
  } finally {
    await server.close();
    f.client.close();
  }
});

test("inbox replies refresh a previously disabled chat without steering or forking it", async () => {
  const { client, socket, threads, configRead } = fixture();
  try {
    await client.initialize();
    await client.resume(ROOT, {});
    const from = randomUUID(), item = randomUUID();
    configRead.config.features.multi_agent = false;
    await assert.rejects(client.requestInboxReply(ROOT, from, item), /Subagents are off/);
    configRead.config.features.multi_agent = true;
    Object.assign(configRead.config, { agents: { enabled: false } });
    await assert.rejects(client.requestInboxReply(ROOT, from, item), /Subagents are off/);
    Reflect.deleteProperty(configRead.config, "agents");
    assert.equal(await client.requestInboxReply(ROOT, from, item), "new-turn");
    const params = required(required(socket.sent.findLast(row => row.method === "turn/start")).params);
    assert.equal(params.elpisPermissionSource, "automatic");
    assert.match(required(params.additionalContext?.["elpis.subagents"]).value, /Subagents are enabled/);
    assert.ok(params.input?.[0]?.text?.includes(from));
    assert.ok(params.input?.[0]?.text?.includes(item));
    assert.equal(await client.requestInboxReply(ROOT, from, randomUUID()), null);
    const send = socket.send;
    socket.send = raw => {
      const request = JSON.parse(raw);
      if (request.method !== "thread/inject_items") return send(raw);
      assert.equal(request.params.threadId, ROOT);
      const [notice] = request.params.items;
      assert.equal(notice.role, "developer");
      assert.match(notice.content[0].text, /session_inbox/);
      assert.ok(!raw.includes(from) && !raw.includes(item));
      queueMicrotask(() => socket.emit("message", JSON.stringify({ id: request.id, result: {} })));
    };
    await client.notifyActiveInbox(ROOT);
    socket.send = send;
    required(threads.get(ROOT)).status = { type: "idle" };
    configRead.config.features.multi_agent = false;
    await assert.rejects(client.requestInboxReply(ROOT, from, randomUUID()), /Subagents are off/);
    assert.deepEqual(socket.sent.filter(row => ["turn/start", "turn/steer", "thread/fork"].includes(row.method ?? "")).map(row => row.method), ["turn/start"]);
  } finally { client.close(); }
});

test("follow-ups refresh Subagents in both directions without restarting the active turn", async () => {
  const { client, socket, configRead } = fixture();
  try {
    await client.initialize();
    await client.resume(ROOT, {});
    await client.send(ROOT, { text: "Keep going" });
    const initial = required(required(socket.sent.findLast(row => row.method === "turn/start")).params);
    assert.match(required(initial.additionalContext?.["elpis.subagents"]).value, /session_status.*child.*sibling.*peer/i);
    for (const enabled of [false, true, false]) {
      configRead.config.features.multi_agent = enabled;
      await client.steer(ROOT, { expectedTurnId: "new-turn", text: "Follow-up" });
      const params = required(required(socket.sent.findLast(row => row.method === "turn/steer")).params);
      const policy = required(params.additionalContext?.["elpis.subagents"]);
      assert.equal(policy.kind, "application");
      assert.match(policy.value, enabled ? /Subagents are enabled/ : /Subagents are disabled/);
      assert.match(policy.value, /session_status.*child.*sibling.*peer/i);
      assert.match(policy.value, /permission/i);
      assert.equal(required(required(params.input)[0]).text, "Follow-up");
    }
    assert.equal(socket.sent.filter(row => row.method === "turn/start").length, 1);
    assert.equal(socket.sent.filter(row => row.method === "thread/resume").length, 1);
  } finally {
    client.close();
  }
});

test("Subagents permits optional delegation and refreshes its policy on the next turn of a loaded chat", async () => {
  const { client, socket, threads, configRead } = fixture();
  try {
    await client.initialize();
    await client.resume(ROOT, {});
    const policies = new Set();
    for (const enabled of [undefined, false, true, true]) {
      configRead.config.features.multi_agent = enabled;
      required(threads.get(ROOT)).status = { type: "idle" };
      await client.send(ROOT, { text: "Please solve this task" });
      const params = required(socket.sent.findLast(row => row.method === "turn/start")).params;
      const policy = required(params).additionalContext?.["elpis.subagents"];
      assert.ok(policy);
      assert.equal(policy?.kind, "application", "the setting reaches the model as application instructions");
      policies.add(policy.value);
      if (enabled === false) {
        assert.match(policy.value, /earlier instructions.*delegation.*no longer apply/);
        assert.match(policy.value, /Subagents are disabled/);
        assert.match(policy.value, /Do not start, resume, or delegate/);
        assert.match(policy.value, /even when a user request, AGENTS.md, or skill asks/);
        assert.match(policy.value, /shell-launched agents \(claude, codex, agy, elpis, gemini\)/);
        assert.match(policy.value, /MCP delegate tools/);
      } else {
        assert.match(policy.value, /earlier instructions.*delegation.*no longer apply/);
        assert.match(policy.value, /work directly or delegate/);
        assert.match(policy.value, /never requires spawning an agent/);
        assert.match(policy.value, /Honor explicit user requests/);
      }
      assert.equal(required(required(required(params).input)[0]).text, "Please solve this task");
    }
    assert.equal(policies.size, 2, "only the on and off instructions differ across unchanged turns");
    assert.equal(
      socket.sent.filter(row => row.method === "thread/resume").length,
      1,
      "already-loaded chats get the changed policy without reloading",
    );
    assert.equal(
      socket.sent.some(row => row.method === "config/batchWrite"),
      false,
      "sending does not change global settings",
    );
  } finally {
    client.close();
  }
});

test("unchanged Subagents instructions survive steering and refresh only in the compacted chat", async () => {
  const { client, socket, threads } = fixture();
  threads.set(CREATED, { ...required(threads.get(ROOT)), id: CREATED });
  const policy = () => required(socket.sent.findLast(row =>
    row.method === "turn/start" || row.method === "turn/steer")?.params?.additionalContext?.["elpis.subagents"]).value;
  const send = async (id: string, effort = "medium") => {
    required(threads.get(id)).status = { type: "idle" };
    await client.send(id, { text: "Continue", effort });
    return policy();
  };
  try {
    await client.initialize();
    const first = await send(ROOT);
    await client.steer(ROOT, { expectedTurnId: "new-turn", text: "Also check the result" });
    assert.equal(policy(), first);
    const other = await send(CREATED);
    socket.emit("message", JSON.stringify({
      method: "item/completed",
      params: { threadId: ROOT, turnId: "new-turn", item: { type: "contextCompaction", id: "compact" } },
    }));
    assert.equal(await send(CREATED), other);
    const refreshed = await send(ROOT);
    assert.notEqual(refreshed, first);
    assert.match(refreshed, /Subagents are enabled/);
    assert.equal(await send(ROOT), refreshed);
    const ultra = await send(ROOT, "ultra");
    assert.notEqual(ultra, refreshed, "a different native delegation hint needs a fresh override");
    assert.equal(await send(ROOT, "ultra"), ultra);
  } finally {
    client.close();
  }
});

test("a missing online catalog rereads native models while authentication failures remain visible", async () => {
  const { client, socket } = fixture();
  let models = ["previous"], status = 404;
  const original = socket.send;
  socket.send = raw => {
    const request = JSON.parse(raw);
    if (request.method !== "model/list") return original.call(socket, raw);
    const reply = request.params.refresh
      ? { error: { code: -32603, message: `Could not fetch the model list from openai: unexpected status ${status}` } }
      : { result: { data: models.map(model => ({ model })), nextCursor: null } };
    queueMicrotask(() => socket.emit("message", JSON.stringify({ id: request.id, ...reply })));
  };
  try {
    assert.deepEqual((await client.models()).data.map(item => item.model), ["previous"]);
    models = ["new-sol", "new-astra"];
    assert.deepEqual((await client.models({ refresh: true })).data.map(item => item.model), models);
    assert.deepEqual((await client.models()).data.map(item => item.model), models);
    status = 403;
    await assert.rejects(client.models({ refresh: true }), /403/);
  } finally { client.close(); }
});

test("idle account usage and concurrent desktop readers share one model list; account changes refresh it", async () => {
  const { client, socket } = fixture();
  const reads = () => socket.sent.filter(request => request.method === "model/list").length;
  try {
    await Promise.all([client.models(), client.providers(), client.providers()]);
    assert.equal(reads(), 1, "the first desktop catalogue is shared");
    await client.providers();
    socket.emit("message", JSON.stringify({ method: "account/rateLimits/updated", params: {} }));
    await Promise.all([client.models(), client.providers()]);
    assert.equal(reads(), 1, "usage updates do not change the model catalogue");
    socket.emit("message", JSON.stringify({ method: "account/updated", params: {} }));
    await Promise.all([client.models(), client.providers()]);
    assert.equal(reads(), 2, "a real account change refreshes the shared catalogue");
    await client.saveSettings({ version: "user-version", main: { model: MODEL, provider: "openai" } });
    await client.models();
    assert.equal(reads(), 3, "a saved provider choice refreshes the catalogue");
    await client.signIn({ action: "signOut" });
    await client.models();
    assert.equal(reads(), 4, "sign-out refreshes the catalogue even without an account notification");
  } finally {
    client.close();
  }
});

test("overlapping refreshes share work until the account changes or the menu reopens", async () => {
  const { client, socket } = fixture();
  const send = socket.send;
  const waiting: string[] = [];
  socket.send = raw => JSON.parse(raw).method === "model/list" ? void waiting.push(raw) : send.call(socket, raw);
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  try {
    const first = client.models({ refresh: true });
    const connected = client.models({ refresh: true });
    await settle();
    assert.equal(waiting.length, 1);
    const old = required(waiting.shift());
    socket.emit("message", JSON.stringify({ method: "account/updated", params: {} }));
    const changed = client.models({ refresh: true });
    await settle();
    assert.equal(waiting.length, 1);
    send.call(socket, old);
    await Promise.all([first, connected]);
    const joined = client.models({ refresh: true });
    await settle();
    assert.equal(waiting.length, 1, "an older response must not finish the new account's refresh");
    send.call(socket, required(waiting.shift()));
    await Promise.all([changed, joined]);
    socket.send = send;
    await client.models({ refresh: true });
    assert.equal(socket.sent.filter(row => row.method === "model/list").length, 3);
  } finally { client.close(); }
});

test("a failed model list is retried and non-default pages are read separately", async () => {
  const { client, socket } = fixture();
  const send = socket.send;
  let fail = true;
  socket.send = raw => {
    const request = JSON.parse(raw);
    if (request.method === "model/list" && fail) {
      fail = false;
      socket.sent.push(request);
      queueMicrotask(() =>
        socket.emit(
          "message",
          JSON.stringify({ id: request.id, error: { code: -32603, message: "catalogue unavailable" } }),
        ),
      );
    } else send(raw);
  };
  try {
    // The engine's reason reaches the model menu (1 Nov: a failed fetch must say why).
    await assert.rejects(client.models(), /catalogue unavailable/);
    await client.models();
    await client.models({ cursor: "next" });
    assert.equal(socket.sent.filter(request => request.method === "model/list").length, 3);
  } finally {
    client.close();
  }
});

test("desktop browser MCP follows new, resumed and forked desktop chats without writing user config", async () => {
  const browserConfig = {
    "mcp_servers.elpis_browser": {
      command: "node",
      args: ["browser-mcp.mjs"],
      env: { ELPIS_BROWSER_SOCKET: "/tmp/private-browser.sock" },
    },
  };
  const { client, socket } = fixture({ browserConfig });
  try {
    await client.initialize();
    await client.createThread({});
    assert.deepEqual(
      required(required(socket.sent.find(row => row.method === "thread/start")).params).config,
      browserConfig,
    );
    await client.resume(ROOT, {});
    await client.forkThread(ROOT, {});
    for (const method of ["thread/resume", "thread/fork"])
      assert.deepEqual(required(required(socket.sent.find(row => row.method === method)).params).config, browserConfig);
    assert.equal(
      socket.sent.some(row => row.method === "config/batchWrite"),
      false,
    );
  } finally {
    client.close();
  }
});

test("browser session capabilities are separate on create/resume/fork and revoked on deletion", async () => {
  const requested: string[] = [],
    bound: [string, string][] = [],
    closed: string[] = [];
  const browserConfig = {
    forSession(id: string) {
      requested.push(id);
      return { "mcp_servers.elpis_browser": { env: { ELPIS_BROWSER_CAPABILITY: `scope-${id}` } } };
    },
    bind(from: string, to: string) {
      bound.push([from, to]);
    },
    close(id: string) {
      closed.push(id);
    },
  };
  const { client, socket } = fixture({ browserConfig });
  try {
    await client.initialize();
    await client.createThread({});
    await client.resume(ROOT, {});
    await client.forkThread(ROOT, {});
    const start = socket.sent.find(row => row.method === "thread/start"),
      resume = socket.sent.find(row => row.method === "thread/resume"),
      fork = socket.sent.find(row => row.method === "thread/fork");
    assert.equal(new Set(requested).size, 3, "each new or resumed session gets its own scope");
    const browser = required(required(required(resume).params).config)["mcp_servers.elpis_browser"];
    assert.ok(
      browser &&
        typeof browser === "object" &&
        "env" in browser &&
        browser.env &&
        typeof browser.env === "object" &&
        "ELPIS_BROWSER_CAPABILITY" in browser.env,
    );
    assert.equal(browser.env.ELPIS_BROWSER_CAPABILITY, `scope-${ROOT}`);
    assert.deepEqual(bound, [
      [requested[0], CREATED],
      [requested[2], FORK],
    ]);
    assert.notDeepEqual(required(required(start).params).config, required(required(fork).params).config);
    await client.deleteThread(ROOT, {});
    assert.ok(closed.includes(ROOT));
  } finally {
    client.close();
  }
});

test("a chat that runs the canvas's agents turns the multi-agent runtime on for itself only, beside the browser config", async () => {
  // The Ledger's SUBAGENTS switch (features.multi_agent = false) stops a model delegating in ordinary chats; with it the
  // engine refused every canvas run: "multi-agent runtime is disabled; this session cannot run a work graph".
  const browserConfig = { "mcp_servers.elpis_browser": { command: "node", args: ["browser-mcp.mjs"] } };
  const { client, socket } = fixture({ browserConfig });
  try {
    await client.initialize();
    await client.createThread({ cwd: "/tmp/project", agents: true });
    assert.deepEqual(required(required(socket.sent.findLast(row => row.method === "thread/start")).params).config, {
      ...browserConfig,
      "features.multi_agent": true,
    });
    await client.createThread({ cwd: "/tmp/project" });
    assert.deepEqual(
      required(required(socket.sent.findLast(row => row.method === "thread/start")).params).config,
      browserConfig,
      "an ordinary chat keeps the user's switch",
    );
    await assert.rejects(client.createThread({ agents: "yes" }), /agents must be true or false/);
    assert.equal(
      socket.sent.some(row => row.method === "config/batchWrite" || row.method === "config/value/write"),
      false,
      "the user config is never written",
    );
  } finally {
    client.close();
  }
});

test("INBOXPRIVATE keeps automatic traffic out of live events, history and prompt search across restart", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "inbox-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const from = randomUUID();
  const data: { turnId: string; item: object }[] = [];
  const options = { clientOptions: { home }, promptPages: { start: { data, nextCursor: null } } };
  const { client, socket } = fixture(options);
  t.after(() => client.close());
  await client.initialize();
  await client.resume(ROOT, {});
  const events: unknown[] = [];
  client.on("event", event => events.push(event));
  const emit = (method: string, params: object) =>
    socket.emit("message", JSON.stringify({ method, params: { threadId: ROOT, ...params } }));
  const send = socket.send;
  const reply = { type: "agentMessage", id: "ack", text: "private acknowledgement" };
  socket.send = raw => {
    const { method, params } = JSON.parse(raw);
    if (method === "turn/start") {
      const item = { type: "userMessage", id: "route", content: params.input };
      data.push({ turnId: "new-turn", item: reply }, { turnId: "new-turn", item },
        { turnId: "typed", item: { ...item, id: "typed-copy" } });
      emit("item/started", { turnId: "new-turn", item });
      emit("item/agentMessage/delta", { turnId: "new-turn", itemId: "ack", delta: "private fragment" });
    }
    send(raw);
  };
  const receipt = await sessionMail(client, home)(from, "session_message", {
    to: ROOT, delivery: "request_reply", text: "note",
  });
  assert.equal("startedTurn" in receipt && receipt.startedTurn, true);
  emit("item/completed", { turnId: "new-turn", item: reply });
  emit("turn/completed", { turn: { id: "new-turn", items: [reply], status: "completed" } });
  assert.doesNotMatch(JSON.stringify(events), /Agent inbox|private acknowledgement|private fragment/);
  const steer = { type: "userMessage", id: "human-steer", content: [{ type: "text", text: "My correction" }] };
  data.unshift({ turnId: "new-turn", item: steer });
  emit("item/completed", { turnId: "new-turn", item: steer });
  assert.match(JSON.stringify(events), /My correction/);
  emit("item/completed", { turnId: "typed", item: data[3]!.item });
  assert.match(JSON.stringify(events), /typed-copy/);
  client.close();
  const reopened = fixture(options).client;
  t.after(() => reopened.close());
  await reopened.initialize();
  assert.deepEqual((await reopened.readThread(ROOT)).data.map(row => row.item.id), ["human-steer", "typed-copy"]);
  assert.deepEqual((await reopened.readPrompts(ROOT)).data.map(row => row.itemId), ["typed-copy", "human-steer"]);
});

test("INBOXPRIVATE verifies older mail across a page boundary and preserves lookalikes", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "inbox-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const from = randomUUID(), note = randomUUID();
  const db = new DatabaseSync(path.join(home, "session-mail.sqlite"));
  try {
    db.exec("CREATE TABLE mail(id TEXT PRIMARY KEY, sender TEXT, recipient TEXT, sent INTEGER, message TEXT, opened INTEGER)");
    db.prepare("INSERT INTO mail VALUES(?,?,?,1,'note',NULL)").run(note, from, ROOT);
  } finally { db.close(); }
  const prompt = (turnId: string, text: string) => ({
    turnId, item: { id: turnId, type: "userMessage", content: [{ type: "text", text }] },
  });
  const notice = inboxRoute(from, note);
  const old = prompt("old", notice);
  const { client } = fixture({
    clientOptions: { home },
    replacementPages: { start: { data: [old], nextCursor: null } },
    promptPages: {
      start: { data: [
        prompt("quoted", notice + " What does this mean?"),
        prompt("unknown", inboxRoute(from, randomUUID())),
        { turnId: "old", item: { id: "ack", type: "agentMessage", text: "private" } },
      ], nextCursor: "earlier" },
      earlier: { data: [old, prompt("human", "Continue")], nextCursor: null },
    },
  });
  t.after(() => client.close());
  await client.initialize();
  const first = await client.readThread(ROOT);
  assert.deepEqual(first.data.map(row => row.turnId), ["quoted", "unknown"]);
  assert.deepEqual((await client.readThread(ROOT, { cursor: first.nextCursor })).data.map(row => row.turnId), ["human"]);
});
