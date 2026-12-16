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
  const paths = [...node.querySelectorAll<SVGGeometryElement>('path, circle.context-ring-track')].map(path => {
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

// Sample the filled outlines below the lock shackle or folder tab, including both stroke edges.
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
    const folder = page.getByRole('button', { name: 'Change folder', exact: true }).locator('svg').first();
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
    const checkLock = (mark: typeof menuLock) => {
      assert.ok(mark.clearance >= 0 && mark.inherited, JSON.stringify(mark));
      assert.ok(Math.abs(mark.height - 13.4) < 0.6 && Math.abs(mark.width - 10.2) < 0.6, JSON.stringify(mark));
    };
    checkLock(menuLock);
    await page.waitForFunction(() => {
      const button = document.querySelector('.composer .permissions-full');
      return button && !button.getAnimations().some(animation => animation.playState === 'running');
    });
    const arrow = await artwork(chevron);
    assert.ok(arrow.inherited && arrow.clearance >= 0);
    assert.equal(arrow.color, await permissions.evaluate(node => getComputedStyle(node).color));
    for (const setting of ['Medium', 'Small', 'Large']) {
      if (setting !== 'Medium') {
        await openSettings(page, 'Appearance');
        await page.getByRole('radiogroup', { name: 'Interface size', exact: true })
          .getByRole('radio', { name: setting, exact: true }).click();
        await leaveSettings(page);
      }
      const left = await logoLeft();
      await permissions.and(page.locator('[aria-description="Full access"]')).waitFor();
      const painted = await artwork(lock), project = await artwork(folder), ring = await artwork(gauge);
      checkLock(painted);
      assert.equal(painted.color, (await artwork(chevron)).color);
      assert.deepEqual(await size(folder), scale);
      assert.ok(project.clearance >= 0 && project.inherited && Math.abs(project.width - 12.87) < 0.5
        && Math.abs(project.height - 10.1) < 0.5, JSON.stringify(project));
      assert.ok(ring.clearance >= 0 && Math.abs(ring.width - 14.67) < 0.1
        && Math.abs(ring.height - ring.width) < 0.1, JSON.stringify(ring));
      for (const icon of [lock, folder]) {
        const wall = await wallWidth(icon);
        assert.ok(Math.abs(wall - stroke) < 0.12, `${setting}: outline and chevron stroke are ${wall} and ${stroke}`);
      }
      const first = await artwork(page.locator('aside.sidebar .new-chat svg'));
      const adjacent = await artwork(page.locator('aside.sidebar [data-nav-page="observability"] svg'));
      assert.ok(Math.abs(left - first.left) <= 1, `${setting} visible left edges are ${left} and ${first.left}`);
      assert.equal(first.color, adjacent.color);
      assert.equal(first.color, project.color);
      assert.equal(first.color, await gauge.locator('.context-ring-track').evaluate(node => getComputedStyle(node).stroke));
      assert.ok(first.inherited && adjacent.inherited && Math.min(first.clearance, adjacent.clearance) >= 0);
      assert.ok(Math.abs(first.width - adjacent.width) <= 2, JSON.stringify({ first, adjacent }));
    }
    assert.deepEqual(f.errors, []);
  });
}

test('the narrow title bar keeps the whole wordmark, chat and application menus in reach', async t => {
  // 600 × 480 at the desktop's default 110% zoom, then a smaller viewport and a return to full width.
  const f = await fixture({ width: 1024, height: 768, chat: [['narrow', 'Check the title.', 'The title matches.']] });
  t.after(f.close);
  const page: Page = f.page;
  await page.addInitScript(() => {
    if (!window.elpisDesktop) throw Error('Expected desktop bridge');
    window.elpisDesktop.windowControls = {
      perform: () => Promise.resolve(),
      maximized: () => Promise.resolve(false),
      onMaximized: () => () => {},
    };
  });
  await page.reload();
  await f.open('chat-a');
  await page.getByRole('group', { name: 'Window controls' }).waitFor();
  const help = page.getByRole('menubar', { name: 'Application' }).getByRole('menuitem', { name: 'Help', exact: true });
  for (const [width, height] of [[545, 436], [327, 636], [700, 600]] as const) {
    await page.setViewportSize({ width, height });
    const word = page.locator('.workspace-header .mobile-brand');
    await word.waitFor();
    const clipped = await word.evaluate(async svg => {
      const letters = [...svg.querySelectorAll('.ribbon, .letter')];
      await Promise.allSettled(letters.flatMap(letter => letter.getAnimations().map(motion => motion.finished)));
      const mark = svg.getBoundingClientRect();
      return letters.length === 0 || letters.some(letter => {
        const box = letter.getBoundingClientRect();
        return !box.width || getComputedStyle(letter).opacity !== '1' || box.left < mark.left - 0.5 || box.right > mark.right + 0.5;
      });
    });
    assert.equal(clipped, false, `all letters visible at ${width}px`);
    for (const selector of ['.workspace', '.title-bar', '.window-controls', '.message.user', '.composer']) {
      const rect = await page.locator(selector).first().boundingBox();
      assert.ok(rect && rect.x >= -0.5 && rect.x + rect.width <= width + 0.5, `${selector} at ${width}px: ${JSON.stringify(rect)}`);
    }
    const compact = page.getByRole('button', { name: 'Menu', exact: true });
    const target = width === 327 ? compact : help;
    await target.waitFor();
    await target.focus();
    const available = await target.evaluate(element => {
      const area = element.closest('.app-menus')!.getBoundingClientRect();
      const bounds = element.getBoundingClientRect();
      return bounds.left >= area.left - 1 && bounds.right <= area.right + 1 && bounds.width > 0;
    });
    assert.ok(available, `the whole menu trigger fits at ${width}px`);
    await page.keyboard.press('Enter');
    const popup = page.locator('.app-menu-content');
    await popup.waitFor();
    await popup.getByRole('menuitem', { name: 'Keyboard shortcuts', exact: true }).waitFor();
    if (width === 327) {
      for (const name of ['New chat', 'Paste', 'Toggle sidebar', 'Back', 'Forward']) {
        await popup.getByRole('menuitem', { name, exact: true }).waitFor();
      }
      await page.keyboard.press('End');
      await popup.getByRole('menuitem', { name: 'Keyboard shortcuts' }).and(page.locator(':focus')).waitFor();
    }
    await page.keyboard.press('Escape');
    await page.locator('.app-menu-content').waitFor({ state: 'hidden' });
  }
  assert.deepEqual(f.errors, []);
});
