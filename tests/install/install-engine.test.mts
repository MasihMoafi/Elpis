import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, type TestContext } from 'node:test';

const installer = process.env.INSTALL_ENGINE_SCRIPT ?? path.resolve('scripts/install-engine.sh');
function fixture(t: TestContext, spaces = false) {
  const scratch = path.join(homedir(), '.cache/elpis-tests');
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(path.join(scratch, 'engine-install-'));
  t.after(() => { execFileSync('gio', ['trash', root]); });
  const home = path.join(root, spaces ? 'home with spaces' : 'home');
  const source = path.join(root, spaces ? 'source with spaces' : 'source');
  const old = path.join(home, '.local/lib/elpis-next/versions/old');
  const frontend = path.join(home, '.local/lib/elpis-next/versions/frontend');
  const bin = path.join(home, '.local/bin');
  for (const dir of [bin, frontend, `${old}/codex-resources`, `${old}/tools/elpis-claude`, `${source}/codex-rs/target/release`, `${source}/codex-rs/prompts`, `${source}/tools/elpis-claude`]) mkdirSync(dir, { recursive: true });
  const executable = (file: string, text = '#!/bin/sh\nexit 0\n') => { writeFileSync(file, text); chmodSync(file, 0o755); };
  executable(`${source}/codex-rs/target/release/codex`, '#!/bin/sh\nprintf "elpis 0.4.1\\n"\n');
  executable(`${old}/elpis-next`, '#!/bin/sh\necho old-engine\n');
  executable(`${frontend}/elpis-next`, '#!/bin/sh\necho old-frontend\n');
  executable(`${old}/codex-code-mode-host`);
  executable(`${old}/codex-resources/bwrap`);
  const direct = 'direct() {\n  exec "$REAL" "$@"\n}';
  executable(`${old}/elpis-wrapper`, `#!/bin/sh\nREAL="${old}/elpis-next"\nFRONTEND="${frontend}/elpis-next"\n${direct}\n[ "${'${1:-}'}" = --version ] && direct "$@"\nexec "$FRONTEND" "$@"\n`);
  writeFileSync(`${bin}/elpis`, readFileSync(`${old}/elpis-wrapper`));
  chmodSync(`${bin}/elpis`, 0o755);
  symlinkSync(`${old}/elpis-next`, `${bin}/elpis-next`);
  // Bridge dependencies can contain external directory links. They must never enter the CLI package.
  symlinkSync(source, `${old}/tools/elpis-claude/node_modules`);
  writeFileSync(`${source}/tools/elpis-claude/runtime.mts`, 'export const fixture = true;\n');
  writeFileSync(`${source}/tools/elpis-claude/elpis-wrapper`, `#!/bin/sh\n${direct}\n`);
  writeFileSync(`${source}/codex-rs/prompts/fixture.md`, 'prompt\n');
  const bridge = `${source}/apps/elpis-desktop/bridge`;
  mkdirSync(`${bridge}/router/executor`, { recursive: true });
  for (const file of ['matilda-goals.mts', 'matilda-sessions.mts', 'router/executor/discovery.mts']) {
    copyFileSync(new URL(`../../apps/elpis-desktop/bridge/${file}`, import.meta.url), `${bridge}/${file}`);
  }
  const git = (...args: string[]) => execFileSync('git', ['-C', source, ...args], { stdio: 'pipe' });
  git('init', '-q');
  git('add', 'tools/elpis-claude/runtime.mts', 'tools/elpis-claude/elpis-wrapper', 'codex-rs/prompts/fixture.md');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-qm', 'fixture');
  const head = git('rev-parse', 'HEAD').toString().trim();
  writeFileSync(`${frontend}/verification.json`, JSON.stringify({ head: head.slice(0, 9), run: 1 }));
  const run = (...args: string[]) => spawnSync('bash', [installer, ...args], { env: { ...process.env, HOME: home, ELPIS_SOURCE: source, CARGO_TARGET_DIR: `${source}/codex-rs/target` }, encoding: 'utf8' });
  const bundle = () => path.dirname(realpathSync(`${bin}/elpis-next`)).replace(/\/package\/bin$/, '');
  return { home, source, old, frontend, bin, run, bundle, git, head };
}

