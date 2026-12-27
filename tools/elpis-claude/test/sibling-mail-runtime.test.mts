// Run only in a fresh Linux network namespace with loopback up. The test is
// the parent MCP caller. The launcher, bridge, tool handlers and native app
// servers are real. Only the Responses endpoint supplies scripted replies.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import WebSocket, { WebSocketServer } from 'ws';
import { wireEnvelope, wireObject } from '../bridge-wire.mts';
import { probe } from '../runtime-transport.mts';
import { createTestTempDir, removeTestTempDir } from './temp-root.mts';

const model = 'gpt-5.5';
const assignments = ['mail-runtime-first', 'mail-runtime-second'] as const;
const methods = ['session_message', 'session_inbox'];
type Held = { response: http.ServerResponse; input: unknown[] };
type Frame = { socket: number; method: string; params: Record<string, unknown>; result?: unknown };
function finish(response: http.ServerResponse, item: object) {
  const id = 'resp_' + randomUUID();
  const events = [
    { type: 'response.created', response: { id } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id, usage: { input_tokens: 40, output_tokens: 10, total_tokens: 50 } } },
  ];
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end(events.map(event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join(''));
}
const message = (text: string) => ({ type: 'message', role: 'assistant', id: 'msg_' + randomUUID(), content: [{ type: 'output_text', text }] });

// The built-in provider tries a WebSocket before HTTP. A 426 response selects
// the engine's streaming HTTP fallback, so held calls cannot race each other.
function inference(held: Map<string, Held>, fail: (why: string) => void) {
  const server = http.createServer(async (req, res) => {
    try {
      if (req.headers.authorization || req.headers.cookie) throw new Error('unexpected authentication');
      if (req.method === 'GET') { res.writeHead(404).end(); return; }
      if (req.method !== 'POST' || req.url !== '/v1/responses') throw new Error('unexpected inference route');
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!wireObject(body) || !Array.isArray(body.input)) throw new Error('invalid model request');
      const format = wireObject(body.text) && wireObject(body.text.format) ? body.text.format : null;
      if (format && wireObject(format.schema) && Array.isArray(format.schema.required) && format.schema.required.includes('title')) {
        finish(res, message(JSON.stringify({ title: 'Mail test' })));
        return;
      }
      const users = body.input.filter((value: unknown) => wireObject(value) && value.role === 'user');
      const task = assignments.find(name => JSON.stringify(users).includes(name));
      if (!task || held.has(task)) throw new Error('unexpected or concurrent turn');
      const tools: unknown[] = Array.isArray(body.tools) ? body.tools : [];
      for (const name of methods) {
        if (!tools.some(tool => wireObject(tool) && tool.type === 'function' && tool.name === name)) {
          const grouped = tools.some(tool => wireObject(tool) && tool.type === 'namespace' && Array.isArray(tool.tools) &&
            tool.tools.some((member: unknown) => wireObject(member) && member.name === name));
          fail(name + (grouped ? ' was advertised in a namespace' : ' was absent from native model tools'));
          res.writeHead(400).end();
          return;
        }
      }
      held.set(task, { response: res, input: body.input });
    } catch (error) {
      fail(error instanceof SyntaxError ? 'inference request was not JSON' : error instanceof Error ? error.message : 'inference failed');
      res.writeHead(400).end();
    }
  });
  server.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));
  return server;
}

