// Render the shared option list without a desktop build, including the status shown by mentions.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('@typescript/typescript6');
const { Script } = require('node:vm');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { JSDOM } = require('jsdom');

test('mention results and loading or error text share one positioned popup', () => {
  const source = fs.readFileSync(path.join(__dirname, '../components/slash-menu.tsx'), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const module = { exports: {} as { OptionList: unknown } };
  const localRequire = (name: string) => name === '@/lib/slash' ? {} : require(name);
  new Script(compiled).runInNewContext({ require: localRequire, module, exports: module.exports });
  const html = renderToStaticMarkup(React.createElement(module.exports.OptionList, {
    id: 'mention-menu', label: 'Mentions', status: 'Some integrations could not be loaded.',
    options: [{ key: '0', name: 'writer', description: 'Skill' }], active: 0,
    onHover() {}, onPick() {}, kind: true,
  }));
  const document = new JSDOM(html).window.document;
  assert.equal(document.querySelectorAll('.slash-menu').length, 1);
  const popup = document.querySelector('.slash-menu');
  assert.equal(popup?.querySelector('[role=status]')?.textContent, 'Some integrations could not be loaded.');
  assert.equal(popup?.querySelector('[role=listbox] [role=option]')?.textContent, 'writerSkill');
});
