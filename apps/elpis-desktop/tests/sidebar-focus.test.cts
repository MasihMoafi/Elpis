// A sidebar chat shows one focus ring, round its whole row, and only for the keyboard: on 17 Oct a clicked chat drew a
// second box round its title inside the highlighted row. Local bridge fixture (tests/parity-fixture.cts); no engine.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');

const rings = (page: { evaluate: (fn: () => (string | false)[]) => Promise<(string | false)[]> }) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('aside.sidebar .thread-row')].flatMap(row => {
  const link = row.querySelector('.thread-link'), drawn = (element: Element) => getComputedStyle(element).outlineStyle !== 'none' && getComputedStyle(element).outlineWidth !== '0px';
  if (!link) return [];
  return [drawn(row) && `row ${row.dataset.threadId}`, drawn(link) && `title ${row.dataset.threadId}`].filter(Boolean);
}));

test('a clicked chat has no focus ring; the keyboard shows one, round the row', async () => {
  const f = await fixture();
  try {
    const { page } = f;
    await page.locator('aside.sidebar .thread-row[data-thread-id="chat-b"] .thread-link').click();
    await page.locator('aside.sidebar .thread-row.active[data-thread-id="chat-b"]').waitFor();
    assert.deepEqual(await rings(page), [], 'a mouse click draws no ring');
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => document.activeElement?.closest<HTMLElement>('.thread-row')?.dataset.threadId === 'chat-c');
    assert.deepEqual(await rings(page), ['row chat-c'], 'the keyboard draws one ring, round the row');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Smooth keeps the keyboard outline inside the scrolling chat list', async () => {
  const f = await fixture({ height: 480, storage: { 'elpis-preferences-v1': JSON.stringify({ cornerStyle: 'rounded' }) } });
  try {
    const { page } = f;
    const list = page.locator('aside.sidebar .thread-list');
    await list.locator('.thread-row').first().waitFor();
    await page.keyboard.press('Tab');
    // Hiding a sidebar section returns keyboard focus to the list itself.
    await list.focus();
    const ring = await list.evaluate((element: HTMLElement) => {
      const css = getComputedStyle(element);
      return {
        visible: element.matches(':focus-visible') && css.outlineStyle === 'solid' && parseFloat(css.outlineWidth) > 0,
        inset: parseFloat(css.outlineOffset) <= -parseFloat(css.outlineWidth),
        rounded: [css.borderTopLeftRadius, css.borderTopRightRadius, css.borderBottomLeftRadius, css.borderBottomRightRadius]
          .every(radius => parseFloat(radius) > 0),
      };
    });
    assert.deepEqual(ring, { visible: true, inset: true, rounded: true });
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