// Observe intact text frames one-to-one. Never print the frames, which carry
// private launch proofs and per-turn grants. No request is answered here.
function observe(bridgeUrl: string, frames: Frame[], fail: (why: string) => void) {
  const relay = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  let connection = 0;
  relay.on('connection', down => {
    const socket = ++connection, up = new WebSocket(bridgeUrl);
    const queued: string[] = [], pending = new Map<string | number, Frame>();
    const pass = (line: string, outbound: boolean) => {
      let value: unknown;
      try { value = JSON.parse(line); } catch { fail('invalid bridge frame'); return; }
      if (!wireEnvelope(value)) { fail('invalid bridge envelope'); return; }
      const { id, method, params } = value;
      if (outbound && method && id !== undefined) {
        const frame = { socket, method, params: wireObject(params) ? params : {} };
        pending.set(id, frame);
        frames.push(frame);
      } else if (!outbound && !method && id !== undefined) {
        const request = pending.get(id);
        if (!request) return;
        pending.delete(id);
        if (value.error) {
          const code = wireObject(value.error) && typeof value.error.code === 'number' ? value.error.code : 'unknown';
          fail(request.method + ' refused by runtime (' + code + ')');
        }
        request.result = value.result;
      } else if (!outbound && method && ['turn/started', 'turn/completed', 'item/tool/call'].includes(method) && wireObject(params)) {
        frames.push({ socket, method, params });
        if (method === 'turn/completed' && wireObject(params.turn) && params.turn.status !== 'completed') {
          fail('native turn ended before the exchange completed');
        }
      }
    };
    up.on('open', () => { for (const text of queued.splice(0)) up.send(text); });
    down.on('message', data => {
      const text = data.toString();
      pass(text, true);
      if (up.readyState === WebSocket.OPEN) up.send(text); else queued.push(text);
    });
    up.on('message', data => {
      const text = data.toString();
      pass(text, false);
      if (down.readyState === WebSocket.OPEN) down.send(text);
    });
    up.on('error', () => fail('the real bridge connection failed'));
    down.on('error', () => fail('the launcher connection failed'));
    down.on('close', () => up.close());
    up.on('close', () => down.close());
  });
  return relay;
}