test('installs a self-contained local package and preserves rollback across two installs', async (t) => {
  const f = fixture(t);
  const before = readFileSync(`${f.bin}/elpis`);
  const first = f.run('first');
  assert.equal(first.status, 0, first.stderr);
  const bundle = f.bundle();
  const pkg = `${bundle}/package`;
  const manifest = JSON.parse(readFileSync(`${pkg}/codex-package.json`, 'utf8'));
  assert.equal(manifest.entrypoint, 'bin/codex');
  assert.equal(manifest.layoutVersion, 1);
  assert.match(manifest.version, /^0\.4\.1\+elpis\.[a-f0-9]{8,64}$/);
  assert.equal(manifest.target, 'x86_64-unknown-linux-gnu');
  for (const file of ['bin/codex', 'bin/codex-code-mode-host', 'codex-path/rg', 'codex-resources/bwrap']) assert.ok(lstatSync(`${pkg}/${file}`).mode & 0o111, file);
  assert.equal(realpathSync(`${f.bin}/elpis-next`), `${pkg}/bin/codex`);
  const inspect = (dir: string): void => { for (const name of readdirSync(dir)) { const file = `${dir}/${name}`; assert.ok(!lstatSync(file).isSymbolicLink(), file); if (lstatSync(file).isDirectory()) inspect(file); } };
  inspect(pkg);
  assert.ok(existsSync(`${bundle}/tools/elpis-claude/node_modules`));
  const matilda = pathToFileURL(`${bundle}/tools/elpis-claude/matilda/`);
  const { createGoalStore } = await import(new URL('matilda-goals.mts', matilda));
  const { listSessions } = await import(new URL('matilda-sessions.mts', matilda));
  const goals = createGoalStore(`${f.home}/.elpis-next`);
  const goal = await goals.create({ originalRequest: 'Keep installed tools usable', decisions: [], constraints: [], tasks: [], messages: [], evidence: [], nextAction: '' });
  assert.deepEqual(await goals.get(goal.id), goal, 'the bundled goal store persists a record');
  assert.deepEqual(await listSessions({ home: f.home, elpisHome: `${f.home}/.elpis-next`, claudeHome: `${f.home}/.claude`, settings: { runtimes: [], idleMs: 0 } }), []);
  assert.equal(execFileSync(`${f.bin}/elpis`, ['--version'], { encoding: 'utf8' }).trim(), 'elpis 0.4.1');
  assert.equal(execFileSync(`${f.bin}/elpis`, [], { encoding: 'utf8' }).trim(), 'old-frontend');
  assert.equal(f.run('first').status, 1, 'duplicate bundle must be refused');
  const second = f.run('second');
  assert.equal(second.status, 0, second.stderr);
  const selected = f.bundle();
  const stale = spawnSync('bash', [`${bundle}/rollback.sh`], { env: { ...process.env, HOME: f.home } });
  assert.equal(stale.status, 1);
  assert.equal(f.bundle(), selected);
  assert.deepEqual(readFileSync(`${f.bin}/elpis`), readFileSync(`${selected}/elpis-wrapper`));
  execFileSync('bash', [`${f.bundle()}/rollback.sh`], { env: { ...process.env, HOME: f.home } });
  assert.equal(f.bundle(), bundle);
  execFileSync('bash', [`${bundle}/rollback.sh`], { env: { ...process.env, HOME: f.home } });
  assert.deepEqual(readFileSync(`${f.bin}/elpis`), before);
  assert.equal(readlinkSync(`${f.bin}/elpis-next`), `${f.old}/elpis-next`);
});

