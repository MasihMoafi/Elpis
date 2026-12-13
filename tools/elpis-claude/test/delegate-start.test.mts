import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import readline from 'node:readline';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as pause } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { createTestTempDir, removeTestTempDir } from './temp-root.mts';

type ToolResult = { isError?: boolean; content?: { text?: string }[] };
type Pending = { resolve: (result: ToolResult) => void; reject: (error: Error) => void };

test('a refused helper start preserves its managed-policy reason and closes its connection', { timeout: 10000 }, async t => {
  const root = createTestTempDir(path.join(os.tmpdir(), 'elpis-delegate-start-'));
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const reason = 'This permission mode is restricted by managed settings. Choose an allowed default in Settings.';
  const methods: (string | undefined)[] = [];
  let closed = false;
  server.on('connection', socket => {
    let started = false;
    socket.on('close', () => { if (started) closed = true; });
    socket.on('message', data => {
      const msg = JSON.parse(String(data));
      methods.push(msg.method);
      if (msg.method === 'thread/start') started = true;
      if (msg.id === undefined) return;
      socket.send(JSON.stringify({ id: msg.id, ...(msg.method === 'thread/start'
        ? { error: { code: -32600, message: reason } }
        : { result: msg.method === 'config/read' ? { config: {} } : {} }) }));
    });
  });
  const child = spawn(process.execPath, [new URL('../elpis-agents-mcp.mts', import.meta.url).pathname], {
    cwd: root, stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: root, ELPIS_HOME: root, ELPIS_PARENT_THREAD: 'parent',
      ELPIS_BRIDGE_URL: `ws://127.0.0.1:${address.port}`, ELPIS_AGENTS_LOG: path.join(root, 'agents.log') },
  });
  let stderr = '';
  child.stderr.on('data', data => { stderr += data; });
  const pending = new Map<number, Pending>();
  let seq = 0;
  readline.createInterface({ input: child.stdout }).on('line', line => {
    const msg = JSON.parse(line), call = pending.get(msg.id);
    if (!call) return;
    pending.delete(msg.id);
    msg.error ? call.reject(Error(msg.error.message)) : call.resolve(msg.result);
  });
  child.on('exit', () => { for (const call of pending.values()) call.reject(Error(`delegate server exited: ${stderr}`)); });
  t.after(async () => {
    for (const socket of server.clients) socket.terminate();
    await new Promise(resolve => server.close(resolve));
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit'); child.kill();
      const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
      await exited; clearTimeout(timer);
    }
    removeTestTempDir(root);
  });
  const rpc = (method: string, params: object) => new Promise<ToolResult>((resolve, reject) => {
    const id = ++seq; pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'delegate-start-test', version: '1' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const result = await rpc('tools/call', { name: 'delegate', arguments: { task: 'Do the fixture.', model: 'gpt-test', provider: 'fixture', cwd: root } });
  assert.equal(result.isError, true);
  assert.ok(result.content);
  assert(result.content.some(item => item.text?.includes(reason)), 'the model receives the actual managed refusal, not an object string');
  for (let i = 0; !closed && i < 100; i++) await pause(10);
  assert.equal(closed, true, 'the refused helper leaves no app-server connection open');
  assert.equal(methods.includes('turn/start'), false, 'a refused helper never starts inference');
});

test('a helper is parented to the chat that called delegate, never another chat', { timeout: 10000 }, async t => {
  const root = createTestTempDir(path.join(os.tmpdir(), 'elpis-delegate-parent-'));
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const starts: { elpisParentThreadId: string }[] = [];
  server.on('connection', socket => {
    socket.on('message', data => {
      const msg = JSON.parse(String(data));
      if (msg.id === undefined) return;
      if (msg.method === 'thread/start') starts.push(msg.params);
      socket.send(JSON.stringify({ id: msg.id, ...(msg.method === 'thread/start'
        ? { error: { code: -32600, message: 'fixture stops here' } } : { result: msg.method === 'config/read' ? { config: {} } : {} }) }));
    });
  });
  const child = spawn(process.execPath, [new URL('../elpis-agents-mcp.mts', import.meta.url).pathname], {
    cwd: root, stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: root, ELPIS_HOME: root,
      ELPIS_BRIDGE_URL: `ws://127.0.0.1:${address.port}`, ELPIS_AGENTS_LOG: path.join(root, 'agents.log') },
  });
  const pending = new Map<number, Pending>();
  let seq = 0;
  readline.createInterface({ input: child.stdout }).on('line', line => {
    const msg = JSON.parse(line), call = pending.get(msg.id);
    if (!call) return;
    pending.delete(msg.id);
    msg.error ? call.reject(Error(msg.error.message)) : call.resolve(msg.result);
  });
  t.after(async () => {
    for (const socket of server.clients) socket.terminate();
    await new Promise(resolve => server.close(resolve));
    if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
    removeTestTempDir(root);
  });
  const rpc = (method: string, params: object) => new Promise<ToolResult>((resolve, reject) => {
    const id = ++seq; pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'delegate-parent-test', version: '1' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  for (const caller of ['chat-a', 'chat-b']) {
    const result = await rpc('tools/call', { name: 'delegate', arguments: { task: 'Do the fixture.', model: 'gpt-test', provider: 'fixture', cwd: root }, _meta: { threadId: caller } });
    const text = result.content?.[0]?.text;
    assert.ok(text);
    assert.match(text, /fixture stops here/, JSON.stringify(result));
  }
  assert.deepEqual(starts.map(params => params.elpisParentThreadId), ['chat-a', 'chat-b']);
});
