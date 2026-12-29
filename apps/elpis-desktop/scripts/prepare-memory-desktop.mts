// Stage the existing desktop file list in a disposable worker directory.
// Keep every module URL intact. Browser and schedule helpers use their own
// script names as part of the native transport contract.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { productionFiles } from '../desktop/package-files.mts';

assert.equal(process.env.CI, 'true');
const destination = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP!, 'desktop-js-'));
const formats: Record<string, string> = {};
for (const file of [...productionFiles, 'bridge/resources/elpis-desktop-tool']) {
  const target = path.join(destination, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (/\.[cm]?ts$/.test(file)) {
    formats[file] = file.endsWith('.cts') ? 'commonjs' : 'module';
    fs.writeFileSync(target, stripTypeScriptTypes(fs.readFileSync(file, 'utf8')), { flag: 'wx' });
  } else fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
}

// Use the sandbox's normal bundler once, including the browser locator.
const preloads: typeof import('../desktop/preload-path.cts') = createRequire(import.meta.url)('../desktop/preload-path.cts');
for (const name of preloads.preloadNames) {
  fs.copyFileSync(preloads.preloadPath(name), path.join(destination, 'desktop', name + '.cjs'));
}
for (const dir of ['out', 'node_modules']) fs.symlinkSync(path.resolve(dir), path.join(destination, dir), 'dir');
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
assert.equal(pkg.main, 'desktop/main.cts');
fs.writeFileSync(path.join(destination, 'package.json'), JSON.stringify({ ...pkg, main: 'start.cjs' }));
// Set a format only for the exact staged files. Dependencies, builtins,
// external scripts and dynamic runtime discovery retain their own loaders.
fs.writeFileSync(path.join(destination, 'start.cjs'), `
const { pathToFileURL } = require('node:url');
const { join } = require('node:path');
const { readFileSync } = require('node:fs');
const modules = new Map(Object.entries(${JSON.stringify(formats)}).map(([file, format]) =>
  [pathToFileURL(join(__dirname, file)).href, format]));
require('node:module').registerHooks({
  load(url, context, next) {
    const format = modules.get(url);
    return format ? { shortCircuit: true, format, source: readFileSync(new URL(url), 'utf8') } : next(url, context);
  }
});
require('./desktop/main.cts');
`);
fs.appendFileSync(process.env.GITHUB_ENV!, 'ELPIS_MEMORY_COMPILED_DESKTOP=' + destination + '\n');
