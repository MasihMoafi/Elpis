import type { TestContext } from 'node:test';

type SettingsFile = { content: string; version: string; path: string };
type VisitPage = { getByRole(role: string, options?: { name: string; exact: boolean }): { click(): Promise<void> } };
type ShotPage = { screenshot(options: { path: string }): Promise<void> };
type Dialog = { dismiss(): Promise<void>; accept(): Promise<void> };

// CI renderer regression checks; real bridge acceptance: settings2.runtime.cts.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fixture } = require('./parity-fixture.cts');
const { openSettings } = require('./controls.cts');
const settings = { version: 'v1', main: {}, background: {}, smartPrune: { explicitOverride: {} }, memory: {}, write: { available: true } };
async function setup(t: TestContext, theme = 'light') {
  const files: Record<string, SettingsFile> = Object.fromEntries(['instructions', 'memory'].map(kind => [kind, { content: '', version: 'missing', path: kind === 'instructions' ? '/isolated/AGENTS.md' : '/isolated/memories/MEMORY.md' }]));
  let refuse = false;
  const routes: Record<string, (body?: { content: string }) => unknown> = { '/api/settings': () => settings, '/api/about': () => ({ version: '0.4.1', commit: '123456789abcdef', releaseNotes: 'https://github.com/MasihMoafi/Elpis/releases' }) };
  for (const kind of Object.keys(files)) routes[`/api/settings/files/${kind}`] = (body?: { content: string }) => {
    if (body && refuse) return { __http: 409, error: 'File changed elsewhere. Reload before saving.' };
    const file = files[kind];
    if (!file) throw new Error(`Unknown settings file: ${kind}`);
    if (body) files[kind] = { ...file, content: body.content, version: 'saved' };
    return files[kind];
  };
  const f = await fixture({ height: 1080, routes, storage: { 'elpis-theme': theme } });
  t.after(() => f.close());
  await openSettings(f.page);
  return { ...f, files, reject: () => { refuse = true; } };
}
async function visit(page: VisitPage, name: string) { await page.getByRole('tab', { name, exact: true }).click(); return page.getByRole('tabpanel'); }
async function shot(page: ShotPage, name: string) {
  if (!process.env.ELPIS_SETTINGS2_SHOTS) return;
  await fs.mkdir(process.env.ELPIS_SETTINGS2_SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(process.env.ELPIS_SETTINGS2_SHOTS, `${name}.png`) });
}
test('Appearance opens at the top after scrolling and finds corner styles by name or smooth edges', async (t: TestContext) => {
  const { page: p } = await setup(t, 'dark');
  await p.setViewportSize({ width: 1000, height: 520 });
  await visit(p, 'Keyboard shortcuts');
  await p.getByRole('button', { name: /^Turn off shortcut for / }).last().scrollIntoViewIfNeeded();
  await visit(p, 'Appearance');
  const panel = p.getByRole('tabpanel', { name: 'Appearance' });
  const corners = panel.getByRole('radiogroup', { name: 'Corner style' });
  const theme = panel.getByRole('radiogroup', { name: 'Theme', exact: true });
  for (const control of [theme, corners]) {
    assert.ok(await control.evaluate((element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }), 'Theme and Corner style are reachable without scrolling');
  }
  await shot(p, 'appearance-short-dark');
  await visit(p, 'General');
  const search = p.getByLabel('Search settings', { exact: true });
  for (const query of ['smooth edges', 'rounded', 'sharp', 'cut', 'corner style']) {
    await search.fill(query);
    await p.getByRole('tab', { name: 'Appearance', selected: true }).waitFor();
    await corners.waitFor();
    await theme.waitFor({ state: 'hidden' });
  }
  await search.fill('');
  await theme.waitFor();
  for (const name of ['Rounded', 'Sharp', 'Cut']) {
    const option = corners.getByRole('radio', { name, exact: true });
    await option.press('Space');
    await corners.getByRole('radio', { name, checked: true }).waitFor();
    await p.locator(`html[data-corners="${name.toLowerCase()}"]`).waitFor();
    const radii = await panel.evaluate((root: Element) => {
      const corners = (selector: string) => {
        const css = getComputedStyle(root.querySelector(selector)!);
        return [parseFloat(css.borderTopLeftRadius) > 0, parseFloat(css.borderTopRightRadius) > 0];
      };
      return [corners('.settings-rows'), corners('[role="combobox"]')];
    });
    for (const pair of radii) assert.deepEqual(pair, [name !== 'Sharp', name === 'Rounded'], name);
  }
});

