import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// smaps_rollup rounds the three components down separately to whole KiB.
export function processPssKiB(rollup: string) {
  function field(name: string) {
    const value = Number(new RegExp(`^${name}: +([0-9]+) kB$`, 'm').exec(rollup)?.[1]);
    assert.ok(Number.isSafeInteger(value), `Missing or invalid process ${name}`);
    return value;
  }
  const total = field('Pss'), anonymous = field('Pss_Anon'), file = field('Pss_File'), shared = field('Pss_Shmem');
  const rounding = total - anonymous - file - shared;
  assert.ok(total > 0 && rounding >= 0 && rounding <= 2, 'Inconsistent process PSS breakdown');
  return { total, anonymous, file, shared };
}

type Pages = ReturnType<typeof processPssKiB>;
export function measure(root: number, proc = '/proc', observe?: (pid: number, pages: Pages) => void) {
  const children = new Map<number, number[]>();
  for (const pid of fs.readdirSync(proc).filter(name => /^\d+$/.test(name))) {
    try {
      const row = fs.readFileSync(`${proc}/${pid}/stat`, 'utf8');
      const parent = Number(row.slice(row.lastIndexOf(') ') + 2).split(' ')[1]);
      children.set(parent, [...(children.get(parent) ?? []), Number(pid)]);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  const tree = (pid: number): number[] => [pid, ...(children.get(pid) ?? []).flatMap(tree)];
  const pids = tree(root);
  const byProcessKiB: Record<string, number> = {};
  const helpers: Record<string, number> = {};
  const pagesKiB: Record<string, Pages> = {};
  let kib = 0;
  for (const pid of pids) {
    // Once selected, every process must contribute. A partial tree understates memory.
    const rollup = fs.readFileSync(`${proc}/${pid}/smaps_rollup`, 'utf8');
    const pages = processPssKiB(rollup);
    observe?.(pid, pages);
    const args = fs.readFileSync(`${proc}/${pid}/cmdline`, 'utf8').split('\0');
    const kind = /(?:^| )--type=([a-z-]+)/.exec(args.join(' '))?.[1];
    const entry = path.basename(args.find(arg => /\.m[jt]s$/.test(arg)) ?? args[0]!).split(' ')[0]!;
    // Keep source and generated modules under one role, while verifying the actual entry separately.
    const label = kind ?? entry.replace(/^(acp-bridge|elpis-agents-mcp|openai-credits-tools)\.mjs$/, '$1.mts');
    const bucket = pagesKiB[label] ??= { total: 0, anonymous: 0, file: 0, shared: 0 };
    for (const key of ['total', 'anonymous', 'file', 'shared'] as const) bucket[key] += pages[key];
    kib += pages.total;
    byProcessKiB[label] = bucket.total;
    if (label === 'browser-mcp.mts' || label === 'schedule-mcp.mts') {
      const key = path.basename(fs.readlinkSync(`${proc}/${pid}/exe`)) + '/' + label;
      helpers[key] = (helpers[key] ?? 0) + 1;
    }
  }
  // Keep the exact KiB fraction through addition and range comparisons.
  return { mib: kib / 1024, count: pids.length, byProcessKiB, helpers, pagesKiB };
}

type Tree = Omit<ReturnType<typeof measure>, 'pagesKiB'>;

export function wholeAppMiB(phase: string, binary: string, desktop: Tree, backend: Tree,
  tools: Pick<Tree, 'count' | 'mib'>) {
  // Process counts alone let unrelated children stand in for the engine or renderer.
  function requireProcess(tree: Tree, label: string) {
    assert.ok((tree.byProcessKiB[label] ?? 0) > 0, `${phase}: missing memory for ${label}`);
  }
  requireProcess(desktop, 'electron');
  requireProcess(desktop, 'renderer');
  requireProcess(backend, 'acp-bridge.mts');
  requireProcess(backend, path.basename(binary));
  // The agents helper may exit when chats unload.
  if (phase === 'five-chats') requireProcess(backend, 'elpis-agents-mcp.mts');
  assert.ok(phase === 'idle' ? tools.count === 0 && tools.mib === 0 : tools.count === 1 && tools.mib > 0,
    `${phase}: unexpected provider memory or process count`);
  return desktop.mib + backend.mib + tools.mib;
}

export function reportMemory(results: ReadonlyMap<string, number[]>, experiment?: string) {
  function range(key: string) {
    const sorted = [...(results.get(key) ?? [])].sort((a, b) => a - b);
    assert.ok(sorted.length === 3 && sorted.every(n => Number.isSafeInteger(n * 1024) && n > 0),
      `Expected three positive MiB totals at KiB precision for ${key}`);
    console.log('median MiB', key, sorted[1], 'range', sorted[0], sorted[2]);
    return { min: sorted[0]!, max: sorted[2]! };
  }

  for (const phase of ['startup', 'one-chat', 'five-chats', 'settled', 'idle']) {
    const node = range('node ' + phase);
    const rust = range('rust ' + phase);
    if (experiment) range(experiment + ' ' + phase);
    assert.ok(rust.min <= node.max, `${phase}: every native run used more memory than every Node run`);
    if (phase === 'five-chats') {
      assert.ok(rust.max < node.min, 'five-chats: overlapping memory ranges, savings inconclusive');
    }
  }
}
