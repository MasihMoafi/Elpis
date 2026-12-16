import { createTestTempDir, removeTestTempDir } from "../tests/temp-root.cts";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BridgeError } from "./client.mts";
import { startDesktopServer } from "./server.mts";

async function fixture(t: import("node:test").TestContext) {
  const cache = path.join(os.homedir(), ".cache", "elpis-tests");
  await fs.mkdir(cache, { recursive: true });
  const home = createTestTempDir(path.join(cache, "request-diagnostics-"));
  let failure: unknown;
  const client = Object.assign(new EventEmitter(), {
    close() {},
    async models() {
      throw failure;
    },
    async saveSettings() {
      throw failure;
    },
  });
  const app = await startDesktopServer({ client, elpisHome: home, trashFile: path.join(home, "trash.json") });
  t.after(async () => {
    await app.close();
    removeTestTempDir(home);
  });
  const launch = new URL(app.url),
    origin = launch.origin;
  const session = await fetch(origin + "/api/session", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ token: launch.hash.slice(7) }),
  });
  const cookie = session.headers.get("set-cookie")!.split(";")[0]!;
  return {
    home,
    origin,
    cookie,
    client,
    async fail(error: unknown, write = false) {
      failure = error;
      return fetch(origin + (write ? "/api/settings" : "/api/models?cursor=PRIVATE_QUERY"), {
        method: write ? "POST" : "GET",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          Cookie: cookie,
          "X-Request-Id": "PRIVATE_HEADER",
        },
        ...(write ? { body: JSON.stringify({ text: "PRIVATE_BODY", key: "sk-secret-token" }) } : {}),
      });
    },
  };
}

test("a planning failure identifies the canvas request without recording the draft or provider response", async t => {
  const { home, origin, cookie, client } = await fixture(t);
  Object.assign(client, {
    settings: async () => ({ managed: { available: true } }),
    providers: async () => ({ claude: { state: "connected" } }),
    models: async () => ({ data: [{ model: "claude/opus" }] }),
    sideRpc: async () => { throw new BridgeError("PRIVATE_PROVIDER_DETAIL", 502); },
  });
  const response = await fetch(origin + "/api/canvas/plan", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ goal: "PRIVATE_DRAFT", maxAgents: 1 }),
  });
  assert.equal(response.status, 502);
  const body = await response.json();
  const log = await fs.readFile(path.join(home, "logs", "desktop-requests.jsonl"), "utf8");
  const record = JSON.parse(log.trim());
  assert.equal(record.area, "canvas");
  assert.equal(record.requestId, body.requestId);
  assert.equal(record.method, "POST");
  assert.deepEqual(record.attempts, [{ route: "claude/opus", failure: "Provider error" }]);
  assert.equal(body.error, "Elpis could not plan: claude/opus: Provider error");
  assert.doesNotMatch(log + JSON.stringify(body), /PRIVATE_/);
});

test("unexpected failures correlate a sanitized local record with the HTTP code and request ID", async t => {
  const f = await fixture(t);
  const error = Object.assign(new TypeError("PRIVATE_MESSAGE sk-secret-token"), {
    code: "PRIVATE_CODE",
    engineMessage: "PRIVATE_ENGINE",
    cause: new Error("PRIVATE_CAUSE"),
  });
  const response = await f.fail(error),
    body = await response.json();
  assert.equal(response.status, 500);
  assert.equal(body.error, "Application request failed");
  assert.equal(body.code, "ELPIS_REQUEST_FAILED");
  assert.match(body.requestId, /^[a-f0-9-]{36}$/);
  assert.equal(response.headers.get("x-request-id"), body.requestId);
  const file = path.join(f.home, "logs", "desktop-requests.jsonl");
  const records = (await fs.readFile(file, "utf8"))
    .trim()
    .split("\n")
    .map(line => JSON.parse(line));
  assert.equal(records.length, 1);
  assert.deepEqual(records[0], {
    at: records[0].at,
    requestId: body.requestId,
    method: "GET",
    area: "models",
    status: 500,
    code: body.code,
    cause: "TypeError",
  });
  assert.ok(Number.isFinite(Date.parse(records[0].at)));
  assert.doesNotMatch(JSON.stringify(records) + JSON.stringify(body), /PRIVATE|sk-secret/);
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  const next = await (await f.fail(error)).json();
  assert.notEqual(next.requestId, body.requestId);
  await f.fail(error, true);
  assert.doesNotMatch(await fs.readFile(file, "utf8"), /PRIVATE|sk-secret/);
});

test("native error codes survive HTTP and unknown write delivery is never called retryable", async t => {
  const f = await fixture(t);
  const native = Object.assign(
    new BridgeError("Elpis rejected the operation (-32603). No automatic retry was made.", 502),
    { code: -32603, engineMessage: "PRIVATE_ENGINE" },
  );
  const response = await f.fail(native),
    body = await response.json();
  assert.equal(body.code, "ELPIS_RUNTIME_ERROR");
  assert.equal(body.runtimeCode, -32603);
  const delivery = await (
    await f.fail(
      new BridgeError("Elpis connection closed. The request outcome is unknown. No automatic retry was made.", 503),
    )
  ).json();
  assert.match(delivery.error, /outcome is unknown/);
  assert.match(delivery.error, /No automatic retry/);
  assert.equal(delivery.code, "ELPIS_RUNTIME_UNAVAILABLE");
  assert.doesNotMatch(
    await fs.readFile(path.join(f.home, "logs", "desktop-requests.jsonl"), "utf8"),
    /PRIVATE|outcome/,
  );
});

test("diagnostic retention is bounded and a broken log directory does not hide the request failure", async t => {
  const f = await fixture(t),
    logs = path.join(f.home, "logs"),
    file = path.join(logs, "desktop-requests.jsonl");
  await fs.mkdir(logs);
  await fs.writeFile(file, "x".repeat(1024 * 1024), { mode: 0o600 });
  assert.equal((await f.fail(new Error("secret"))).status, 500);
  assert.ok((await fs.stat(file)).size < 1024, "the active log is reset at 1 MiB");
  await fs.rename(logs, path.join(f.home, "old-logs"));
  await fs.writeFile(logs, "not a directory");
  const response = await f.fail(new Error("secret")),
    body = await response.json();
  assert.equal(response.status, 500);
  assert.equal(body.code, "ELPIS_REQUEST_FAILED");
  assert.match(body.requestId, /^[a-f0-9-]{36}$/);
});