for (const theme of ['light']) {
  test(`SETTINGS2: file editors preserve drafts, save both files, reject conflicts (${theme})`, async (t: TestContext) => {
    const f = await setup(t, theme), p = f.page;
    await visit(p, 'Personalization');
    try {
      for (const [kind, label] of [['instructions', 'Global instructions'], ['memory', 'Memory file']] as const) {
        const field = p.getByRole('textbox', { name: label, exact: true });
        await field.waitFor(); await field.fill(`# ${label}\nفارسی\n${'long '.repeat(500)}`);
        await visit(p, 'General'); await visit(p, 'Personalization');
        assert.match(await field.inputValue(), /فارسی/);
        await field.press('Control+s');
        await p.getByRole('status').filter({ hasText: `${label} saved.` }).waitFor();
        assert.match(f.files[kind]?.content, /فارسی/);
      }
      await p.reload(); await openSettings(p); await visit(p, 'Personalization');
      const field = p.getByRole('textbox', { name: 'Global instructions', exact: true });
      await p.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Global instructions"]')?.value.includes('فارسی'));
      assert.match(await field.inputValue(), /فارسی/);
      await field.fill('Unsent correction');
      p.once('dialog', (dialog: Dialog) => dialog.dismiss());
      await p.reload({ timeout: 1500 }).catch(() => {});
      assert.equal(await field.inputValue(), 'Unsent correction', 'reload cancellation keeps draft');
      p.once('dialog', (dialog: Dialog) => dialog.accept()); await p.reload();
      await openSettings(p); await visit(p, 'Personalization');
      await p.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Global instructions"]')?.value === 'Unsent correction');
      assert.equal(await field.inputValue(), 'Unsent correction', 'accepted reload restores journaled draft');
      f.reject(); await p.getByRole('button', { name: 'Save Global instructions', exact: true }).click();
      await p.getByRole('alert').filter({ hasText: 'File changed elsewhere' }).waitFor();
      assert.equal(await field.inputValue(), 'Unsent correction');
      p.once('dialog', (dialog: Dialog) => dialog.dismiss());
      await p.getByRole('button', { name: 'Reload Global instructions', exact: true }).click();
      assert.equal(await field.inputValue(), 'Unsent correction');
      await shot(p, `personalization-${theme}`);
    } catch (error) { await shot(p, `before-personalization-${theme}`); throw error; }
  });
  test(`SETTINGS2: interface/code size and corners apply across routes and reload (${theme})`, async (t: TestContext) => {
    const { page: p } = await setup(t, theme); await visit(p, 'Appearance');
    try {
      for (const label of ['Interface size', 'Code size']) await p.getByRole('radiogroup', { name: label, exact: true }).getByRole('radio', { name: 'Large', exact: true }).click();
      await p.getByRole('radiogroup', { name: 'Corner style', exact: true }).getByRole('radio', { name: 'Rounded', exact: true }).click();
      await p.reload(); await openSettings(p); await visit(p, 'Appearance');
      for (const label of ['Interface size', 'Code size']) assert.equal(await p.getByRole('radiogroup', { name: label, exact: true }).getByRole('radio', { name: 'Large', exact: true }).getAttribute('aria-checked'), 'true');
      assert.equal(await p.locator('html').getAttribute('data-corners'), 'rounded');
      await p.getByRole('radiogroup', { name: 'Corner style' }).getByRole('radio', { name: 'Rounded', checked: true }).waitFor();
      await visit(p, 'General');
      assert.equal(await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--code-size').trim()), '16px');
      assert.equal(await p.evaluate(() => getComputedStyle(document.documentElement).fontSize), '18px');
      await visit(p, 'Appearance'); await shot(p, `appearance-${theme}`);
    } catch (error) { await shot(p, `before-appearance-${theme}`); throw error; }
  });
  test(`SETTINGS2: sleep preference survives reload (${theme})`, async (t: TestContext) => {
    const { page: p } = await setup(t, theme); await visit(p, 'General');
    try {
      const control = p.getByRole('switch', { name: 'Prevent sleep while Elpis is working', exact: true });
      await control.click(); await p.reload(); await openSettings(p); await visit(p, 'General');
      assert.equal(await control.getAttribute('aria-checked'), 'true'); await shot(p, `general-${theme}`);
    } catch (error) { await shot(p, `before-general-${theme}`); throw error; }
  });
  test(`SETTINGS2: shortcuts filter actions, typed combinations, keypresses and no matches (${theme})`, async (t: TestContext) => {
    const { page: p } = await setup(t, theme); await visit(p, 'Keyboard shortcuts');
    try {
      const search = p.getByRole('textbox', { name: 'Search keyboard shortcuts', exact: true });
      const settingsRow = p.getByRole('tabpanel').locator('.settings-row-title').filter({ hasText: /^Settings$/ });
      await search.fill('Settings'); await settingsRow.waitFor();
      await search.fill('Ctrl+,'); await settingsRow.waitFor();
      await search.fill(''); await search.press('Control+Shift+p');
      assert.match(await search.inputValue(), /Ctrl\+Shift\+P/i);
      await search.fill('not-a-shortcut'); await p.getByText('No shortcuts match', { exact: false }).waitFor();
      await search.fill('Ctrl'); await shot(p, `shortcuts-${theme}`);
    } catch (error) { await shot(p, `before-shortcuts-${theme}`); throw error; }
  });
  test(`SETTINGS2: About shows installed identity, live updates, restart errors and notes (${theme})`, async (t: TestContext) => {
    const { page: p } = await setup(t, theme);
    await p.addInitScript(() => { if (!window.elpisDesktop) throw new Error('Desktop bridge missing'); Reflect.set(window.elpisDesktop, 'updates', { status: async () => ({ available: false, restarting: false, error: null }), subscribe: (callback: (state: { available: boolean; restarting: boolean; error: string | null }) => void) => { Reflect.set(window, '__update', callback); return () => {}; }, restart: async () => { throw Error('Wait for the voice call'); } }); });
    await p.reload(); await openSettings(p);
    try {
      await visit(p, 'About'); await p.getByText('0.4.1', { exact: true }).waitFor();
      await p.getByText('123456789abcdef', { exact: true }).waitFor();
      assert.match(await p.getByRole('link', { name: 'Release notes', exact: true }).getAttribute('href'), /releases/);
      await p.evaluate(() => Reflect.get(window, '__update')({ available: true, restarting: false, error: null }));
      await p.getByRole('tabpanel').getByRole('button', { name: 'Update ready · Restart', exact: true }).click();
      await p.getByRole('alert').filter({ hasText: 'Wait for the voice call' }).waitFor();
      await shot(p, `about-${theme}`);
    } catch (error) { await shot(p, `before-about-${theme}`); throw error; }
  });
}
