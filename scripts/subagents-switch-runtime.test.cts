// Real app-server, isolated home and an offline Responses fixture; no paid inference.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { AppServer } = require('./lib/rpc.cts');

async function main() {
  const binary = process.argv[2];
  assert(binary && path.isAbsolute(binary), 'Pass the absolute path of the Elpis executable.');
  const cache = path.join(os.homedir(), '.cache', 'elpis-tests');
  fs.mkdirSync(cache, { recursive: true });
  const root = fs.mkdtempSync(path.join(cache, 'subagents-switch-'));
  const engineHome = path.join(root, 'engine'), cwd = path.join(root, 'project');
  fs.mkdirSync(engineHome); fs.mkdirSync(cwd);
  const events = [], requests = [], spawned = new Set();
  // Hold distinct synthetic children until all have reached the provider. Counting
  // completed calls would also pass when a stale limit serialized the work.
  const teamSize = 6, waiting = new Set();
  const gate = Promise.withResolvers();
  let peak = 0;
  // Codex replays the declarations and withdrawals in order. Flattening the
  // whole history resurrects tools that an open chat no longer offers.
  const offeredTools = request => {
    const active = new Map();
    function declare(tools) {
      for (const tool of tools || []) {
        if (tool.type === 'namespace') {
          for (const child of tool.tools || []) {
            active.set(tool.name + '.' + child.name, { ...child, namespace: tool.name });
          }
        } else if (tool.name) active.set(tool.name, tool);
      }
    }
    declare(request.tools);
    for (const item of request.input || []) {
      if (item.type === 'additional_tools') declare(item.tools);
      if (item.role !== 'developer') continue;
      for (const part of item.content || []) {
        for (const section of (part.text || '').split('\n\n')) {
          const [header, ...rows] = section.split('\n');
          const removal = /^The following (tools|namespaces) are no longer available\./.exec(header);
          if (!removal) continue;
          for (const row of rows) {
            if (!row.startsWith('- ')) continue;
            const key = row.slice(2);
            if (removal[1] === 'tools') active.delete(key);
            else for (const [name, tool] of active) if (tool.namespace === key) active.delete(name);
          }
        }
      }
    }
    return [...active.values()];
  };
  let previousSpawn;
  const server = http.createServer(async (request, response) => {
    if (!request.url.includes('/responses')) { response.writeHead(404); response.end(); return; }
    let body = '';
    for await (const chunk of request) body += chunk;
    const modelRequest = JSON.parse(body);
    requests.push(modelRequest);
    const id = `offline_${requests.length}`;
    const answer = { type: 'message', id: `message_${requests.length}`, role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'Done.', annotations: [] }] };
    const latestUser = (modelRequest.input || []).filter(entry => entry.role === 'user').at(-1);
    const user = JSON.stringify(latestUser || {});
    const fixture = user.match(/SPAWN_SUBAGENT_FIXTURE_(control|existing|capacity|disabled)/)?.[1];
    const childInput = (modelRequest.input || []).filter(entry => entry.role === 'user' || entry.type === 'agent_message');
    const child = JSON.stringify(childInput).match(/CHILD_FIXTURE_capacity_([0-9]+)/)?.[1];
    if (child) {
      waiting.add(child);
      peak = Math.max(peak, waiting.size);
      if (peak === teamSize) gate.resolve();
      const timeout = setTimeout(() => gate.resolve(), 15000);
      await gate.promise;
      clearTimeout(timeout);
      waiting.delete(child);
    }
    let items = [answer];
    const offeredSpawn = offeredTools(modelRequest).find(tool => tool.name === 'spawn_agent');
    if (offeredSpawn) previousSpawn = offeredSpawn;
    // Simulate a model trying its last known tool after the user revoked delegation.
    const spawn = fixture === 'disabled' ? previousSpawn : offeredSpawn;
    if (fixture && spawn && !spawned.has(fixture)) {
      spawned.add(fixture);
      items = Array.from({ length: fixture === 'capacity' ? teamSize : 1 }, (_, index) => {
        const name = fixture === 'capacity' ? `${fixture}_${index}` : fixture;
        return { type: 'function_call', id: `spawn_${name}`, call_id: `spawn_${name}`,
          name: spawn.name, ...(spawn.namespace && { namespace: spawn.namespace }),
          arguments: JSON.stringify({ task_name: `fixture_${name}`, fork_turns: 'none',
            message: `CHILD_FIXTURE_${name}: Reply done.` }) };
      });
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of [
      { type: 'response.created', response: { id, status: 'in_progress', output: [] } },
      ...items.map((item, index) => ({ type: 'response.output_item.done', output_index: index, item })),
      { type: 'response.completed', response: { id, status: 'completed', output: items,
        usage: { input_tokens: 100, output_tokens: 5, total_tokens: 105 } } },
    ]) response.write(`data: ${JSON.stringify(event)}\n\n`);
    response.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  fs.writeFileSync(path.join(engineHome, 'config.toml'), [
    'model = "gpt-5.6-terra"', 'model_provider = "fixture"',
    '[model_providers.fixture]', 'name = "Offline fixture"',
    `base_url = "http://127.0.0.1:${server.address().port}/v1"`,
    'wire_api = "responses"', 'requires_openai_auth = false',
    '[features]', 'multi_agent = false', '',
  ].join('\n'));
  const rpc = new AppServer(binary, cwd, { args: ['app-server', '--listen', 'stdio://'],
    env: { PATH: process.env.PATH, HOME: os.homedir(), LANG: 'C.UTF-8', CODEX_HOME: engineHome,
      CODEX_AUTH_HOME: engineHome, ELPIS_HOME: engineHome, XDG_CONFIG_HOME: path.join(root, 'config'),
      XDG_CACHE_HOME: path.join(root, 'cache'), XDG_DATA_HOME: path.join(root, 'data'), XDG_STATE_HOME: path.join(root, 'state') } });
  rpc.on('disconnect', () => {});
  rpc.on('notification', event => events.push(event));
  rpc.on('request', request => rpc.respond(request.id, { decision: 'decline' }));
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function waitFor(predicate, label) {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) { const value = predicate(); if (value) return value; await pause(25); }
    throw new Error(`Timed out waiting for ${label}.`);
  }
  function modes(threadId) {
    const directory = path.join(engineHome, 'sessions');
    if (!fs.existsSync(directory)) return [];
    const file = fs.readdirSync(directory, { recursive: true }).find(name => String(name).includes(threadId) && String(name).endsWith('.jsonl'));
    if (!file) return [];
    return fs.readFileSync(path.join(directory, file), 'utf8').split('\n').filter(Boolean).map(JSON.parse)
      .filter(row => row.type === 'turn_context').map(row => row.payload.multi_agent_version);
  }
  try {
    await rpc.request('initialize', { clientInfo: { name: 'elpis_subagents_switch_test', version: '1' }, capabilities: { experimentalApi: true } });
    rpc.send({ method: 'initialized', params: {} });
    const threadId = (await rpc.request('thread/start', { cwd, approvalPolicy: 'never', sandbox: 'read-only' })).thread.id;
    let turnNumber = 0;
    const turn = async (threadId, expectedEnabled, text = 'Complete the offline test.') => {
      const before = modes(threadId).length, start = events.length, firstRequest = requests.length;
      const marker = `ELPIS_PARENT_TURN_${++turnNumber}_END`;
      await rpc.request('turn/start', { threadId, input: [{ type: 'text', text: `${text}\n${marker}` }] });
      const completion = await waitFor(() => events.slice(start).find(event => event.method === 'turn/completed' && event.params.threadId === threadId), 'the offline turn');
      assert.equal(completion.params.turn.status, 'completed', `offline turn failed: ${JSON.stringify(completion.params.turn.error)}`);
      const actual = await waitFor(() => { const values = modes(threadId); return values.length > before && values.at(-1); }, 'the turn context');
      assert.equal(actual !== 'disabled', expectedEnabled, `the same chat must follow the subagent switch; got ${actual}`);
      const turnRequests = requests.slice(firstRequest).filter(request => JSON.stringify(
        (request.input || []).filter(item => item.role === 'user').at(-1) || {},
      ).includes(marker));
      assert(turnRequests.length, 'the parent turn must make a provider request');
      const tools = turnRequests.flatMap(offeredTools);
      assert.equal(tools.some(tool => tool.name === 'spawn_agent'), expectedEnabled,
        `the model must see delegation only while enabled (mode ${actual}; tools ${tools.map(tool => tool.name).join(', ')})`);
      return turnRequests[0];
    };
    const spawnFixture = async (threadId, fixture) => {
      await turn(threadId, true, `SPAWN_SUBAGENT_FIXTURE_${fixture}`);
      assert(spawned.has(fixture), 'the offline model requested the native delegation tool');
      await waitFor(() => requests.some(request => (request.input || []).some(item =>
        (item.role === 'user' || item.type === 'agent_message') && JSON.stringify(item).includes(`CHILD_FIXTURE_${fixture}`))),
      'the offline child agent to receive its task');
    };
    await turn(threadId, false);
    let checkedNewChat = false;
    for (const enabled of [true, false, true]) {
      await rpc.request('config/batchWrite', { edits: [{ keyPath: 'features.multi_agent', value: enabled, mergeStrategy: 'replace' }], reloadUserConfig: true });
      assert.equal((await rpc.request('config/read', {})).config.features.multi_agent, enabled);
      if (enabled && !checkedNewChat) {
        const control = (await rpc.request('thread/start', { cwd, approvalPolicy: 'never', sandbox: 'read-only' })).thread.id;
        await turn(control, true);
        await spawnFixture(control, 'control');
        checkedNewChat = true;
        console.log('PASS: a newly opened chat sees the enabled delegation tool.');
      }
      if (enabled) {
        await turn(threadId, true);
      } else {
        const before = requests.length;
        await turn(threadId, false, 'SPAWN_SUBAGENT_FIXTURE_disabled');
        assert(spawned.has('disabled'), 'the model attempted its stale delegation call');
        const inputs = requests.slice(before).flatMap(request => request.input || []);
        const refusal = inputs.find(item => item.type === 'function_call_output' && item.call_id === 'spawn_disabled');
        assert.match(JSON.stringify(refusal?.output ?? ''), /unknown|unsupported|unavailable|disabled|not (?:found|available|allowed|enabled)/i);
        assert(!inputs.some(item => (item.role === 'user' || item.type === 'agent_message')
          && JSON.stringify(item).includes('CHILD_FIXTURE_disabled')), 'a disabled call must never start a child');
        console.log('PASS: an open chat withdraws delegation and refuses a stale call.');
      }
    }
    await spawnFixture(threadId, 'existing');
    console.log('PASS: the same chat follows the subagent switch on every turn.');

    const setLimit = value => rpc.request('config/batchWrite', {
      edits: [{ keyPath: 'agents.max_concurrent_threads_per_session', value, mergeStrategy: 'replace' }],
      reloadUserConfig: true,
    });
    const hints = request => [...JSON.stringify(request.input).matchAll(/([0-9]+) available concurrency slots/g)].map(match => Number(match[1]));
    await setLimit(128);
    const raised = await turn(threadId, true, 'SPAWN_SUBAGENT_FIXTURE_capacity');
    assert.equal(hints(raised).at(-1), 129, 'updated instructions include the coordinator');
    await waitFor(() => peak === teamSize, 'six simultaneous helper requests in the original chat');
    const unchanged = await turn(threadId, true);
    assert.equal(hints(unchanged).filter(value => value === 129).length, 1, 'unchanged guidance is not repeated');
    await setLimit(1);
    assert.equal(hints(await turn(threadId, true)).at(-1), 2, 'a lowered limit reaches this same chat');
    console.log(`PASS: ${peak} simultaneous scripted helpers after increasing the limit in the original chat.`);
  } finally {
    gate.resolve();
    const exited = rpc.child.exitCode === null ? once(rpc.child, 'exit') : Promise.resolve();
    rpc.dispose(); await exited;
    await new Promise(resolve => server.close(resolve));
    execFileSync('gio', ['trash', root], { stdio: 'ignore' });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