test('rollback refuses independent engine changes before touching the wrapper or credits', t => {
  const f = fixture(t, true);
  const engine = `${f.bin}/elpis-next`;
  const credits = `${f.bin}/elpis-credits`;
  writeFileSync(`${f.old}/tools/elpis-claude/elpis-credits`, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const previous = path.relative(f.bin, readlinkSync(engine));
  unlinkSync(engine);
  symlinkSync(previous, engine);
  const result = f.run('guard');
  assert.equal(result.status, 0, result.stderr);
  const bundle = f.bundle();
  const rollback = () => spawnSync('bash', [`${bundle}/rollback.sh`], { env: { ...process.env, HOME: f.home }, encoding: 'utf8' });
  const wrapper = readFileSync(`${f.bin}/elpis`);
  assert.equal(readlinkSync(credits), `${bundle}/tools/elpis-claude/elpis-credits`);
  const assertRefused = () => {
    const before = snapshot(f.bin);
    const refused = rollback();
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Engine changed/);
    assert.deepEqual(snapshot(f.bin), before);
  };
  unlinkSync(engine);
  symlinkSync(`${f.frontend}/elpis-next`, engine);
  assertRefused();
  assert.equal(execFileSync(engine, { encoding: 'utf8' }).trim(), 'old-frontend');
  copyFileSync(`${bundle}/previous-wrapper`, `${f.bin}/elpis`);
  assertRefused();
  writeFileSync(`${f.bin}/elpis`, wrapper);
  unlinkSync(engine);
  assertRefused();
  writeFileSync(engine, 'later work\n');
  assertRefused();

  // A switch interrupted after updating only the wrapper must still be reversible.
  unlinkSync(engine);
  symlinkSync(previous, engine);
  const recovered = rollback();
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.equal(readlinkSync(engine), previous);
  assert.equal(execFileSync(`${f.bin}/elpis`, ['--version'], { encoding: 'utf8' }).trim(), 'old-engine');
  assert.equal(lstatSync(credits, { throwIfNoEntry: false }), undefined);
});

test('engine bundle takes tracked ACP tools from the selected source', (t) => {
  const f = fixture(t);
  const host = '#!/bin/sh\necho new-host\n';
  writeFileSync(`${f.source}/codex-rs/target/release/codex-code-mode-host`, host);
  chmodSync(`${f.source}/codex-rs/target/release/codex-code-mode-host`, 0o755);
  writeFileSync(`${f.old}/tools/elpis-claude/runtime.mts`, 'old runtime\n');
  writeFileSync(`${f.source}/tools/elpis-claude/runtime.mts`, 'new runtime\n');
  writeFileSync(`${f.source}/tools/elpis-claude/new-mapper.mjs`, 'new mapper\n');
  f.git('add', 'tools/elpis-claude/runtime.mts', 'tools/elpis-claude/new-mapper.mjs');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-qm', 'new runtime');
  writeFileSync(`${f.source}/tools/elpis-claude/untracked.mjs`, 'untracked\n');

  const result = f.run('runtime-tools');
  assert.equal(result.status, 0, result.stderr);
  const tools = `${f.bundle()}/tools/elpis-claude`;
  assert.equal(readFileSync(`${f.bundle()}/package/bin/codex-code-mode-host`, 'utf8'), host);
  assert.equal(readFileSync(`${tools}/runtime.mts`, 'utf8'), 'new runtime\n');
  assert.equal(readFileSync(`${tools}/new-mapper.mjs`, 'utf8'), 'new mapper\n');
  assert.ok(!existsSync(`${tools}/untracked.mjs`));
});

test('a changed bridge lock installs the new dependency and credit launcher without altering the previous bundle', t => {
  const f = fixture(t);
  const bridge = `${f.source}/tools/elpis-claude`;
  mkdirSync(`${bridge}/fixture-dep`);
  writeFileSync(`${bridge}/fixture-dep/package.json`, JSON.stringify({ name: 'fixture-dep', version: '1.0.0' }));
  writeFileSync(`${bridge}/package.json`, JSON.stringify({ name: 'bridge', version: '1.0.0', dependencies: { 'fixture-dep': 'file:fixture-dep' } }));
  execFileSync('npm', ['install', '--package-lock-only', '--offline', '--ignore-scripts', '--no-fund', '--no-audit'], { cwd: bridge });
  writeFileSync(`${bridge}/elpis-credits`, '#!/bin/sh\necho fixture\n', { mode: 0o755 });
  f.git('add', 'tools/elpis-claude/package.json', 'tools/elpis-claude/package-lock.json', 'tools/elpis-claude/fixture-dep/package.json', 'tools/elpis-claude/elpis-credits');
  const result = f.run('credit-dependencies');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readlinkSync(`${f.old}/tools/elpis-claude/node_modules`), f.source);
  assert.ok(existsSync(`${f.bundle()}/tools/elpis-claude/node_modules/fixture-dep/package.json`));
  assert.equal(execFileSync(`${f.bin}/elpis-credits`, { encoding: 'utf8' }).trim(), 'fixture');
  execFileSync('bash', [`${f.bundle()}/rollback.sh`], { env: { ...process.env, HOME: f.home } });
  assert.equal(lstatSync(`${f.bin}/elpis-credits`, { throwIfNoEntry: false }), undefined);
});

