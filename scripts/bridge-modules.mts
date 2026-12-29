// Build once on the worker. Resolve the same .mts paths to plain JavaScript in a staged install.
// No import rewriting, loader hooks, permission changes or dependency on the build directory.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';

const [action, directory, archive, revision, digest] = process.argv.slice(2);
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const generated = (file: string) => file.replace(/\.mts$/, '.elpis.mjs');
const files: string[] = [];
for (const part of ['', 'matilda']) {
  const parent = path.join(directory, part);
  if (part && !fs.existsSync(parent)) continue;
  assert.ok(fs.lstatSync(parent).isDirectory(), 'Expected a private module directory');
  for (const name of fs.readdirSync(parent).sort()) {
    // The standalone log scrubber compares its literal entry path with import.meta.url.
    if (!/^[\w-]+\.mts$/.test(name) || name === 'scrub-logs.mts' || name === 'probe.mts' || name.endsWith('-e2e.mts')) continue;
    const file = path.join(parent, name);
    if (action === 'clear') {
      // Only remove our own pairs in a newly copied staging directory. Never follow a link.
      if (fs.lstatSync(file).isSymbolicLink() && fs.readlinkSync(file) === generated(name)) {
        fs.unlinkSync(file);
        fs.unlinkSync(generated(file));
      }
    } else {
      assert.ok(fs.lstatSync(file).isFile(), 'Expected a regular module ' + name);
      files.push(path.join(part, name));
    }
  }
}
if (action === 'build') {
  assert.equal(process.env.CI, 'true', 'Build modules on the remote worker');
  const modules = files.map(name => {
    const source = fs.readFileSync(path.join(directory, name), 'utf8');
    return { name, source: sha(source), js: stripTypeScriptTypes(source) };
  });
  fs.writeFileSync(archive, JSON.stringify({ revision, modules }), { flag: 'wx' });
} else if (action === 'apply') {
  const bytes = fs.readFileSync(archive);
  assert.equal(sha(bytes), digest, 'Bridge archive checksum mismatch');
  const pack: { revision: string; modules: { name: string; source: string; js: string }[] } = JSON.parse(bytes);
  assert.equal(pack.revision, revision, 'Bridge archive revision mismatch');
  assert.deepEqual(pack.modules.map(item => item.name), files, 'Bridge archive file list mismatch');
  for (const { name, source, js } of pack.modules) {
    const file = path.join(directory, name);
    assert.equal(sha(fs.readFileSync(file)), source, 'Bridge source mismatch for ' + name);
    fs.writeFileSync(generated(file), js, { flag: 'wx' });
    fs.unlinkSync(file);
    fs.symlinkSync(path.basename(generated(file)), file);
  }
  console.log('Prepared', files.length, 'bridge modules from', revision, digest);
} else {
  assert.equal(action, 'clear');
}
