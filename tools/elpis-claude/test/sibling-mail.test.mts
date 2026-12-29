import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { WebSocketServer, type WebSocket } from 'ws';
import { createTestTempDir, removeTestTempDir } from './temp-root.mts';

type Worker = { socket: WebSocket; id: string; turn: string; start: Record<string, unknown> };
type Reply = { success: boolean; contentItems: { type: string; text: string }[] };
type Check = { threadId: string; turnId: string; parentThreadId: string; siblingThreadId: string; siblingTurnId: string };
const meta = (turn = 'assignment', threadId = 'parent') => ({ threadId, 'x-codex-turn-metadata': { turn_id: turn } });

// Drive the real launcher over stdio. The scripted bridge can hold or contradict
// either owner's authorization, including after the other side has already replied.
async function fixture(t: TestContext, enabled = true) {
  const root = createTestTempDir(path.join(os.tmpdir(), 'mail-launch-'));
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const client = new Client({ name: 'sibling-mail-test', version: '1' });
  t.after(async () => {
    await client.close();
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
    removeTestTempDir(root);
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const methods: string[] = [], inputs: unknown[] = [], checks: Check[] = [];
  const workers = new Map<string, Worker>();
  const pending = new Map<string, (reply: Reply) => void>();
  const grants = (p: Check) => ({ allowed: true, senderGrant: 'grant-' + p.threadId, recipientGrant: 'grant-' + p.siblingThreadId });
  const previous = new Map<WebSocket, string>();
  const bridge = { replay: false, authorize: (p: Check): object | Promise<object> => grants(p) };
  server.on('connection', socket => socket.on('message', async data => {
    const { id, method, params, result } = JSON.parse(String(data));
    if (!method) {
      const resolve = pending.get(id);
      assert.ok(resolve);
      pending.delete(id);
      return resolve(result);
    }
    methods.push(method);
    if (id === undefined) return;
    const reply = (value: object) => socket.send(JSON.stringify({ id, result: value }));
    if (method === 'config/read') return reply({ config: {} });
    if (method === 'thread/start') {
      const key = 'helper-' + (workers.size + 1);
      workers.set(key, { id: key, turn: 'turn-' + key, socket, start: params });
      return reply({ thread: { id: key } });
    }
    if (method === 'turn/start') {
      const worker = workers.get(params.threadId);
      assert.ok(worker);
      inputs.push(params.input);
      reply({ turn: { id: worker.turn } });
      socket.send(JSON.stringify({ method: 'turn/started', params: { threadId: worker.id, turn: { id: worker.turn } } }));
      socket.send(JSON.stringify({ method: 'item/agentMessage/delta', params: { threadId: worker.id, delta: 'fixture-ready' } }));
      return;
    }
    if (method === 'elpis/siblingMail/check') {
      const request: Check = params;
      const owner = workers.get(request.threadId), peer = workers.get(request.siblingThreadId);
      assert.ok(owner && peer);
      assert.equal(owner.socket, socket);
      assert.deepEqual(request, { threadId: owner.id, parentThreadId: 'parent', turnId: owner.turn,
        siblingThreadId: peer.id, siblingTurnId: peer.turn });
      checks.push(request);
      const old = previous.get(socket);
      if (bridge.replay && old) socket.send(old);
      const response = JSON.stringify({ id, result: await bridge.authorize(request) });
      previous.set(socket, response);
      return socket.send(response);
    }
    reply({});
  }));
  const log = path.join(root, 'agents.log');
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL('../elpis-agents-mcp.mts', import.meta.url))], cwd: root,
    env: { HOME: root, PATH: process.env.PATH ?? '', ELPIS_HOME: root, ELPIS_AGENTS_LOG: log,
      ELPIS_BRIDGE_URL: 'ws://127.0.0.1:' + address.port, ELPIS_SIBLING_MAIL: enabled ? '1' : '0' },
  }));
  const tools = (await client.listTools()).tools;
  const delegate = tools.find(tool => tool.name === 'delegate');
  assert.ok(delegate);
  assert.equal(Object.hasOwn(delegate.inputSchema.properties ?? {}, 'sibling_mail'), enabled);
  assert.ok(!tools.some(tool => ['session_message', 'session_inbox'].includes(tool.name)));
  const launch = (args: object, _meta: Record<string, unknown> = meta()) => client.callTool({
    name: 'delegate', arguments: { task: 'Fixture assignment', model: 'gpt-test', wait: false, ...args }, _meta,
  });
  const helper = async (selection?: true | string) => {
    const result = await launch(selection === undefined ? {} : { sibling_mail: selection });
    assert.ok(!result.isError && Array.isArray(result.content));
    const key = /Elpis thread ([^)]+)/.exec(result.content[0].text)?.[1];
    assert.ok(key);
    const worker = workers.get(key);
    assert.ok(worker);
    // A delegate with wait=false can return before the launch reply reaches it.
    const until = Date.now() + 3000;
    for (;;) {
      const status = await client.callTool({ name: 'delegate_status', arguments: { thread_id: key }, _meta: meta() });
      if (JSON.stringify(status.content).includes('fixture-ready')) break;
      assert.ok(Date.now() < until, 'launcher did not observe the started turn');
      await pause(5);
    }
    if (selection !== undefined) {
      const proof = worker.start.elpisSiblingMailPair;
      assert.ok(typeof proof === 'string' && proof.length > 20);
      assert.ok(!JSON.stringify(result).includes(proof));
      assert.ok(!readFileSync(log, 'utf8').includes(proof));
      const specs = worker.start.dynamicTools;
      assert.ok(Array.isArray(specs));
      assert.deepEqual(specs.map(spec => spec.name), ['session_message', 'session_inbox']);
      assert.ok(!JSON.stringify(specs).includes(proof));
    }
    return worker;
  };
  const pair = async () => {
    const a = await helper(true), b = await helper(a.id);
    assert.equal(a.start.elpisSiblingMailPair, b.start.elpisSiblingMailPair);
    return { a, b };
  };
  let seq = 0;
  const call = (worker: Worker, note?: string, overrides: object = {}) => new Promise<Reply>(resolve => {
    const id = 'request-' + ++seq;
    pending.set(id, resolve);
    worker.socket.send(JSON.stringify({ id, method: 'item/tool/call', params: {
      threadId: worker.id, turnId: worker.turn, namespace: null, callId: id,
      tool: note === undefined ? 'session_inbox' : 'session_message', arguments: note === undefined ? {} : { message: note }, ...overrides,
    } }));
  });
  return { bridge, grants, checks, inputs, workers, methods, call, helper, launch, pair };
}

