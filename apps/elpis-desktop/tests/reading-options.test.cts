import type { Page as BrowserPage } from 'playwright-core';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { fixture } = require('./parity-fixture.cts');
const { openSettings, leaveSettings, chooseOption, captureReview } = require('./controls.cts');

const PREFERENCES = 'elpis-preferences-v1';
type ReadingProperty = "fontFamily" | "fontSize" | "maxWidth";
type Locator = {
  first(): Locator;
  evaluate<T>(fn: (element: Element) => T): Promise<T>;
  evaluate<T>(fn: (element: Element, name: ReadingProperty) => T, name: ReadingProperty): Promise<T>;
  locator(selector: string): Locator;
  innerText(): Promise<string>;
  allInnerTexts(): Promise<string[]>;
  getByRole(role: string, options?: { name: string; exact?: boolean }): Locator;
  getByText(text: string, options?: { exact?: boolean }): Locator;
  click(): Promise<void>;
  waitFor(): Promise<void>;
  inputValue(): Promise<string>;
  fill(value: string): Promise<void>;
  press(key: string): Promise<void>;
  count(): Promise<number>;
};
type Page = { locator(selector: string): Locator; getByRole(role: string, options: { name: string; exact?: boolean }): Locator; evaluate<T>(fn: (key: string) => T, key: string): Promise<T> };
const style = (locator: Locator, property: ReadingProperty) => locator.first().evaluate((element, name) => getComputedStyle(element)[name], property);
const reply = (page: Page) => page.locator('.message.agent .markdown p').first();
const prompt = (page: Page) => page.locator('.chat-content .user-turn .message.user > .message-body').first();
async function appearance(page: Page) {
  await openSettings(page);
  await page.getByRole('tab', { name: 'Appearance', exact: true }).click();
  return page.getByRole('tabpanel', { name: 'Appearance' });
}
const checked = (group: Locator) => group.locator('[role="radio"][aria-checked="true"]').innerText();
const saved = (page: Page) => page.evaluate(key => JSON.parse(localStorage.getItem(key) || '{}'), PREFERENCES);
async function eventually(check: () => Promise<void>, ms = 4000) {
  const deadline = Date.now() + ms;
  for (;;) { try { return await check(); } catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 50)); } }
}

