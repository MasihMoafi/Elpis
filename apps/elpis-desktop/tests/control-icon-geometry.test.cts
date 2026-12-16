import type { Locator, Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');

const size = (icon: Locator) => icon.evaluate(node => {
  const box = node.getBoundingClientRect();
  return [box.width, box.height];
});

for (const colorScheme of ['light', 'dark']) {
  test(`the logo aligns with navigation artwork and toolbar glyphs share a scale in ${colorScheme} mode`, async t => {
    const f = await fixture({ colorScheme, width: 1280, height: 800, routes: {
      '/api/threads/chat-a/permissions': (body: unknown) => body,
    } });
    t.after(f.close);
    const page: Page = f.page;
    await f.open('chat-a');
    const logo = page.getByRole('button', { name: 'Elpis home', exact: true });
    const left = await logo.evaluate(async node => {
      // Only wait for the letter to settle. The sweep over the word repeats indefinitely.
      const ribbons = [...node.querySelectorAll('.ribbon')];
      await Promise.allSettled(ribbons.flatMap(ribbon => ribbon.getAnimations().map(animation => animation.finished)));
      return Math.min(...ribbons.map(ribbon => ribbon.getBoundingClientRect().left));
    });
    const first = await page.locator('aside.sidebar .new-chat svg path').evaluate(path => path.getBoundingClientRect().left);
    assert.ok(Math.abs(left - first) <= 1, `Visible left edges are ${left} and ${first}`);

    const permissions = page.getByRole('button', { name: 'Change permissions', exact: true });
    await permissions.click();
    const full = page.getByRole('menuitem').filter({ hasText: 'Full access' });
    const menuSize = await size(full.locator('svg').first());
    await full.click();
    await permissions.and(page.locator('[aria-description="Full access"]')).waitFor();
    const gauge = page.locator('.composer .context-ring-icon');
    const lock = permissions.locator('svg').first();
    const chevron = permissions.locator('svg').last();
    const scale = await size(chevron);
    assert.deepEqual(scale, [16, 16]);
    assert.deepEqual(await size(lock), scale);
    assert.deepEqual(await size(gauge), scale);
    const weight = (shape: Locator) => shape.evaluate(node => {
      const matrix = (node as SVGGraphicsElement).getScreenCTM()!;
      return parseFloat(getComputedStyle(node).strokeWidth) * Math.hypot(matrix.a, matrix.b);
    });
    const stroke = await weight(chevron.locator('path').first());
    const track = await weight(gauge.locator('circle').first());
    assert.ok(stroke > 0 && Math.abs(stroke - track) < 0.1, `Chevron and ring strokes are ${stroke} and ${track}`);
    assert.deepEqual(menuSize, scale);
    assert.deepEqual(f.errors, []);
  });
}
