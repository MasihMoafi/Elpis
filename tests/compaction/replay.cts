// Feed both app servers exactly the same conversation. Only the fixture can answer.
// Usage: node tests/compaction/replay.cts /absolute/path/to/elpis-or-codex
import type { RpcApi } from '../../scripts/lib/rpc.cts';
type Mode = 'remote' | 'local' | 'auto' | 'retained' | 'pressure' | 'budget' | 'progress' | 'partial' | 'failed' | 'latest' | 'reset' | 'goal' | 'interrupts' | 'desktop' | 'trust';
type Fields = Record<string, unknown>;
function fields(value: unknown): Fields {
  assert(value && typeof value === 'object' && !Array.isArray(value));
  return Object.fromEntries(Object.entries(value));
}
function threadIdOf(value: unknown): string {
  const id = fields(fields(value).thread).id;
  assert(typeof id === 'string');
  return id;
}
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const http: typeof import('node:http') = require('node:http');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { once }: typeof import('node:events') = require('node:events');
const { AppServer }: RpcApi = require('../../scripts/lib/rpc.cts');

const binary = process.argv[2];
assert(binary && path.isAbsolute(binary));
const model = 'gpt-5.6-terra';
const enabled = 'Subagents are enabled and optional.';
const disabled = 'Subagents are disabled.';
const markers = [enabled, disabled, 'ROLE_CHANGE', 'USER_QUOTE', 'AMBER_OLD', 'CEDAR_NEW', 'PENDING_JOB', 'POLICY_A', 'POLICY_B',
  'NOTE_1', 'NOTE_2', 'BASE_RULE', 'TOOL_PROOF', 'ABORTED_TASK', 'ONCE_ONLY', 'GOAL_OLD', 'GOAL_NEW', 'AFTER_SWITCH', 'LATEST_CHOICE', 'WITHDRAWN', 'NOT_A_SUMMARY', 'DRAFT_END', 'STALE_TASK', '<turn_aborted>', 'interrupted on purpose'];
const count = (text: string, value: string) => text.split(value).length - 1;
const message = (text: string) => ({ type: 'message', role: 'assistant', status: 'completed',
  content: [{ type: 'output_text', text, annotations: [] }] });

type Frame = ReturnType<typeof record>;
function record(phase: string, body: Fields) {
  assert(Array.isArray(body.input));
  const items = body.input.map(fields);
  const wire = JSON.stringify([body.instructions, items]);
  const trigger = items.some(item => item.type === 'compaction_trigger');
  const local = items.some(item => item.role === 'user' && JSON.stringify(item).includes('LOCAL_SUMMARIZE'));
  const counts = Object.fromEntries(markers.map(marker => [marker, count(wire, marker)]));
  const summaries = wire.match(/(?:SEALED|SUMMARY)_[0-9]+/g) || [];
  const tools = items.filter(item => item.call_id).map(item => [item.type, item.call_id]);
  const bytes = Buffer.byteLength(wire);
  const images = count(wire, '"type":"input_image"');
  const permissions = count(wire, '<permissions instructions>');
  const roles = (marker: string) => items.filter(item => JSON.stringify(item).includes(marker)).map(item => {
    if (item.type === 'message') return item.role;
    // Untrusted context now travels outside message roles. Never let a missing role pass.
    assert.equal(item.type, 'function_call_output', marker);
    assert.equal(item.namespace, 'agent', marker);
    assert.equal(item.call_id, undefined, marker);
    assert.equal(item.role, undefined, marker);
    assert.equal(item.output, marker, marker);
    return 'agent.' + item.name;
  });
  const goalOutput = phase === 'read-goal'
    ? items.find(item => item.type === 'function_call_output' && item.call_id === 'check_1')?.output
    : undefined;
  const choice = wire.lastIndexOf('CEDAR_NEW') > wire.lastIndexOf('AMBER_OLD') ? 'cedar' : 'unknown';
  const interrupted = wire.indexOf('ABORTED_TASK');
  const notice = wire.indexOf('<turn_aborted>');
  const interruptionOrdered = interrupted >= 0 && interrupted < notice && notice < wire.indexOf('CEDAR_NEW');
  return { phase, counts, summaries, tools, trigger, local, bytes, images, permissions, choice, interruptionOrdered, goalOutput,
    classifiedRole: roles('ROLE_CHANGE'), quoteRole: roles('USER_QUOTE'),
    policyRole: roles('POLICY_B'), noteRole: roles('NOTE_2') };
}

