#!/usr/bin/env node
// install-desktop.mts NAME [--release] [--local-out] [--rollback]: packages this commit as
// ~/.local/lib/elpis-desktop/versions/NAME-<commit> and points ~/.local/bin/elpis-app at it, with nothing uncommitted.
// Or: install-desktop.mts NAME --remote-package RUN ARTIFACT.zip SOURCE_CHECKOUT
// This selects the exact package launched on the remote worker without opening a workstation window.
// The renderer and the generated bridge files come from the build GitHub Actions made of exactly this commit
// (scripts/actions-build.mts; push the commit to a build/* branch first), so nothing is built here (Masih: "Please
// don't do builds locally"). --local-out installs the out/ already in this checkout instead, which must be that same
// build, fetched earlier with actions-build.mts. --actions, the old name of the default, is still accepted. A release
// also needs the full test gate's pass on exactly this commit. It links the installed Electron runtime rather than
// copying it and prints the command that rolls back.
// The UI receipt must match both the downloaded renderer and its packaged copy before selecting the installation.
// An install only moves forward: the commit must contain the selected installation's commit (21 October: an install
// built from an older branch dropped about fifty installed fixes). --rollback skips that check when Masih asks for one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { records, requirePass } from './gate-guards.mts';
import { assertSourceCommit, verifyPackagedSources, verifyRendererReceipt } from './renderer-artifact-gate.mts';
import { downloadBuild, placeResources, verifiedDesktopRun } from './actions-build.mts';
import { durableSourceCheckout } from '../bridge/improve-source.mts';
import { pruneVersions } from '../../../scripts/prune-versions.mts';