test('rollback preserves the actual credits selector even when the previous bundle ships credits', async t => {
  for (const kind of ['file', 'relative link', 'absent']) await t.test(kind, t => {
    const f = fixture(t, true);
    const credits = `${f.bin}/elpis-credits`;
    writeFileSync(`${f.old}/tools/elpis-claude/elpis-credits`, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    if (kind === 'file') writeFileSync(credits, 'custom launcher\n');
    if (kind === 'relative link') symlinkSync('custom launcher', credits);
    const result = f.run('credits');
    assert.equal(result.status, 0, result.stderr);
    if (kind !== 'file') assert.equal(readlinkSync(credits), `${f.bundle()}/tools/elpis-claude/elpis-credits`);
    execFileSync('bash', [`${f.bundle()}/rollback.sh`], { env: { ...process.env, HOME: f.home } });
    if (kind === 'file') {
      assert.ok(lstatSync(credits).isFile());
      assert.equal(readFileSync(credits, 'utf8'), 'custom launcher\n');
    } else if (kind === 'relative link') assert.equal(readlinkSync(credits), 'custom launcher');
    else assert.equal(lstatSync(credits, { throwIfNoEntry: false }), undefined);
  });
});

test('the live launcher is kept, with only its engine and bridge paths moved to the new bundle', (t) => {
  const f = fixture(t);
  // 21 Oct: the bundle's own wrapper copy was older than the live launcher and lacked its pinned TUI frontend.
  const live = readFileSync(`${f.bin}/elpis`, 'utf8').replace('direct() {', `BRIDGE_DIR="${f.old}/tools/elpis-claude"\nif [ "${'${1:-}'}" = --launcher-marker ]; then printf '%s\\n' "$BRIDGE_DIR"; exit 0; fi\ndirect() {`);
  writeFileSync(`${f.bin}/elpis`, live);
  const result = f.run('live');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(execFileSync(`${f.bin}/elpis`, ['--launcher-marker'], { encoding: 'utf8' }).trim(), `${f.bundle()}/tools/elpis-claude`);
  assert.equal(execFileSync(`${f.bin}/elpis`, [], { encoding: 'utf8' }).trim(), 'old-frontend');
});

test('engine-only installs preserve a frontend pin even when it shares the previous engine bundle', (t) => {
  const f = fixture(t);
  writeFileSync(`${f.bin}/elpis`, readFileSync(`${f.bin}/elpis`, 'utf8').replace(/^FRONTEND=.*$/m, `FRONTEND="${f.old}/elpis-next"`));
  const result = f.run('engine-only');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(execFileSync(`${f.bin}/elpis`, [], { encoding: 'utf8' }).trim(), 'old-engine');
  assert.equal(execFileSync(`${f.bin}/elpis`, ['--version'], { encoding: 'utf8' }).trim(), 'elpis 0.4.1');
});

test('explicit frontend installs move forward from legacy and new receipts, with exact rollback', (t) => {
  const f = fixture(t, true);
  const before = readFileSync(`${f.bin}/elpis`);
  const advance = () => f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '--allow-empty', '-qm', 'advance');
  advance();
  const first = f.run('--with-frontend', 'frontend-first');
  assert.equal(first.status, 0, first.stderr);
  const firstBundle = f.bundle();
  const firstWrapper = readFileSync(`${f.bin}/elpis`);
  assert.equal(execFileSync(`${f.bin}/elpis`, [], { encoding: 'utf8' }).trim(), 'elpis 0.4.1');
  assert.equal(JSON.parse(readFileSync(`${firstBundle}/source.json`, 'utf8')).source_head, f.git('rev-parse', 'HEAD').toString().trim());
  advance();
  const second = f.run('--with-frontend', 'frontend-second');
  assert.equal(second.status, 0, second.stderr);
  execFileSync('bash', [`${f.bundle()}/rollback.sh`], { env: { ...process.env, HOME: f.home } });
  assert.deepEqual(readFileSync(`${f.bin}/elpis`), firstWrapper);
  assert.equal(f.bundle(), firstBundle);
  assert.equal(execFileSync(`${f.bin}/elpis`, [], { encoding: 'utf8' }).trim(), 'elpis 0.4.1');
  execFileSync('bash', [`${firstBundle}/rollback.sh`], { env: { ...process.env, HOME: f.home } });
  assert.deepEqual(readFileSync(`${f.bin}/elpis`), before);
  assert.equal(readlinkSync(`${f.bin}/elpis-next`), `${f.old}/elpis-next`);
  assert.equal(execFileSync(`${f.bin}/elpis`, [], { encoding: 'utf8' }).trim(), 'old-frontend');
});

