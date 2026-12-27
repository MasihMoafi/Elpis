// Only for a disposable same-source comparison. Production packages still use the original modules.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';

assert.equal(process.env.CI, 'true');
const root = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP!, 'bridge-js-'));
const source = path.resolve('../../tools/elpis-claude');
const output = path.join(root, 'tools/elpis-claude');
fs.mkdirSync(path.join(output, 'matilda'), { recursive: true });
for (const name of ['node_modules', 'managed-agent-system.md', 'managed-worker.sh', 'claude-via-elpis', 'package.json']) {
  fs.symlinkSync(path.join(source, name), path.join(output, name));
}
fs.symlinkSync(path.resolve('../../codex-rs'), path.join(root, 'codex-rs'), 'dir');
const files = new Map(fs.readdirSync(source).filter(name => name.endsWith('.mts'))
  .map(name => [name, path.join(source, name)]));
files.set('matilda/matilda-goals.mts', 'bridge/matilda-goals.mts');
files.set('matilda/matilda-sessions.mts', 'bridge/router/executor/discovery.mts');
for (const [name, file] of files) {
  // Resolve local module references, including executable URLs, only to files in this generated tree.
  const js = stripTypeScriptTypes(fs.readFileSync(file, 'utf8')).replace(
    /(['"])(\.\/|)([\w-]+\.mts)\1/g, (original, quote, prefix, target) => {
      if (!files.has(prefix ? target : 'matilda/' + target)) return original;
      return quote + prefix + target.replace(/\.mts$/, '.mjs') + quote;
    });
  fs.writeFileSync(path.join(output, name.replace(/\.mts$/, '.mjs')), js, { flag: 'wx' });
}
fs.appendFileSync(process.env.GITHUB_ENV!, 'ELPIS_MEMORY_COMPILED_BRIDGE=' + path.join(output, 'acp-bridge.mjs') + '\n');
