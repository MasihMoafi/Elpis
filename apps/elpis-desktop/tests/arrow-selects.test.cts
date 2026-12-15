// Masih, 22 Oct: arrow keys must change the page by the stroke, as in ChatGPT, in the sidebar and in Settings, with no Enter.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { openSettings } = require('./controls.cts');
type Page = { locator(selector: string): { innerText(): Promise<string>; getByRole(role: string, options: { name: string; exact: boolean }): { click(): Promise<void> } } };
const title = (page: Page) => page.locator('.workspace-header h1');
const nav = (page: Page) => page.locator('aside.sidebar nav[aria-label="Workspace"]');

test('in the sidebar an arrow opens the page it reaches, but never New chat, the search field or a switch', async () => {
  const f = await fixture();
  try {
    const { page } = f;
    await page.locator('.startup-splash').waitFor({ state: 'detached' });
    await nav(page).getByRole('button', { name: 'Customize', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.workspace-header h1')?.textContent === 'Customize');
    await page.keyboard.press('ArrowUp');
    await page.waitForFunction(() => document.querySelector('.workspace-header h1')?.textContent === 'Observability');
    assert.equal(await page.evaluate(() => (document.activeElement?.textContent ?? '').trim()), 'Observability', 'focus is on the page it opened');
    assert.equal(await page.evaluate(() => document.activeElement ? getComputedStyle(document.activeElement).outlineOffset : ''), '-2px', 'the focus ring is drawn inside the row, where the column does not clip it');
    const rows = page.locator('aside.sidebar nav[aria-label="Workspace"] :is(.new-chat, [data-nav-page])');
    const labels = (await rows.allInnerTexts()).map((label: string) => label.trim());
    const distance = labels.indexOf('Observability');
    assert.ok(distance > 0 && labels.slice(0, distance).includes('Ledger'), 'Ledger is in the return path');
    for (let stroke = 0; stroke < distance; stroke++) await page.keyboard.press('ArrowUp');
    assert.equal(await page.evaluate(() => (document.activeElement?.textContent ?? '').trim().replace(/Ctrl\+N$/, '')), 'New chat', 'arrows reach New chat through every preceding page');
    await page.waitForTimeout(400);
    assert.equal(await title(page).innerText(), 'Observability', 'pages passed in quick strokes do not open, and New chat is not activated');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('in Settings each arrow selects the next real page across plain category labels', async () => {
  const f = await fixture();
  try {
    const { page } = f;
    await openSettings(page);
    const tabs = page.getByRole('tablist', { name: 'Settings sections' }).getByRole('tab');
    await tabs.first().click();
    await page.waitForTimeout(150);
    const first = (await tabs.first().innerText()).trim(), focused = () => page.evaluate(() => ({ text: (document.activeElement?.textContent ?? '').trim(), tab: document.activeElement?.getAttribute('role') === 'tab', selected: document.activeElement?.getAttribute('aria-selected') }));
    for (const index of [1, 2]) {
      const next = (await tabs.nth(index).innerText()).trim();
      await page.keyboard.press('ArrowDown');
      assert.deepEqual(await focused(), { text: next, tab: true, selected: 'true' }, 'one stroke crosses the category label and selects its real page without Enter');
    }
    await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp');
    assert.deepEqual(await focused(), { text: first, tab: true, selected: 'true' }, 'and back again'); 
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