test('Appearance offers the reading options; Large and Wide change the transcript and its columns and survive a reload', async () => {
  const f = await fixture({ width: 1440, height: 900 }), { page } = f;
  try {
    await f.open('chat-a');
    const before = { text: await style(reply(page), 'fontSize'), prompt: await style(prompt(page), 'fontSize'), column: await style(page.locator('.chat-content'), 'maxWidth'), composer: await style(page.locator('.composer'), 'maxWidth'), box: await style(page.locator('.composer textarea'), 'fontSize'), sidebar: await style(page.locator('aside.sidebar .thread-title'), 'fontFamily') };
    assert.deepEqual([before.text, before.prompt, before.box, before.column, before.composer], ['14px', '14px', '14px', '740px', '740px'], 'the defaults are today’s look');
    assert.match(before.sidebar, /^Inter, system-ui/);
    const settings = await appearance(page);
    const size = settings.getByRole('radiogroup', { name: 'Transcript text size' }), width = settings.getByRole('radiogroup', { name: 'Transcript width' });
    assert.deepEqual(await size.getByRole('radio').allInnerTexts(), ['Small', 'Medium', 'Large']);
    assert.deepEqual(await width.getByRole('radio').allInnerTexts(), ['Compact', 'Narrow', 'Medium', 'Wide']);
    assert.deepEqual([await checked(size), await checked(width)], ['Medium', 'Narrow']);
    for (const text of [
      'Applies to messages and drafts.',
      'Messages and the composer use up to 740px.',
      'Settings pages use up to 860px.',
      'Monospace font for code, diffs and terminals.',
    ]) await settings.getByText(text, { exact: true }).waitFor();
    assert.equal(await settings.getByRole('textbox', { name: 'Code font' }).inputValue(), '');
    await size.getByRole('radio', { name: 'Large' }).click();
    await width.getByRole('radio', { name: 'Wide' }).click();
    const stored = await saved(page); assert.equal(stored.transcriptSize, 'l'); assert.equal(stored.transcriptWidth, 'l');
    await leaveSettings(page);
    await eventually(async () => assert.equal(await style(reply(page), 'fontSize'), '16px'));
    assert.equal(await style(prompt(page), 'fontSize'), '16px', 'your messages too');
    assert.equal(await style(page.locator('.chat-content'), 'maxWidth'), '1100px');
    assert.equal(await style(page.locator('.composer'), 'maxWidth'), '1100px', 'the composer column follows');
    assert.equal(await style(page.locator('.composer textarea'), 'fontSize'), '16px', 'drafts match sent messages at Large');
    assert.match(await style(page.locator('aside.sidebar .thread-title'), 'fontFamily'), /^Inter/);
    await page.locator('aside.sidebar .thread-row').first().click({ button: 'right' });
    assert.match(await style(page.getByRole('menu'), 'fontFamily'), /^Inter/, 'menus use the same interface font');
    await page.keyboard.press('Escape');
    await page.reload();
    await f.open('chat-a');
    assert.equal(await style(reply(page), 'fontSize'), '16px', 'after a reload');
    assert.equal(await style(page.locator('.chat-content'), 'maxWidth'), '1100px');
    const again = await appearance(page);
    assert.deepEqual([await checked(again.getByRole('radiogroup', { name: 'Transcript text size' })), await checked(again.getByRole('radiogroup', { name: 'Transcript width' }))], ['Large', 'Wide']);
    await again.getByRole('radiogroup', { name: 'Transcript text size' }).getByRole('radio', { name: 'Small' }).click();
    await again.getByRole('radiogroup', { name: 'Transcript width' }).getByRole('radio', { name: 'Medium' }).click();
    await leaveSettings(page);
    for (const text of [reply(page), prompt(page), f.composer]) assert.equal(await style(text, 'fontSize'), '13px');
    assert.equal(await style(page.locator('.chat-content'), 'maxWidth'), '900px');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Appearance exposes both width sliders immediately and keeps them usable in a small window', async () => {
  const f = await fixture({ width: 1280, height: 800 });
  const page: BrowserPage = f.page;
  try {
    await f.open('chat-a');
    await openSettings(page, 'Appearance');
    const panel = page.getByRole('tabpanel', { name: 'Appearance', exact: true });
    const scroll = page.locator('.settings-page');
    const widths = ['Chat width', 'Settings width'].map(name => {
      const slider = page.getByRole('slider', { name, exact: true });
      const track = panel.locator('[data-slot="slider"]').filter({ has: slider }).locator('[data-slot="slider-control"]');
      const number = panel.getByRole('spinbutton', { name: `${name} in pixels`, exact: true });
      return { name, slider, track, number };
    });
    for (const { name, track, number } of widths) {
      for (const target of [panel.getByText(name, { exact: true }), track, number]) {
        assert.ok(await target.evaluate(node => {
          const box = node.getBoundingClientRect();
          return box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth &&
            node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        }), `${name} is visible and unobstructed without scrolling`);
      }
    }
    assert.equal(await scroll.evaluate(node => node.scrollTop), 0);
    await captureReview(page, 'appearance-widths-desktop');
    for (const { track, number } of widths) {
      const before = Number(await number.inputValue());
      const box = await track.boundingBox();
      if (!box) throw Error('Missing slider track');
      await page.mouse.click(box.x + box.width * 0.75, box.y + box.height / 2);
      await eventually(async () => assert.ok(Number(await number.inputValue()) > before));
    }
    await page.setViewportSize({ width: 545, height: 436 });
    for (const { name, track, slider, number } of widths) {
      await track.scrollIntoViewIfNeeded();
      assert.ok(await track.evaluate(node => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && [0.1, 0.9].every(fraction =>
          node.contains(document.elementFromPoint(box.x + box.width * fraction, box.y + box.height / 2)));
      }), `${name} track can be reached at both ends`);
      const before = Number(await number.inputValue());
      await slider.press('ArrowLeft');
      await eventually(async () => assert.equal(Number(await number.inputValue()), before - 10));
      assert.ok(await scroll.evaluate(node => node.scrollWidth <= node.clientWidth), 'no horizontal scrolling');
      assert.ok(await number.evaluate(node => {
        const row = node.closest('.settings-width-controls');
        if (!row) return false;
        const bounds = row.getBoundingClientRect();
        return [...row.querySelectorAll('input[type="number"], button')].every(control => {
          const box = control.getBoundingClientRect();
          return box.width > 0 && box.left >= bounds.left - 0.5 && box.right <= bounds.right + 0.5;
        });
      }), `${name} field and buttons stay inside their row`);
      await captureReview(page, `appearance-widths-small-${name.split(' ')[0]?.toLowerCase()}`);
    }
    assert.ok(await scroll.evaluate(node => node.scrollTop > 0), 'the small window scrolls to the lower slider');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Settings and transcript widths persist and reset independently', async () => {
  const f = await fixture({ width: 2200, height: 980 }), { page } = f;
  try {
    await f.open('chat-a');
    const measure = (locator: Locator) => locator.evaluate(node => node.getBoundingClientRect().width);
    const columns = () => Promise.all([measure(page.locator('.chat-content')), measure(page.locator('.composer'))]);
    assert.deepEqual(await columns(), [740, 740]);
    const panel = await appearance(page);
    const checkPanel = (width: number) => eventually(async () => assert.equal(await measure(panel), width));
    const settings = panel.getByRole('slider', { name: 'Settings width', exact: true });
    const chat = panel.getByRole('spinbutton', { name: 'Chat width in pixels', exact: true });
    await checkPanel(860);
    await chat.fill('970');
    await chat.press('Enter');
    await checkPanel(860);
    await settings.press('ArrowRight');
    await checkPanel(870);
    await leaveSettings(page);
    assert.deepEqual(await columns(), [970, 970]);
    await page.reload();
    await f.open('chat-a');
    assert.deepEqual(await columns(), [970, 970]);
    await appearance(page);
    await checkPanel(870);
    assert.equal(await chat.inputValue(), '970');
    await panel.getByRole('button', { name: 'Reset chat width' }).click();
    await checkPanel(870);
    await leaveSettings(page);
    assert.deepEqual(await columns(), [740, 740]);
    await appearance(page);
    await panel.getByRole('button', { name: 'Use full chat width' }).click();
    const pixels = panel.getByRole('spinbutton', { name: 'Settings width in pixels', exact: true });
    await pixels.fill('480');
    await panel.getByRole('button', { name: 'Use full settings width' }).click();
    await eventually(async () => assert.ok(await measure(panel) > 1600));
    await pixels.fill('600');
    await panel.getByRole('button', { name: 'Reset settings width' }).click();
    await checkPanel(860);
    await leaveSettings(page);
    const [messages, composer] = await columns();
    assert.ok(messages > 1600 && composer > 1600);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('chat and interface fonts preview immediately, survive reload and reset independently', async () => {
  const f = await fixture({ width: 1280, height: 900 }), { page } = f;
  try {
    await f.open('chat-a');
    const font = (locator: Locator) => style(locator, 'fontFamily');
    const sidebar = page.locator('aside.sidebar .thread-title');
    const code = page.locator('.chat-content code');
    const original = await font(reply(page)), originalCode = await font(code);
    await openSettings(page);
    await page.getByLabel('Search settings', { exact: true }).fill('font');
    await page.getByRole('tab', { name: 'Appearance', exact: true }).click();
    const ui = page.getByRole('combobox', { name: 'Interface font' });
    const chat = page.getByRole('combobox', { name: 'Chat font' });
    const preview = page.getByText('Messages and the text you type.', { exact: true });
    await ui.press('Enter');
    await page.waitForFunction(() => Boolean(document.activeElement?.closest('[role=listbox]')));
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await eventually(async () => assert.match(await font(preview), /, serif$/));
    const serif = await font(preview);
    await chooseOption(chat, 'system');
    await eventually(async () => assert.match(await font(preview), /^system-ui/));
    await captureReview(page, 'appearance-fonts');
    await leaveSettings(page);
    const checkFonts = async () => {
      for (const text of [reply(page), prompt(page), f.composer]) assert.match(await font(text), /^system-ui/);
      assert.equal(await font(sidebar), serif);
      assert.equal(await font(page.locator('aside.sidebar .section-count')), serif);
      assert.equal(await font(code), originalCode);
    };
    await checkFonts();
    await page.reload();
    await f.open('chat-a');
    await checkFonts();
    await appearance(page);
    await chooseOption(chat, 'default');
    assert.equal(await font(preview), serif);
    await chooseOption(ui, 'mono');
    await eventually(async () => assert.equal(await font(preview), originalCode));
    await chooseOption(chat, 'custom');
    const custom = page.getByRole('textbox', { name: 'Chat font name' });
    await custom.fill('Font; color: red');
    await custom.press('Enter');
    await page.getByText(/Use one font name/).waitFor();
    assert.equal((await saved(page)).chatFont, 'default');
    await custom.fill('DejaVu Sans');
    await custom.press('Enter');
    await eventually(async () => assert.match(await font(preview), /^"DejaVu Sans", Inter/));
    await page.reload();
    await f.open('chat-a');
    assert.match(await font(reply(page)), /^"DejaVu Sans", Inter/);
    assert.equal(await font(sidebar), originalCode);
    await appearance(page);
    await chooseOption(chat, 'default');
    await chooseOption(ui, 'sans');
    await leaveSettings(page);
    assert.equal(await font(reply(page)), original);
    assert.equal(await font(sidebar), original);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Code font: a saved name leads code, diffs and the terminal, open or new; a wrong name is refused; Reset restores the default', async () => {
  const f = await fixture({ width: 1440, height: 900 }), { page } = f;
  try {
    await f.open('chat-a');
    await page.keyboard.press('Control+Backquote');
    const rows = page.locator('.terminal-body .xterm-rows');
    await rows.waitFor();
    assert.match(await style(rows, 'fontFamily'), /^"JetBrains Mono"/);
    let settings = await appearance(page);
    const field = settings.getByRole('textbox', { name: 'Code font' });
    await field.fill('Mono; color: red');
    await settings.getByRole('button', { name: 'Save code font' }).click();
    await settings.getByText('Use one font name: letters, digits, spaces, hyphens, underscores and dots.').waitFor();
    assert.equal((await saved(page)).codeFont ?? '', '', 'a refused name is not saved');
    await field.fill('DejaVu Sans Mono');
    await field.press('Enter');
    await eventually(async () => assert.equal((await saved(page)).codeFont, 'DejaVu Sans Mono'));
    assert.equal(await settings.getByRole('alert').count(), 0);
    await leaveSettings(page);
    assert.match(await style(page.locator('.chat-content code').first(), 'fontFamily'), /^"DejaVu Sans Mono", "JetBrains Mono"/, 'code in replies');
    await eventually(async () => assert.match(await style(rows, 'fontFamily'), /^"DejaVu Sans Mono"/, 'the open terminal follows'));
    await page.keyboard.press('Control+Backquote');
    await page.keyboard.press('Control+Backquote');
    await rows.waitFor();
    assert.match(await style(rows, 'fontFamily'), /^"DejaVu Sans Mono"/);
    settings = await appearance(page);
    await settings.getByRole('button', { name: 'Reset code font' }).click();
    await eventually(async () => assert.equal((await saved(page)).codeFont, ''));
    assert.equal(await settings.getByRole('textbox', { name: 'Code font' }).inputValue(), '');
    await leaveSettings(page);
    assert.match(await style(page.locator('.chat-content code').first(), 'fontFamily'), /^"JetBrains Mono"/);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a missing chat font falls back to Inter and remains selectable after switching away and reloading', async () => {
  const name = 'Unavailable Fixture Family';
  const f = await fixture({
    width: 1024, height: 768,
    storage: { [PREFERENCES]: JSON.stringify({ chatFont: 'custom', chatFontName: name }) },
  });
  const { page } = f;
  try {
    await f.open('chat-a');
    const fallback = await style(page.locator('aside.sidebar .thread-title'), 'fontFamily');
    const family = await style(reply(page), 'fontFamily');
    assert.equal(family, `"${name}", ${fallback}`);
    const chat = page.getByRole('combobox', { name: 'Chat font', exact: true });
    await appearance(page);
    assert.equal(await chat.innerText(), name);
    await chooseOption(chat, 'custom');
    const editor = page.getByRole('textbox', { name: 'Chat font name' });
    assert.equal(await editor.inputValue(), name);
    await editor.fill('Discard this draft');
    await editor.press('Escape');
    await eventually(async () => assert.equal(await chat.evaluate((node: Element) => node === document.activeElement), true));
    await chooseOption(chat, 'system');
    await eventually(async () => assert.equal((await saved(page)).chatFont, 'system'));
    await page.reload();
    await f.open('chat-a');
    assert.match(await style(reply(page), 'fontFamily'), /^system-ui/);
    await appearance(page);
    await chooseOption(chat, { label: name });
    await leaveSettings(page);
    await eventually(async () => assert.equal(await style(reply(page), 'fontFamily'), family));
    assert.equal(await style(page.locator('aside.sidebar .thread-title'), 'fontFamily'), fallback);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Desktop typography follows the same preferences in Quick Entry, screenshot cards and the workspace', async () => {
  const { preloadPath } = require('../desktop/preload-path.cts');
  const { readFileSync } = require('node:fs');
  const { pathToFileURL } = require('node:url');
  const path = require('node:path');
  const { windowType } = require('../desktop/preferences.cts');
  const prefs = { interfaceFont: 'serif', interfaceSize: 's', chatFont: 'system', transcriptSize: 's' };
  const store = { read: () => ({ [PREFERENCES]: JSON.stringify(prefs) }) };
  const f = await fixture({ storage: store.read(), width: 1376, height: 776, deviceScaleFactor: 1.8 });
  const page: BrowserPage = f.page;
  try {
    await f.open('chat-a');
    const popup = async (name: string, width: number, height: number) => {
      const window = await page.context().browser()!.newPage({ deviceScaleFactor: 1.8 });
      await window.setViewportSize({ width, height });
      const script = readFileSync(preloadPath(name + '-preload'), 'utf8');
      await window.addInitScript({ content: `
        const listeners = {};
        window.notify = (channel, state) => listeners[channel]({}, state);
        (function(require){${script}\n})(() => ({
          contextBridge: { exposeInMainWorld: (name, value) => window[name] = value },
          ipcRenderer: { on: (name, action) => listeners[name] = action, send: () => {} }
        }));` });
      await window.goto(pathToFileURL(path.resolve(__dirname, '../desktop/' + name + '.html')).href);
      return window;
    };
    const quick = await popup('quick-entry', 606, 470);
    const shot = await popup('screenshot-popup', 292, 224);
    const text = quick.locator('textarea'), hint = shot.locator('.label');
    const sample = (target: import('playwright-core').Locator) => target.first().evaluate(el => {
      const { fontSize, fontFamily } = getComputedStyle(el);
      return { fontFamily, fontSize };
    });
    const show = async () => {
      for (const [win, name] of [[quick, 'quick-entry'], [shot, 'screenshot-popup']] as const)
        await win.evaluate(({ name, type }) => {
          (window as Window & { notify?: (channel: string, state: object) => void }).notify?.('elpis:' + name + ':show',
            { type, image: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48"><rect width="64" height="48" fill="teal"/></svg>' });
        }, { name, type: windowType(store) });
      await shot.locator('.shot.in').waitFor();
    };
    await show();
    await text.fill('Pick up the draft tomorrow');
    await captureReview(quick, 'quick-small');
    await captureReview(shot, 'thumbnail-small');
    const before = [await sample(text), await sample(hint)];
    const expected = [await sample(page.locator('.composer textarea')), await sample(page.locator('body'))];
    assert.match(expected[1]!.fontFamily, /serif$/);
    assert.deepEqual(before, expected, 'floating windows must follow the correct chat and interface roles');
    Object.assign(prefs, { interfaceFont: 'sans', interfaceSize: 'l', chatFont: 'default', transcriptSize: 'l' });
    await show();
    assert.equal(await text.inputValue(), 'Pick up the draft tomorrow');
    assert.match((await sample(text)).fontFamily, /^Inter/);
    assert.equal((await sample(text)).fontSize, '16px');
    assert.equal((await sample(hint)).fontSize, '14.625px');
    assert.ok(await hint.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
    await captureReview(shot, 'thumbnail-large');
    await captureReview(quick, 'quick-large');
  } finally { await f.close(); }
});