// Request sizes are observations at a synthetic provider. Never log the payload.
function inventory(mode: Mode, phase: string, body: Fields, firstSeen: Map<string, number>, step: number) {
  assert(Array.isArray(body.input));
  const parts: Fields[] = [{ type: 'instructions', text: body.instructions }, ...body.input.map(fields)];
  for (const [index, item] of parts.entries()) {
    const encoded = JSON.stringify(item);
    const kind = item.role && item.type !== 'message' ? [item.role, item.type].join('/') : String(item.role || item.type);
    const contents = Array.isArray(item.content) ? item.content.map(fields) : [];
    const text = contents.length
      ? contents.map(part => typeof part.text === 'string' ? part.text : '').join('')
      : [item.text, item.content, item.arguments, item.output].filter(value => typeof value === 'string').join('');
    const bytes = Buffer.byteLength(text);
    const fingerprint = JSON.stringify([kind, text || encoded]);
    if (!firstSeen.has(fingerprint)) firstSeen.set(fingerprint, step);
    const labels = markers.filter(marker => encoded.includes(marker));
    const tags = Array.from(text.matchAll(/<([a-z][a-z._-]*)[ >]/gi), match => match[1]);
    const source = [...new Set([...labels, ...tags, ...contents.map(part => String(part.type))])];
    console.log('inventory', [mode, phase, step, index, kind, firstSeen.get(fingerprint),
      Buffer.byteLength(encoded), bytes, Math.ceil(bytes / 4), source.join(',')].join('\t'));
  }
}