test('frontend promotion accepts preserved cherry-picks but refuses an omitted installed patch', async (t) => {
  for (const preserve of [true, false]) await t.test(preserve ? 'preserved' : 'omitted', (t) => {
    const f = fixture(t);
    writeFileSync(`${f.source}/codex-rs/prompts/fixture.md`, 'installed frontend fix\n');
    f.git('add', 'codex-rs/prompts/fixture.md');
    f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-qm', 'frontend fix');
    const installed = f.git('rev-parse', 'HEAD').toString().trim();
    writeFileSync(`${f.frontend}/verification.json`, JSON.stringify({ head: installed }));
    f.git('checkout', '--detach', f.head);
    writeFileSync(`${f.source}/tools/elpis-claude/runtime.mts`, 'new runtime\n');
    f.git('add', 'tools/elpis-claude/runtime.mts');
    f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-qm', 'runtime update');
    if (preserve) f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'cherry-pick', installed);
    const before = readFileSync(`${f.bin}/elpis`);
    const result = f.run('--with-frontend', 'cherry-pick');
    if (preserve) {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(execFileSync(`${f.bin}/elpis`, [], { encoding: 'utf8' }).trim(), 'elpis 0.4.1');
      execFileSync('bash', [`${f.bundle()}/rollback.sh`], { env: { ...process.env, HOME: f.home } });
    } else {
      assert.notEqual(result.status, 0, result.stdout);
    }
    assert.deepEqual(readFileSync(`${f.bin}/elpis`), before);
    assert.equal(readlinkSync(`${f.bin}/elpis-next`), `${f.old}/elpis-next`);
  });
});

test('frontend promotion refuses missing, malformed, unknown, and divergent source provenance before activation', async (t) => {
  for (const reason of ['missing', 'malformed', 'unknown', 'divergent', 'missing-head', 'shell-expression']) {
    await t.test(reason, (t) => {
      const f = fixture(t);
      const receipt = `${f.frontend}/verification.json`;
      if (reason === 'missing') execFileSync('gio', ['trash', receipt]);
      if (reason === 'malformed') writeFileSync(receipt, '{');
      if (reason === 'unknown') writeFileSync(receipt, JSON.stringify({ head: 'f'.repeat(40) }));
      if (reason === 'missing-head') writeFileSync(receipt, '{}');
      if (reason === 'divergent') {
        f.git('checkout', '--orphan', 'divergent');
        f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-qm', 'divergent');
        writeFileSync(receipt, JSON.stringify({ head: f.git('rev-parse', 'HEAD').toString().trim() }));
        f.git('checkout', '--detach', f.head);
      }
      const marker = `${f.home}/must-not-exist`;
      if (reason === 'shell-expression') writeFileSync(`${f.bin}/elpis`, readFileSync(`${f.bin}/elpis`, 'utf8').replace(/^FRONTEND=.*$/m, `FRONTEND=$(touch "${marker}")`));
      const before = readFileSync(`${f.bin}/elpis`);
      const result = f.run('--with-frontend', 'refused');
      assert.notEqual(result.status, 0, result.stdout);
      assert.deepEqual(readFileSync(`${f.bin}/elpis`), before);
      assert.equal(readlinkSync(`${f.bin}/elpis-next`), `${f.old}/elpis-next`);
      assert.ok(!existsSync(marker));
      assert.deepEqual(readdirSync(path.dirname(f.old)).sort(), ['frontend', 'old']);
    });
  }
});

