#!/usr/bin/env node
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lint, readConfig } from './ui-lint.generated.mjs';

const dir = dirname(dirname(fileURLToPath(import.meta.url)));
const config = await readConfig(dir);
if (!config) { console.error(`ui-check: no ui-check.json in ${dir}`); process.exit(2); }
const local: { rule: string; file: string; line: number; msg: string }[] = [];
// Theme sheets mix token definitions and ordinary screen styles. Check declarations
// even where shared lint allows the palette itself to contain literal colours.
function checkStyles(file: string, css: string) {
  const styles = css.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, part => part.replace(/[^\n]/g, ' '));
  const fixedSize = /(?<![\w-])font-size\s*:\s*(?!0+(?:\.0+)?[a-z])(?:\d*\.)?\d+(?:px|rem|pt)\b/gi;
  const literalColour = new RegExp(
    String.raw`(?<![\w-])(?:color|background(?:-color)?|border-color|outline-color|fill|stroke)\s*:\s*` +
    String.raw`(?:#[\da-f]{3,8}\b|(?:rgba?|hsla?|oklch|oklab|lch|lab)\(\s*[.\d]|(?:black|white)\b)`, 'gi',
  );
  function report(pattern: RegExp, rule: string, msg: string) {
    for (const match of styles.matchAll(pattern)) {
      const line = styles.slice(0, match.index).split('\n').length;
      local.push({ rule, file, line, msg });
    }
  }
  // The recurring failures both came from overrides in customization and small-screen rules.
  // Match the affected selector's own declarations, leaving nested menus and unrelated rows free to wrap.
  report(/\.composer-(?:controls|actions)\b[^{};]*\{[^{}]*?\bflex-(?:wrap|flow)\s*:[^;{}]*?\bwrap(?:-reverse)?\b/gi,
    'composer-row', 'keep the chat controls on one line and let fitChatControls collapse labels');
  report(/\.composer-actions\b[^{};]*\{[^{}]*?\bdisplay\s*:\s*contents\b/gi,
    'composer-actions', 'keep the action group intact so the last visible action stays on the right');
  report(fixedSize, 'font-size', 'use a shared text size such as var(--text-sm) so interface scaling applies');
  // Shorthand used to let a loading line silently replace the selected font.
  report(/(?<![\w-])font-family\s*:(?!\s*(?:var\(|inherit\b|revert\b))[^;{}]+/gi,
    'font-family', 'inherit the interface font or use a shared font token');
  report(/(?<![\w-])font\s*:\s*(?:(?:italic|normal|bold|[1-9]00)\s+)*(?:\d*\.)?\d+(?:px|rem|pt)\b(?![^;{}]*(?:var\(|\bemoji\b))/gi,
    'font-size', 'use the shared text scale and font tokens in font shorthand');
  if (config.themeFiles?.includes(file) || file.startsWith('components/ui/'))
    report(literalColour, 'R4', 'use a theme token in this declaration and define the colour on a custom property');
}

// The embedded report adapter is shipped as a public asset, outside app and components.
const adapter = 'public/trajectory-appearance.css';
if ((await stat(join(dir, adapter)).catch(() => null))?.isFile())
  checkStyles(adapter, await readFile(join(dir, adapter), 'utf8'));

// Older shared walkers treat an unreadable directory as empty. Fail before reporting a clean tree.
async function checkTree(folder: string) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const path = join(folder, entry.name);
    if (entry.isDirectory()) await checkTree(path);
    else if (entry.isFile() && /\.s?css$/.test(entry.name))
      checkStyles(relative(dir, path).replaceAll('\\', '/'), await readFile(path, 'utf8'));
  }
}
for (const src of config.src ?? ['src']) {
  const source = await stat(join(dir, src)).catch(() => null);
  if (!source?.isDirectory()) {
    console.error(`ui-check: cannot read source directory ${src}`);
    process.exit(2);
  }
  await checkTree(join(dir, src));
}
// The remaining visual exceptions describe rendered measurements. They may
// never excuse a hand-written control or another source violation.
const fresh = [...local, ...await lint(dir, config)].map(f => ({ ...f, where: `${f.file}:${f.line}` }));
if (!fresh.length) {
  console.log("ui-check: pass (no source findings)");
  process.exit(0);
}
console.log(`ui-check: ${fresh.length} violation(s) of the shared design rules`);
for (const f of fresh.sort((a, b) => a.rule.localeCompare(b.rule) || a.where.localeCompare(b.where))) console.log(`  ${f.rule}  ${f.where}  ${f.msg}`);
process.exit(1);