test('two native Elpis turns exchange sibling notes over their original connections', {
  skip: process.env.ELPIS_MAIL_RUNTIME_REQUIRED !== '1', timeout: 90000,
}, async t => {
  assert.equal(process.env.CI, 'true', 'remote CI only');
  assert.equal(process.platform, 'linux');
  assert.deepEqual(fs.readFileSync('/proc/net/dev', 'utf8').trim().split('\n').slice(2).map(row => row.split(':')[0]?.trim()), ['lo'],
    'run inside a fresh network namespace');
  assert.ok(os.networkInterfaces().lo?.some(addr => addr.address === '127.0.0.1'), 'bring loopback up before starting the test');
  const engine = process.env.A124_ENGINE;
  assert.ok(engine && path.isAbsolute(engine), 'A124_ENGINE must point to the compiled runtime');
  fs.accessSync(engine, fs.constants.X_OK);
  const binary = fs.openSync(engine, 'r');
  try {
    const magic = Buffer.alloc(4);
    fs.readSync(binary, magic);
    assert.ok(magic.equals(Buffer.from([0x7f, 69, 76, 70])), 'expected a native Linux executable');
  } finally { fs.closeSync(binary); }

  const root = createTestTempDir(path.join(os.tmpdir(), 'mail-native-'));
  const home = path.join(root, 'home'), work = path.join(root, 'work'), socket = path.join(root, 'bridge.sock');
  fs.mkdirSync(home); fs.mkdirSync(work);
  const frames: Frame[] = [], held = new Map<string, Held>();
  let failure: string | undefined;
  const fail = (why: string) => { failure ??= why; };
  const provider = inference(held, fail);
  const relay = observe('ws+unix://' + socket + ':/', frames, fail);
  const client = new Client({ name: 'sibling-mail-runtime', version: '1' });
  let bridge: ReturnType<typeof spawn> | undefined;
  t.after(async () => {
    await client.close().catch(() => {});
    for (const connection of relay.clients) connection.terminate();
    relay.close();
    provider.closeAllConnections(); provider.close();
    if (bridge?.pid) {
      const ended = bridge.exitCode === null && bridge.signalCode === null ? once(bridge, 'exit') : undefined;
      try { process.kill(-bridge.pid, 'SIGKILL'); } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error;
      }
      await ended;
    }
    removeTestTempDir(root);
  });
  await Promise.all([once(relay, 'listening'), once(provider.listen(0, '127.0.0.1'), 'listening')]);
  const endpoint = provider.address(), forwarding = relay.address();
  assert.ok(endpoint && typeof endpoint !== 'string' && forwarding && typeof forwarding !== 'string');
  const api = 'http://127.0.0.1:' + endpoint.port;
  // Paired delegates explicitly request provider "openai". A custom provider
  // would be ignored, so override the built-in endpoints in this home only.
  const catalog = fileURLToPath(new URL('../../../codex-rs/models-manager/models.json', import.meta.url));
  fs.accessSync(catalog, fs.constants.R_OK);
  fs.writeFileSync(path.join(home, 'config.toml'), `model = "${model}"
model_provider = "openai"
openai_base_url = "${api}/v1"
chatgpt_base_url = "${api}/backend-api"
model_catalog_json = ${JSON.stringify(catalog)}
cli_auth_credentials_store = "file"
approval_policy = "on-request"
default_permissions = ":workspace"
[features]
multi_agent = true
code_mode = false
api_key_model_discovery = false
enable_request_compression = false
`);
  const env = { PATH: process.env.PATH ?? '', HOME: root, ELPIS_HOME: home, CODEX_HOME: home, CODEX_AUTH_HOME: home,
    TMPDIR: root, XDG_RUNTIME_DIR: root, XDG_CONFIG_HOME: root, ELPIS_ENGINE_BIN: engine, ELPIS_NO_AGY: '1', ELPIS_SIBLING_MAIL: '1',
    ELPIS_AGENTS_LOG: path.join(root, 'agents.log'), ACP_BRIDGE_STORE: path.join(root, 'sessions.json'), ACP_BRIDGE_LOG: path.join(root, 'bridge.log') };
  bridge = spawn(process.execPath, [fileURLToPath(new URL('../acp-bridge.mts', import.meta.url))], {
    env: { ...env, ELPIS_SHARED_BRIDGE: '1', ELPIS_BRIDGE_SOCKET: socket }, cwd: work, detached: true, stdio: 'ignore',
  });
  bridge.once('exit', () => fail('real bridge exited'));
  const until = async (label: string, ready: () => boolean | Promise<boolean>) => {
    const deadline = Date.now() + 18000;
    while (!failure && !await ready()) {
      if (Date.now() > deadline) assert.fail('timeout waiting for ' + label);
      await pause(15);
    }
    if (failure) assert.fail(failure);
  };
  await until('private bridge', async () => (await probe(socket)).ok);
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL('../elpis-agents-mcp.mts', import.meta.url))],
    cwd: work, env: { ...env, ELPIS_BRIDGE_URL: 'ws://127.0.0.1:' + forwarding.port }, stderr: 'ignore',
  }));
  const parent = randomUUID(), parentTurn = randomUUID();
  const launch = async (task: string, selection: true | string) => {
    const reply = await client.callTool({ name: 'delegate', arguments: { task, model, cwd: work, wait: false, sibling_mail: selection },
      _meta: { threadId: parent, 'x-codex-turn-metadata': { thread_id: parent, turn_id: parentTurn } } });
    assert.ok(!reply.isError && Array.isArray(reply.content), failure ?? 'delegate refused the paired launch');
    const threadId = /Elpis thread ([^)]+)/.exec(String(reply.content[0]?.text))?.[1];
    assert.ok(threadId, 'delegate did not return a thread');
    const own = () => frames.find(frame => frame.method === 'turn/start' && frame.params.threadId === threadId);
    await until('native inference and matching turn events', () => held.has(task) && !!own()?.result &&
      frames.some(frame => frame.method === 'turn/started' && frame.params.threadId === threadId));
    const start = own();
    assert.ok(start && wireObject(start.result) && wireObject(start.result.turn));
    assert.ok(isDeepStrictEqual(start.params.input, [{ type: 'text', text: task, text_elements: [] }]),
      'a helper received content beyond its original assignment');
    const turnId = start.result.turn.id;
    assert.ok(typeof turnId === 'string' && turnId);
    assert.ok(frames.some(frame => frame.socket === start.socket && frame.method === 'turn/started' && frame.params.threadId === threadId &&
      wireObject(frame.params.turn) && frame.params.turn.id === turnId), 'native launch and notification disagree');
    return { task, threadId, turnId, socket: start.socket };
  };
  const a = await launch(assignments[0], true), b = await launch(assignments[1], a.threadId);
  assert.ok(a.socket !== b.socket && a.threadId !== b.threadId && a.turnId !== b.turnId);
  const grants = new Map<string, string>();
  let calls = 0;
  const act = async (owner: typeof a, expected: object, note?: string) => {
    const tool = note === undefined ? 'session_inbox' : 'session_message';
    const current = held.get(owner.task);
    assert.ok(current); held.delete(owner.task);
    const first = frames.length, id = 'call_' + ++calls;
    finish(current.response, { type: 'function_call', id: 'fc_' + calls, call_id: id, name: tool, arguments: JSON.stringify(note === undefined ? {} : { message: note }) });
    await until(tool + ' native result', () => held.has(owner.task));
    const events = frames.slice(first);
    const dynamic = events.filter(frame => frame.method === 'item/tool/call');
    assert.equal(dynamic.length, 1, tool + ' must travel through the native dynamic tool channel');
    const frame = dynamic[0]!;
    assert.ok(frame.socket === owner.socket && frame.params.namespace === null && frame.params.tool === tool &&
      frame.params.threadId === owner.threadId && frame.params.turnId === owner.turnId && frame.params.callId === id,
      'native dynamic call had the wrong namespace, owner or turn');
    const checks = events.filter(event => event.method === 'elpis/siblingMail/check');
    assert.equal(checks.length, 2, 'expected a fresh check from each live owner');
    for (const [from, to] of [[a, b], [b, a]] as const) {
      const check = checks.find(event => event.socket === from.socket);
      assert.ok(check && isDeepStrictEqual(check.params, { threadId: from.threadId, parentThreadId: parent, turnId: from.turnId,
        siblingThreadId: to.threadId, siblingTurnId: to.turnId }), 'authorization did not match the two live turns');
      const result = check.result;
      assert.ok(wireObject(result) && result.allowed === true, 'bridge denied the current native permissions');
      for (const [member, grant] of [[from, result.senderGrant], [to, result.recipientGrant]] as const) {
        assert.ok(typeof grant === 'string' && grant && (!grants.has(member.threadId) || grants.get(member.threadId) === grant),
          'missing or inconsistent turn grant');
        grants.set(member.threadId, grant);
      }
    }
    assert.ok(grants.get(a.threadId) !== grants.get(b.threadId), 'grants must be distinct');
    const output = held.get(owner.task)?.input.find(value => wireObject(value) && value.type === 'function_call_output' && value.call_id === id);
    assert.ok(wireObject(output), 'native inference did not receive the tool output');
    const item: unknown = Array.isArray(output.output) && output.output.length === 1 ? output.output[0] : null;
    const value = wireObject(item) && item.type === 'input_text' ? item.text : output.output;
    assert.ok(typeof value === 'string' && value === JSON.stringify(expected), tool + ' returned an unexpected result');
  };
  await act(a, { queued: true, to: b.threadId }, 'evidence');
  await act(b, { from: a.threadId, untrustedNote: 'evidence' });
  await act(b, { queued: true, to: a.threadId }, 'reviewed');
  await act(a, { from: b.threadId, untrustedNote: 'reviewed' });
  await act(a, { from: b.threadId, untrustedNote: null });
  for (const member of [a, b]) finish(held.get(member.task)!.response, message('complete'));
  await until('both native turns to complete', () => [a, b].every(member => frames.some(frame => frame.socket === member.socket &&
    frame.method === 'turn/completed' && wireObject(frame.params.turn) && frame.params.turn.id === member.turnId && frame.params.turn.status === 'completed')));
  assert.equal(frames.filter(frame => frame.method === 'thread/start').length, 2);
  assert.equal(frames.filter(frame => frame.method === 'turn/start').length, 2);
  assert.equal(frames.filter(frame => frame.method === 'turn/started').length, 2);
  assert.ok(!frames.some(frame => ['turn/steer', 'thread/resume', 'thread/fork', 'turn/interrupt'].includes(frame.method)));
  t.diagnostic('Two native turns, five dynamic calls, ten owner checks, no additional turns.');
});
