import { EventEmitter } from "node:events";
import updateModule from "./app-updates.cts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import { createHash } from "node:crypto";
import { activateInstalledEngine, ensureInstalledRuntime, selectedDesktopEngine } from "./runtime.mts";

for (const packaged of [false, true])
  test(`desktop reuses ${packaged ? "packaged" : "legacy"} installation and keeps explicit sockets external`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "elpis-app-launch-"));
    const engine = path.join(dir, packaged ? "package/bin/codex" : "elpis-next");
    fs.mkdirSync(path.dirname(engine), { recursive: true });
    const bridgeDir = path.join(dir, "tools", "elpis-claude");
    fs.mkdirSync(bridgeDir, { recursive: true });
    fs.writeFileSync(engine, "fixture");
    const marker = path.join(dir, "called.json");
    fs.writeFileSync(path.join(bridgeDir, "acp-bridge.mts"), "");
    fs.writeFileSync(
      path.join(bridgeDir, "shared-runtime.mts"),
      `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ engine:process.env.ELPIS_ENGINE_BIN, home:process.env.ELPIS_HOME, bridge:process.argv[2], agentEnv:Object.keys(process.env).filter(key => /^(CLAUDE|AI_AGENT)/.test(key)) }));`,
    );
    const env = {
      PATH: process.env.PATH,
      ELPIS_ENGINE_BIN: engine,
      ELPIS_HOME: dir,
      CLAUDE_CONFIG_DIR: "/agent/claude-config",
      CLAUDE_CODE_CHILD_SESSION: "1",
      AI_AGENT_SESSION_ID: "agent-session",
      AI_AGENT_WORKER: "worker-1",
    };
    await ensureInstalledRuntime({ env: { ...env, ELPIS_APP_BRIDGE_SOCKET: "/explicit/runtime.sock" } });
    assert.equal(fs.existsSync(marker), false);
    await ensureInstalledRuntime({ env });
    assert.deepEqual(JSON.parse(fs.readFileSync(marker, "utf8")), {
      engine,
      home: dir,
      bridge: path.join(bridgeDir, "acp-bridge.mts"),
      agentEnv: [],
    });
    // A graphical session need not have node on PATH; the launcher passes its resolved executable.
    const dockHome = path.join(dir, "dock-profile");
    await ensureInstalledRuntime({
      env: { ...env, PATH: dir, ELPIS_NODE_BIN: process.execPath, ELPIS_HOME: dockHome },
    });
    assert.equal(JSON.parse(fs.readFileSync(marker, "utf8")).home, dockHome);
    await assert.rejects(
      ensureInstalledRuntime({ env: { ...env, ELPIS_ENGINE_BIN: path.join(dir, "missing") } }),
      /could not be found/,
    );
  });

test("desktop runtime startup keeps loopback traffic outside a configured proxy", async () => {
  const server = http.createServer((_request, response) => response.end("local-runtime"));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "elpis-app-proxy-"));
  const engine = path.join(dir, "elpis-next");
  const bridgeDir = path.join(dir, "tools", "elpis-claude");
  fs.mkdirSync(bridgeDir, { recursive: true });
  fs.writeFileSync(engine, "fixture");
  fs.writeFileSync(path.join(bridgeDir, "acp-bridge.mts"), "");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  fs.writeFileSync(
    path.join(bridgeDir, "shared-runtime.mts"),
    `const response = await fetch('http://127.0.0.1:${address.port}'); if (await response.text() !== 'local-runtime') throw new Error('Wrong endpoint');`,
  );
  try {
    await ensureInstalledRuntime({
      env: { PATH: process.env.PATH, ELPIS_HOME: dir, ELPIS_ENGINE_BIN: engine, HTTP_PROXY: "http://127.0.0.1:1" },
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
  }
});

test("desktop reuses a live private runtime even when the launcher points to an older installation", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "elpis-app-live-"));
  const key = createHash("sha256").update(fs.realpathSync(dir)).digest("hex").slice(0, 16);
  const socketDir = path.join(dir, "elpis-bridge", key);
  fs.mkdirSync(socketDir, { recursive: true, mode: 0o700 });
  const socketPath = path.join(socketDir, "bridge.sock");
  const server = net.createServer(socket => socket.end());
  await new Promise<void>(resolve => server.listen(socketPath, resolve));
  fs.chmodSync(socketPath, 0o600);
  const env = { PATH: process.env.PATH, ELPIS_HOME: dir, XDG_RUNTIME_DIR: dir };
  const explicit = { ...env, ELPIS_ENGINE_BIN: path.join(dir, "old-missing-engine") };
  try {
    await ensureInstalledRuntime({ env });
    await assert.rejects(ensureInstalledRuntime({ env: explicit }), /could not be found/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
  }
  await assert.rejects(ensureInstalledRuntime({ env: explicit }), /could not be found/);
});

