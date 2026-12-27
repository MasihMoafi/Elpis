import { createServer } from 'node:http';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { test } from 'node:test';
import { directParent, LineageGraph, relationship, type Lineage } from '../agent-relationships.mts';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('the MCP server discovers sessions and persists goals without exposing known credentials', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'matilda-mcp-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const elpis = path.join(home, '.elpis-next'), directory = path.join(elpis, 'sessions/2026/11/07');
  await fs.mkdir(directory, { recursive: true });
  const id = '11111111-1111-4111-8111-111111111111';
  await fs.writeFile(path.join(directory, `rollout-2026-${id}.jsonl`), [JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/project', originator: 'elpis', source: 'cli' } }), JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'Look at sk-ant-secretfixture' } })].join('\n') + '\n');
  const transport = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../elpis-agents-mcp.mts', import.meta.url))], env: { PATH: process.env.PATH ?? '', HOME: home, ELPIS_HOME: elpis, ELPIS_AGENT_TOOLS: '0', ELPIS_AGENTS_LOG: path.join(home, 'log') } });
  const client = new Client({ name: 'matilda-test', version: '1' });
  await client.connect(transport); t.after(() => client.close());
  const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
  const list = await call('sessions_list', { runtime: 'elpis', cwd: '/project' });
  assert.equal(list.isError, undefined);
  assert.doesNotMatch(JSON.stringify(list), /sk-ant-secretfixture/);
  assert.match(JSON.stringify(list), /redacted/);
  const status = await call('session_status', { id });
  assert.match(JSON.stringify(status), /11111111/);
  assert.ok(Array.isArray(status.content));
  assert.equal(JSON.parse(status.content[0].text).relationship, 'unknown');
  const missing = await call('session_status', { id: 'missing' });
  assert.ok(!missing.isError && Array.isArray(missing.content));
  const miss = JSON.parse(missing.content[0].text);
  assert.equal(miss.status, 'not_visible');
  assert.equal(miss.relationship, 'unknown');
  assert.equal(miss.id, undefined);
  assert.equal((await call('session_status', { id: '' })).isError, true);
  const input = { originalRequest: 'Do work', decisions: [], constraints: ['Local only'], tasks: [], messages: [], evidence: [], nextAction: 'Inspect' };
  const created = await call('goal_create', input);
  assert.equal(created.isError, undefined);
  const content = created.content;
  assert.ok(Array.isArray(content));
  const first = content[0];
  assert.ok(first && typeof first === 'object' && 'text' in first && typeof first.text === 'string');
  const goal = JSON.parse(first.text) as { id: string; revision: number };
  assert.equal((await call('goal_update', { id: goal.id, revision: goal.revision, changes: { nextAction: 'Verify' } })).isError, undefined);
  assert.equal((await call('goal_update', { id: goal.id, revision: goal.revision, changes: { nextAction: 'Overwrite' } })).isError, true);
  assert.match(JSON.stringify(await call('goal_list', {})), /Local only/);
  assert.equal((await call('goal_create', { ...input, originalRequest: 'sk-ant-secretfixture' })).isError, true);
});

test('the MCP server loads manager modules from an isolated engine bundle', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matilda-bundle-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const bundle = path.join(root, 'tools', 'elpis-claude'), modules = path.join(bundle, 'matilda');
  await fs.mkdir(modules, { recursive: true });
  for (const name of ['agent-relationships.mts', 'workflow-label.mts', 'elpis-agents-mcp.mts', 'matilda-mcp.mts', 'log-redaction.mts', 'app-server-connection.mts', 'bridge-wire.mts', 'proxy-env.mts']) await fs.copyFile(new URL(`../${name}`, import.meta.url), path.join(bundle, name));
  for (const name of ['matilda-goals.mts', 'matilda-sessions.mts']) await fs.copyFile(new URL(`../../../apps/elpis-desktop/bridge/${name === 'matilda-sessions.mts' ? 'router/executor/discovery.mts' : name}`, import.meta.url), path.join(modules, name));
  await fs.symlink(fileURLToPath(new URL('../node_modules', import.meta.url)), path.join(bundle, 'node_modules'));
  const client = new Client({ name: 'matilda-bundle-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(bundle, 'elpis-agents-mcp.mts')], env: { PATH: process.env.PATH ?? '', HOME: root, ELPIS_HOME: path.join(root, 'home'), ELPIS_AGENT_TOOLS: '0', ELPIS_AGENTS_LOG: path.join(root, 'log') } }));
  t.after(() => client.close());
  const answer = await client.callTool({ name: 'goal_list', arguments: {} });
  assert.equal(answer.isError, undefined);
  assert.match(JSON.stringify(answer.content), /\[\]/);
});

test('the session directory distinguishes a saved recipient from a busy chat without resuming either', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'session-directory-'));
  const directory = path.join(home, 'sessions/2026/11/07'), socket = path.join(home, 'bridge.sock');
  const http = createServer(), server = new WebSocketServer({ server: http });
  const client = new Client({ name: 'directory', version: '1' });
  t.after(async () => {
    await client.close();
    for (const ws of server.clients) ws.terminate();
    server.close(); http.close();
    await fs.rm(home, { recursive: true, force: true });
  });
  const ids = ['active', 'notLoaded', 'idle', 'no preview', 'archived'].map((_, i) => '11111111-1111-4111-8111-11111111111' + i);
  await fs.mkdir(directory, { recursive: true });
  for (const id of ids) await fs.writeFile(path.join(directory, 'rollout-' + id + '.jsonl'),
    JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/project', originator: 'elpis', source: 'cli' } }) + '\n');
  const calls: string[] = [];
  let offline = false;
  server.on('connection', ws => ws.on('message', data => {
    const { method, id, params } = JSON.parse(data.toString());
    calls.push(method);
    if (method === 'initialize') {
      assert.notEqual(params.clientInfo.name, 'elpis-agents', 'the helper connection has a private runtime');
      ws.send(JSON.stringify({ id, result: {} }));
    } else if (method === 'thread/list') {
      assert.equal(params.archived, false);
      if (offline) return ws.close();
      const data = ['active', 'notLoaded', 'idle'].map((type, i) => ({ id: ids[i], status: { type } }));
      ws.send(JSON.stringify({ id, result: { data, nextCursor: null } }));
    } else if (method === 'thread/read') {
      assert.equal(params.includeTurns, false);
      const root = params.threadId === ids[3] ? directory : path.join(home, 'archived_sessions');
      const thread = { id: params.threadId, source: 'vscode', path: path.join(root, 'rollout.jsonl'), status: { type: 'notLoaded' } };
      ws.send(JSON.stringify({ id, result: { thread } }));
    }
  }));
  http.listen(socket); await once(http, 'listening'); await fs.chmod(socket, 0o600);
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL('../elpis-agents-mcp.mts', import.meta.url))],
    env: { PATH: process.env.PATH ?? '', HOME: home, ELPIS_HOME: home, ELPIS_BRIDGE_URL: 'ws+unix://' + socket + ':/', ELPIS_AGENT_TOOLS: '0' },
  }));
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: { runtime: 'elpis', ...args } });
    assert.ok(Array.isArray(result.content));
    return JSON.parse(result.content[0].text);
  };
  const idle = await call('sessions_list', { state: 'idle' });
  assert.deepEqual(idle.map((row: { id: string }) => row.id).sort(), ids.slice(1, 4));
  assert.equal((await call('session_status', { id: ids[0] })).state, 'live');
  assert.match((await call('session_status', { id: ids[1] })).evidence, /saved/i);
  offline = true;
  const fallback = await call('session_status', { id: ids[1] });
  assert.match(fallback.evidence, /process/i);
  assert.ok(calls.every(method => ['initialize', 'initialized', 'thread/list', 'thread/read'].includes(method)));
});

