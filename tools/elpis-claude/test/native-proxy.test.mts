import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { Acp } from "../bridge-acp.mts";
import { setTimeout as pause } from "node:timers/promises";
import test from "node:test";
import { connectAppServer } from "../app-server-connection.mts";
import { Engine } from "../acp-engine-transport.mts";
import { spawnPrivate, startSharedEngine, shutdownRuntime } from "../runtime-transport.mts";
import { createTestTempDir, removeTestTempDir } from "./temp-root.mts";

// Assert what each actual subprocess inherits, including lowercase settings and the
// Node proxy switch. The provider bridge's environment must remain available to Mother.
const proxy = {
    HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", ALL_PROXY: "socks5://127.0.0.1:9",
    http_proxy: "http://127.0.0.1:9", https_proxy: "http://127.0.0.1:9", all_proxy: "socks5://127.0.0.1:9",
    NO_PROXY: "localhost,127.0.0.1,::1", no_proxy: "localhost,127.0.0.1,::1", NODE_USE_ENV_PROXY: "1",
};

test("the Credits adapter reaches the model directory via the launcher proxy", { timeout: 15000 }, async t => {
    const root = createTestTempDir(path.join(os.tmpdir(), "credit-proxy-"));
    let throughProxy = false;
    const server = createServer((req, res) => {
        if (req.url?.startsWith("http://")) throughProxy = true;
        const path = new URL(req.url ?? "/", "http://localhost").pathname;
        if (path !== "/v1/models") return res.writeHead(404).end();
        return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
            object: "list", data: [{ id: "gpt-6.2-astra", object: "model" }],
        }));
    });
    // Both endpoints are this loopback server. A direct request also works, but
    // only a proxied one uses CONNECT or the absolute form of the request target.
    server.on("connect", (_req, socket) => {
        throughProxy = true;
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        server.emit("connection", socket);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const endpoint = `http://127.0.0.1:${address.port}`;
    const vars = { HTTP_PROXY: endpoint, HTTPS_PROXY: endpoint, http_proxy: endpoint, https_proxy: endpoint,
        NO_PROXY: "", no_proxy: "", NODE_USE_ENV_PROXY: "1" };
    const original = Object.entries(vars).map(([name]) => ({ name, value: process.env[name] }));
    Object.assign(process.env, vars);
    t.after(() => {
        for (const { name, value } of original) {
            if (value === undefined) delete process.env[name]; else process.env[name] = value;
        }
        server.closeAllConnections();
        server.close();
        removeTestTempDir(root);
    });
    const adapter = new Acp({
        key: "openai-credits", speaker: "OpenAI", prefix: "openai-credits/", label: "Credits", description: "",
        adapter: fileURLToPath(new URL("../openai-credits-acp.mts", import.meta.url)), catalogFile: "",
        env: { ELPIS_HOME: root, HOME: root, OPENAI_CREDITS_BASE_URL: endpoint + "/v1", OPENAI_CREDITS_API_KEY: "test-only" },
        limits: async () => [],
    }, () => {});
    try {
        await adapter.ready;
        const session = await adapter.call("session/new", { cwd: root, mcpServers: [], _meta: { ephemeral: true } }, 8000);
        assert.ok(session.sessionId);
        assert.equal(throughProxy, true, "Credits bypassed the selected proxy");
    } finally {
        const closed = once(adapter.proc, "close");
        adapter.kill();
        await closed;
    }
});

