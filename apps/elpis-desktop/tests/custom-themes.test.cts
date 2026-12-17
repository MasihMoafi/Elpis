// User-authored themes run through the actual Appearance controls and shared renderer tokens.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { openSettings, leaveSettings, chooseOption } = require('./controls.cts');

type Locator = { click(): Promise<void>; press(key: string): Promise<void> };
type Page = {
  getByRole(role: string, options: { name: string; exact: boolean }): Locator;
  getByLabel(label: string, options: { exact: boolean }): Locator;
  keyboard: { type(value: string): Promise<void> };
  evaluate<T>(fn: (name: string) => T, name: string): Promise<T>;
  waitForFunction(fn: (args: { name: string; value: string }) => boolean, args: { name: string; value: string }): Promise<void>;
};
async function appearance(page: Page) {
  await openSettings(page);
  await page.getByRole('tab', { name: 'Appearance', exact: true }).click();
  return page.getByRole('tabpanel', { name: 'Appearance', exact: true });
}

const token = (page: Page, name: string) => page.evaluate(name => getComputedStyle(document.documentElement).getPropertyValue(name).trim(), name);
const waitToken = (page: Page, name: string, value: string) => page.waitForFunction(({ name, value }) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() === value, { name, value });

async function typeValue(page: Page, label: string, value: string) {
  const input = page.getByLabel(label, { exact: true });
  await input.click();
  await input.press('Control+A');
  await page.keyboard.type(value);
}

