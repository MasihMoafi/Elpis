import type { fixture as Fixture } from './parity-fixture.cts';
import type { Locator, Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture }: { fixture: typeof Fixture } = require('./parity-fixture.cts');

for (const [cornerStyle, colorScheme] of [['rounded', 'light'], ['sharp', 'dark']] as const) {
  test(`Tab and Shift+Tab return to the same title bar control with ${cornerStyle} corners`, async t => {
    const f = await fixture({ colorScheme, storage: { 'elpis-preferences-v1': JSON.stringify({ cornerStyle }) } });
    t.after(() => f.close());
    const page = f.page as unknown as Page;
    await page.locator(`html[data-corners="${cornerStyle}"]`).waitFor();
    const trigger = page.locator('.title-bar .app-menu-trigger').first();
    const resting = await trigger.evaluate(element => getComputedStyle(element).backgroundColor);
    const bounds = await trigger.boundingBox();
    await trigger.hover();
    await page.waitForFunction(({ button, resting }) => getComputedStyle(button).backgroundColor !== resting,
      { button: await trigger.elementHandle(), resting });
    assert.deepEqual(await trigger.boundingBox(), bounds, 'hover must not move the title bar button');
    const hoverRadius = await trigger.evaluate(element => parseFloat(getComputedStyle(element).borderTopLeftRadius));
    await page.mouse.move(0, 0);
    await trigger.focus();
    await page.keyboard.press('Tab');
    const next = page.locator('.title-bar-actions :focus-visible');
    await next.waitFor();
    const control = await next.elementHandle();
    await page.keyboard.press('Shift+Tab');
    await trigger.and(page.locator(':focus-visible')).waitFor();
    const ring = await trigger.evaluate(async element => {
      await Promise.allSettled(element.getAnimations().map(animation => animation.finished));
      const style = getComputedStyle(element);
      return { radius: parseFloat(style.borderTopLeftRadius), offset: parseFloat(style.outlineOffset),
        width: parseFloat(style.outlineWidth), line: style.outlineStyle, shadow: style.boxShadow };
    });
    assert.equal(ring.radius, hoverRadius, 'pointer and keyboard use the same corner shape');
    if (cornerStyle === 'rounded') {
      assert.ok(ring.radius > 0 && ring.offset >= 1 && ring.width >= 1);
      assert.equal(ring.line, 'solid');
      // Transparent layers in the shared button shadow are invisible.
      for (const layer of ring.shadow.split(/,(?![^(]*\))/)) {
        assert.match(layer.trim(), /^(none|rgba\([^)]*, 0\)|[^()]+\([^)]* \/ 0\))/);
      }
    } else assert.equal(ring.radius, 0);
    await page.keyboard.press('Tab');
    assert.ok(await control.evaluate(element => element.matches(':focus-visible')));
    assert.deepEqual(f.errors, []);
  });
}

// Read the position without asking Playwright to scroll the item into view.
async function focusedInView(item: Locator) {
  await item.and(item.page().locator(':focus')).waitFor();
  await item.page().waitForFunction(element => {
    const popup = element.closest('[role="menu"]');
    if (!popup || document.activeElement !== element) return false;
    const rect = element.getBoundingClientRect(), box = popup.getBoundingClientRect();
    return box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth &&
      rect.top >= box.top && rect.bottom <= box.bottom && rect.left >= box.left && rect.right <= box.right;
  }, await item.elementHandle());
}

test('the chat menu scrolls to the keyboard selection and Escape returns to the original chat', async t => {
  const f = await fixture({ colorScheme: 'dark' });
  t.after(() => f.close());
  const page = f.page as unknown as Page;
  const chat = page.locator('aside.sidebar [data-thread-id="chat-b"] .thread-link').first();
  await chat.focus();
  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu').and(page.locator(':not([data-nested])'));
  await menu.and(page.locator(':focus-within')).waitFor();
  // The desktop's final command is attached after the chat actions mount.
  const change = menu.getByRole('menuitem', { name: 'Change this…', exact: true });
  await change.waitFor();
  await page.setViewportSize({ width: 1080, height: 224 });
  await page.waitForFunction(() => {
    const popup = document.querySelector('[role="menu"]');
    return popup && popup.clientHeight > 0 && popup.scrollHeight > popup.clientHeight;
  });
  const items = menu.getByRole('menuitem');
  await menu.and(page.locator(':focus-within')).waitFor();
  await page.keyboard.press('Home');
  await focusedInView(items.first());
  await page.keyboard.press('End');
  await focusedInView(change);
  await focusedInView(items.last());
  assert.ok(await menu.evaluate(element => element.scrollTop > 0));
  await page.keyboard.press('Home');
  await focusedInView(items.first());
  await page.setViewportSize({ width: 1080, height: 660 });
  await page.keyboard.press('Escape');
  await chat.and(page.locator(':focus')).waitFor();
  assert.deepEqual(f.errors, []);
});

test('a right-click submenu keeps both keyboard edges visible and Left returns to Organize', async t => {
  const f = await fixture({ colorScheme: 'light' });
  t.after(() => f.close());
  const page = f.page as unknown as Page;
  await page.locator('aside.sidebar [data-thread-id="chat-a"] .thread-link').first().click({ button: 'right' });
  const organize = page.getByRole('menuitem', { name: 'Organize', exact: true });
  const submenu = page.getByRole('menu', { name: 'Organize', exact: true });
  const root = page.getByRole('menu').and(page.locator(':not([data-nested])'));
  await root.and(page.locator(':focus-within')).waitFor();
  await page.keyboard.press('Home');
  await focusedInView(root.getByRole('menuitem').first());
  const count = await root.getByRole('menuitem').count();
  for (let i = 1; i < count && !(await organize.evaluate(element => element.matches(':focus'))); i++) {
    await page.keyboard.press('ArrowDown');
  }
  await focusedInView(organize);
  await page.keyboard.press('ArrowRight');
  await submenu.and(page.locator(':focus-within')).waitFor();
  const items = submenu.getByRole('menuitem');
  await page.keyboard.press('End');
  await focusedInView(items.last());
  await page.keyboard.press('Home');
  await focusedInView(items.first());
  await page.keyboard.press('ArrowLeft');
  await submenu.waitFor({ state: 'hidden' });
  await organize.and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'hidden' });
  assert.deepEqual(f.errors, []);
});
