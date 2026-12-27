import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { measure, reportMemory } from '../scripts/memory-samples.mts';
import { createTestTempDir, removeTestTempDir } from './temp-root.cts';

test('a vanished provider cannot count as one live process using zero memory', t => {
  const proc = createTestTempDir(path.join(os.tmpdir(), 'memory-root-'));
  t.after(() => removeTestTempDir(proc));
  assert.throws(() => measure(41, proc), { code: 'ENOENT' });
});

test('reject a partial tree but tolerate an unrelated exit during discovery', t => {
  const proc = createTestTempDir(path.join(os.tmpdir(), 'memory-tree-'));
  t.after(() => removeTestTempDir(proc));
  for (const pid of [41, 42, 99]) fs.mkdirSync(path.join(proc, String(pid)));
  for (const [pid, parent] of [[41, 1], [42, 41]] as const) {
    fs.writeFileSync(path.join(proc, String(pid), 'stat'), `${pid} (test process) S ${parent} 0`);
    fs.writeFileSync(path.join(proc, String(pid), 'cmdline'), '/bin/node\0');
  }
  fs.writeFileSync(path.join(proc, '41/smaps_rollup'), 'Pss: 2048 kB\n');
  assert.throws(() => measure(41, proc), { code: 'ENOENT' });
  fs.writeFileSync(path.join(proc, '42/smaps_rollup'), 'Pss: 3072 kB\n');
  assert.deepEqual(measure(41, proc), { count: 2, mib: 5, byProcessKiB: { node: 5120 }, helpers: {} });
});

function samples(native: number[]) {
  const results = new Map<string, number[]>();
  for (const phase of ['startup', 'one-chat', 'five-chats', 'settled', 'idle']) {
    results.set('node ' + phase, [502, 500, 501]);
    results.set('rust ' + phase, phase === 'five-chats' ? native : [501, 502, 500]);
  }
  return results;
}

test('a lower median alone cannot certify savings when the runs overlap', () => {
  assert.throws(() => reportMemory(samples([410, 500, 420])), /five-chats/);
  assert.throws(() => reportMemory(samples([530, 540, 535])), /five-chats/);
});

test('a five-chat saving cannot hide a consistent idle regression', () => {
  const results = samples([420, 425, 410]);
  results.set('rust idle', [525, 515, 520]);
  assert.throws(() => reportMemory(results), /idle/);
});

test('missing phases and nonfinite totals cannot qualify', () => {
  const results = samples([420, 425, 410]);
  results.delete('node settled');
  assert.throws(() => reportMemory(results), /node settled/);
  assert.throws(() => reportMemory(samples([410, NaN, 420])), /rust five-chats/);
});

test('separated five-chat ranges with unchanged other phases qualify', () => {
  reportMemory(samples([420, 425, 410]));
});