test('a direct edge requires distinct, identified Elpis chats and consistent spawn metadata', () => {
  const root = { id: 'root', source: 'cli' };
  const child = { id: 'child', parentThreadId: root.id };
  assert.equal(relationship(root, child), 'child');
  assert.equal(relationship(child, root), 'parent');
  const fork = { id: 'fork', source: 'cli', forkedFromId: root.id };
  assert.equal(relationship(root, fork), 'peer');
  const graph = new LineageGraph();
  for (const chat of [root, child, fork, { id: 'grandchild', parentThreadId: child.id }]) graph.add(chat);
  assert.equal(graph.relationship('grandchild', root.id), 'unknown');
  assert.equal(graph.relationship(root.id, 'grandchild'), 'unknown');
  assert.equal(graph.relationship('grandchild', fork.id), 'peer');
  graph.add({ id: root.id, parentThreadId: 'grandchild' });
  assert.equal(graph.directParent(child.id), undefined);
  for (const id of ['', ' ', undefined]) {
    const missing = { id } as Lineage;
    assert.equal(relationship(missing, missing), 'unknown');
    assert.equal(relationship(missing, root), 'unknown');
    assert.equal(relationship(root, missing), 'unknown');
  }
  for (const bad of [
    { ...child, archived: true },
    { ...child, path: '/home/archived_sessions/rollout.jsonl' },
    { ...child, runtime: 'codex' },
    { ...child, parentThreadId: child.id },
    { ...child, source: { subAgent: { thread_spawn: { parent_thread_id: 'root', parentThreadId: 'other' } } } },
    { ...child, source: { subAgent: { thread_spawn: { parent_thread_id: 'root' }, threadSpawn: { parentThreadId: 'other' } } } },
    { ...child, source: { subAgent: { thread_spawn: { parent_thread_id: 'root' } }, subagent: { threadSpawn: { parentThreadId: 'other' } } } },
  ]) {
    assert.equal(directParent(bad), undefined);
    assert.equal(relationship(root, bad), 'unknown');
    assert.equal(relationship(bad, root), 'unknown');
  }
});

