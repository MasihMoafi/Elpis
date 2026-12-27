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

test('equal totals split differently across trees still overlap', t => {
  const proc = createTestTempDir(path.join(os.tmpdir(), 'memory-precision-'));
  t.after(() => removeTestTempDir(proc));
  const tree = (pid: number, kib: number) => {
    const dir = path.join(proc, String(pid));
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'stat'), `${pid} (test process) S 1 0`);
    fs.writeFileSync(path.join(dir, 'cmdline'), '/bin/node\0');
    fs.writeFileSync(path.join(dir, 'smaps_rollup'), `Pss: ${kib} kB\n`);
    return measure(pid, proc).mib;
  };
  // Rounding each tree first would make identical 501 MiB samples read 502 and 500.
  const node = tree(41, 300 * 1024 + 512) + tree(42, 199 * 1024 + 512) + tree(43, 1024);
  const native = tree(44, 300 * 1024 + 511) + tree(45, 199 * 1024 + 511) + tree(46, 1026);
  assert.equal(node, 501);
  assert.equal(native, node);
  const results = samples([native, native, native]);
  results.set('node five-chats', [node, node, node]);
  assert.throws(() => reportMemory(results), /overlapping memory ranges/);
  results.set('rust five-chats', [native - 1 / 1024, 490, 495]);
  reportMemory(results);
});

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
