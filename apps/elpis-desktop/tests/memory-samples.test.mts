import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { processPssKiB, measure, reportMemory, wholeAppMiB } from '../scripts/memory-samples.mts';
import { createTestTempDir, removeTestTempDir } from './temp-root.cts';

test('process memory accounts for shared/file pages and rejects incomplete readings', () => {
  const fields = 'Pss_Anon: 100 kB\nPss_File: 700 kB\nPss_Shmem: 10 kB\n';
  assert.deepEqual(processPssKiB('Pss: 812 kB\n' + fields),
    { total: 812, anonymous: 100, file: 700, shared: 10 });
  assert.throws(() => processPssKiB('Pss: 812 kB\nPss_Anon: 100 kB\n'), /Pss_File/);
  assert.throws(() => processPssKiB('Pss: 820 kB\n' + fields), /Inconsistent/);
});

function rollup(total: number, file = 0, shared = 0) {
  return 'Pss: ' + total + ' kB\nPss_Anon: ' + (total - file - shared) +
    ' kB\nPss_File: ' + file + ' kB\nPss_Shmem: ' + shared + ' kB\n';
}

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
  fs.writeFileSync(path.join(proc, '41/smaps_rollup'), rollup(2048, 1024, 512));
  assert.throws(() => measure(41, proc), { code: 'ENOENT' });
  fs.writeFileSync(path.join(proc, '42/smaps_rollup'), rollup(3072, 128));
  assert.deepEqual(measure(41, proc), { count: 2, mib: 5, byProcessKiB: { node: 5120 }, helpers: {},
    pagesKiB: { node: { total: 5120, anonymous: 3456, file: 1152, shared: 512 } } });
});

function treeWith(...labels: string[]) {
  return { count: labels.length, mib: labels.length / 1024, helpers: {},
    byProcessKiB: Object.fromEntries(labels.map(label => [label, 1])) };
}

test('equal process counts cannot mask a missing part of the five-chat app', () => {
  const desktop = ['electron', 'renderer', 'utility'];
  const backend = ['acp-bridge.mts', 'engine', 'elpis-agents-mcp.mts', 'browser-mcp.mts', 'schedule-mcp.mts'];
  const sample = (missing: string) => {
    const replace = (label: string) => label === missing ? 'unrelated' : label;
    return wholeAppMiB('five-chats', '/bin/engine', treeWith(...desktop.map(replace)),
      treeWith(...backend.map(replace)), treeWith('node'));
  };
  assert.equal(sample(''), 9 / 1024);
  for (const label of ['electron', 'renderer', 'acp-bridge.mts', 'engine', 'elpis-agents-mcp.mts']) {
    assert.throws(() => sample(label), (error: Error) => error.message.includes(label));
  }
});

test('settling may release the agents helper, but only idle releases the provider', () => {
  const desktop = treeWith('electron', 'renderer', 'utility');
  const backend = treeWith('acp-bridge.mts', 'engine', 'browser-mcp.mts', 'schedule-mcp.mts');
  const closed = { count: 0, mib: 0 };
  assert.equal(wholeAppMiB('settled', 'engine', desktop, backend, treeWith('node')), 8 / 1024);
  assert.equal(wholeAppMiB('idle', 'engine', desktop, backend, closed), 7 / 1024);
  assert.throws(() => wholeAppMiB('settled', 'engine', desktop, backend, closed), /provider/);
  assert.throws(() => wholeAppMiB('one-chat', 'engine', desktop, backend, { count: 1, mib: 0 }), /provider/);
  assert.throws(() => wholeAppMiB('idle', 'engine', desktop, backend, treeWith('node')), /provider/);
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
    fs.writeFileSync(path.join(dir, 'smaps_rollup'), rollup(kib));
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

test('an experimental arm may regress but must report all three trials at each phase', () => {
  const results = samples([420, 425, 410]);
  for (const key of [...results.keys()]) {
    if (key.startsWith('rust ')) results.set('trial' + key.slice(4), [600, 650, 625]);
  }
  reportMemory(results, 'trial');
  const incomplete = [600];
  incomplete[2] = 625; // The middle trial never reported a value.
  results.set('trial idle', incomplete);
  assert.throws(() => reportMemory(results, 'trial'), /trial idle/);
  results.set('trial idle', [600, 650, 625]);
  results.set('trial five-chats', [1, 2]);
  assert.throws(() => reportMemory(results, 'trial'), /trial five-chats/);
  results.delete('trial startup');
  assert.throws(() => reportMemory(results, 'trial'), /trial startup/);
});
