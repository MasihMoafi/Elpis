#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = join(homedir(), 'Desktop/p/agent-home/dev/ui-check/lint.mjs');
const destination = fileURLToPath(new URL('./ui-lint.generated.mjs', import.meta.url));
const args = process.argv.slice(2);
if (args.length !== 1 || !['--write', '--check'].includes(args[0] ?? '')) {
  console.error('Usage: node scripts/ui-lint-sync.mts --write|--check');
  process.exit(2);
}
let content: string;
try {
  // A shared checkout can contain another project's unfinished edits. Only ship committed rules.
  const owner = await realpath(source);
  content = execFileSync('git', ['show', 'HEAD:./' + basename(owner)], {
    cwd: dirname(owner), encoding: 'utf8', env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined },
  });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT' && args[0] === '--check'
      && !(await stat(dirname(source)).then(() => true, e => { if (e.code === 'ENOENT') return false; throw e; }))) {
    const copy = await readFile(destination, 'utf8');
    const header = /^\/\/ @ts-nocheck\n\/\/ Generated [^\n]+sha256=([a-f0-9]{64})\n/.exec(copy);
    if (!header || createHash('sha256').update(copy.slice(header[0].length)).digest('hex') !== header[1])
      throw Error('ui-lint: corrupt generated copy.');
    console.log('ui-lint: checked generated copy without a shared checkout.');
    process.exit(0);
  }
  throw error;
}
const digest = createHash('sha256').update(content).digest('hex');
const expected = `// @ts-nocheck\n// Generated from agent-home/dev/ui-check/lint.mjs; node scripts/ui-lint-sync.mts --write; sha256=${digest}\n${content}`;
if (args[0] === '--write') {
  await writeFile(destination, expected);
  console.log('ui-lint: generated copy updated.');
} else if (await readFile(destination, 'utf8').catch(() => '') !== expected) {
  console.error('ui-lint: generated copy is stale; run node scripts/ui-lint-sync.mts --write.');
  process.exit(1);
} else {
  console.log('ui-lint: generated copy is current.');
}
