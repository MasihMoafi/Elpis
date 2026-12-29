// Verify the same self-contained modules used by the local engine installer.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';

const scratch = process.env.RUNNER_TEMP!;
const root = fs.mkdtempSync(path.join(scratch, 'bridge-js-'));
const source = path.resolve('../../tools/elpis-claude');
const output = path.join(root, 'tools/elpis-claude');
fs.mkdirSync(path.join(output, 'matilda'), { recursive: true });
fs.cpSync(source, output, { recursive: true, filter: file => path.basename(file) !== 'node_modules' });
fs.symlinkSync(path.join(source, 'node_modules'), path.join(output, 'node_modules'), 'dir');
fs.symlinkSync(path.resolve('../../codex-rs'), path.join(root, 'codex-rs'), 'dir');
fs.symlinkSync(path.resolve('..'), path.join(root, 'apps'), 'dir');
fs.copyFileSync('bridge/matilda-goals.mts', path.join(output, 'matilda/matilda-goals.mts'));
fs.copyFileSync('bridge/router/executor/discovery.mts', path.join(output, 'matilda/matilda-sessions.mts'));
const archive = path.join(scratch, 'bridge-modules.json');
const args = ['../../scripts/bridge-modules.mts', 'build', output, archive, process.env.GITHUB_SHA!];
execFileSync(process.execPath, args, { stdio: 'inherit' });
const digest = createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
args[1] = 'apply';
execFileSync(process.execPath, [...args, digest], { stdio: 'inherit' });
fs.appendFileSync(process.env.GITHUB_ENV!, 'ELPIS_MEMORY_COMPILED_BRIDGE=' + path.join(output, 'acp-bridge.mts') + '\n');