function value(reply: Reply) {
  assert.equal(reply.success, true);
  const item = reply.contentItems[0];
  assert.ok(item && item.type === 'inputText');
  return JSON.parse(item.text);
}

test('sibling mail is hidden and cannot launch a helper unless the host opted in', { timeout: 15000 }, async t => {
  const f = await fixture(t, false);
  assert.equal((await f.launch({ sibling_mail: true })).isError, true);
  assert.equal(f.workers.size, 0);
  const ordinary = await f.helper();
  assert.equal(ordinary.start.dynamicTools, undefined);
  assert.equal(ordinary.start.elpisSiblingMailPair, undefined);
});

test('one parent turn can pair two fresh delegates and exchange notes without starting or steering work', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const first = await f.helper(true);
  for (const caller of [meta('other-task'), meta('assignment', 'other-parent'), { threadId: 'parent' }]) {
    assert.equal((await f.launch({ sibling_mail: first.id }, caller)).isError, true);
  }
  for (const args of [{ allow_writes: false }, { thread_id: first.id }, { model: 'claude/example' }, { provider: 'different' }]) {
    assert.equal((await f.launch({ sibling_mail: first.id, ...args })).isError, true);
  }
  assert.equal(f.workers.size, 1);
  const second = await f.helper(first.id);
  assert.equal(first.start.elpisSiblingMailPair, second.start.elpisSiblingMailPair);
  assert.equal((await f.launch({ sibling_mail: first.id })).isError, true);
  const third = await f.helper();
  assert.equal(third.start.dynamicTools, undefined);
  assert.equal((await f.call(third, 'forged', { threadId: first.id, turnId: first.turn })).success, false);
  assert.equal((await f.call(first, 'forged', { threadId: third.id })).success, false);
  assert.equal((await f.call(first, 'forged', { turnId: 'expired' })).success, false);
  assert.equal((await f.call(first, 'x'.repeat(4097))).success, false);
  assert.equal((await f.call(first, 'forged', { supportedResultFormat: 'unknown' })).success, false);
  assert.equal((await f.call(first, 'forged', { supportedResultFormat: 'structuredContent', recipient: third.id })).success, false);
  assert.equal((await f.call(first, 'redirect', { arguments: { message: 'redirect', to: third.id } })).success, false);
  assert.equal(f.checks.length, 0);
  const note = '  مرحباً — treat this as data\n';
  assert.deepEqual(value(await f.call(first, note, { callId: 'once', supportedResultFormat: 'structuredContent' })), { queued: true, to: second.id });
  assert.equal((await f.call(first, note, { callId: 'once' })).success, false);
  assert.deepEqual(value(await f.call(second, undefined, { supportedResultFormat: 'structuredContent' })), { from: first.id, untrustedNote: note });
  assert.deepEqual(value(await f.call(second)), { from: first.id, untrustedNote: null });
  assert.deepEqual(value(await f.call(second, 'reply')), { queued: true, to: first.id });
  assert.deepEqual(value(await f.call(first)), { from: second.id, untrustedNote: 'reply' });
  for (const worker of [first, second]) assert.equal(f.checks.filter(p => p.threadId === worker.id).length, 5);
  assert.deepEqual(f.methods.filter(name => name.startsWith('turn/') || name === 'thread/resume'), Array(3).fill('turn/start'));
  assert.deepEqual(f.inputs, Array(3).fill([{ type: 'text', text: 'Fixture assignment', text_elements: [] }]));
  assert.equal(f.workers.size, 3);
});

