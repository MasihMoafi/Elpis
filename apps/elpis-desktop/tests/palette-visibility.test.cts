import type { Locator, Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { openSettings, chooseOption, captureReview, LOGO_ACCENT } = require('./controls.cts');
const { STARTER_THEME } = require('../lib/theme-palettes.ts');

// A locator click auto-scrolls the list. Check the original painted view before choosing anything.
const inspectOption = (option: Locator) => option.evaluate(row => {
  const box = row.getBoundingClientRect();
  const visible = [box.top + 2, box.bottom - 2].every(y => row.contains(document.elementFromPoint(box.x + box.width / 2, y)));
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  const paint = (color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
  };
  const luminance = () => {
    const pixel = ctx.getImageData(0, 0, 1, 1).data;
    const channel = (i: number) => {
      const value = pixel[i]! / 255;
      return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
    };
    return .2126 * channel(0) + .7152 * channel(1) + .0722 * channel(2);
  };
  const layers = [];
  for (let node: Element | null = row; node; node = node.parentElement) layers.push(getComputedStyle(node).backgroundColor);
  for (const layer of layers.reverse()) paint(layer);
  const surface = luminance();
  paint(getComputedStyle(row).color);
  const text = luminance();
  return { visible, contrast: (Math.max(surface, text) + .05) / (Math.min(surface, text) + .05) };
});

const saved = { ...STARTER_THEME, id: 'theme-evening', name: 'Evening studio' };
for (const [colorScheme, width, selectedPalette] of [
  ['light', 916, 'palette-teal'], ['dark', 400, saved.id], ['light', 320, 'palette-ink'],
] as const) test(`Appearance keeps Elpis and the current palette in view at ${width}px in ${colorScheme} mode`, async t => {
  const f = await fixture({ width: 916, height: 625, colorScheme, storage: {
    'elpis-preferences-v1': JSON.stringify({ selectedPalette, interfaceSize: 's', interfaceFont: 'serif',
      customThemes: JSON.stringify([saved]) }),
  } });
  t.after(f.close);
  const page: Page = f.page;
  await openSettings(page, 'Appearance');
  assert.equal(await page.locator('html').evaluate(node => node.classList.contains('dark')), colorScheme === 'dark');
  await page.setViewportSize({ width, height: 625 });
  const trigger = page.getByLabel('Theme palette', { exact: true });
  const list = page.getByRole('listbox');
  const elpis = list.getByRole('option').and(page.locator('[data-value="elpis"]'));
  const selected = list.getByRole('option', { selected: true });
  const checkLabels = async () => {
    const cut = await list.evaluate(node => {
      const area = node.getBoundingClientRect();
      return Array.from(node.querySelectorAll('[role="option"]')).flatMap(option => {
        const label = document.createRange();
        label.selectNodeContents(option);
        const box = label.getBoundingClientRect();
        const visible = Math.min(area.bottom, box.bottom) - Math.max(area.top, box.top);
        return visible > 1 && visible < box.height - 1 ? [option.textContent] : [];
      });
    });
    assert.deepEqual(cut, [], 'An open menu must not show clipped option labels');
  };
  const checkMenu = async (id: string) => {
    await selected.waitFor();
    await list.evaluate(async node => {
      const popup = node.closest('[data-slot="select-content"]')!;
      await Promise.allSettled(popup.getAnimations().map(animation => animation.finished));
    });
    await checkLabels();
    assert.equal(await selected.getAttribute('data-value'), id);
    await captureReview(page, `appearance-palette-${width}-${colorScheme}-${id}`);
    for (const row of id === 'elpis' ? [elpis] : [elpis, selected]) {
      const reading = await inspectOption(row);
      t.diagnostic(`${id} / ${await row.innerText()} ${JSON.stringify(reading)}`);
      assert.ok(reading.visible && reading.contrast >= 4.5, `${id} / ${await row.innerText()} ${JSON.stringify(reading)}`);
    }
  };
  const checkChoice = async (id: string) => {
    await list.waitFor({ state: 'detached' });
    await page.waitForFunction(value => (document.documentElement.dataset.customPalette ?? 'elpis') === value, id);
    assert.equal(await trigger.getAttribute('data-value'), id);
  };
  await trigger.click();
  await checkMenu(selectedPalette);
  // Scrolling via a locator click can hide an inaccessible last option.
  const popup = page.locator('[data-slot="select-content"]');
  const more = popup.locator('[data-slot="select-scroll-down-button"]');
  const above = popup.locator('[data-slot="select-scroll-up-button"]');
  const last = list.getByRole('option').last();
  await more.waitFor({ state: 'visible', timeout: 3000 });
  assert.equal(await above.count(), 0);
  const box = await list.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 800);
  await above.waitFor({ state: 'visible', timeout: 3000 });
  await more.waitFor({ state: 'hidden', timeout: 3000 });
  assert.ok((await inspectOption(last)).visible, 'The last row must be fully reachable by scrolling');
  await page.keyboard.press('Escape');
  await list.waitFor({ state: 'detached' });
  assert.ok(await trigger.evaluate(node => node === document.activeElement));
  assert.equal(await trigger.getAttribute('data-value'), selectedPalette);
  await trigger.click();
  await elpis.waitFor();
  await elpis.click();
  await checkChoice('elpis');
  assert.equal(await page.locator('html').evaluate(node => getComputedStyle(node).getPropertyValue('--primary').trim()), LOGO_ACCENT);
  await trigger.press('Enter');
  await list.and(page.locator(':focus-within')).waitFor();
  await checkMenu('elpis');
  await page.keyboard.press('End');
  await above.waitFor({ state: 'visible', timeout: 3000 });
  await more.waitFor({ state: 'hidden', timeout: 3000 });
  assert.ok((await inspectOption(last)).visible, 'End must reveal the final option');
  await checkLabels();
  await captureReview(page, `appearance-palette-${width}-last`);
  await page.keyboard.press('Enter');
  await checkChoice(saved.id);
  await trigger.press('Enter');
  await list.and(page.locator(':focus-within')).waitFor();
  await checkMenu(saved.id);
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await checkChoice('elpis');
  await chooseOption(trigger, selectedPalette);
  await checkChoice(selectedPalette);
  assert.deepEqual(f.errors, []);
});
