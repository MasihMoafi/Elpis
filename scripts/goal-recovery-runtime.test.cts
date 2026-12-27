'use strict';
import type { ProviderApi } from './lib/mock-provider.cts';
import type { RpcApi } from './lib/rpc.cts';

type Turn = { id: string; status: string; error?: { codexErrorInfo?: unknown } | null };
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
const capacityFailures = new Set<string>();
const finish = (id: string) => ({ ...call(id, 'update_goal', { status: 'complete' }), namespace: 'goals' });

function checkObjective(input: unknown, expected: string) {
  assert(Array.isArray(input));
  // Unchanged context can be reused across turns. A superseded objective can remain in history.
  const entries = input.filter(item => item.type === 'function_call_output' && item.name === 'goal_objective');
  console.log('goal_objective history', entries.map(item => [item.namespace, item.output]));
  const current = entries.at(-1);
  assert.equal(current?.namespace, 'agent');
  assert.equal(current.output, expected);
}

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
[tools.update_plan]
enabled=true
[memories]
generate_memories=false
use_memories=false
[model_providers.fixture]
name="Goal fixture"
base_url=${JSON.stringify(provider.url)}
wire_api="responses"
requires_openai_auth=false
request_max_retries=0
stream_max_retries=0
[projects.${JSON.stringify(cwd)}]
trust_level="trusted"
`);
  const server = new AppServer(binary, cwd, {
    args: ['app-server'],
    env: { PATH: process.env.PATH, HOME: home, ELPIS_HOME: home, CODEX_HOME: home, CODEX_AUTH_HOME: home, TMPDIR: home, LANG: 'C.UTF-8' },
  });
  const closed = new Promise<void>(resolve => server.child.once('close', () => resolve()));
  const completedGoals = new Set<string>();
  server.on('notification', ({ method, params }) => {
    if (method === 'thread/goal/updated') {
      console.log(method, params.threadId, params.turnId, params.goal.status);
      if (params.goal.status === 'complete') completedGoals.add(params.threadId);
    }
    if (method === 'turn/started' || method === 'turn/completed') {
      console.log(method, params.threadId, params.turn.id, params.turn.status);
    }
    if (method === 'turn/completed') completed.get(params.threadId)?.push(params.turn);
  });
  async function waitFor(label: string, ready: () => boolean) {
    const deadline = Date.now() + 20000;
    for (;;) {
      if (provider.error) throw provider.error;
      assert(!server.closed, `Server disconnected before ${label}`);
      for (const [threadId, turns] of completed) {
        for (const [index, turn] of turns.entries()) {
          if (index === 0 && capacityFailures.has(threadId)) {
            assert.equal(turn.status, 'failed', JSON.stringify(turn));
            assert.equal(turn.error?.codexErrorInfo, 'serverOverloaded', JSON.stringify(turn));
          } else {
            assert.equal(turn.status, 'completed', JSON.stringify(turn));
          }
        }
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
  async function rejectCapacity() {
    await waitFor('request to reject at capacity', () => provider.hanging.size === 1);
    const [response] = provider.hanging;
    assert(response);
    provider.hanging.delete(response);
    response.writeHead(503, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { code: 'server_is_overloaded' } }));
  }
  async function checkGoal(threadId: string, objective: string, status: string) {
    const read = async () => {
      const { goal } = await server.request('thread/goal/get', { threadId }) as { goal: Goal };
      console.log('thread/goal/get', threadId, goal.status);
      return goal;
    };
    const waitingForEvent = status === 'complete' && !completedGoals.has(threadId);
    let goal = await read();
    if (waitingForEvent) {
      await waitFor('goal completion event', () => completedGoals.has(threadId));
      goal = await read();
    }
    assert.equal(goal.objective, objective);
    assert.equal(goal.status, status);
  }

  try {
    await server.request('initialize', { clientInfo: { name: 'goal-fixture', version: '1' }, capabilities: { experimentalApi: true } });
    server.send({ method: 'initialized' });
    const objective = 'Verify both entries in ledger 742.';
    provider.actions.push(message('Entry one verified. Entry two remains.'), request => {
      checkObjective(request.input, objective);
      return finish('both-verified');
    }, message('Both ledger entries verified.'));
    const first = await start(objective);
    await waitFor('automatic continuation and completion', () => first.turns.length >= 2);
    assert.equal(first.turns.length, 2);
    assert.equal(new Set(first.turns.map(turn => turn.id)).size, 2);
    await checkGoal(first.threadId, objective, 'complete');
    assert.equal(provider.requests.length, 3);

    const original = 'Check invoice 118.';
    const revised = 'Check shipment 259 instead.';
    provider.actions.push({ hang: true }, { hang: true });
    const second = await start(original);
    await waitFor('original request', () => provider.hanging.size === 1);
    checkObjective(provider.requests.at(-1)?.body.input, original);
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
      checkObjective(request.input, revised);
      return finish('shipment-complete');
    }, message('Shipment verified.'));
    provider.finishHeld('The invoice result does not verify the shipment.');
    await waitFor('new turn completing revised objective', () => second.turns.length >= 2);
    await checkGoal(second.threadId, revised, 'complete');
    await checkGoal(first.threadId, objective, 'complete');
    assert.equal(first.turns.length, 2);
    assert.equal(second.turns.length, 2);
    assert.equal(provider.requests.length, 7);

    const planned = 'Verify receipt 643.';
    const step = 'Inspect the receipt register for entry 643.';
    provider.actions.push(call('receipt-plan', 'update_plan', {
      plan: [{ step, status: 'in_progress' }],
    }), request => {
      assert(Array.isArray(request.input) && request.input.some(item =>
        item.type === 'function_call_output' && item.call_id === 'receipt-plan' && item.output === 'Plan updated'));
      return { hang: true };
    });
    const interrupted = await start(planned);
    capacityFailures.add(interrupted.threadId);
    await rejectCapacity();
    await waitFor('failed turn after successful plan update', () => interrupted.turns.length === 1);
    await checkGoal(interrupted.threadId, planned, 'blocked');

    // Keep the blocked thread open while a separate goal proves that clean failures can recover.
    const clean = 'Verify manifest 801.';
    provider.actions.push(request => {
      checkObjective(request.input, clean);
      return { hang: true };
    }, finish('manifest-complete'), message('Manifest verified.'));
    const fresh = await start(clean);
    capacityFailures.add(fresh.threadId);
    await rejectCapacity();
    await waitFor('automatic recovery before any tool work', () => fresh.turns.length >= 2);
    assert.equal(fresh.turns.length, 2);
    assert.notEqual(fresh.turns[0]!.id, fresh.turns[1]!.id);
    await checkGoal(fresh.threadId, clean, 'complete');
    await checkGoal(interrupted.threadId, planned, 'blocked');
    assert.equal(interrupted.turns.length, 1);
    assert.equal(provider.requests.length, 12);

    const failedTurn = interrupted.turns[0]!.id;
    provider.actions.push(request => {
      assert(Array.isArray(request.input));
      const plan = request.input.findIndex(item => item.type === 'function_call' && item.call_id === 'receipt-plan'
        && item.arguments.includes(step));
      assert(plan >= 0, 'Recovered request lost the receipt plan');
      checkObjective(request.input, planned);
      const steering: string | undefined = request.input.slice(plan + 1)
        .filter(item => item.type === 'message' && item.role === 'user')
        .flatMap(item => item.content)
        .findLast(part => part.text?.startsWith('<codex_internal_context source="goal">'))?.text;
      console.log('goal recovery after receipt plan', steering?.match(/<turn_id>.*/)?.[0]);
      assert(steering, 'Missing goal steering after the receipt plan');
      assert(steering.includes(`<turn_id>${failedTurn}</turn_id>`), 'Recovery must identify the failed turn');
      assert(steering.includes('Never repeat an action whose effects remain uncertain'));
      assert(!steering.includes(planned), 'The untrusted objective must stay separate from goal steering');
      return finish('receipt-complete');
    }, message('Receipt verified.'));
    await server.request('thread/goal/set', { threadId: interrupted.threadId, status: 'active', origin: 'user' });
    await waitFor('explicit recovery after plan update', () => interrupted.turns.length >= 2);
    await checkGoal(interrupted.threadId, planned, 'complete');
    assert.equal(interrupted.turns.length, 2);
    assert.equal(provider.requests.length, 14);
    for (const turns of completed.values()) {
      assert.equal(turns.length, 2);
      assert.notEqual(turns[0]!.id, turns[1]!.id);
    }
    if (provider.error) throw provider.error;
    console.log('PASS unfinished work continues, stale completion is rejected, and only clean capacity failures retry automatically');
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
