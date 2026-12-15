'use strict';
import type { ProviderApi } from './lib/mock-provider.cts';
import type { RpcApi } from './lib/rpc.cts';

type Turn = { id: string; status: string; error?: unknown };
type Goal = { objective: string; status: string };

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { setTimeout: delay }: typeof import('node:timers/promises') = require('node:timers/promises');
const { AppServer }: RpcApi = require('./lib/rpc.cts');
const { Provider, message, call }: ProviderApi = require('./lib/mock-provider.cts');

const provider = new Provider();
const completed = new Map<string, Turn[]>();
const finish = (id: string) => call(id, 'update_goal', { status: 'complete' });

async function run(binary: string, home: string) {
  const cwd = path.join(home, 'workspace');
  fs.mkdirSync(cwd);
  const catalog = path.join(home, 'models.json');
  const model = require('../codex-rs/models-manager/models.json').models.find(
    (entry: { slug: string }) => entry.slug === 'gpt-5.5',
  );
  assert(model);
  fs.writeFileSync(catalog, JSON.stringify({ models: [model] }));
  fs.writeFileSync(path.join(home, 'hooks.json'), '{}');
  fs.writeFileSync(path.join(home, 'config.toml'), `
model="gpt-5.5"
model_provider="fixture"
model_catalog_json=${JSON.stringify(catalog)}
approval_policy="never"
sandbox_mode="read-only"
[features]
goals=true
sqlite=true
code_mode=false
automatic_context_pruning=false
[memories]
generate_memories=false
use_memories=false
[model_providers.fixture]
name="Goal fixture"
base_url=${JSON.stringify(provider.url)}
wire_api="responses"
requires_openai_auth=false
[projects.${JSON.stringify(cwd)}]
trust_level="trusted"
`);
  const server = new AppServer(binary, cwd, {
    args: ['app-server'],
    env: { PATH: process.env.PATH, HOME: home, ELPIS_HOME: home, CODEX_HOME: home, CODEX_AUTH_HOME: home, TMPDIR: home, LANG: 'C.UTF-8' },
  });
  const closed = new Promise<void>(resolve => server.child.once('close', () => resolve()));
  server.on('notification', ({ method, params }) => {
    if (method === 'turn/completed') completed.get(params.threadId)?.push(params.turn);
  });
  async function waitFor(label: string, ready: () => boolean) {
    const deadline = Date.now() + 20000;
    for (;;) {
      if (provider.error) throw provider.error;
      assert(!server.closed, `Server disconnected before ${label}`);
      for (const turns of completed.values()) {
        for (const turn of turns) assert.equal(turn.status, 'completed', JSON.stringify(turn));
      }
      if (ready()) return;
      assert(Date.now() < deadline, `Timed out waiting for ${label} after ${provider.requests.length} requests`);
      await delay(25);
    }
  }
  async function start(objective: string) {
    const { thread } = await server.request('thread/start', { cwd }) as { thread: { id: string } };
    const turns: Turn[] = [];
    completed.set(thread.id, turns);
    await server.request('thread/goal/set', { threadId: thread.id, objective, status: 'active' });
    return { threadId: thread.id, turns };
  }
  async function checkGoal(threadId: string, objective: string, status: string) {
    const { goal } = await server.request('thread/goal/get', { threadId }) as { goal: Goal };
    assert.equal(goal.objective, objective);
    assert.equal(goal.status, status);
  }

  try {
    await server.request('initialize', { clientInfo: { name: 'goal-fixture', version: '1' }, capabilities: { experimentalApi: true } });
    server.send({ method: 'initialized' });
    const objective = 'Verify both entries in ledger 742.';
    provider.actions.push(message('Entry one verified. Entry two remains.'), request => {
      assert(JSON.stringify(request.input).includes(objective));
      return finish('both-verified');
    }, message('Both ledger entries verified.'));
    const first = await start(objective);
    await waitFor('automatic continuation and completion', () => first.turns.length >= 2);
    assert.equal(new Set(first.turns.map(turn => turn.id)).size, 2);
    await checkGoal(first.threadId, objective, 'complete');
    assert.equal(provider.requests.length, 3);

    const original = 'Check invoice 118.';
    const revised = 'Check shipment 259 instead.';
    provider.actions.push({ hang: true }, { hang: true });
    const second = await start(original);
    await waitFor('original request', () => provider.hanging.size === 1);
    assert(JSON.stringify(provider.requests.at(-1)?.body.input).includes(original));
    await server.request('thread/goal/set', { threadId: second.threadId, objective: revised, status: 'active' });

    // finishHeld only returns text. Release a tool call on this exact pre-edit response.
    const [response] = provider.hanging;
    assert(response);
    provider.hanging.delete(response);
    const id = 'old-completion';
    const events = [
      { type: 'response.created', response: { id } },
      { type: 'response.output_item.done', output_index: 0, item: finish('invoice-complete') },
      { type: 'response.completed', response: { id, usage: { input_tokens: 500, output_tokens: 20, total_tokens: 520 } } },
    ];
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
    await waitFor('result of stale completion', () => provider.hanging.size === 1);
    const input = provider.requests.at(-1)?.body.input;
    assert(Array.isArray(input) && input.some(item => item.type === 'function_call_output' && item.call_id === 'invoice-complete'));
    await checkGoal(second.threadId, revised, 'active');
    provider.actions.push(request => {
      assert(JSON.stringify(request.input).includes(revised));
      return finish('shipment-complete');
    }, message('Shipment verified.'));
    provider.finishHeld('The invoice result does not verify the shipment.');
    await waitFor('new turn completing revised objective', () => second.turns.length >= 2);
    await checkGoal(second.threadId, revised, 'complete');
    await checkGoal(first.threadId, objective, 'complete');
    assert.equal(first.turns.length, 2);
    assert.equal(second.turns.length, 2);
    assert.equal(provider.requests.length, 7);
    if (provider.error) throw provider.error;
    console.log('PASS unfinished work continues, completed work stops, and a stale completion cannot close an edited goal');
  } finally {
    server.dispose();
    const force = setTimeout(() => server.child.kill('SIGKILL'), 3000);
    await closed;
    clearTimeout(force);
  }
}

async function main() {
  const binary = process.argv[2];
  assert(binary && path.isAbsolute(binary), 'Provide an absolute path to the packaged Elpis binary');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'elpis-goal-'));
  try {
    await provider.start();
    await run(binary, home);
  } finally {
    provider.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