test('custom palettes can author light and dark colours, switch, and persist', async (t: import('node:test').TestContext) => {
  const usageLimit = { limitId: 'critical', limitName: 'ChatGPT', planType: null, primary: { usedPercent: 97, windowDurationMins: 300, resetsAt: null }, secondary: null, reached: null };
  const f = await fixture({ routes: { '/api/providers': () => ({
    openai: { auth: { state: 'signedIn' }, usage: [usageLimit], usageError: null },
    claude: { state: 'notConnected', models: [], usage: [] }, gemini: { state: 'notConnected', models: [], usage: [] }, openrouter: [],
  }) } }), { page } = f; t.after(f.close);
  await f.open('chat-a');
  await appearance(page);
  assert.equal(await token(page, '--destructive'), '#b5102e');
  await page.getByRole('radiogroup', { name: 'Theme', exact: true }).getByRole('radio', { name: 'Dark', exact: true }).click();
  await waitToken(page, '--destructive', '#ff2147');
  assert.equal(await token(page, '--destructive'), '#ff2147');
  await page.getByRole('radiogroup', { name: 'Theme', exact: true }).getByRole('radio', { name: 'Light', exact: true }).click();
  await waitToken(page, '--destructive', '#b5102e');

  await page.getByRole('button', { name: 'Create theme', exact: true }).click();
  const palette = page.getByLabel('Theme palette', { exact: true });
  const customId = await palette.getAttribute('data-value');
  assert.ok(customId && customId !== 'elpis');

  const colors: [string, string][] = [
    ['Light Background hex', '#f4e2e6'], ['Light Text hex', '#252524'], ['Light Muted text hex', '#636361'],
    ['Light Surface hex', '#fff9fa'], ['Light Sidebar hex', '#eee1e5'], ['Light Accent hex', '#9c1732'],
    ['Light Accent text hex', '#ffffff'], ['Light Critical red hex', '#a10e2b'], ['Light Warning hex', '#76680a'],
    ['Light Success hex', '#16703f'], ['Light Context hex', '#66760f'],
    ['Dark Background hex', '#171018'], ['Dark Text hex', '#e6e0d3'], ['Dark Muted text hex', '#9c9587'],
    ['Dark Surface hex', '#211821'], ['Dark Sidebar hex', '#100c12'], ['Dark Accent hex', '#ff5577'],
    ['Dark Accent text hex', '#0a0b0d'], ['Dark Critical red hex', '#ff1744'], ['Dark Warning hex', '#f2c26b'],
    ['Dark Success hex', '#5fd3a0'], ['Dark Context hex', '#cfd46e'],
  ];
  await typeValue(page, 'Theme name', 'Crimson Lab');
  for (const [label, value] of colors) await typeValue(page, label, value);
  await page.getByRole('button', { name: 'Save theme', exact: true }).click();
  await waitToken(page, '--canvas', '#f4e2e6');

  for (const [name, value] of [['--canvas', '#f4e2e6'], ['--foreground', '#252524'], ['--muted-foreground', '#636361'],
    ['--card', '#fff9fa'], ['--composer', '#fff9fa'], ['--sidebar', '#eee1e5'], ['--accent-light', '#9c1732'],
    ['--primary-foreground', '#ffffff'], ['--destructive', '#a10e2b'], ['--warning', '#76680a'], ['--success', '#16703f'], ['--context', '#66760f']] as [string, string][])
    assert.equal(await token(page, name), value, `light ${name}`);
  await leaveSettings(page);
  const criticalBar = page.locator('.usage-summary .usage-row.critical i');
  await criticalBar.waitFor();
  assert.match(await criticalBar.evaluate((element: Element) => getComputedStyle(element).backgroundImage), /rgb\(161, 14, 43\)/);
  await openSettings(page);
  await page.getByRole('tab', { name: 'Appearance', exact: true }).click();
  await page.getByRole('radiogroup', { name: 'Theme', exact: true }).getByRole('radio', { name: 'Dark', exact: true }).click();
  await waitToken(page, '--canvas', '#171018');
  for (const [name, value] of [['--canvas', '#171018'], ['--foreground', '#e6e0d3'], ['--muted-foreground', '#9c9587'],
    ['--card', '#211821'], ['--composer', '#211821'], ['--sidebar', '#100c12'], ['--accent-dark', '#ff5577'],
    ['--primary-foreground', '#0a0b0d'], ['--destructive', '#ff1744'], ['--warning', '#f2c26b'], ['--success', '#5fd3a0'], ['--context', '#cfd46e']] as [string, string][])
    assert.equal(await token(page, name), value, `dark ${name}`);
  await leaveSettings(page);
  assert.match(await criticalBar.evaluate((element: Element) => getComputedStyle(element).backgroundImage), /rgb\(255, 23, 68\)/);
  await openSettings(page);
  await page.getByRole('tab', { name: 'Appearance', exact: true }).click();

  await page.reload();
  await appearance(page);
  assert.equal(await page.getByLabel('Theme palette', { exact: true }).getAttribute('data-value'), customId);
  await waitToken(page, '--canvas', '#171018');
  assert.equal(await token(page, '--canvas'), '#171018');
  assert.equal(await page.getByLabel('Theme name', { exact: true }).inputValue(), 'Crimson Lab');

  await chooseOption(page.getByLabel('Theme palette', { exact: true }), 'elpis');
  await waitToken(page, '--canvas', '#0a0b0d');
  assert.equal(await token(page, '--canvas'), '#0a0b0d');
  await chooseOption(page.getByLabel('Theme palette', { exact: true }), customId);
  await page.getByRole('button', { name: 'Delete theme', exact: true }).click();
  await page.getByRole('alertdialog', { name: 'Delete “Crimson Lab”?' }).getByRole('button', { name: 'Delete', exact: true }).click();
  assert.equal(await page.getByLabel('Theme palette', { exact: true }).getAttribute('data-value'), 'elpis');
  assert.equal(await token(page, '--canvas'), '#0a0b0d');
  assert.deepEqual(f.errors, []);
});


