// Linux CI only. Replay the same saved chats through the desktop bridge protocol.
// The scripted engine has empty native histories. All bodies must come back from the store.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { connectAppServer } from '../tools/elpis-claude/app-server-connection.mts';
import { probe } from '../tools/elpis-claude/runtime-transport.mts';
import { processPssKiB } from '../apps/elpis-desktop/scripts/memory-samples.mts';

assert.equal(process.env.CI, 'true');
const current = path.resolve('tools/elpis-claude');
const reference = fs.realpathSync(process.argv[2]!);
assert.notEqual(current, reference);
const ids = Array.from({ length: 48 }, (_, index) => 'chat-' + index);
const turn = (id: string) => ({
  id: 'turn-' + id, status: 'completed', startedAt: 1, items: [
    { type: 'agentMessage', id: 'reply', text: id + ' · متن آزمایشی\n'.repeat(10000) + '\ud800' },
    { type: 'commandExecution', id: 'out', aggregatedOutput: 'command output\n'.repeat(10000) + id },
  ],
});

async function trial(root: string) {
  const home = fs.mkdtempSync('/tmp/replay-');
  const file = path.join(home, 'sessions.json'), socket = path.join(home, 'bridge.sock');
  const native = path.join(home, 'threads.json');
  fs.writeFileSync(native, JSON.stringify(ids.map(id => [id, { id, turns: [] }])));
  fs.writeFileSync(file, JSON.stringify(Object.fromEntries(ids.map(id =>
    [id, { providerHistory: true, turns: [turn(id)] }]))));
  const service = spawn(process.execPath, ['--optimize-for-size', path.join(root, 'acp-bridge.mts')], {
    cwd: home, stdio: 'inherit', env: {
      PATH: process.env.PATH, HOME: home, ELPIS_HOME: home, CODEX_HOME: home, XDG_RUNTIME_DIR: home,
      ELPIS_SHARED_BRIDGE: '1', ELPIS_BRIDGE_SOCKET: socket, ELPIS_NO_AGY: '1', ACP_BRIDGE_NO_AGENTS: '1',
      ELPIS_ENGINE_BIN: path.join(current, 'test/fake-app-server.mts'), FAKE_ENGINE_STATE: native,
      ACP_BRIDGE_STORE: file, ACP_BRIDGE_LOG: path.join(home, 'bridge.log'),
    },
  });
  const measure = () => processPssKiB(fs.readFileSync('/proc/' + service.pid + '/smaps_rollup', 'utf8')).total / 1024;
  try {
    for (let i = 0; i < 160 && !(await probe(socket)).ok; i++) await wait(50);
    const client = connectAppServer({ url: 'ws+unix://' + socket + ':/', name: 'history-replay' });
    try {
      await client.ready;
      async function read(id: string, full: boolean) {
        const result = await client.call<{ data: ReturnType<typeof turn>[] }>('thread/turns/list',
          { threadId: id, limit: 1, sortDirection: 'desc', itemsView: full ? 'full' : 'notLoaded' });
        assert.equal(result.data.length, 1);
        const row = result.data[0]!;
        assert.equal(row.id, 'turn-' + id);
        assert.deepEqual(row.items, full ? turn(id).items : []);
      }
      await read(ids[0]!, false);
      await wait(800);
      const before = measure();
      const start = performance.now();
      for (const id of ids) await read(id, true);
      const elapsed = performance.now() - start;
      const repeat = performance.now();
      for (let n = 0; n < 10; n++) await read(ids.at(-1)!, true);
      const recent = performance.now() - repeat;
      await read(ids[0]!, true);
      await wait(1200);
      const after = measure();
      console.log('replay', root === current ? 'current' : 'base',
        JSON.stringify({ before, after, elapsed, recent, chats: ids.length, verified: ids.length + 11 }));
      return after;
    } finally { client.close(); }
  } finally {
    if (service.exitCode === null && service.signalCode === null) {
      const closed = once(service, 'exit', { signal: AbortSignal.timeout(10000) });
      service.kill();
      await closed;
    }
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 4 });
  }
}

const base: number[] = [], candidate: number[] = [];
for (let i = 0; i < 6; i++) {
  for (const source of i % 2 ? [current, reference] : [reference, current]) {
    (source === current ? candidate : base).push(await trial(source));
  }
}
assert.ok(Math.max(...candidate) < Math.min(...base), 'Bridge memory ranges overlap after replay');