test('a code-mode host built with the engine is preferred over the previous bundle\'s', (t) => {
  const f = fixture(t);
  writeFileSync(`${f.source}/codex-rs/target/release/codex-code-mode-host`, '#!/bin/sh\necho built-with-engine\n');
  chmodSync(`${f.source}/codex-rs/target/release/codex-code-mode-host`, 0o755);
  const result = f.run('host');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(`${f.bundle()}/package/bin/codex-code-mode-host`, 'utf8'), '#!/bin/sh\necho built-with-engine\n');
});

test('incomplete prerequisites fail before activation', (t) => {
  const f = fixture(t);
  execFileSync('gio', ['trash', `${f.old}/codex-resources/bwrap`]);
  const before = readFileSync(`${f.bin}/elpis`);
  const result = f.run('incomplete');
  assert.notEqual(result.status, 0);
  assert.deepEqual(readFileSync(`${f.bin}/elpis`), before);
  assert.equal(readlinkSync(`${f.bin}/elpis-next`), `${f.old}/elpis-next`);
});

test('the sandbox built with the engine is installed even when the old bundle lacks one', (t) => {
  const f = fixture(t, true);
  const resources = `${f.source}/codex-rs/target/release/codex-resources`;
  mkdirSync(resources);
  const sandbox = '#!/bin/sh\necho sandbox-built-with-engine\n';
  writeFileSync(`${resources}/bwrap`, sandbox, { mode: 0o755 });
  execFileSync('gio', ['trash', `${f.old}/codex-resources/bwrap`]);
  const result = f.run('sandbox');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(`${f.bundle()}/package/codex-resources/bwrap`, 'utf8'), sandbox);
});

test('invalid bundle names cannot escape the versions directory', (t) => {
  const f = fixture(t);
  const before = readFileSync(`${f.bin}/elpis`);
  assert.notEqual(f.run('../outside').status, 0);
  assert.deepEqual(readFileSync(`${f.bin}/elpis`), before);
  assert.equal(readlinkSync(`${f.bin}/elpis-next`), `${f.old}/elpis-next`);
});

test('source and install paths can contain spaces', (t) => {
  const f = fixture(t, true);
  const result = f.run('spaces');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(execFileSync(`${f.bin}/elpis`, ['--version'], { encoding: 'utf8' }).trim(), 'elpis 0.4.1');
});

// 13 Nov: no Rust build was allowed, so a fix to the bridge scripts alone had no supported install. --binaries-from takes
// the engine binaries from an installed version and the scripts from the checkout, and records both origins.
function snapshot(dir: string): string[] {
  return readdirSync(dir, { recursive: true }).map(String).sort().map((name) => {
    const file = path.join(dir, name);
    const stat = lstatSync(file);
    const body = stat.isSymbolicLink() ? `-> ${readlinkSync(file)}` : stat.isFile() ? readFileSync(file).toString('base64') : 'dir';
    return `${name} ${stat.mode} ${stat.mtimeMs} ${body}`;
  });
}

function reusedFixture(t: TestContext) {
  const f = fixture(t);
  const first = f.run('built');
  assert.equal(first.status, 0, first.stderr);
  const from = f.bundle();
  // The checkout moves on: new scripts, and a different engine in the cargo folder that must not be taken.
  writeFileSync(`${f.source}/tools/elpis-claude/runtime.mts`, 'export const fixed = true;\n');
  f.git('add', 'tools/elpis-claude/runtime.mts');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-qm', 'scripts only');
  writeFileSync(`${f.source}/codex-rs/target/release/codex`, '#!/bin/sh\nprintf "elpis 9.9.9\\n"\n');
  const versions = path.dirname(from);
  return { ...f, from, name: path.basename(from), versions, scriptsHead: f.git('rev-parse', 'HEAD').toString().trim() };
}