// 27 Oct: after an engine install, Restart reopened the app on the engine already running, and "Update ready" stayed.
test("a running engine from another installation is asked to hand over to the selected one; the same one is joined", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "elpis-app-handover-"));
  const key = createHash("sha256").update(fs.realpathSync(dir)).digest("hex").slice(0, 16);
  const socketDir = path.join(dir, "elpis-bridge", key);
  fs.mkdirSync(socketDir, { recursive: true, mode: 0o700 });
  const socketPath = path.join(socketDir, "bridge.sock");
  const server = net.createServer(socket => socket.end());
  await new Promise<void>(resolve => server.listen(socketPath, resolve));
  fs.chmodSync(socketPath, 0o600);
  const install = (name: string) => {
    const engine = path.join(dir, name, "package/bin/codex"),
      tools = path.join(dir, name, "tools/elpis-claude");
    fs.mkdirSync(path.dirname(engine), { recursive: true });
    fs.mkdirSync(tools, { recursive: true });
    fs.writeFileSync(engine, "fixture");
    fs.writeFileSync(path.join(tools, "acp-bridge.mts"), "");
    fs.writeFileSync(
      path.join(tools, "shared-runtime.mts"),
      `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(path.join(dir, "called.json"))}, JSON.stringify(process.env.ELPIS_ENGINE_BIN));`,
    );
    return fs.realpathSync(engine);
  };
  const old = install("old"),
    selected = install("new");
  fs.mkdirSync(path.join(dir, ".local/bin"), { recursive: true });
  fs.symlinkSync(selected, path.join(dir, ".local/bin/elpis-next"));
  const env = { PATH: process.env.PATH, HOME: dir, ELPIS_HOME: dir, XDG_RUNTIME_DIR: dir };
  try {
    fs.writeFileSync(path.join(socketDir, "state.json"), JSON.stringify({ engine: selected }));
    await ensureInstalledRuntime({ env });
    assert.equal(
      fs.existsSync(path.join(dir, "called.json")),
      false,
      "the selected engine already runs: the app joins it",
    );
    fs.writeFileSync(path.join(socketDir, "state.json"), JSON.stringify({ engine: old }));
    await ensureInstalledRuntime({ env });
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(dir, "called.json"), "utf8")),
      selected,
      "startup asks the selected installation to take over",
    );
    const helper = path.join(dir, "new/tools/elpis-claude/shared-runtime.mts");
    const drain = path.join(socketDir, "drain.json");
    fs.writeFileSync(drain, "{}");
    fs.writeFileSync(helper, `console.log("engine " + ${JSON.stringify(old)});`);
    await assert.rejects(activateInstalledEngine(selected, env), /earlier chats/);
    fs.unlinkSync(drain);
    fs.writeFileSync(helper, "process.exit(1);");
    await assert.rejects(activateInstalledEngine(selected, env), /Engine update failed/);
    fs.writeFileSync(helper, `import fs from 'node:fs';
      fs.writeFileSync(${JSON.stringify(path.join(socketDir, "state.json"))}, JSON.stringify({ engine:process.env.ELPIS_ENGINE_BIN }));`);
    await activateInstalledEngine(selected, env);
    assert.equal(JSON.parse(fs.readFileSync(path.join(socketDir, "state.json"), "utf8")).engine, selected);
    await assert.rejects(activateInstalledEngine(selected, { ...env, ELPIS_BRIDGE_SOCKET: socketPath }), /external/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a cold GUI starts the recorded complete installation when the terminal selector is frontend-only", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "elpis-desktop-selection-"));
  const versions = path.join(home, ".local/lib/elpis-next/versions");
  const install = (name: string, previous?: string) => {
    const root = path.join(versions, name);
    const engine = path.join(root, "package/bin/codex");
    fs.mkdirSync(path.dirname(engine), { recursive: true });
    fs.writeFileSync(engine, "fixture");
    fs.symlinkSync("package/bin/codex", path.join(root, "elpis-next"));
    if (previous) fs.writeFileSync(path.join(root, "source.json"), JSON.stringify({ previous_bundle: previous }));
    return root;
  };
  try {
    const complete = install("complete"), middle = install("tui-earlier", complete), frontend = install("tui-current", middle);
    const bridge = path.join(complete, "tools/elpis-claude");
    fs.mkdirSync(bridge, { recursive: true });
    fs.writeFileSync(path.join(bridge, "acp-bridge.mts"), "");
    const result = path.join(home, "called");
    fs.writeFileSync(path.join(bridge, "shared-runtime.mts"),
      `import fs from "node:fs";fs.writeFileSync(${JSON.stringify(result)},process.env.ELPIS_ENGINE_BIN)`);
    const selector = path.join(home, ".local/bin/elpis-next");
    fs.mkdirSync(path.dirname(selector), { recursive: true });
    fs.symlinkSync(path.join(frontend, "elpis-next"), selector);
    const env = { PATH: process.env.PATH, HOME: home, ELPIS_HOME: home, XDG_RUNTIME_DIR: home };
    await ensureInstalledRuntime({ env });
    assert.equal(fs.readFileSync(result, "utf8"), path.join(complete, "package/bin/codex"));
    assert.equal(fs.realpathSync(selector), path.join(frontend, "package/bin/codex"));
    const running = fs.readFileSync(result, "utf8");
    const app = Object.assign(new EventEmitter(), { getAppPath: () => home });
    const updates = updateModule.createAppUpdates({
      app: app as unknown as Parameters<typeof updateModule.createAppUpdates>[0]["app"],
      engineLauncher: selector, desktopLauncher: path.join(home, "absent"), restart: async () => {},
    });
    try {
      updates.setRunningEngine(running, file => selectedDesktopEngine(file, env));
      assert.equal(updates.status().available, false, "restarting would use the engine already running");
      updates.setRunningEngine(path.join(home, "different-engine"));
      assert.equal(updates.status().engine, true, "a genuinely different engine is still actionable");
    } finally { updates.dispose(); }
    await assert.rejects(ensureInstalledRuntime({ env: { ...env, ELPIS_ENGINE_BIN: selector } }), /missing its provider bridge/);
    for (const invalid of [frontend, path.dirname(versions)]) {
      fs.writeFileSync(path.join(middle, "source.json"), JSON.stringify({ previous_bundle: invalid }));
      await assert.rejects(ensureInstalledRuntime({ env }), /missing its provider bridge/);
    }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