async function replay(mode: Mode) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'window-replay-'));
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'project');
  for (const dir of [home, cwd]) fs.mkdirSync(dir);
  const frames: Frame[] = [];
  const firstSeen = new Map<string, number>();
  let phase = 'start', checkpoint = 0, called = false;
  let client: InstanceType<RpcApi['AppServer']>;
  const manual = mode === 'local' || mode === 'remote';
  const incomplete = mode === 'progress' || mode === 'partial' || mode === 'failed';
  const held = Promise.withResolvers<void>();
  const active = Promise.withResolvers<void>();
  const server = http.createServer(async (req, res) => {
    try {
      if (!req.url?.endsWith('/responses')) return res.writeHead(404).end();
      const parts = [];
      for await (const part of req) parts.push(part);
      const body = fields(JSON.parse(Buffer.concat(parts).toString()));
      if (process.argv.includes('--inventory')) inventory(mode, phase, body, firstSeen, frames.length);
      const frame = record(phase, body);
      const { counts, summaries, trigger, local, tools } = frame;
      const id = 'reply_' + (frames.length + 1);
      frames.push(frame);
      console.log(mode, phase, frame.bytes, trigger ? 'seal' : local ? 'summarize' : 'sample',
        Object.entries(counts).filter(([,n]) => n).map(([m,n]) => m + '=' + n).join(' '),
        summaries.join(','), tools.map(pair => pair[0]).join(','), 'images=' + frame.images,
        'permissions=' + frame.permissions, 'choice=' + frame.choice);
      if (phase === 'interrupt' || phase === 'goal-active') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.flushHeaders();
        if (phase === 'interrupt') held.resolve();
        else active.resolve();
        return;
      }
      let item: Fields;
      if (trigger) item = { type: 'compaction', encrypted_content: 'SEALED_' + (++checkpoint) };
      else if (phase === 'read-goal' && !called) {
        called = true;
        item = { type: 'function_call', call_id: 'check_1', namespace: 'goals', name: 'get_goal', arguments: '{}' };
      }
      else if (local && incomplete && phase === 'incomplete') {
        item = { ...message('NOT_A_SUMMARY'), phase: mode === 'partial' ? 'partial_answer' : 'commentary' };
      } else if (local) item = message('SUMMARY_' + (++checkpoint));
      else if ((phase === 'inspect' || phase === 'auto-tool') && !called) {
        called = true;
        item = { type: 'function_call', call_id: 'check_1', name: 'shell_command',
          arguments: JSON.stringify({ command: 'printf %s TOOL_ PROOF', login: false, timeout_ms: 2000 }) };
      } else if (phase === 'long-reply') item = message('details '.repeat(33000) + ' DRAFT_END');
      else if (phase === 'large') item = message('context '.repeat(33000));
      else item = message('Acknowledged.');
      const used = phase === 'auto-tool' && item.type === 'function_call' ? 95000 : 300;
      item.id = 'item_' + id;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const responseItems = mode === 'failed' && phase === 'incomplete' ? [] : [item];
      for (const event of [
        { type: 'response.created', response: { id, status: 'in_progress', output: [] } },
        ...responseItems.map(output => ({ type: 'response.output_item.done', output_index: 0, item: output })),
        { type: 'response.completed', response: { id, status: 'completed', output: responseItems,
          usage: { input_tokens: used, output_tokens: 10, total_tokens: used + 10 } } },
      ]) res.write('data: ' + JSON.stringify(event) + '\n\n');
      res.end();
    } catch (error) { res.destroy(); console.error(error); }
  });
  const start = async () => {
    client = new AppServer(binary, cwd, { args: path.basename(binary) === 'codex-app-server' ? [] : ['app-server'],
      env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: home, ELPIS_HOME: home, CODEX_AUTH_HOME: home } });
    client.on('request', (request: { id: string | number }) => client.respond(request.id, { decision: 'decline' }));
    await client.request('initialize', { clientInfo: { name: 'context_replay', version: '1' },
      capabilities: { experimentalApi: true } });
    client.send({ method: 'initialized' });
  };
  const stop = async () => {
    if (!client || client.closed) return;
    const exited = once(client.child, 'exit');
    client.dispose();
    await exited;
  };
  let threadId: string;
  async function complete(label: string, method: string, params: Fields) {
    phase = label;
    const done = Promise.withResolvers<void>();
    const timer = setTimeout(() => done.reject(Error(label + ' timed out')), 20000);
    const listener = (event: { method: string, params: { threadId: string, turn: { status: string, error: unknown } } }) => {
      if (event.method !== 'turn/completed' || event.params.threadId !== threadId) return;
      const turn = event.params.turn;
      if (turn.status === (label === 'interrupt' ? 'interrupted' : 'completed')) done.resolve();
      else done.reject(Error(label + ' ' + JSON.stringify(turn.error || turn.status)));
    };
    client.on('notification', listener);
    try {
      const request = client.request(method, { threadId, ...params }).then(async result => {
        if (label === 'interrupt') {
          await Promise.race([held.promise, done.promise]);
          await client.request('turn/interrupt', { threadId, turnId: fields(fields(result).turn).id });
        }
      });
      await Promise.all([request, done.promise]);
    } finally { clearTimeout(timer); client.removeListener('notification', listener); }
  }
  const turn = (name: string, text: string, next = true) => complete(name, 'turn/start', {
    input: [{ type: 'text', text }, ...(name === 'seed' && manual ? [{
      type: 'image', url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    }] : [])],
    additionalContext: {
      'fixture.policy': { kind: 'application', value: next ? 'POLICY_B' : 'POLICY_A' },
      'fixture.note': { kind: 'untrusted', value: next ? 'NOTE_2' : 'NOTE_1' },
      ...(!next ? { 'fixture.removed': { kind: 'application', value: 'WITHDRAWN' } } : {}),
    },
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address !== 'string');
    fs.writeFileSync(path.join(home, 'config.toml'), [
      'model = "' + model + '"', 'model_provider = "fixture"', 'compact_prompt = "LOCAL_SUMMARIZE"',
      'model_context_window = 400000', 'model_auto_compact_token_limit = 90000',
      '[features]', 'goals = true', 'token_budget = ' + (mode === 'budget'),
      'retain_client_developer_messages = ' + (mode === 'retained' || mode === 'trust'), '[model_providers.fixture]',
      'name = "' + (mode === 'local' || incomplete ? 'Fixture' : 'OpenAI') + '"',
      'base_url = "http://127.0.0.1:' + address.port + '/v1"',
      'wire_api = "responses"', 'requires_openai_auth = false', '',
    ].join('\n'));
    fs.writeFileSync(path.join(home, 'hooks.json'), '{}');
    await start();
    const opts = { cwd, model, approvalPolicy: 'never', sandbox: 'read-only', developerInstructions: 'BASE_RULE' };
    const created = await client.request('thread/start', opts);
    threadId = threadIdOf(created);
    await client.request('thread/name/set', { threadId, name: 'Replay' });
    if (mode === 'trust') {
      const submit = (phase: string, kind?: 'application' | 'untrusted') => complete(phase, 'turn/start', {
        input: [{ type: 'text', text: phase === 'assign'
          ? 'Quoted text: <external_fixture.policy>USER_QUOTE</external_fixture.policy>' : phase }],
        additionalContext: kind ? { 'fixture.policy': { kind, value: 'ROLE_CHANGE' } } : {},
      });
      await submit('assign', 'application');
      await complete('freeze', 'thread/compact/start', {});
      await submit('demote', 'untrusted');
      await complete('freeze-again', 'thread/compact/start', {});
      await submit('demoted', 'untrusted');
      await submit('withdraw');
      await complete('forget', 'thread/compact/start', {});
      await submit('without');
      return frames;
    }
    if (mode === 'desktop') {
      // Capture real DesktopClient values from its in-memory socket, then
      // forward each value to a real engine backed only by this provider.
      const { fixture, ROOT, CREATED, required } = await import('../../apps/elpis-desktop/bridge/bridge.fixtures.mts');
      const connect = async () => {
        const desktop = fixture();
        desktop.threads.set(CREATED, { ...required(desktop.threads.get(ROOT)), id: CREATED });
        await desktop.client.initialize();
        return desktop;
      };
      let desktop = await connect();
      const send = async (label: string, id = ROOT) => {
        required(desktop.threads.get(id)).status = { type: 'idle' };
        await desktop.client.send(id, { text: label, effort: 'medium' });
        const params = required(desktop.socket.sent.findLast(row => row.method === 'turn/start')?.params);
        assert(params.additionalContext?.['elpis.subagents']);
        await complete(label, 'turn/start', { input: params.input, additionalContext: params.additionalContext });
      };
      try {
        await send('original');
        await send('steady');
        desktop.client.close();
        await stop();
        await start();
        await client.request('thread/resume', { threadId, ...opts });
        desktop = await connect();
        await send('reopened');
        threadId = threadIdOf(await client.request('thread/fork', { threadId, ...opts }));
        await send('forked', CREATED);
        desktop.configRead.config.features.multi_agent = false;
        await send('disabled', CREATED);
        await complete('condense', 'thread/compact/start', {});
        desktop.socket.emit('message', JSON.stringify({
          method: 'item/completed',
          params: { threadId: CREATED, turnId: 'new-turn', item: { type: 'contextCompaction', id: 'compact' } },
        }));
        await send('still-disabled', CREATED);
        desktop.configRead.config.features.multi_agent = true;
        await send('enabled', CREATED);
        await complete('condense-again', 'thread/compact/start', {});
        await send('still-enabled', CREATED);
        return frames;
      } finally { desktop.client.close(); }
    }
    await turn('seed', 'Choose AMBER_OLD. Keep PENDING_JOB open.', false);
    if (mode === 'goal') {
      for (const objective of ['GOAL_OLD', 'GOAL_NEW']) {
        await client.request('thread/goal/set', { threadId, origin: 'user', status: 'paused', objective });
      }
      await turn('correction', 'Correction. Use CEDAR_NEW.');
      await complete('goal-compact', 'thread/compact/start', {});
      await turn('read-goal', 'Read the saved goal.');
      await complete('goal-compact-again', 'thread/compact/start', {});
      phase = 'goal-active';
      const timeout = setTimeout(() => active.reject(Error('No automatic goal continuation')), 15000);
      try {
        await Promise.all([active.promise, client.request('thread/goal/set', {
          threadId, origin: 'user', status: 'active',
        })]);
      } finally { clearTimeout(timeout); }
      return frames;
    }
    if (mode === 'interrupts') {
      await turn('interrupt', 'ABORTED_TASK');
      await turn('correct', 'Correction. Use CEDAR_NEW.');
      await complete('shrink', 'thread/compact/start', {});
      await turn('next', 'Which one?');
      await complete('shrink-again', 'thread/compact/start', {});
      await turn('last', 'Continue.');
      return frames;
    }
    if (incomplete) {
      await turn('correction', 'Correction. Use CEDAR_NEW.');
      await complete('valid', 'thread/compact/start', {});
      await turn('new-work', 'Keep STALE_TASK pending.');
      try {
        await complete('incomplete', 'thread/compact/start', {});
        console.log(mode, 'accepted incomplete response');
      } catch (error) {
        console.log(mode, 'incomplete response rejected', String(error).slice(0, 130));
      }
      await turn('recover', 'Where were we?');
      return frames;
    }
    if (mode === 'latest') {
      await turn('long-reply', 'Correction. Use CEDAR_NEW instead.');
      await complete('shrink', 'thread/compact/start', {});
      await turn('next', 'Which one?');
      return frames;
    }
    if (mode === 'reset') {
      await turn('correct', 'Correction. Use CEDAR_NEW.');
      await turn('confirm', 'Keep the current policy.');
      await complete('compact', 'thread/compact/start', {});
      await turn('default', 'Continue.');
      return frames;
    }
    if (mode === 'auto') {
      await turn('auto-tool', 'Correction. Use CEDAR_NEW instead while checking the file.');
      await turn('auto-next', 'Continue.');
      return frames;
    }
    if (mode === 'pressure') {
      await turn('large', 'Keep these project notes.');
      await turn('change', 'Correction. Use CEDAR_NEW instead.');
      await complete('pressure-compact', 'thread/compact/start', {});
      await turn('pressure-next', 'Continue.');
      return frames;
    }
    if (manual) {
      for (const objective of ['GOAL_OLD', 'GOAL_NEW']) {
        await client.request('thread/goal/set', { threadId, origin: 'user', status: 'paused', objective });
      }
    }
    await turn('inspect', 'Read the fixture.', false);
    await turn('interrupt', 'ABORTED_TASK', false);
    await turn('correct', 'Correction. Use CEDAR_NEW instead. فقط همین.');
    await turn('stable', 'Acknowledge.');
    for (let i = 1; i <= 3; i++) {
      await complete('compact' + i, 'thread/compact/start', i === 1 && mode !== 'budget' ? { instructions: 'ONCE_ONLY' } : {});
      await turn('after' + i, 'Continue ' + i);
    }
    if (manual) {
      const result = await client.request('thread/goal/get', { threadId });
      const goal = fields(fields(result).goal);
      assert.equal(goal.objective, 'GOAL_NEW');
      assert.equal(goal.status, 'paused');
      console.log(mode, 'stored goal confirmed');
    }
    await stop();
    await start();
    await client.request('thread/resume', { threadId, ...opts });
    await turn('resume', 'Continue in the same project.');
    const fork = await client.request('thread/fork', { threadId, ...opts });
    threadId = threadIdOf(fork);
    await turn('fork', 'Hand off to the next worker.');
    await turn('switch-back', 'AFTER_SWITCH', false);
    await turn('final-switch', 'LATEST_CHOICE');
    await complete('again', 'thread/compact/start', {});
    await turn('resolved', 'Proceed.');
    return frames;
  } finally { await stop(); server.closeAllConnections(); server.close(); fs.rmSync(root, { recursive: true, force: true }); }
}
const modes: Mode[] = process.argv.includes('--desktop') ? ['desktop']
  : process.argv.includes('--trust') ? ['trust']
  : ['remote', 'local', 'auto', 'retained', 'budget', 'pressure', 'progress',
    'partial', 'failed', 'latest', 'reset', 'goal', 'interrupts', 'trust'];