test('--binaries-from installs the checkout\'s scripts with an installed version\'s binaries and records both origins', (t) => {
  const f = reusedFixture(t);
  const before = snapshot(f.from);
  const result = f.run('--binaries-from', f.name, '--reason', 'no Rust build allowed tonight', 'scripts');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /skipped/);
  const bundle = f.bundle();
  assert.notEqual(bundle, f.from);
  for (const file of ['bin/codex', 'bin/codex-code-mode-host', 'codex-path/rg', 'codex-resources/bwrap']) {
    assert.deepEqual(readFileSync(`${bundle}/package/${file}`), readFileSync(`${f.from}/package/${file}`), file);
  }
  assert.equal(path.basename(bundle), `scripts-${path.basename(f.from).split('-').at(-1)}`);
  assert.equal(readFileSync(`${bundle}/tools/elpis-claude/runtime.mts`, 'utf8'), 'export const fixed = true;\n');
  assert.ok(existsSync(`${bundle}/tools/elpis-claude/node_modules`));
  const binaries = JSON.parse(readFileSync(`${f.from}/source.json`, 'utf8'));
  const record = JSON.parse(readFileSync(`${bundle}/source.json`, 'utf8'));
  assert.equal(record.source_head, binaries.source_head);
  assert.equal(record.source_head, f.head);
  assert.notEqual(record.source_head, f.scriptsHead);
  assert.equal(record.runtime_sha256, binaries.runtime_sha256);
  assert.deepEqual(record.binaries_from, { version: f.name, path: f.from, source_head: f.head, source_patch_sha256: binaries.source_patch_sha256 });
  assert.equal(record.scripts_head, f.scriptsHead);
  assert.equal(record.reason, 'no Rust build allowed tonight');
  assert.ok(record.skipped.length > 0);
  assert.deepEqual(snapshot(f.from), before, 'the source version is unchanged');
  assert.equal(execFileSync(`${f.bin}/elpis`, ['--version'], { encoding: 'utf8' }).trim(), 'elpis 0.4.1');
  execFileSync('bash', [`${bundle}/rollback.sh`], { env: { ...process.env, HOME: f.home } });
  assert.equal(f.bundle(), f.from);
});

test('--binaries-from refuses a missing version, a version without a binary, the version being written, and no reason', async (t) => {
  for (const reason of ['missing', 'no-binary', 'same-name', 'no-reason', 'with-frontend']) {
    await t.test(reason, (t) => {
      const f = reusedFixture(t);
      if (reason === 'no-binary') mkdirSync(`${f.versions}/empty/package/bin`, { recursive: true });
      const from = { missing: 'absent', 'no-binary': 'empty' }[reason] ?? f.name;
      // The binaries of `built-<sha>` installed as `built` would be written to `built-<sha>` itself.
      const name = reason === 'same-name' ? 'built' : 'refused';
      const args = reason === 'no-reason' ? ['--binaries-from', from, name]
        : [...(reason === 'with-frontend' ? ['--with-frontend'] : []), '--binaries-from', from, '--reason', 'test', name];
      const launcher = readFileSync(`${f.bin}/elpis`);
      const listing = readdirSync(f.versions).sort();
      const before = snapshot(f.from);
      const result = f.run(...args);
      assert.notEqual(result.status, 0, result.stdout);
      assert.match(result.stderr, { missing: /no installed version/, 'no-binary': /no engine binary/, 'same-name': /being written/, 'no-reason': /--reason/, 'with-frontend': /--with-frontend/ }[reason] as RegExp);
      assert.deepEqual(readFileSync(`${f.bin}/elpis`), launcher);
      assert.equal(f.bundle(), f.from);
      assert.deepEqual(readdirSync(f.versions).sort(), listing);
      assert.deepEqual(snapshot(f.from), before);
    });
  }
});

// 1 Nov: six engine bundles of 459 MB were never removed. An install trashes all but the newest five, the rollback
// bundle and any bundle the live launcher still names.
test('an install moves old engine bundles to the trash', (t) => {
  const f = fixture(t);
  const versions = path.dirname(f.old);
  const extra = Array.from({ length: 6 }, (_, i) => `extra-${i + 1}`);
  // Folder birth times are kernel ticks (about 4 ms) apart at best; a pause keeps the creation order visible.
  const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  for (const name of extra) { pause(); mkdirSync(path.join(versions, name)); }
  pause();
  const result = f.run('pruned');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(versions).sort(), ['extra-3', 'extra-4', 'extra-5', 'extra-6', 'frontend', 'old', path.basename(f.bundle())].sort());
});

test('pruning preserves a separate frontend needed only by rollback', t => {
  const f = fixture(t);
  for (let i = 0; i < 6; i++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    mkdirSync(path.join(path.dirname(f.old), `extra-${i}`));
  }
  const result = f.run('--with-frontend', 'promoted');
  assert.equal(result.status, 0, result.stderr);
  execFileSync('bash', [`${f.bundle()}/rollback.sh`], { env: { ...process.env, HOME: f.home } });
  assert.equal(execFileSync(`${f.bin}/elpis`, [], { encoding: 'utf8' }).trim(), 'old-frontend');
});

