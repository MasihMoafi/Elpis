import type { fixture as Fixture } from './parity-fixture.cts';
import type { Locator, Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture }: { fixture: typeof Fixture } = require('./parity-fixture.cts');

async function checkHighlight(row: Locator, rounded: boolean, keyboard: boolean) {
  const page = row.page();
  await row.and(page.locator(keyboard ? ':focus-visible' : ':hover')).waitFor();
  await page.waitForFunction(element => {
    const box = element.closest('[role="menu"]')!.getBoundingClientRect();
    const row = element.getBoundingClientRect();
    return row.top >= box.top && row.bottom <= box.bottom;
  }, await row.elementHandle());
  const measured = await row.evaluate(element => {
    const menu = element.closest('[role="menu"]')!;
    const box = menu.getBoundingClientRect(), item = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      radius: parseFloat(style.borderTopLeftRadius),
      fill: style.backgroundColor,
      outline: style.outlineStyle,
      width: parseFloat(style.outlineWidth),
      offset: parseFloat(style.outlineOffset),
      room: Math.min(item.left - box.left, box.left + menu.clientLeft + menu.clientWidth - item.right,
        item.top - box.top, box.bottom - item.bottom),
      visible: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
    };
  });
  assert.equal(measured.visible, true);
  assert.equal(measured.radius > 0, rounded);
  assert.notEqual(measured.fill, 'rgba(0, 0, 0, 0)');
  if (keyboard && rounded) {
    assert.equal(measured.outline, 'solid');
    assert.ok(measured.width >= 2 && measured.offset >= 2);
    assert.ok(measured.room >= measured.width + measured.offset, JSON.stringify(measured));
  }
}

for (const colorScheme of ['light', 'dark']) for (const cornerStyle of ['rounded', 'sharp']) {
  test(`Chat controls and Show labels keep the highlighted row in view (${colorScheme}, ${cornerStyle})`, async t => {
    const f = await fixture({ colorScheme, width: 1200, height: 540, showScrollbars: true,
      storage: { 'elpis-preferences-v1': JSON.stringify({ cornerStyle }), 'elpis-theme': colorScheme } });
    t.after(() => f.close());
    await f.open('chat-a');
    const page = f.page as unknown as Page;
    const bar = page.getByRole('group', { name: 'Chat controls', exact: true });
    const root = page.getByRole('menu', { name: 'Chat controls', exact: true });
    const labels = root.getByRole('menuitem', { name: 'Show labels', exact: true });
    const submenu = page.getByRole('menu', { name: 'Show labels', exact: true });
    const first = submenu.getByRole('menuitemcheckbox', { name: 'Add files and more', exact: true });
    const last = submenu.getByRole('menuitemcheckbox', { name: 'RAG', exact: true });
    const rounded = cornerStyle === 'rounded';
    if (colorScheme === 'light') {
      await bar.press('Shift+F10');
      await root.and(page.locator(':focus-within')).waitFor();
      await page.keyboard.press('End');
      await root.getByRole('menuitem', { name: 'Change this…' }).and(page.locator(':focus')).waitFor();
      for (const name of ['Reset controls', 'Show all controls', 'Show labels']) {
        await page.keyboard.press('ArrowUp');
        await root.getByRole('menuitem', { name, exact: true }).and(page.locator(':focus')).waitFor();
      }
      await checkHighlight(labels, rounded, true);
      await page.keyboard.press('ArrowRight');
    } else {
      await bar.click({ button: 'right', position: { x: 2, y: 2 } });
      await labels.hover();
      await submenu.waitFor();
      await checkHighlight(labels, rounded, false);
      await first.hover();
      await checkHighlight(first, rounded, false);
    }
    await submenu.and(page.locator(':focus-within')).waitFor();
    const scrolling = await submenu.evaluate(node => ({
      overflow: node.scrollHeight > node.clientHeight,
      width: getComputedStyle(node, '::-webkit-scrollbar').width,
      thumb: getComputedStyle(node, '::-webkit-scrollbar-thumb').backgroundColor,
    }));
    assert.ok(scrolling.overflow, 'exercise a scrolling submenu');
    assert.equal(scrolling.width, '8px');
    assert.notEqual(scrolling.thumb, 'rgba(0, 0, 0, 0)');
    await page.keyboard.press('End');
    await checkHighlight(last, rounded, true);
    assert.ok(await submenu.evaluate(node => node.scrollTop > 0));
    await page.keyboard.press('Home');
    await checkHighlight(first, rounded, true);
    await page.keyboard.press('ArrowLeft');
    await submenu.waitFor({ state: 'hidden' });
    await checkHighlight(labels, rounded, true);
    await page.keyboard.press('Escape');
    await root.waitFor({ state: 'hidden' });
    assert.deepEqual(f.errors, []);
  });
}
