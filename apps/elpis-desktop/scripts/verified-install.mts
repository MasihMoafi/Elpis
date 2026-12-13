// A successful hosted launch is useful only for the exact archive, source, Node and engine being selected.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';

const repository = 'MasihMoafi/Elpis';
const workflow = '.github/workflows/verified-desktop-install.yml';
const artifactName = 'launched-desktop-linux-x64';

type Run = {
  status?: string; conclusion?: string; path?: string; head_sha?: string;
  event?: string; head_repository?: { full_name?: string };
};
type Artifact = { name: string; expired: boolean; digest: string };
export function approvedDigest(run: Run, artifacts: Artifact[], toolCommit: string) {
  assert(run.status === 'completed' && run.conclusion === 'success', 'Remote package launch did not pass');
  assert(run.path === workflow && run.head_sha === toolCommit && run.head_repository?.full_name === repository,
    'No successful package launch from this installer revision');
  assert(run.event === 'push' || run.event === 'workflow_dispatch', 'Unexpected workflow event');
  const matches = artifacts.filter(a => a.name === artifactName && !a.expired);
  assert(matches.length === 1 && /^sha256:[0-9a-f]{64}$/.test(matches[0]!.digest), 'Missing unique launched package digest');
  return matches[0]!.digest;
}
export function checkPackage(proof: {source?: string; engine?: string; node?: string}, commit: string, engine: string, archive: string, expected: string) {
  assert.equal(archive, expected, 'Archive differs from the remotely launched package');
  assert.equal(proof.source, commit, 'Package tested a different Desktop commit');
  assert.equal(proof.engine, engine, 'Package tested a different engine');
  assert.equal(proof.node, process.version, 'Package tested a different Node runtime');
}
async function sha256(file: string) {
  const hash = createHash('sha256'); for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
type Selection = { runId: string; archive: string; toolCommit: string; commit: string; engine: string; destination: string };
export async function unpackRemoteInstall({runId, archive, toolCommit, commit, engine, destination}: Selection) {
  assert(process.platform === 'linux' && process.arch === 'x64', 'This package is for Linux x86-64');
  assert(/^[1-9][0-9]*$/.test(runId), 'Expected a GitHub Actions run number');
  const api = (suffix: string) => JSON.parse(execFileSync('gh', ['api', `repos/${repository}/actions/runs/${runId}${suffix}`], {encoding:'utf8'}));
  const digest = approvedDigest(api(''), api('/artifacts').artifacts, toolCommit);
  const actual = 'sha256:' + await sha256(archive);
  assert.equal(actual, digest, 'Downloaded archive does not match GitHub');
  const proof = JSON.parse(execFileSync('unzip',['-p',archive,'proof.json'],{encoding:'utf8',maxBuffer:4096}));
  checkPackage(proof, commit, await sha256(engine), actual, digest);
  execFileSync('python3',[fileURLToPath(new URL('./unpack-verified-package.py',import.meta.url)),archive,destination],{stdio:'inherit'});
}
