'use strict';
import type { ProviderApi } from './lib/mock-provider.cts';
import type { RpcApi } from './lib/rpc.cts';

type Thread = { id: string; path: string; historyMode: string };
type Session = { thread: Thread; cwd: string };
type RecordLine = { ordinal?: number };
type TurnPage = { data: { items: { type: string; text?: string }[] }[] };

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { setTimeout: delay }: typeof import('node:timers/promises') = require('node:timers/promises');
const { AppServer }: RpcApi = require('./lib/rpc.cts');
const { Provider, message }: ProviderApi = require('./lib/mock-provider.cts');

const provider = new Provider();
const replies = ['First entry saved.', 'Second entry saved.', 'Third entry saved.'];

function records(bytes: Buffer): RecordLine[] {
  return bytes.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line));
}

async function playTurn(binary: string, home: string, index: number, previous?: Thread) {
  const cwd = path.join(home, 'workspace');
  const server = new AppServer(binary, cwd, {
    args: ['app-server'],
    env: { PATH: process.env.PATH, HOME: home, ELPIS_HOME: home, CODEX_HOME: home, CODEX_AUTH_HOME: home, TMPDIR: home, LANG: 'C.UTF-8' },
  });
  const closed = new Promise<void>(resolve => server.child.once('close', () => resolve()));
  try {
    await server.request('initialize', { clientInfo: { name: 'history-fixture', version: '1' }, capabilities: { experimentalApi: true } });
    server.send({ method: 'initialized' });
    const session = (previous
      ? await server.request('thread/resume', { threadId: previous.id })
      : await server.request('thread/start', { cwd, historyMode: 'paginated' })) as Session;
    const { thread } = session;
    assert.equal(thread.historyMode, 'paginated');
    if (previous) {
      assert.equal(thread.id, previous.id);
      assert.equal(thread.path, previous.path);
      assert.equal(session.cwd, path.join(cwd, 'third'));
    }
    let completed: { status: string } | undefined;
    server.on('notification', ({ method, params }) => {
      if (method === 'turn/completed' && params.threadId === thread.id) completed = params.turn;
    });
    const reply = replies[index];
    assert(reply);
    provider.actions.push(message(reply));
    await server.request('turn/start', { threadId: thread.id, input: [{ type: 'text', text: `Save entry ${index + 1}.` }] });
    const deadline = Date.now() + 20000;
    while (!completed) {
      if (provider.error) throw provider.error;
      assert(!server.closed && Date.now() < deadline, `Turn ${index + 1} did not finish`);
      await delay(25);
    }
    assert.equal(completed.status, 'completed');
    assert.equal(provider.requests.length, index + 1);
    const input = JSON.stringify(provider.requests[index]?.body.input);
    let cursor = 0;
    for (const prior of replies.slice(0, index)) {
      const offset = input.indexOf(prior, cursor);
      assert(offset >= 0, `Missing or out-of-order reply: ${prior}`);
      cursor = offset + prior.length;
    }
    const page = await server.request('thread/turns/list', {
      threadId: thread.id, sortDirection: 'asc', limit: 10, itemsView: 'full',
    }) as TurnPage;
    const displayed = page.data.flatMap(turn => turn.items.filter(item => item.type === 'agentMessage').map(item => item.text));
    assert.deepEqual(displayed, replies.slice(0, index + 1));
    return thread;
  } finally {
    server.child.stdin.end();
    const force = setTimeout(() => server.child.kill('SIGKILL'), 5000);
    await closed;
    clearTimeout(force);
  }
}

async function main() {
  const binary = process.argv[2];
  assert(binary && path.isAbsolute(binary), 'Provide an absolute path to the packaged Elpis binary');
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'elpis-history-')));
  try {
    await provider.start();
    const workspace = path.join(home, 'workspace');
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(home, 'config.toml'), `
model="gpt-5.5"
model_provider="fixture"
approval_policy="never"
sandbox_mode="read-only"
[features]
sqlite=true
code_mode=false
automatic_context_pruning=false
[memories]
generate_memories=false
use_memories=false
[model_providers.fixture]
name="History fixture"
base_url=${JSON.stringify(provider.url)}
wire_api="responses"
requires_openai_auth=false
[projects.${JSON.stringify(workspace)}]
trust_level="trusted"
`);
    const thread = await playTurn(binary, home, 0);
    const file = fs.realpathSync(thread.path);
    assert(file.startsWith(home + path.sep), 'Only modify the disposable history');
    const seed = records(fs.readFileSync(file));
    assert.equal(seed[0]?.ordinal, 0);
    let last = seed.at(-1)?.ordinal;
    assert(typeof last === 'number');

    // Reproduce older writers that appended settings without consuming ordinals.
    for (const folder of ['first', 'second', 'third']) {
      const cwd = path.join(workspace, folder);
      fs.mkdirSync(cwd);
      const event = {
        timestamp: new Date().toISOString(), type: 'event_msg',
        payload: {
          type: 'thread_settings_applied', thread_id: thread.id,
          thread_settings: {
            model: 'gpt-5.5', model_provider_id: 'fixture', approval_policy: 'never',
            approvals_reviewer: 'user', permission_profile: { type: 'disabled' }, cwd,
            collaboration_mode: { mode: 'default', settings: { model: 'gpt-5.5' } },
          },
        },
      };
      fs.appendFileSync(file, JSON.stringify(event) + '\n');
    }

    for (const index of [1, 2]) {
      const original = fs.readFileSync(file);
      await playTurn(binary, home, index, thread);
      const after = fs.readFileSync(file);
      assert(after.subarray(0, original.length).equals(original), 'Resume changed existing history bytes');
      const appended = after.subarray(original.length);
      const reply = replies[index];
      assert(reply && appended.includes(reply), 'Missing new reply in saved history');
      for (const row of records(appended)) assert.equal(row.ordinal, ++last);
    }
    if (provider.error) throw provider.error;
    console.log('PASS two cold resumes preserve unnumbered settings, restore the latest folder and continue numbered history in order');
  } finally {
    provider.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