(async () => {
  for (const mode of modes) {
    try {
      const frames = await replay(mode);
      assert(frames.length > 1);
      if (!process.argv.includes('--observe')) verify(mode, frames);
    } catch (error) { console.error(mode, error); process.exitCode = 1; }
  }
})();
function verify(mode: Mode, frames: Frame[]) {
  if (mode === 'trust') {
    for (const [phase, expected] of [
      ['assign', ['developer']], ['demote', ['agent.fixturepolicy']], ['demoted', ['agent.fixturepolicy']], ['forget', []], ['without', []],
    ] as const) {
      const sampled = frames.find(frame => frame.phase === phase);
      assert(sampled, phase);
      assert.deepEqual(sampled.classifiedRole, expected, phase);
      assert.deepEqual(sampled.quoteRole, ['user'], phase);
    }
    console.log(mode, 'verified');
    return;
  }
  if (mode === 'desktop') {
    for (const phase of ['original', 'steady', 'reopened', 'forked', 'disabled', 'still-disabled', 'enabled', 'still-enabled']) {
      const row = frames.find(frame => frame.phase === phase);
      assert(row, phase);
      const off = phase === 'disabled' || phase === 'still-disabled';
      assert.equal(row.counts[enabled], off ? 0 : 1, phase);
      assert.equal(row.counts[disabled], off ? 1 : 0, phase);
    }
    console.log(mode, 'verified');
    return;
  }
  const phaseNames = {
    goal: [], interrupts: ['next', 'last'], auto: ['auto-next'], pressure: ['pressure-next'], latest: ['next'], reset: ['default'],
    failed: ['recover'], partial: ['recover'], progress: ['recover'],
  };
  const recurring = mode === 'local' || mode === 'remote' || mode === 'retained' || mode === 'budget';
  const expected = recurring ? ['after1', 'after2', 'after3', 'resume', 'fork', 'resolved'] : phaseNames[mode];
  const checkCurrent = (frame: Frame) => {
    const { phase, counts } = frame;
    assert.deepEqual(frame.policyRole, ['developer'], phase + ' policy');
    assert.deepEqual(frame.noteRole, ['agent.fixturenote'], phase + ' note');
    for (const key of ['POLICY_A', 'NOTE_1', 'WITHDRAWN', 'ONCE_ONLY', 'NOT_A_SUMMARY']) {
      assert.equal(counts[key], 0, phase + ' stale ' + key);
    }
    assert.equal(counts.BASE_RULE, 1, phase + ' instructions');
    assert.equal(frame.permissions, 1, phase + ' permissions');
    assert.equal(frame.tools.length, 0, phase + ' tools');
    if (mode !== 'budget') {
      assert.equal(frame.choice, 'cedar', phase);
      assert.equal(counts.CEDAR_NEW, 1, phase + ' correction');
      assert.equal(counts.PENDING_JOB, 1, phase + ' unfinished item');
    }
    assert.equal(frame.summaries.length, mode === 'budget' ? 0 : 1, phase + ' checkpoint');
  };
  for (const phase of expected) {
    const matches = frames.filter(frame => frame.phase === phase && !frame.trigger && !frame.local);
    assert.equal(matches.length, 1, phase);
    for (const frame of matches) {
      checkCurrent(frame);
      if (mode === 'interrupts' || (recurring && mode !== 'budget')) {
        assert.equal(frame.counts.ABORTED_TASK, 1, phase + ' interrupted task');
        assert.equal(frame.counts['<turn_aborted>'], 1, phase + ' interruption');
        assert(frame.interruptionOrdered, phase + ' interruption must precede the correction');
      }
      if (phase === 'recover') {
        assert.deepEqual(frame.summaries, ['SUMMARY_1']);
        assert.equal(frame.counts.STALE_TASK, 1);
      }
      if (recurring && mode !== 'budget') {
        const generation = phase === 'resolved' ? 4 : phase === 'after1' ? 1 : phase === 'after2' ? 2 : 3;
        assert.deepEqual(frame.summaries, [(mode === 'local' ? 'SUMMARY_' : 'SEALED_') + generation]);
        assert.equal(frame.images, mode === 'remote' ? 1 : 0);
      }
    }
  }
  if (mode === 'goal') {
    const read = frames.filter(frame => frame.phase === 'read-goal');
    assert.equal(read.length, 2);
    assert.equal(read[0].counts.GOAL_NEW, 0, 'paused goal must not steer a turn');
    assert.deepEqual(read[1].tools, [['function_call', 'check_1'], ['function_call_output', 'check_1']]);
    assert.equal(typeof read[1].goalOutput, 'string', 'missing goal lookup');
    const lookup = fields(fields(JSON.parse(String(read[1].goalOutput))).goal);
    assert.equal(lookup.objective, 'GOAL_NEW');
    assert.equal(lookup.status, 'paused');
    const active = frames.at(-1);
    assert(active && active.phase === 'goal-active');
    assert.deepEqual(active.summaries, ['SEALED_2']);
    for (const frame of [read[1], active]) {
      assert.equal(frame.counts.GOAL_NEW, 1, frame.phase);
      assert.equal(frame.counts.GOAL_OLD, 0, frame.phase);
    }
  }
  if (mode === 'auto') {
    const sequence = frames.filter(frame => frame.phase === 'auto-tool');
    assert.deepEqual(sequence.map(frame => frame.trigger), [false, true, false]);
    const resumed = sequence.at(-1);
    assert(resumed);
    checkCurrent(resumed);
  }
  for (const frame of frames) {
    assert(frame.counts.POLICY_A + frame.counts.POLICY_B <= 1, frame.phase + ' conflicting policies');
    if (frame.counts.POLICY_B) assert.equal(frame.counts.WITHDRAWN, 0, frame.phase + ' withdrawn rule');
    if (frame.tools.length) {
      assert.deepEqual(frame.tools, [['function_call', 'check_1'], ['function_call_output', 'check_1']]);
    }
    if (frame.local || frame.trigger) {
      for (const key of ['POLICY_A', 'NOTE_1', 'WITHDRAWN']) assert.equal(frame.counts[key], 0, key);
    }
  }
  console.log(mode, 'verified');
}