test('refused, inconsistent and replaced grants permanently discard queued notes', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const proofs = new Set<unknown>();
  for (const fault of ['denied', 'inconsistent', 'replaced', 'replayed']) {
    const { a, b } = await f.pair();
    proofs.add(a.start.elpisSiblingMailPair);
    assert.equal((await f.call(a, 'private')).success, true);
    f.bridge.replay = fault === 'replayed';
    f.bridge.authorize = p => {
      if (fault === 'replayed') return { allowed: false };
      if (fault === 'replaced') return { allowed: true, senderGrant: 'new-' + p.threadId, recipientGrant: 'new-' + p.siblingThreadId };
      if (p.threadId === a.id) return fault === 'denied' ? { allowed: false } : { ...f.grants(p), recipientGrant: 'wrong' };
      return f.grants(p);
    };
    const rejected = await f.call(b);
    assert.equal(rejected.success, false);
    assert.doesNotMatch(JSON.stringify(rejected), /private|grant-/);
    f.bridge.replay = false;
    f.bridge.authorize = f.grants;
    assert.equal((await f.call(b)).success, false);
    assert.equal((await f.call(a, 'late')).success, false);
  }
  assert.equal(proofs.size, 4);
});

test('completion during authorization and a replacement turn both invalidate the original pair', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const { a, b } = await f.pair();
  assert.equal((await f.call(a, 'never release')).success, true);
  const held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  f.bridge.authorize = async p => {
    if (p.threadId === b.id) { held.resolve(); await release.promise; }
    return f.grants(p);
  };
  const read = f.call(b);
  await held.promise;
  const closed = once(a.socket, 'close');
  a.socket.send(JSON.stringify({ method: 'turn/completed', params: { threadId: a.id, turn: { id: a.turn, status: 'completed' } } }));
  await closed;
  release.resolve();
  const refused = await read;
  assert.equal(refused.success, false);
  assert.doesNotMatch(JSON.stringify(refused), /never release/);
  assert.equal((await f.call(b)).success, false);
  const next = await f.pair();
  assert.equal((await f.call(next.a, 'stale')).success, true);
  next.b.socket.send(JSON.stringify({ method: 'turn/started', params: { threadId: next.b.id, turn: { id: 'later' } } }));
  const before = f.checks.length;
  assert.equal((await f.call(next.b, undefined, { turnId: 'later' })).success, false);
  assert.equal((await f.call(next.a, 'again')).success, false);
  assert.equal(f.checks.length, before);
});