test('built-in palettes change both modes, persist, and can be copied without editing the original', async (t: import('node:test').TestContext) => {
  const f = await fixture(), { page } = f; t.after(f.close);
  await f.open('chat-a');
  for (const mode of ['Light', 'Dark']) {
    await appearance(page);
    await page.getByRole('radiogroup', { name: 'Theme', exact: true }).getByRole('radio', { name: mode, exact: true }).click();
    const backgrounds = new Set();
    const paletteEdges = new Set<number>();
    const presets = ['palette-graphite', 'palette-linen', 'palette-spruce', 'palette-paper', 'palette-midnight', 'palette-plum'];
    for (const id of presets) {
      await chooseOption(page.getByLabel('Theme palette', { exact: true }), id);
      await page.waitForFunction((id: string) => document.documentElement.dataset.customPalette === id, id);
      const palette = page.getByLabel('Theme palette', { exact: true });
      paletteEdges.add(await palette.evaluate((node: HTMLElement) => Math.round(node.getBoundingClientRect().right)));
      const background = await token(page, '--canvas'); backgrounds.add(background);
      assert.notEqual(await token(page, '--foreground'), background, `${mode}/${id}: text differs from its ground`);
      assert.equal(await page.getByLabel('Theme name', { exact: true }).count(), 0, 'built-in palettes do not expose a mutable editor');
    }
    assert.equal(paletteEdges.size, 1, 'the palette control stays in place across different names');
    assert.equal(backgrounds.size, presets.length, `${mode}: every preset has its own canvas`);
    await page.reload(); await f.composer.waitFor(); await appearance(page);
    assert.equal(await page.getByLabel('Theme palette', { exact: true }).getAttribute('data-value'), 'palette-plum');
  }
  await page.getByRole('radiogroup', { name: 'Theme', exact: true }).getByRole('radio', { name: 'Light', exact: true }).click();
  const original = await token(page, '--canvas');
  await page.getByRole('button', { name: 'Create theme', exact: true }).click();
  assert.ok((await page.getByLabel('Theme palette', { exact: true }).getAttribute('data-value')).startsWith('theme-'));
  assert.equal(await page.getByLabel('Light Background hex', { exact: true }).inputValue(), original, 'a copy starts from the selected preset');
  await typeValue(page, 'Light Background hex', '#f0f0f0');
  await page.getByRole('button', { name: 'Save theme', exact: true }).click();
  await chooseOption(page.getByLabel('Theme palette', { exact: true }), 'palette-plum');
  await waitToken(page, '--canvas', original);
  assert.deepEqual(f.errors, []);
});

test('narrow Appearance keeps the palette picker aligned when a long custom name replaces a preset', async (t: import('node:test').TestContext) => {
  const f = await fixture(), { page } = f; t.after(f.close);
  await f.open('chat-a');
  await appearance(page);
  const palette = page.getByLabel('Theme palette', { exact: true });
  await page.getByRole('button', { name: 'Create theme', exact: true }).click();
  const customId = await palette.getAttribute('data-value');
  assert.ok(customId?.startsWith('theme-'));
  for (const width of [780, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const fits = await page.getByLabel('Light Background picker', { exact: true }).evaluate((picker: HTMLInputElement) => {
      const field = picker.closest('label')!;
      const swatch = picker.getBoundingClientRect();
      const hex = field.querySelector('[aria-label="Light Background hex"]')!.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(field.querySelector('span')!);
      return [...text.getClientRects()].every(line => line.right <= swatch.left || line.bottom <= swatch.top)
        && swatch.right <= hex.left && hex.right <= field.getBoundingClientRect().right + 1 && hex.right <= innerWidth;
    });
    assert.ok(fits, `${width}px: Background, its colour swatch and the hex field stay separate`);
  }
  const name = 'Evening studio with extra warm contrast';
  await typeValue(page, 'Theme name', name);
  await page.getByRole('switch', { name: 'Colorful', exact: true }).click();
  assert.equal(await page.getByLabel('Theme name', { exact: true }).inputValue(), name, 'another preference keeps the unsaved name');
  await page.getByRole('button', { name: 'Save theme', exact: true }).click();
  await chooseOption(palette, 'elpis');

  const edges = (label: string) => page.getByLabel(label, { exact: true }).evaluate((node: HTMLElement) => {
    const { left, right } = node.getBoundingClientRect();
    return [Math.round(left), Math.round(right)];
  });
  for (const width of [400, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const expected = await edges('Interface font');
    assert.ok(expected[0] >= 0 && expected[0] < expected[1] && expected[1] <= width);
    assert.deepEqual(await edges('Chat font'), expected);
    assert.deepEqual(await edges('Theme palette'), expected, 'default palette lines up with font choices');
    for (const id of ['palette-paper', customId, 'elpis']) {
      await chooseOption(palette, id);
      assert.equal(await palette.getAttribute('data-value'), id);
      if (id === customId) assert.equal(await palette.innerText(), name);
      assert.deepEqual(await edges('Theme palette'), expected, `${width}px / ${id}: both edges stay put`);
    }
  }
  assert.deepEqual(f.errors, []);
});
