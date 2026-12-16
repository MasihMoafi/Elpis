import test from 'node:test';
import assert from 'node:assert/strict';
import { MONO, SANS, codeFontProblem, readingStyle } from '../lib/reading.ts';

const defaults = { transcriptSize: 'm', transcriptWidth: 's', interfaceFont: 'sans', codeFont: '' };

test('SETTINGS2 interface and code sizes have independent steps and reject obsolete choices', () => {
  assert.deepEqual(['s', 'm', 'l'].map(interfaceSize => readingStyle({ interfaceSize })['--interface-size']), ['14px', '16px', '18px']);
  assert.deepEqual(['s', 'm', 'l'].map(codeSize => readingStyle({ codeSize })['--code-size']), ['12px', '13px', '16px']);
  assert.equal(readingStyle({ interfaceSize: 'giant', codeSize: false })['--interface-size'], '16px');
});

test('the defaults are today’s look: 14px transcript, 740px columns, the sans stack, the mono stack', () => {
  assert.deepEqual(readingStyle(defaults), { '--interface-size': '16px', '--code-size': '13px', '--transcript-size': '14px', '--transcript-width': '740px', '--settings-content-width': '860px', '--ui-font': SANS, '--chat-font': SANS, '--mono': MONO });
  assert.match(SANS, /^Inter, system-ui/);
  assert.match(MONO, /^"JetBrains Mono".*monospace$/);
});

test('text size and standard width choices keep their original values', () => {
  assert.deepEqual(['s', 'm', 'l'].map(transcriptSize => readingStyle({ ...defaults, transcriptSize })['--transcript-size']), ['13px', '14px', '16px']);
  assert.deepEqual(['s', 'm', 'l'].map(transcriptWidth => readingStyle({ ...defaults, transcriptWidth })['--transcript-width']), ['740px', '900px', '1100px']);
});

test('custom chat and Settings widths are independent and reset to the saved preset and page default', () => {
  const widths = (transcriptWidthPx: unknown, settingsWidthPx: unknown) => {
    const style = readingStyle({ transcriptWidth: 'l', transcriptWidthPx, settingsWidthPx });
    return [style['--transcript-width'], style['--settings-content-width']];
  };
  assert.deepEqual(widths(480, 1600), ['480px', '1600px']);
  assert.deepEqual(widths(820, -1), ['820px', '100%']);
  assert.deepEqual(widths(-1, 720), ['100%', '720px']);
  assert.deepEqual(widths(0, 0), ['1100px', '860px']);
  assert.deepEqual(widths(0, 540), ['1100px', '540px']);
  assert.equal(readingStyle({ transcriptWidth: 'compact' })['--transcript-width'], '600px');
  for (const invalid of [-2, 470, 481, 490.1, 1610, '600', null, NaN, Infinity])
    assert.deepEqual(widths(invalid, invalid), ['1100px', '860px']);
});

test('a code font goes first, quoted, before the usual monospace fonts', () => {
  assert.equal(readingStyle({ ...defaults, codeFont: 'DejaVu Sans Mono' })['--mono'], `"DejaVu Sans Mono", ${MONO}`);
  assert.equal(readingStyle({ ...defaults, codeFont: '  Fira_Code 2.1-Retina  ' })['--mono'], `"Fira_Code 2.1-Retina", ${MONO}`, 'trimmed');
});

test('a code font name is one family name: letters, digits, spaces, - _ . and at most 80 characters', () => {
  for (const name of ['', 'Iosevka', 'JetBrains Mono NL', 'Fira_Code 2.1-Retina', 'Убунту Моно', 'x'.repeat(80)]) assert.equal(codeFontProblem(name), null, name);
  for (const name of ['Mono; color: red', '"Quoted"', 'A, monospace', 'url(x)', 'x'.repeat(81)]) assert.ok(codeFontProblem(name), name);
  assert.equal(codeFontProblem('a,b'), 'Use one font name: letters, digits, spaces, hyphens, underscores and dots.');
  assert.equal(codeFontProblem('x'.repeat(81)), 'Use 80 characters or fewer.');
  assert.equal(readingStyle({ ...defaults, codeFont: 'Mono; color: red' })['--mono'], MONO, 'a refused name is never applied');
});

test('unknown stored values fall back to the defaults', () => {
  assert.deepEqual(readingStyle({ transcriptSize: 'xl', transcriptWidth: 7, interfaceFont: 'comic', codeFont: null }), readingStyle(defaults));
});

test('chat follows the interface unless overridden and keeps the code font independent', () => {
  const style = (chatFont: unknown) => readingStyle({ interfaceFont: 'serif', codeFont: 'Custom Mono', chatFont });
  const serif = style('default')['--ui-font'];
  assert.notEqual(serif, SANS);
  for (const choice of ['default', 'serif', 'bad', '__proto__', null, ['mono']]) assert.equal(style(choice)['--chat-font'], serif);
  assert.equal(style('sans')['--chat-font'], SANS);
  assert.match(style('system')['--chat-font'], /^system-ui/);
  assert.equal(style('mono')['--chat-font'], MONO);
  assert.equal(style('mono')['--mono'], `"Custom Mono", ${MONO}`);
  assert.equal(style('sans')['--ui-font'], serif);
});

test('local fonts are quoted, validated and independent of built-in and code choices', () => {
  const local = { interfaceFont: 'custom', interfaceFontName: '  Vazirmatn  ' };
  const expected = '"Vazirmatn", ' + SANS;
  assert.equal(readingStyle(local)['--ui-font'], expected);
  assert.equal(readingStyle(local)['--chat-font'], expected);
  for (const chatFontName of ['"Quoted"', 'x'.repeat(81), '', null, 'url(x)']) {
    assert.equal(readingStyle({ ...local, chatFont: 'custom', chatFontName })['--chat-font'], expected);
  }
  const separate = readingStyle({ ...local, chatFont: 'custom', chatFontName: 'فونت فارسی' });
  assert.equal(separate['--chat-font'], '"فونت فارسی", ' + SANS);
  assert.equal(separate['--mono'], MONO);
  assert.equal(readingStyle({ ...local, interfaceFont: 'mono' })['--ui-font'], MONO);
  assert.match(readingStyle({ ...local, interfaceFont: 'system' })['--ui-font'], /^system-ui/);
});