test('native spawn records agree across formats and an unavailable directory cannot prove a relationship', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'lineage-'));
  const directory = path.join(home, 'sessions/2026/12/01'), socket = path.join(home, 'bridge.sock');
  const http = createServer(), server = new WebSocketServer({ server: http });
  const client = new Client({ name: 'native-lineage', version: '1' });
  t.after(async () => {
    await client.close();
    for (const ws of server.clients) ws.terminate();
    server.close(); http.close();
    await fs.rm(home, { recursive: true, force: true });
  });
  const id = (i: number) => '11111111-1111-4111-8111-11111111111' + i;
  const parent = id(1), caller = id(2), sibling = id(3), other = id(4), conflict = id(5);
  await fs.mkdir(directory, { recursive: true });
  for (const key of [parent, other, conflict]) await fs.writeFile(path.join(directory, 'rollout-' + key + '.jsonl'),
    JSON.stringify({ type: 'session_meta', payload: { id: key, source: 'vscode', cwd: '/same' } }) + '\n');
  const codex = path.join(home, '.codex/sessions/2026/12/01');
  await fs.mkdir(codex, { recursive: true });
  await fs.copyFile(path.join(directory, 'rollout-' + parent + '.jsonl'), path.join(codex, 'rollout-' + parent + '.jsonl'));
  const records: (Lineage & { name?: string })[] = [
    { id: parent, source: 'vscode' },
    { id: caller, source: { subagent: { thread_spawn: { parent_thread_id: parent } } } },
    { id: sibling, source: { subAgent: { threadSpawn: { parentThreadId: parent } } } },
    { id: other, source: 'cli', name: 'My child' },
    { id: conflict, parentThreadId: caller, source: { subAgent: { thread_spawn: { parent_thread_id: parent } } } },
  ];
  let nextPage: Lineage[] = [];
  const requests: string[] = [];
  server.on('connection', ws => ws.on('message', raw => {
    const { method, id, params } = JSON.parse(raw.toString());
    requests.push(method);
    if (method === 'config/read') ws.send(JSON.stringify({ id, result: { config: {} } }));
    if (method === 'thread/read') {
      assert.equal(params.includeTurns, false);
      const thread = [...records, ...nextPage].find(row => row.id === params.threadId);
      ws.send(JSON.stringify({ id, result: { thread } }));
    }
    if (method === 'thread/turns/list') {
      const turn = { id: 'turn', status: 'completed', items: [{ type: 'agentMessage', text: 'fixture answer' }] };
      ws.send(JSON.stringify({ id, result: { data: [turn] } }));
    }
    if (method === 'initialize') ws.send(JSON.stringify({ id, result: {} }));
    if (method === 'thread/list') {
      const data = records.filter(r => typeof r.source === 'string' || params.sourceKinds.includes('subAgentThreadSpawn'));
      ws.send(JSON.stringify({ id, result: { data: params.cursor ? nextPage : data, nextCursor: !params.cursor && nextPage.length ? 'more' : null } }));
    }
  }));
  http.listen(socket); await once(http, 'listening'); await fs.chmod(socket, 0o600);
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL('../elpis-agents-mcp.mts', import.meta.url))],
    env: { PATH: process.env.PATH ?? '', HOME: home, ELPIS_HOME: home, ELPIS_BRIDGE_URL: 'ws+unix://' + socket + ':/', ELPIS_AGENT_TOOLS: '0' },
  }));
  const status = async (target: string, from = caller, runtime = 'elpis') => {
    const r = await client.callTool({ name: 'session_status', arguments: { id: target, ...(runtime && { runtime }) }, _meta: { threadId: from } });
    assert.ok(Array.isArray(r.content)); assert.ok(!r.isError);
    return JSON.parse(r.content[0].text);
  };
  assert.equal((await status(sibling)).relationship, 'sibling');
  assert.equal((await status(parent)).relationship, 'parent');
  assert.equal((await status(other)).relationship, 'peer');
  assert.equal((await status(conflict)).relationship, 'unknown');
  assert.equal((await status(caller, parent)).relationship, 'child');
  assert.equal((await status(parent, caller, 'codex')).relationship, 'unknown');
  assert.equal((await status(parent, caller, '')).status, 'ambiguous');
  records.push({ id: sibling, parentThreadId: other });
  assert.equal((await status(sibling)).relationship, 'unknown');
  records.pop();
  // Both endpoints are on page one. The final edge on page two closes a cycle.
  records[0] = { id: parent, parentThreadId: id(6) };
  nextPage = [{ id: id(6), parentThreadId: caller }];
  const cycle = await status(parent);
  assert.equal(cycle.relationship, 'unknown');
  assert.equal(cycle.parentThreadId, undefined);
  assert.equal((await status(caller, parent)).relationship, 'unknown');
  assert.equal((await status(sibling)).relationship, 'unknown');
  nextPage = [{ id: id(6), source: 'vscode' }];
  assert.equal((await status(parent)).relationship, 'parent');
  assert.ok(requests.every(m => ['initialize', 'initialized', 'thread/list'].includes(m)));
  // A fresh tool server must reject the same three-node cycle before it reads
  // any output, even though the target alone names the correct caller.
  const tools = new Client({ name: 'recovery-check', version: '1' });
  t.after(() => tools.close());
  await tools.connect(new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL('../elpis-agents-mcp.mts', import.meta.url))],
    env: { PATH: process.env.PATH ?? '', HOME: home, ELPIS_HOME: home, ELPIS_BRIDGE_URL: 'ws+unix://' + socket + ':/',
      ELPIS_AGENT_TOOLS: '1', ELPIS_AGENTS_LOG: path.join(home, 'agents.log') },
  }));
  const recover = (name: string, args: Record<string, string> = {}) => tools.callTool({
    name, arguments: { thread_id: caller, ...args }, _meta: { threadId: parent },
  });
  const start = requests.length;
  nextPage = [{ id: id(6), parentThreadId: caller }];
  for (const name of ['delegate_status', 'delegate_stop', 'delegate_steer', 'delegate']) {
    const reply = await recover(name, name === 'delegate' ? { task: 'continue' } : name === 'delegate_steer' ? { message: 'change' } : {});
    assert.equal(reply.isError, true, name);
    assert.match(JSON.stringify(reply.content), /Cannot verify a direct child/);
  }
  nextPage = [];
  assert.equal((await recover('delegate_status')).isError, true);
  assert.ok(requests.slice(start).every(method => ['initialize', 'initialized', 'config/read', 'thread/read'].includes(method)));
  nextPage = [{ id: id(6), source: 'vscode' }];
  const valid = await recover('delegate_status');
  assert.ok(!valid.isError);
  assert.match(JSON.stringify(valid.content), /fixture answer/);
  const count = requests.length;
  await fs.chmod(socket, 0o666);
  assert.equal((await status(parent)).relationship, 'unknown');
  assert.equal(requests.length, count);
});