test("shared subscription chat preserves the launcher proxy while private and credit engines stay direct", { timeout: 15000 }, async t => {
    const root = createTestTempDir(path.join(os.tmpdir(), "native-proxy-"));
    const executable = path.join(root, "engine.mts"), trace = path.join(root, "env.jsonl");
    fs.writeFileSync(executable, `#!${process.execPath}
import fs from "node:fs";
const names = ${JSON.stringify([...Object.keys(proxy), "NATIVE_PROXY_TRACE", "OPENAI_CREDITS_API_KEY", "MALLOC_ARENA_MAX"])};
const env = Object.fromEntries(names.filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]]));
fs.appendFileSync(process.env.NATIVE_PROXY_TRACE, JSON.stringify({ pid: process.pid, env }) + "\\n");
await import(${JSON.stringify(new URL("./fake-app-server.mts", import.meta.url).href)});
`, { mode: 0o755 });
    const values = { ...proxy, ELPIS_ENGINE_BIN: executable, ELPIS_BRIDGE_SOCKET: path.join(root, "bridge.sock"), NATIVE_PROXY_TRACE: trace, ELPIS_OPENAI_CREDITS_ONLY: "0", OPENAI_CREDITS_API_KEY: "test-only-credit-key" };
    const before = Object.fromEntries([...Object.keys(values), "MALLOC_ARENA_MAX", "GLIBC_TUNABLES"].map(name => [name, process.env[name]]));
    delete process.env.MALLOC_ARENA_MAX;
    delete process.env.GLIBC_TUNABLES;
    Object.assign(process.env, values);
    t.after(async () => {
        await shutdownRuntime();
        for (const [name, value] of Object.entries(before)) {
            if (value === undefined) delete process.env[name]; else process.env[name] = value;
        }
        removeTestTempDir(root);
    });
    const checkEnv = async (pid?: number, inheritProxy = false) => {
        let record: { pid: number; env: NodeJS.ProcessEnv } | undefined;
        const deadline = Date.now() + 3000;
        while (!record && Date.now() < deadline) {
            const records: { pid: number; env: NodeJS.ProcessEnv }[] = fs.existsSync(trace)
                ? fs.readFileSync(trace, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
            record = pid ? records.find(entry => entry.pid === pid) : records.at(-1);
            if (!record) await pause(20);
        }
        assert.ok(record, "the engine recorded its startup environment");
        for (const name of Object.keys(proxy)) {
            assert.equal(record.env[name], inheritProxy ? proxy[name as keyof typeof proxy] : undefined, `${name} has the expected engine setting`);
            assert.equal(process.env[name], proxy[name as keyof typeof proxy], `${name} remains available to Mother`);
        }
        assert.equal(record.env.NATIVE_PROXY_TRACE, trace, "unrelated environment reaches the engine");
        return record.env;
    };
    await t.test("shared subscription chat engine inherits launcher proxy", async () => {
        const entry = await startSharedEngine().promise;
        try {
            const env = await checkEnv(entry?.child?.pid, true);
            assert.equal(env.MALLOC_ARENA_MAX, process.platform === "linux" ? "4" : undefined);
            assert.equal(process.env.MALLOC_ARENA_MAX, undefined);
        } finally { await shutdownRuntime(); }
    });
    await t.test("shared credits engine remains direct", async () => {
        process.env.ELPIS_OPENAI_CREDITS_ONLY = "1";
        try {
            const entry = await startSharedEngine().promise;
            const env = await checkEnv(entry?.child?.pid);
            assert.equal(env.OPENAI_CREDITS_API_KEY, undefined, "credits key must not reach the native engine");
        } finally {
            await shutdownRuntime();
            process.env.ELPIS_OPENAI_CREDITS_ONLY = "0";
        }
    });
    await t.test("private helper engine", async () => {
        const child = spawnPrivate();
        try { await checkEnv(child.pid); } finally { const exited = once(child, "exit"); child.kill(); await exited; }
    });
    await t.test("private helpers honor explicit allocator settings", async () => {
        for (const [key, value] of [["MALLOC_ARENA_MAX", "8"], ["GLIBC_TUNABLES", "glibc.malloc.arena_max=6"]] as const) {
            process.env[key] = value;
            const child = spawnPrivate();
            try {
                const env = await checkEnv(child.pid);
                assert.equal(env.MALLOC_ARENA_MAX, key === "MALLOC_ARENA_MAX" ? value : undefined);
            } finally {
                delete process.env[key];
                const exited = once(child, "exit");
                child.kill();
                await exited;
            }
        }
    });
    await t.test("standalone app-server connection", async () => {
        fs.writeFileSync(trace, "");
        const conn = connectAppServer({ engineBin: executable });
        try { await conn.ready; await checkEnv(); } finally { conn.close(); }
    });
    await t.test("ACP fallback without a shared bridge", async () => {
        const engine = new Engine(executable, null);
        try {
            await engine.call("initialize", { clientInfo: { name: "proxy-test", title: null, version: "1" }, capabilities: {} });
            await checkEnv(engine.child?.pid);
        } finally { await engine.stop(); }
    });
});
