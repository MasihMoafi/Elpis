import type { Locator, Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { openSettings, leaveSettings } = require('./controls.cts');

const size = (icon: Locator) => icon.evaluate(node => {
  const box = node.getBoundingClientRect();
  return [box.width, box.height];
});

// SVG client bounds omit the stroke. Include the round joins and check the actual paint.
const artwork = (icon: Locator) => icon.evaluate(node => {
  const viewport = node.getBoundingClientRect();
  const paths = [...node.querySelectorAll('path')].map(path => {
    const box = path.getBoundingClientRect(), style = getComputedStyle(path);
    const matrix = path.getScreenCTM()!;
    const radius = style.stroke === 'none' ? 0 : parseFloat(style.strokeWidth) * Math.hypot(matrix.a, matrix.b) / 2;
    return { left: box.left - radius, right: box.right + radius, top: box.top - radius, bottom: box.bottom + radius,
      paints: [style.fill, style.stroke].filter(paint => paint !== 'none') };
  });
  const left = Math.min(...paths.map(p => p.left)), right = Math.max(...paths.map(p => p.right));
  const top = Math.min(...paths.map(p => p.top)), bottom = Math.max(...paths.map(p => p.bottom));
  const color = getComputedStyle(node).color;
  return { left, width: right - left, height: bottom - top, color,
    inherited: paths.every(p => p.paints.length && p.paints.every(paint => paint === color)),
    clearance: Math.min(left - viewport.left, viewport.right - right, top - viewport.top, viewport.bottom - bottom) };
});

// The lock is a filled outline. Sample its left wall below the shackle, including both stroke edges.
const wallWidth = (icon: Locator) => icon.locator('path').first().evaluate(node => {
  const path = node as SVGPathElement, box = path.getBBox(), matrix = path.getScreenCTM()!;
  const scale = Math.hypot(matrix.a, matrix.b);
  const point = new DOMPoint(0, box.y + box.height * 0.7);
  let samples = 0;
  for (let x = box.x - 2 / scale; x < box.x + box.width / 2; x += 1 / (64 * scale)) {
    point.x = x;
    if (path.isPointInFill(point) || path.isPointInStroke(point)) samples++;
    else if (samples) break;
  }
  return samples / 64;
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
    const logoLeft = () => logo.evaluate(async node => {
      // Only wait for the letter to settle. The sweep over the word repeats indefinitely.
      const ribbons = [...node.querySelectorAll('.ribbon')];
      await Promise.allSettled(ribbons.flatMap(ribbon => ribbon.getAnimations().map(animation => animation.finished)));
      return Math.min(...ribbons.map(ribbon => ribbon.getBoundingClientRect().left));
    });

    const permissions = page.getByRole('button', { name: 'Change permissions', exact: true });
    await permissions.click();
    const full = page.getByRole('menuitem').filter({ hasText: 'Full access' });
    const menuSize = await size(full.locator('svg').first());
    const menuLock = await artwork(full.locator('svg').first());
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
    const painted = await artwork(lock);
    for (const mark of [menuLock, painted]) {
      assert.ok(mark.clearance >= 0 && mark.inherited, JSON.stringify(mark));
      assert.ok(Math.abs(mark.height - 13.4) < 0.6 && Math.abs(mark.width - 10.2) < 0.6, JSON.stringify(mark));
    }
    await page.waitForFunction(() => {
      const button = document.querySelector('.composer .permissions-full');
      return button && !button.getAnimations().some(animation => animation.playState === 'running');
    });
    const arrow = await artwork(chevron);
    assert.ok(arrow.inherited && arrow.clearance >= 0);
    assert.equal((await artwork(lock)).color, arrow.color);
    assert.equal(arrow.color, await permissions.evaluate(node => getComputedStyle(node).color));
    const wall = await wallWidth(lock);
    assert.ok(Math.abs(wall - stroke) < 0.1, `Lock wall and chevron stroke are ${wall} and ${stroke}`);
    for (const setting of ['Medium', 'Small', 'Large']) {
      if (setting !== 'Medium') {
        await openSettings(page, 'Appearance');
        await page.getByRole('radiogroup', { name: 'Interface size', exact: true })
          .getByRole('radio', { name: setting, exact: true }).click();
        await leaveSettings(page);
      }
      const left = await logoLeft();
      const first = await artwork(page.locator('aside.sidebar .new-chat svg'));
      const adjacent = await artwork(page.locator('aside.sidebar [data-nav-page="observability"] svg'));
      assert.ok(Math.abs(left - first.left) <= 1, `${setting} visible left edges are ${left} and ${first.left}`);
      assert.equal(first.color, adjacent.color);
      assert.equal(first.color, await gauge.locator('.context-ring-track').evaluate(node => getComputedStyle(node).stroke));
      assert.ok(first.inherited && adjacent.inherited && Math.min(first.clearance, adjacent.clearance) >= 0);
      assert.ok(Math.abs(first.width - adjacent.width) <= 2, JSON.stringify({ first, adjacent }));
    }
    assert.deepEqual(f.errors, []);
  });
}
