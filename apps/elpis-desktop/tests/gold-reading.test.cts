import type { Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { openSettings, leaveSettings, chooseOption, chooseTheme } = require('./controls.cts');
const { contextRoutes } = require('./context-files-fixture.cts');

function rgb(color: string): [number, number, number] {
  const match = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
  assert.ok(match, `Expected an opaque colour, got ${color}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function luminance(color: string) {
  const linear = (channel: number) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  const [r, g, b] = rgb(color);
  return 0.2126 * linear(r / 255) + 0.7152 * linear(g / 255) + 0.0722 * linear(b / 255);
}

function contrast(first: string, second: string) {
  const a = luminance(first), b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

async function sendColors(page: Page) {
  return page.getByRole('button', { name: 'Send message', exact: true }).evaluate(async button => {
    await Promise.all(button.getAnimations().map(animation => animation.finished));
    const arrow = button.querySelector('svg');
    if (!arrow) throw Error('Send arrow missing');
    return { fill: getComputedStyle(button).backgroundColor, ink: getComputedStyle(arrow).color };
  });
}

async function checkLinkContrast(page: Page) {
  const link = page.getByRole('link', { name: 'the guide', exact: true });
  await link.hover();
  const [ink, canvas] = await link.evaluate(node => [
    getComputedStyle(node).color,
    getComputedStyle(document.body).backgroundColor,
  ] as const);
  assert.ok(contrast(ink, canvas) >= 4.5, `Hovered link ${ink} on ${canvas}`);
}

async function checkContextPaint(page: Page, included = false) {
  await page.locator('.composer .context-ring').click();
  const popup = page.getByRole('dialog', { name: 'Context window usage' });
  const memory = popup.getByRole('switch', { name: 'Include MEMORY.md', checked: included });
  await memory.waitFor();
  await memory.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await memory.evaluate(async node => { await Promise.all(node.getAnimations().map(anim => anim.finished)); });
  const { labels, surface, switches, focus } = await popup.evaluate(panel => {
    const ctx = document.createElement('canvas').getContext('2d')!;
    // Sample the painted colour, including transparency and theme colour mixes.
    const paint = (node: Element, overlay?: string) => {
      ctx.clearRect(0, 0, 1, 1);
      const fills = overlay ? [overlay] : [];
      for (let layer: Element | null = node; layer; layer = layer.parentElement) fills.push(getComputedStyle(layer).backgroundColor);
      for (const fill of fills.reverse()) {
        ctx.fillStyle = fill;
        ctx.fillRect(0, 0, 1, 1);
      }
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      return `rgb(${r}, ${g}, ${b})`;
    };
    const labels = [...panel.querySelectorAll('.context-files-heading, .context-file-state')].map(node => getComputedStyle(node).color);
    const switches = [...panel.querySelectorAll('.context-files [role="switch"]:not([data-disabled])')].map(track => ({
      on: track.getAttribute('aria-checked') === 'true',
      fill: paint(track), thumb: paint(track.querySelector('[data-slot="switch-thumb"]')!),
    }));
    const focused = panel.querySelector('[role="switch"]:focus-visible');
    const outline = focused && getComputedStyle(focused);
    const focus = outline && outline.outlineStyle !== 'none' ? paint(panel, outline.outlineColor) : null;
    return { labels, switches, surface: paint(panel), focus };
  });
  assert.ok(labels.length && switches.some(item => item.on) && switches.some(item => item.on === included));
  for (const { on, fill, thumb } of switches) {
    assert.ok(contrast(fill, thumb) >= 3, `Switch thumb ${thumb} on ${fill}`);
    if (!on) assert.ok(contrast(fill, surface) >= 3, `Off switch ${fill} on ${surface}`);
  }
  for (const ink of labels) assert.ok(contrast(ink, surface) >= 4.5, `Context label ${ink} on ${surface}`);
  assert.ok(focus, 'Keyboard focus must remain visible on the switch');
  assert.ok(contrast(focus, surface) >= 3, `Switch focus ${focus} on ${surface}`);
  await page.keyboard.press('Escape');
}

test('Context switches and file labels are readable with amber and Gold', async t => {
  const f = await fixture({ colorScheme: 'light', routes: contextRoutes() }), page: Page = f.page;
  t.after(f.close);
  await f.open('chat-a');
  await checkContextPaint(page);
  await openSettings(page, 'Appearance');
  await chooseOption(page.getByLabel('Theme palette', { exact: true }), 'palette-gold');
  await leaveSettings(page);
  await checkContextPaint(page);
  await chooseTheme(page, 'dark');
  await checkContextPaint(page);
  assert.deepEqual(f.errors, []);
});

test('System contrast keeps each switch visible and keyboard changes stay readable', async t => {
  const f = await fixture({ routes: contextRoutes() }), page: Page = f.page;
  t.after(f.close);
  await f.open('chat-a');
  await f.composer.fill('Unsent draft');
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ forcedColors: 'active', colorScheme, reducedMotion: 'reduce' });
    const on = colorScheme === 'light';
    await checkContextPaint(page, !on);
    await page.locator('.composer .context-ring').press('Enter');
    const popup = page.getByRole('dialog', { name: 'Context window usage' });
    const memory = popup.getByRole('switch', { name: 'Include MEMORY.md', exact: true });
    await memory.press('Space');
    await popup.getByRole('switch', { name: 'Include MEMORY.md', checked: on, disabled: false }).waitFor();
    const fixed = popup.getByRole('switch', { disabled: true }).first();
    const paints = await fixed.evaluate(node => [
      getComputedStyle(node).backgroundColor, getComputedStyle(node.querySelector('[data-slot="switch-thumb"]')!).backgroundColor,
    ]);
    assert.notEqual(paints[0], paints[1], 'A disabled switch still needs a visible thumb');
    await page.keyboard.press('Escape');
    await checkContextPaint(page, on);
  }
  assert.equal(await f.composer.inputValue(), 'Unsent draft');
  assert.deepEqual(f.errors, []);
});

test('Gold keeps the Send arrow dark on bright yellow and reply links readable in both modes', async t => {
  const f = await fixture({ colorScheme: 'light' }), page: Page = f.page;
  t.after(f.close);
  await f.open('chat-a');
  await openSettings(page, 'Appearance');
  await chooseOption(page.getByLabel('Theme palette', { exact: true }), 'palette-gold');
  await leaveSettings(page);
  await f.composer.fill('Unsent draft');
  const light = await sendColors(page);
  const [red, green, blue] = rgb(light.fill);
  assert.ok(red >= 240 && green >= 200 && green < red && blue < 100, `Gold fill: ${light.fill}`);
  assert.ok(contrast(light.fill, light.ink) > 10, 'Send arrow contrast exceeds 10 to 1');
  await checkLinkContrast(page);
  await chooseTheme(page, 'dark');
  await page.waitForFunction(() => document.documentElement.classList.contains('dark'));
  assert.deepEqual(await sendColors(page), light);
  await checkLinkContrast(page);
  assert.equal(await f.composer.inputValue(), 'Unsent draft');
  assert.deepEqual(f.errors, []);
});

test('Compact chat leaves Settings at its own width, survives reload and fits a narrow window', async t => {
  const f = await fixture({ width: 1440, height: 900 }), page: Page = f.page;
  t.after(f.close);
  await f.open('chat-a');
  await openSettings(page);
  await page.getByLabel('Search settings', { exact: true }).fill('chat width');
  const panel = page.getByRole('tabpanel', { name: 'Appearance', exact: true });
  const widths = panel.getByRole('radiogroup', { name: 'Transcript width', exact: true });
  const width = (selector: string) => page.locator(selector).evaluate(node => node.getBoundingClientRect().width);
  const columns = () => Promise.all([width('.chat-content'), width('.composer')]);
  await widths.getByRole('radio', { name: 'Compact', exact: true }).press('Space');
  await widths.getByRole('radio', { name: 'Compact', checked: true, exact: true }).waitFor();
  assert.equal(await panel.evaluate(node => node.getBoundingClientRect().width), 860);
  await leaveSettings(page);
  assert.deepEqual(await columns(), [600, 600]);
  await page.reload();
  await f.open('chat-a');
  assert.deepEqual(await columns(), [600, 600]);
  await page.setViewportSize({ width: 520, height: 900 });
  for (const size of await columns()) assert.ok(size > 0 && size <= 520, `Fits a narrow window: ${size}`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page, 'Appearance');
  assert.equal(await panel.evaluate(node => node.getBoundingClientRect().width), 860, 'Settings still has its default width after reload');
  await widths.getByRole('radio', { name: 'Narrow', exact: true }).click();
  await leaveSettings(page);
  assert.deepEqual(await columns(), [740, 740]);
  assert.deepEqual(f.errors, []);
});
