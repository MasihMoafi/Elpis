import type { Locator, Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { contextRoutes } = require('./context-files-fixture.cts');
const { openSettings, leaveSettings } = require('./controls.cts');

async function checkThumb(toggle: Locator, checked: boolean) {
  await toggle.and(toggle.page().locator(`[aria-checked="${checked}"]`)).waitFor();
  const { inset, round } = await toggle.evaluate(async track => {
    const thumb = track.querySelector('[data-slot="switch-thumb"]');
    if (!thumb) throw Error('Missing switch thumb');
    await Promise.allSettled(thumb.getAnimations().map(animation => animation.finished));
    const box = track.getBoundingClientRect(), dot = thumb.getBoundingClientRect();
    const end = track.getAttribute('aria-checked') === 'true';
    const right = getComputedStyle(track).direction === 'rtl' ? !end : end;
    return {
      inset: [dot.top - box.top, box.bottom - dot.bottom, right ? box.right - dot.right : dot.left - box.left],
      round: Math.abs(dot.width - dot.height) < 0.1,
    };
  });
  assert.ok(round && Math.min(...inset) >= 1 && Math.max(...inset) - Math.min(...inset) < 0.5,
    `The thumb must stay centered inside the ${checked ? 'on' : 'off'} end of the track. Insets: ${inset}`);
}

async function openContext(page: Page) {
  await page.locator('.composer .context-ring').click();
  const popup = page.getByRole('dialog', { name: 'Context window usage' });
  await popup.getByRole('switch', { name: 'Include MEMORY.md' }).waitFor();
  return popup;
}

for (const [interfaceSize, cornerStyle, colorScheme] of [
  ['s', 'cut', 'light'], ['m', 'sharp', 'light'], ['l', 'rounded', 'dark'],
] as const) {
  test(`Switches line up at both ends in Settings and Context (${interfaceSize}, ${cornerStyle})`, async t => {
    const f = await fixture({ colorScheme, routes: contextRoutes(), storage: {
      'elpis-preferences-v1': JSON.stringify({ interfaceSize, cornerStyle, interfaceFont: 'serif' }),
    } });
    t.after(() => f.close());
    const page: Page = f.page;
    await f.open('chat-a');
    await openSettings(page, 'Appearance');
    const colors = page.getByRole('switch', { name: 'Colorful', exact: true });
    const wasOn = await colors.getAttribute('aria-checked') === 'true';
    await checkThumb(colors, wasOn);
    await colors.click();
    await checkThumb(colors, !wasOn);
    await leaveSettings(page);
    const popup = await openContext(page);
    const memory = popup.getByRole('switch', { name: 'Include MEMORY.md' });
    await checkThumb(memory, false);
    await memory.press('Space');
    await checkThumb(memory, true);
    await page.keyboard.press('Escape');
    await openContext(page);
    await checkThumb(memory, true);
    assert.deepEqual(f.errors, []);
  });
}

test('Context paints both ends of a serif filename and wraps a long mixed-language name', async t => {
  const f = await fixture({ routes: contextRoutes(), deviceScaleFactor: 1.65, storage: {
    'elpis-preferences-v1': JSON.stringify({ interfaceSize: 's', cornerStyle: 'cut', interfaceFont: 'serif' }),
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  const popup = await openContext(f.page);
  const name = popup.getByRole('button', { name: 'Open MEMORY.md' });
  // Compare the same live text with clipping removed, so a change of machine or font needs no golden image.
  const actual = await name.screenshot({ animations: 'disabled' });
  const full = await name.screenshot({ animations: 'disabled',
    style: '.context-file-name { border-radius: 0 !important; overflow: visible !important; }' });
  assert.ok(actual.equals(full), 'Corners cut into the first letter or the end of the underline');
  const long = popup.getByRole('button', { name: /configured instruction file/ });
  const fits = await long.evaluate(el => {
    const box = el.getBoundingClientRect(), row = el.closest('li')!.getBoundingClientRect();
    return el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1 &&
      box.left >= row.left && box.right <= row.right + 0.5;
  });
  assert.ok(fits, 'The entire name must fit without hiding its extension');
  assert.deepEqual(f.errors, []);
});
