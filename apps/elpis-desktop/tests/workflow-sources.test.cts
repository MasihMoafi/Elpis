const { test } = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('@typescript/typescript6');
const { execFileSync } = require('node:child_process');
const data: typeof import('../lib/workflow-sources.json') = require('../lib/workflow-sources.json');

// Evaluate the real graph builders; only the desktop storage boundary is replaced.
const modules = new Map<string, object>();
function load<T>(file: string): T {
  const filename = path.resolve(__dirname, '../lib', /\.m?ts$/.test(file) ? file : `${file}.ts`);
  if (modules.has(filename)) return modules.get(filename) as T;
  const exports = {}, code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  modules.set(filename, exports);
  vm.runInNewContext(code, { exports, require: (name: string) => {
    if (name === '@/lib/projects') return { appStorage: () => ({ getItem: () => null }) };
    assert.ok(name.startsWith('.') || name.startsWith('@/lib/'), name);
    return load(name.startsWith('@/lib/') ? name.slice(6) : path.resolve(path.dirname(filename), name));
  }, crypto: require('node:crypto').webcrypto, console });
  return exports as T;
}
const canvas = load<typeof import('../lib/canvas')>('canvas.ts');

test('every actual starter has exactly one evidence entry, valid primary sources and an explicit limitation', () => {
  assert.deepEqual(data.patterns.map(p => p.id).sort(), Array.from(canvas.TEMPLATES, t => t.id).sort());
  assert.equal(new Set(data.patterns.map(p => p.id)).size, data.patterns.length);
  for (const pattern of data.patterns) {
    assert.ok(pattern.proven.length && pattern.unproven.length);
    assert.ok(pattern.sources.length || pattern.status === 'No direct evidence');
    for (const id of pattern.sources) {
      const source = (data.sources as Record<string, { authors: string; year: number; finding: string; read: string; url: string }>)[id]; assert.ok(source && source.authors && source.year && source.finding && source.read);
      assert.match(source.url, /^https:\/\/(arxiv.org|aclanthology.org)\//);
    }
  }
  execFileSync(process.execPath, [path.join(__dirname, '../../../scripts/workflow-sources.mts'), '--check']);
});
