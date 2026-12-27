import type { Locator, Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { captureReview } = require('./controls.cts');

// Composite the actual button background (including hover), track, then arc in paint order.
// Comparing two stroke strings misses both transparent tracks and translucent theme colours.
const measure = (ring: Locator) => ring.evaluate(async button => {
  await Promise.allSettled(button.getAnimations({ subtree: true }).map(animation => animation.finished));
  const svg = button.querySelector('svg')!;
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  const paint = (color: string, alpha = 1) => {
    ctx.fillStyle = color;
    ctx.globalAlpha = alpha;
    ctx.fillRect(0, 0, 1, 1);
  };
  const luminance = () => {
    const pixel = ctx.getImageData(0, 0, 1, 1).data;
    if (pixel[3] !== 255) throw Error('Missing opaque composer surface');
    const linear = (value: number) => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
    return .2126 * linear(pixel[0]! / 255) + .7152 * linear(pixel[1]! / 255) + .0722 * linear(pixel[2]! / 255);
  };
  const contrast = (a: number, b: number) => (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  const layers = [];
  for (let node: Element | null = svg; node; node = node.parentElement) layers.push(getComputedStyle(node).backgroundColor);
  layers.reverse();
  for (const layer of layers) paint(layer);
  const surface = luminance();
  const stroke = (circle: Element) => {
    const style = getComputedStyle(circle);
    paint(style.stroke, Number(style.strokeOpacity) * Number(style.opacity));
    return luminance();
  };
  const track = stroke(svg.querySelector('.context-ring-track')!);
  const arc = svg.querySelector<SVGCircleElement>('.context-ring-fill');
  const fill = arc && stroke(arc);
  const outline = getComputedStyle(button);
  let focusContrast = null;
  if (button.matches(':focus-visible') && outline.outlineStyle !== 'none') {
    for (const layer of layers) paint(layer);
    paint(outline.outlineColor);
    focusContrast = contrast(luminance(), surface);
  }
  const box = svg.getBoundingClientRect();
  const lock = button.closest('.composer-controls')!.querySelector('[data-composer-control="permissions"]')!.getBoundingClientRect();
  return {
    hover: button.matches(':hover'), focusContrast,
    size: [box.width, box.height], aligned: lock.right <= box.left && Math.abs(lock.y + lock.height / 2 - box.y - box.height / 2) < 1,
    percent: arc ? Math.round(100 * (1 - parseFloat(getComputedStyle(arc).strokeDashoffset) / arc.getTotalLength())) : 0,
    trackContrast: contrast(track, surface), fillContrast: fill === null ? null : contrast(fill, track),
    surfaceContrast: fill === null ? null : contrast(fill, surface),
  };
});

for (const [selectedPalette, colorScheme, width] of [
  ['palette-teal', 'light', 916], ['elpis', 'light', 1130], ['elpis', 'dark', 916], ['palette-teal', 'dark', 1130],
] as const) test(`composer context progress in ${selectedPalette} ${colorScheme}`, async t => {
  const ledger = { used: 0, window: 100000, categories: [] };
  const f = await fixture({ width, colorScheme,
    storage: { 'elpis-preferences-v1': JSON.stringify({ selectedPalette }) },
    routes: { '/api/threads/chat-a/context': () => ({ threadId: 'chat-a', ledger }) },
  });
  t.after(f.close);
  const page: Page = f.page;
  await f.open('chat-a');
  const ring = page.locator('.composer .context-ring');
  const root = page.locator('html');
  assert.equal(await root.getAttribute('data-custom-palette'), selectedPalette === 'elpis' ? null : selectedPalette);
  assert.equal(await root.evaluate(node => node.classList.contains('dark')), colorScheme === 'dark');
  for (const percent of [0, 28, 90]) {
    ledger.used = ledger.window * percent / 100;
    if (percent) f.emit('message', { method: 'thread/tokenUsage/updated', params: { threadId: 'chat-a',
      tokenUsage: { last: { totalTokens: ledger.used }, modelContextWindow: ledger.window } } });
    await page.getByRole('button', { name: `Context window: ${percent}% used`, exact: true }).waitFor();
    await f.composer.focus();
    for (const state of ['rest', 'hover', 'focus']) {
      if (state === 'hover') await ring.hover();
      if (state === 'focus') {
        await page.mouse.move(1, 1);
        await page.locator('.composer [data-composer-control="permissions"]').press('Tab');
        await ring.and(page.locator(':focus-visible')).waitFor();
      }
      const result = await measure(ring);
      const name = `context-ring-${selectedPalette}-${colorScheme}-${percent}-${state}`;
      const message = `${name} ${JSON.stringify(result)}`;
      assert.deepEqual(result.size, [16, 16], message);
      assert.ok(result.aligned, message);
      assert.equal(result.hover, state === 'hover', message);
      if (state === 'focus') assert.ok(result.focusContrast !== null && result.focusContrast >= 3, message);
      assert.equal(result.percent, percent, message);
      assert.ok(result.trackContrast >= (percent ? 1.4 : 3), message);
      if (percent) {
        assert.ok(result.fillContrast !== null && result.fillContrast >= 3, message);
        assert.ok(result.surfaceContrast !== null && result.surfaceContrast >= 3, message);
      } else assert.equal(result.fillContrast, null, message);
      if (percent === 28 || state === 'rest') await captureReview(page, name);
      t.diagnostic(message);
    }
  }
  assert.deepEqual(f.errors, []);
});
