// Feed both app servers exactly the same conversation. Only the fixture can answer.
// Usage: node tests/compaction/replay.cjs /absolute/path/to/elpis-or-codex
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { AppServer } = require('../../scripts/lib/rpc.cts');

const binary = process.argv[2];
assert(binary && path.isAbsolute(binary));
const model = 'gpt-5.6-terra';
const markers = ['AMBER_OLD', 'CEDAR_NEW', 'PENDING_JOB', 'POLICY_A', 'POLICY_B',
  'NOTE_1', 'NOTE_2', 'BASE_RULE', 'TOOL_PROOF', 'ABORTED_TASK', 'ONCE_ONLY'];
const count = (text, value) => text.split(value).length - 1;
const message = text => ({ type: 'message', role: 'assistant', status: 'completed',
  content: [{ type: 'output_text', text, annotations: [] }] });

async function replay(mode) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'window-replay-'));
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'project');
  for (const dir of [home, cwd]) fs.mkdirSync(dir);
  const frames = [];
  let phase, client, checkpoint = 0, called = false;
  const held = Promise.withResolvers();
  const server = http.createServer(async (req, res) => {
    try {
      if (!req.url.endsWith('/responses')) return res.writeHead(404).end();
      const parts = [];
      for await (const part of req) parts.push(part);
      const body = JSON.parse(Buffer.concat(parts).toString());
      const wire = JSON.stringify([body.instructions, body.input]);
      const trigger = body.input.some(item => item.type === 'compaction_trigger');
      const local = body.input.some(item => item.role === 'user' && JSON.stringify(item).includes('LOCAL_SUMMARIZE'));
      const id = 'reply_' + (frames.length + 1);
      const counts = Object.fromEntries(markers.map(marker => [marker, count(wire, marker)]));
      const summaries = wire.match(/(?:SEALED|SUMMARY)_[0-9]+/g) || [];
      const tools = body.input.filter(item => item.call_id).map(item => [item.type, item.call_id]);
      const frame = { phase, counts, summaries, tools, trigger, local, bytes: Buffer.byteLength(wire) };
      frames.push(frame);
      console.log(mode, phase, frame.bytes, trigger ? 'seal' : local ? 'summarize' : 'sample',
        Object.entries(counts).filter(([,n]) => n).map(([m,n]) => m + '=' + n).join(' '),
        summaries.join(','), tools.map(pair => pair[0]).join(','));
      if (phase === 'interrupt') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.flushHeaders();
        held.resolve();
        return;
      }
      let item;
      if (trigger) item = { type: 'compaction', encrypted_content: 'SEALED_' + (++checkpoint) };
      else if (local) item = message('SUMMARY_' + (++checkpoint));
      else if (phase === 'inspect' && !called) {
        called = true;
        item = { type: 'function_call', call_id: 'check_1', name: 'shell_command',
          arguments: JSON.stringify({ command: 'printf TOOL_PROOF', login: false, timeout_ms: 2000 }) };
      } else item = message('Acknowledged.');
      item.id = 'item_' + id;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of [
        { type: 'response.created', response: { id, status: 'in_progress', output: [] } },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { id, status: 'completed', output: [item],
          usage: { input_tokens: 300, output_tokens: 10, total_tokens: 310 } } },
      ]) res.write('data: ' + JSON.stringify(event) + '\n\n');
      res.end();
    } catch (error) { res.destroy(error); console.error(error.message); }
  });
  const start = async () => {
    client = new AppServer(binary, cwd, { args: path.basename(binary) === 'codex-app-server' ? [] : ['app-server'],
      env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: home, ELPIS_HOME: home, CODEX_AUTH_HOME: home } });
    client.on('request', request => client.respond(request.id, { decision: 'decline' }));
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
  let threadId;
  async function complete(label, method, params) {
    phase = label;
    const done = Promise.withResolvers();
    const timer = setTimeout(() => done.reject(Error(label + ' timed out')), 20000);
    const listener = event => {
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
          await client.request('turn/interrupt', { threadId, turnId: result.turn.id });
        }
      });
      await Promise.all([request, done.promise]);
    } finally { clearTimeout(timer); client.removeListener('notification', listener); }
  }
  const turn = (name, text, next = true) => complete(name, 'turn/start', {
    input: [{ type: 'text', text }],
    additionalContext: {
      'fixture.policy': { kind: 'application', value: next ? 'POLICY_B' : 'POLICY_A' },
      'fixture.note': { kind: 'untrusted', value: next ? 'NOTE_2' : 'NOTE_1' },
    },
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    fs.writeFileSync(path.join(home, 'config.toml'), [
      'model = "' + model + '"', 'model_provider = "fixture"', 'compact_prompt = "LOCAL_SUMMARIZE"',
      '[features]', 'token_budget = false', '[model_providers.fixture]',
      'name = "' + (mode === 'remote' ? 'OpenAI' : 'Fixture') + '"',
      'base_url = "http://127.0.0.1:' + server.address().port + '/v1"',
      'wire_api = "responses"', 'requires_openai_auth = false', '',
    ].join('\n'));
    fs.writeFileSync(path.join(home, 'hooks.json'), '{}');
    await start();
    const opts = { cwd, model, approvalPolicy: 'never', sandbox: 'read-only' };
    const created = await client.request('thread/start', { ...opts, developerInstructions: 'BASE_RULE' });
    threadId = created.thread.id;
    await client.request('thread/name/set', { threadId, name: 'Replay' });
    await turn('seed', 'Choose AMBER_OLD. Keep PENDING_JOB open.', false);
    await turn('inspect', 'Read the fixture.', false);
    await turn('interrupt', 'ABORTED_TASK', false);
    await turn('correct', 'Correction. Use CEDAR_NEW instead. فقط همین.');
    await turn('stable', 'Acknowledge.');
    for (let i = 1; i <= 3; i++) {
      await complete('compact' + i, 'thread/compact/start', i === 1 ? { instructions: 'ONCE_ONLY' } : {});
      await turn('after' + i, 'Continue ' + i);
    }
    await stop();
    await start();
    await client.request('thread/resume', { threadId, ...opts });
    await turn('resume', 'Continue in the same project.');
    const fork = await client.request('thread/fork', { threadId, ...opts });
    threadId = fork.thread.id;
    await turn('fork', 'Hand off to the next worker.');
    return frames;
  } finally { await stop(); server.closeAllConnections(); server.close(); fs.rmSync(root, { recursive: true, force: true }); }
}
(async () => {
  for (const mode of ['remote', 'local']) {
    try { await replay(mode); } catch (error) { console.error(mode, error); process.exitCode = 1; }
  }
})();