const installerRoot = fileURLToPath(new URL('../', import.meta.url));
const remote = process.argv[3] === '--remote-package';
const root = remote && process.argv[6] ? path.join(fs.realpathSync(process.argv[6]), 'apps/elpis-desktop') : installerRoot;
const git = (args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const missingCommit = 'The selected installation records no source commit, so this install could drop its fixes; integrate it first.';
const name = process.argv[2], release = process.argv.includes('--release'), localOut = process.argv.includes('--local-out'), rollback = process.argv.includes('--rollback');

/** Local installation metadata, derived from Git rather than the disposable checkout used to build/install. */
export async function recordSourceCheckout(cwd: string, destination: string) {
  const source = await durableSourceCheckout(cwd);
  if (!source) throw new Error('Cannot locate the durable Elpis source checkout for this installation.');
  fs.writeFileSync(path.join(destination, 'source.json'), JSON.stringify(source), { mode: 0o600, flag: 'wx' });
}

/** The commit an installation was built from: the renderer's recorded commit, else the NAME-<commit> suffix of its folder. */
export function installationCommit(version: string) {
  try { const recorded = fs.readFileSync(path.join(version, 'app/out/.commit'), 'utf8').trim(); if (/^[0-9a-f]{40}$/.test(recorded)) return recorded; }
  catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
  return path.basename(version).match(/-([0-9a-f]{9,40})$/)?.[1] ?? null;
}

/** Refuses a commit that lacks the selected installation's commit, so installing never drops installed fixes. */
export function assertMovesForward(cwd: string, installed: string | null, commit: string) {
  if (!installed) throw new Error(missingCommit);
  try { execFileSync('git', ['merge-base', '--is-ancestor', installed, commit], { cwd, stdio: 'ignore' }); }
  catch { throw new Error(`${commit.slice(0, 9)} does not contain the installed ${installed.slice(0, 9)}; installing it would drop installed fixes. Integrate onto the installed line first.`); }
}

/** A local install packages `out/` as it is, so it must have been built from the commit being installed (28 Oct: three
 * installs shipped the renderer of an older build, because `out/` was not rebuilt after a checkout). */
export function assertRendererCommit(root: string, commit: string) {
  let built = '';
  try { built = fs.readFileSync(path.join(root, 'out/.commit'), 'utf8').trim(); } catch { /* no record */ }
  if (built !== commit) throw new Error(`out/ was built from ${built ? built.slice(0, 9) : 'an unrecorded commit'}, not ${commit.slice(0, 9)}: install GitHub's build of it (without --local-out), or fetch that build with scripts/actions-build.mts.`);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) try {
  if (!/^[\w.-]+$/.test(name ?? '')) throw new Error('usage: node scripts/install-desktop.mts NAME [--release] [--local-out] [--rollback]');
  if (git(['status', '--porcelain', '--untracked-files=no'])) throw new Error('There are uncommitted changes; commit them and run the full gate first.');
  const commit = git(['rev-parse', 'HEAD']);
  if (release) await requirePass(records, commit);
  const link = path.join(os.homedir(), '.local/bin/elpis-app');
  const previous = fs.readlinkSync(link);
  if (remote && process.argv.length !== 7) throw new Error('Expected NAME --remote-package RUN ARTIFACT.zip SOURCE_CHECKOUT');
  if (!rollback) {
    const installed = installationCommit(path.dirname(fs.realpathSync(link)));
    assertMovesForward(root, installed, commit);
  }
  const electron = path.join(path.dirname(fs.realpathSync(link)), 'runtime/electron');
  const destination = path.join(os.homedir(), '.local/lib/elpis-desktop/versions', `${name}-${commit.slice(0, 9)}`);
  if (fs.existsSync(destination)) throw new Error(`${destination} already exists.`);
  const engineLink = path.join(os.homedir(), '.local/bin/elpis-next');
  const testedEngine = remote ? fs.realpathSync(engineLink) : undefined;
  if (remote) {
    // All checks operate on an unselected private staging folder. No app is run locally.
    const toolCommit = execFileSync('git',['rev-parse','HEAD'],{cwd:installerRoot,encoding:'utf8'}).trim();
    assertSourceCommit(installerRoot, toolCommit);
    assertSourceCommit(root, commit);
    verifiedDesktopRun(commit, root);
    const scratch = fs.mkdtempSync(path.join(path.dirname(destination), '.pending-'));
    const candidate = path.join(scratch, 'package');
    try {
      await (await import('./verified-install.mts')).unpackRemoteInstall({
        runId: process.argv[4]!, archive: fs.realpathSync(process.argv[5]!), toolCommit, commit, engine: testedEngine!, destination: candidate,
      });
      if (installationCommit(candidate) !== commit) throw new Error('Launched renderer records a different source commit');
      await verifyRendererReceipt({ root, out: path.join(candidate, 'app/out'), commit });
      await verifyPackagedSources({ root, destination: candidate, commit });
      await recordSourceCheckout(root, candidate);
      if (fs.existsSync(destination)) throw new Error('Version directory already exists');
      fs.renameSync(candidate, destination);
    } finally { fs.rmSync(scratch, {recursive:true,force:true}); }
  } else {
    let build: Awaited<ReturnType<typeof downloadBuild>> | undefined;
    if (localOut) { verifiedDesktopRun(commit, root); assertRendererCommit(root, commit); await verifyRendererReceipt({ root, commit }); }
    else { build = await downloadBuild(commit); placeResources(build.resources, root); }
    try {
      assertSourceCommit(root, commit);
      execFileSync(process.execPath, ['desktop/package.mts', '--source', '.', '--destination', destination, '--link-runtime',
        '--electron-dist', electron, '--ws-directory', 'node_modules/ws', ...(build ? ['--out-directory', build.out] : [])], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
    } finally { if (build) fs.rmSync(build.folder, { recursive: true, force: true }); }
    await verifyRendererReceipt({ root, out: path.join(destination, 'app/out'), commit });
    await verifyPackagedSources({ root, destination, commit });
    await recordSourceCheckout(root, destination);
    // The package must open, with its own launcher, before `elpis-app` points at it (22 Oct: two installs shipped one Elpis could not open).
    // ELPIS_SKIP_LAUNCH_CHECK is set only by the installer's own tests, whose packages are not real apps.
    if (!process.env.ELPIS_SKIP_LAUNCH_CHECK) {
      try { await (await import('./smoke-launch.mts')).smokeLaunch(destination); }
      catch (error) { execFileSync('gio', ['trash', destination]); throw new Error(`The new package does not open, so nothing was switched.\n${error instanceof Error ? error.message : String(error)}`); }
    }
  }
  if (fs.readlinkSync(link) !== previous || (testedEngine && fs.realpathSync(engineLink) !== testedEngine)) throw new Error('Selection changed during installation; the launcher was not switched');
  const staged = `${link}.new-${process.pid}`;
  fs.symlinkSync(path.join(destination, 'launch'), staged);
  assertSourceCommit(root, commit);
  fs.renameSync(staged, link);
  console.log(`Installed ${commit.slice(0, 9)} as ${destination}.\nRoll back: ln -sfn ${previous} ${link}`);
  // Old versions go to the trash: the newest five stay, with this one and the rollback (1 Nov: 74 versions, 2.4 GB).
  try {
    const trashed = pruneVersions(path.dirname(destination), { keep: [destination, path.resolve(path.dirname(link), previous)] });
    if (trashed.length) console.log(`Moved ${trashed.length} old version${trashed.length === 1 ? '' : 's'} to the trash.`);
  } catch (error) { console.error(`install-desktop: could not move old versions to the trash: ${error instanceof Error ? error.message : String(error)}`); }
} catch (error) {
  console.error(`install-desktop: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