test('frontend-only selection routes interactive launches without replacing the engine, backend or local wrapper settings', (t) => {
  const f = fixture(t);
  const oldEngine = readlinkSync(f.bin+'/elpis-next');
  const wrapper = readFileSync(f.bin+'/elpis','utf8') + '\n# Local wrapper settings\n';
  writeFileSync(f.bin+'/elpis',wrapper);
  const result = f.run('--frontend-only','picker');
  assert.equal(result.status,0,result.stderr);
  const selected = readFileSync(f.bin+'/elpis','utf8');
  assert.notEqual(selected,wrapper);
  assert.equal(selected.replace(/^FRONTEND=.*$/m,'pin'),wrapper.replace(/^FRONTEND=.*$/m,'pin'));
  const frontend = selected.match(/^FRONTEND='(.*)'$/m)?.[1];
  assert.ok(frontend);
  assert.equal(readlinkSync(f.bin+'/elpis-next'),oldEngine);
  assert.equal(execFileSync(f.bin+'/elpis',[],{encoding:'utf8'}).trim(),'elpis 0.4.1');
  const dir = path.dirname(frontend);
  assert.ok(!existsSync(dir+'/tools/elpis-claude'));
  const rollback = () => spawnSync('bash',[dir+'/rollback.sh'],{env:{...process.env,HOME:f.home}});
  writeFileSync(f.bin+'/elpis', selected+'# later edit\n');
  assert.notEqual(rollback().status,0);
  assert.match(readFileSync(f.bin+'/elpis','utf8'),/later edit/);
  writeFileSync(f.bin+'/elpis', selected);
  assert.equal(rollback().status,0);
  assert.equal(readFileSync(f.bin+'/elpis','utf8'),wrapper);
  assert.equal(readlinkSync(f.bin+'/elpis-next'),oldEngine);
});

test('compiled bridge follows the chosen source through rollback and a later source-only install', t => {
  const f = fixture(t, true);
  const tool = path.join(path.dirname(installer), 'bridge-modules.mts');
  const bridge = path.join(f.source, 'tools/elpis-claude');
  const archive = path.join(f.home, 'modules.json');
  const shared = path.join(f.source, 'apps/elpis-desktop/bridge');
  mkdirSync(path.join(bridge, 'matilda'));
  copyFileSync(path.join(shared, 'matilda-goals.mts'), path.join(bridge, 'matilda/matilda-goals.mts'));
  copyFileSync(path.join(shared, 'router/executor/discovery.mts'), path.join(bridge, 'matilda/matilda-sessions.mts'));
  const entry = path.join(bridge, 'runtime.mts');
  writeFileSync(entry, "import { value } from './value.mts'; console.log(value);\n");
  writeFileSync(path.join(bridge, 'value.mts'), "export const value: string = 'compiled';\n");
  f.git('add', 'tools/elpis-claude/runtime.mts', 'tools/elpis-claude/value.mts');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-qm', 'with dependency');
  const rev = f.git('rev-parse', 'HEAD').toString().trim();
  execFileSync(process.execPath, [tool, 'build', bridge, archive, rev], { env: { ...process.env, CI: 'true' } });
  const sha = createHash('sha256').update(readFileSync(archive)).digest('hex');
  const start = () => execFileSync(process.execPath, [f.bundle() + '/tools/elpis-claude/runtime.mts'], { encoding: 'utf8' }).trim();
  const first = f.run('--bridge-modules', archive, sha, 'compiled');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(start(), 'compiled');
  const installed = f.bundle();
  assert.equal(f.run('--bridge-modules', archive, '0'.repeat(64), 'tampered').status, 1);
  writeFileSync(entry, "console.log('replacement');\n");
  assert.equal(f.run('--bridge-modules', archive, sha, 'stale').status, 1);
  assert.equal(f.bundle(), installed);
  const next = f.run('replacement');
  assert.equal(next.status, 0, next.stderr);
  assert.equal(start(), 'replacement');
  execFileSync('bash', [f.bundle() + '/rollback.sh'], { env: { ...process.env, HOME: f.home } });
  assert.equal(f.bundle(), installed);
  assert.equal(start(), 'compiled');
});