test('repeat directory and status requests avoid reading unchanged chat bodies', { skip: process.platform !== 'linux' }, async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'session-reads-'));
  const directory = path.join(home, 'sessions/2026/12/01');
  const transport = new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL('../elpis-agents-mcp.mts', import.meta.url))],
    env: { PATH: process.env.PATH ?? '', HOME: home, ELPIS_HOME: home, ELPIS_AGENT_TOOLS: '0', ELPIS_AGENTS_LOG: path.join(home, 'log') },
  });
  const client = new Client({ name: 'directory-reads', version: '1' });
  t.after(async () => { await client.close(); await fs.rm(home, { recursive: true, force: true }); });
  const count = 96;
  await fs.mkdir(directory, { recursive: true });
  const ids = Array.from({ length: count }, (_, n) => '11111111-1111-4111-8111-' + String(n).padStart(12, '0'));
  const transcript = (id: string) => path.join(directory, 'rollout-' + id + '.jsonl');
  const record = (id: string, subject: string) => [
    JSON.stringify({ type: 'session_meta', payload: { id, originator: 'elpis', cwd: '/project', source: 'cli' } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: subject + ' '.repeat(400) + 'x'.repeat(90_000) } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output', output: 'tool output '.repeat(12000) } }),
  ].join('\n') + '\n';
  for (const id of ids) await fs.writeFile(transcript(id), record(id, 'before'));
  await client.connect(transport);
  const pid = transport.pid;
  assert.ok(pid);
  const metric = async (file: string, key: RegExp) => {
    const value = key.exec(await fs.readFile(`/proc/${pid}/${file}`, 'utf8'))?.[1];
    assert.ok(value);
    return Number(value);
  };
  const read = () => metric('io', /^rchar:\s+(\d+)/m);
  const memory = () => metric('smaps_rollup', /^Pss:\s+(\d+)/m);
  const lookup = async (id?: string) => {
    const reply = await client.callTool({ name: id ? 'session_status' : 'sessions_list', arguments: { runtime: 'elpis', id } });
    assert.ok(!reply.isError && Array.isArray(reply.content));
    return JSON.parse(reply.content[0].text);
  };
  const before = await memory(), start = await read();
  const first = await lookup();
  assert.equal(first.length, count);
  const cold = await read(), afterFirst = await memory();
  const hot: number[] = [];
  for (const id of [ids[1], undefined, ids[2], undefined, ids[3]]) {
    const then = performance.now();
    const result = await lookup(id);
    hot.push(Math.round(performance.now() - then));
    if (id) assert.equal(result.subject.trim(), 'before');
    else assert.deepEqual(result, first);
  }
  const warm = await read(), afterRepeated = await memory();
  const changed = ids[0]!;
  await fs.writeFile(transcript(changed), record(changed, 'edited'));
  const edited = await lookup(changed);
  const end = await read();
  assert.equal(edited.subject.trim(), 'edited');
  t.diagnostic(JSON.stringify({ chats: count, coldBytes: cold - start, fiveLookupsBytes: warm - cold,
    editBytes: end - warm, hotMs: hot, pssKiB: [before, afterFirst, afterRepeated] }));
  // Linux counts all process reads, including protocol traffic. Leave room for metadata
  // and a changed file but refuse even one full rescan of this 21 MiB synthetic history.
  assert.ok(warm - cold < 1024 * 1024, 'repeated lookups read multiple transcript bodies');
  assert.ok(end - warm < 1024 * 1024, 'one edit caused a full transcript rescan');
});
