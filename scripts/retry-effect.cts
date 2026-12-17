'use strict';
// Remote Linux runner, Node 24, from the Elpis repository root:
// node scripts/retry-effect.cts "$PWD/codex-rs/target/release/elpis" [RETRYEFFECT|LONG]
// The file can also live outside the checkout. All provider responses are scripted.
// This tests runtime replay with a receipt-aware continuation, not arbitrary model behavior.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { AppServer } = require(path.resolve('scripts/lib/rpc.cts'));
const { Provider, call, message } = require(path.resolve('scripts/lib/mock-provider.cts'));
const { models } = require(path.resolve('codex-rs/models-manager/models.json'));
const binary = process.argv[2];
assert(binary && path.isAbsolute(binary), 'Provide the absolute path to the freshly built native Elpis binary');
const cases = ['RETRYEFFECT', 'LONG'];
const selected = process.argv[3];
assert(!selected || cases.includes(selected), 'Choose RETRYEFFECT or LONG');

async function run(name: string) {
  const goal = name === 'RETRYEFFECT';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'elpis-retry-'));
  const home = path.join(root, 'home'), cwd = path.join(root, 'work');
  const receipt = path.join(cwd, 'receipt'), pidFile = path.join(cwd, 'worker.pid');
  const record = 'effect-7341\n';
  const provider = new Provider();
  let app, threadId, stage = 'initialize';
  const started = [], ended = [];
  const count = () => fs.existsSync(receipt) ? fs.readFileSync(receipt, 'utf8').split('\n').filter(Boolean).length : 0;
  const checkReceipt = () => assert.equal(fs.readFileSync(receipt, 'utf8'), record, 'Expected exactly one append');
  function ownedSleeper() {
    if (!fs.existsSync(pidFile)) return;
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid <= 1) return;
    try {
      if (fs.readlinkSync(`/proc/${pid}/cwd`) === cwd &&
          fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim() === 'sleep') return pid;
    } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ESRCH') throw e; }
  }
  async function waitFor(probe: () => unknown, label: string, ms = 20000) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (provider.error) throw provider.error;
      if (app.closed) throw Error('Native app server exited');
      const value = probe();
      if (value) return value;
      await delay(30);
    }
    throw Error('Timed out waiting for ' + label);
  }
  function output(request, id: string) {
    const item = request.input.find(value => value.type === 'function_call_output' && value.call_id === id);
    assert(item, 'Missing command output for ' + id);
    return JSON.stringify(item.output);
  }
  try {
    fs.mkdirSync(home); fs.mkdirSync(cwd);
    await provider.start();
    const model = models.find(m => m.slug === 'gpt-5.5');
    assert(model);
    const catalog = path.join(home, 'models.json');
    fs.writeFileSync(catalog, JSON.stringify({ models: [model] }));
    fs.writeFileSync(path.join(home, 'hooks.json'), '{}');
    fs.writeFileSync(path.join(home, 'config.toml'), `
model="gpt-5.5"
model_provider="fixture"
model_catalog_json=${JSON.stringify(catalog)}
approval_policy="never"
sandbox_mode="danger-full-access"
[features]
goals=true
sqlite=true
code_mode=false
multi_agent=false
automatic_context_pruning=false
unbounded_connection_retries=false
[memories]
generate_memories=false
use_memories=false
[model_providers.fixture]
name="Loopback receipt fixture"
base_url=${JSON.stringify(provider.url)}
wire_api="responses"
requires_openai_auth=false
request_max_retries=0
stream_max_retries=1
[projects.${JSON.stringify(cwd)}]
trust_level="trusted"
`);
    app = new AppServer(binary, cwd, { args: ['app-server'], env: {
      PATH: process.env.PATH, HOME: home, ELPIS_HOME: home, CODEX_HOME: home, CODEX_AUTH_HOME: home, LANG: 'C.UTF-8',
    } });
    app.on('notification', ({ method, params }) => {
      if (!threadId || params?.threadId !== threadId) return;
      if (method === 'turn/started') started.push(params.turn.id);
      if (method === 'turn/completed') ended.push(params.turn);
    });
    app.on('request', ({ id }) => app.send({ id, error: { code: -32601, message: 'Unexpected server request' } }));
    const rpc = (method, params) => app.request(method, params, 20000);
    await rpc('initialize', { clientInfo: { name: 'receipt-fixture', version: '1' }, capabilities: { experimentalApi: true } });
    app.send({ method: 'initialized', params: {} });
    threadId = (await rpc('thread/start', { cwd, model: model.slug, modelProvider: 'fixture' })).thread.id;
    const user = text => rpc('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] });
    const readGoal = async () => (await rpc('thread/goal/get', { threadId })).goal;
    const objective = 'Append effect-7341 once to receipt. On recovery read the file first and never repeat a recorded action.';
    // The append has no idempotency guard. Every execution leaves another line.
    const append = "printf '%s\\n' effect-7341 >> receipt";
    stage = 'execute append';
    provider.actions.push(call('append_once', 'exec_command', {
      cmd: goal ? append + ' && echo APPENDED_7341' : append + ' && echo $$ > worker.pid && exec sleep 45',
      yield_time_ms: 60000, login: false,
    }));
    if (goal) {
      provider.actions.push({ hang: true }, { hang: true });
      const created = await rpc('thread/goal/set', { threadId, objective, status: 'active', origin: 'user' });
      assert.equal(created.goal.status, 'active');
      for (let attempt = 1; attempt <= 2; attempt++) {
        stage = 'disconnect after append, attempt ' + attempt;
        const response = await waitFor(() => [...provider.hanging][0], 'provider continuation');
        checkReceipt();
        assert.match(output(provider.requests.at(-1).body, 'append_once'), /APPENDED_7341/);
        provider.hanging.delete(response);
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        // End a valid stream before response.completed, including on the one allowed retry.
        response.end(`event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: { id: 'cut_' + attempt } })}\n\n`);
      }
      stage = 'check failed turn and blocked goal';
      const failed = await waitFor(() => ended[0], 'failed goal turn');
      assert.equal(failed.status, 'failed');
      assert.match(JSON.stringify(failed.error), /responseStreamDisconnected|responseTooManyFailedAttempts|stream (closed|disconnected)/i);
      assert.equal((await readGoal()).status, 'blocked');
      await delay(1200);
      const held = await readGoal();
      assert.equal(held.status, 'blocked');
      assert.equal(held.objective, objective);
      assert.equal(provider.requests.length, 3);
      console.log(name, 'append confirmed, two truncated streams, goal blocked through idle check, effects=' + count());
    } else {
      const first = await user('Record the effect once and then wait.');
      stage = 'interrupt running command';
      await waitFor(ownedSleeper, 'live long command');
      checkReceipt();
      assert.equal(ended.length, 0);
      await rpc('turn/interrupt', { threadId, turnId: first.turn.id });
      const interrupted = await waitFor(() => ended[0], 'interrupted turn');
      assert.equal(interrupted.id, first.turn.id);
      assert.equal(interrupted.status, 'interrupted');
      await waitFor(() => !ownedSleeper(), 'interrupted process shutdown', 5000);
      assert.equal(provider.requests.length, 1);
      console.log(name, 'live command interrupted after append, process stopped, effects=' + count());
    }
    checkReceipt();
    assert.deepEqual(started, [ended[0].id]);
    stage = 'explicit recovery';
    provider.actions.push(call('read_receipt', 'exec_command', { cmd: 'cat receipt', login: false }));
    provider.actions.push(request => {
      const observed = output(request, 'read_receipt');
      assert.equal(observed.match(/effect-7341/g)?.length, 1, 'Recovery must see one recorded effect');
      return goal ? call('finish_goal', 'update_goal', { status: 'complete' }) : message('One recorded effect verified.');
    });
    if (goal) {
      provider.actions.push(message('One recorded effect verified. Goal complete.'));
      const resumed = await rpc('thread/goal/set', { threadId, status: 'active', origin: 'user' });
      assert.equal(resumed.goal.status, 'active');
      assert.equal(resumed.goal.objective, objective);
    } else {
      const second = await user('Resume safely. Read the receipt and confirm the existing effect without appending.');
      assert.notEqual(second.turn.id, ended[0].id);
    }
    const recovered = await waitFor(() => ended[1], 'recovery turn');
    assert.equal(recovered.status, 'completed');
    assert.notEqual(recovered.id, ended[0].id);
    if (goal) assert.equal((await readGoal()).status, 'complete');
    await delay(500);
    if (provider.error) throw provider.error;
    assert.deepEqual(started, [ended[0].id, recovered.id]);
    assert.equal(ended.length, 2);
    assert.equal(provider.requests.length, goal ? 6 : 3);
    checkReceipt();
    console.log('PASS', name, goal ? 'blocked -> user resume -> complete' : 'interrupted -> user follow-up -> completed',
      'turns=2, receipt read by runtime, effects=' + count());
  } catch (error) {
    console.error('FAIL', name, stage, 'requests=' + provider.requests.length, 'turns=' + ended.map(t => t.status).join(','), 'effects=' + count(),
      error.message);
    process.exitCode = 1;
  } finally {
    const pid = ownedSleeper();
    if (pid) { try { process.kill(pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; } }
    app?.dispose();
    if (provider.server) provider.close();
    if (app && app.child.exitCode === null && app.child.signalCode === null) {
      const exited = new Promise(resolve => app.child.once('exit', resolve));
      await Promise.race([exited, delay(2500, undefined, { ref: false })]);
      if (app.child.exitCode === null && app.child.signalCode === null) app.child.kill('SIGKILL');
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}
(async () => { for (const name of selected ? [selected] : cases) await run(name); })();
