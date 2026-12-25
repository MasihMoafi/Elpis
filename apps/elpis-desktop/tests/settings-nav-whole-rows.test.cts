// Masih, 30 Oct: "no half-chat sizes should appear". The sidebar's chat list keeps its rows whole (sidebar-sections test);
// the Settings navigation, the same kind of list, must too: in a short window its last tab was cut in half.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { captureReview, openSettings } = require('./controls.cts');

const cutTabs = (page: { locator: (selector: string) => { evaluate: (fn: (nav: HTMLElement) => string[]) => Promise<string[]> } }) => page.locator('.settings-nav [role="tablist"]').evaluate((nav: HTMLElement) => {
  const view = nav.getBoundingClientRect();
  return [...nav.querySelectorAll('[role="tab"]')].map(tab => ({ name: (tab.textContent ?? '').trim(), box: tab.getBoundingClientRect() }))
    .filter(({ box }) => box.height && box.bottom > view.top + .5 && box.top < view.bottom - .5 && (box.top < view.top - .5 || box.bottom > view.bottom + .5))
    .map(({ name, box }) => `${name} ${Math.round(box.top)}-${Math.round(box.bottom)} in ${Math.round(view.top)}-${Math.round(view.bottom)}`);
});

for (const colorScheme of ['light']) test(`Settings navigation never shows a part of a tab (${colorScheme})`, async () => {
  const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, colorScheme, width: 1130, height: 660 }), { page } = f;
  try {
    await f.open('chat-a');
    await openSettings(page);
    // A 1440 × 900 desktop at the default 110% zoom.
    await page.setViewportSize({ width: 1309, height: 818 });
    const sections = page.getByRole('tablist', { name: 'Settings sections' });
    await sections.getByRole('tab', { name: 'Archived chats' }).waitFor();
    await page.waitForFunction(() => {
      const list = document.querySelector('.settings-nav [role="tablist"]');
      return list && list.scrollHeight <= list.clientHeight;
    }, undefined, { timeout: 3000 });
    for (const height of [660, 620, 700, 590]) {
      await page.setViewportSize({ width: 1130, height });
      await page.waitForTimeout(350);
      assert.deepEqual(await cutTabs(page), [], `at rest, ${height}px`);
      const search = page.getByLabel('Search settings', { exact: true });
      const pinned = await search.boundingBox();
      const max = await page.locator('.settings-nav [role="tablist"]').evaluate((nav: HTMLElement) => nav.scrollHeight - nav.clientHeight);
      for (const top of [Math.round(max / 2), max]) {
        await page.locator('.settings-nav [role="tablist"]').evaluate((nav: HTMLElement, value: number) => { nav.scrollTop = value; }, top);
        await page.waitForTimeout(450);
        assert.deepEqual(await cutTabs(page), [], `scrolled to ${top} of ${max}, ${height}px`);
        assert.deepEqual(await search.boundingBox(), pinned, 'scrolling the page list keeps search in place');
      }
      if (height === 660 && process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/settings-nav-${colorScheme}.png` });
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Appearance stays selected through filtering, keyboard navigation and a change of window width', async () => {
  const f = await fixture({ width: 1130, height: 650, colorScheme: 'dark' });
  try {
    const page: import('playwright-core').Page = f.page;
    await openSettings(page, 'General');
    const tabs = page.getByRole('tablist', { name: 'Settings sections' });
    const search = page.getByLabel('Search settings', { exact: true });
    const groups = tabs.locator('.settings-section-link');
    const order = ['Personal', 'Integrations', 'Coding', 'Archived'];
    const selected = async (name: string) => {
      await tabs.getByRole('tab', { name, exact: true, selected: true }).waitFor();
      await page.getByRole('tabpanel', { name, exact: true }).waitFor();
    };
    const appearance = tabs.getByRole('tab', { name: 'Appearance', exact: true });
    const wholeTabs = () => page.waitForFunction(() => {
      const strip = document.querySelector('[role="tablist"][aria-orientation="horizontal"]');
      if (!strip) return false;
      const bounds = strip.getBoundingClientRect();
      const visible = [...strip.querySelectorAll('[role="tab"]')].filter(tab => {
        const box = tab.getBoundingClientRect();
        return box.width && getComputedStyle(tab).visibility === 'visible' &&
          box.right > bounds.left + 1 && box.left < bounds.right - 1;
      });
      return visible.some(tab => tab.getAttribute('aria-selected') === 'true') && visible.every(tab => {
        const box = tab.getBoundingClientRect();
        return box.left >= bounds.left - 1 && box.right <= bounds.right + 1 &&
          box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1;
      });
    });
    await tabs.getByRole('tab', { name: 'General', exact: true }).press('ArrowDown');
    await selected('Appearance');
    for (const width of [1130, 400, 560, 720, 1130]) {
      await page.setViewportSize({ width, height: 650 });
      const narrow = width < 761;
      await tabs.and(page.locator(narrow ? '[aria-orientation="horizontal"]' : '[aria-orientation="vertical"]')).waitFor();
      await selected('Appearance');
      if (!narrow) assert.deepEqual(await groups.allTextContents(), order);
      const pinned = await search.boundingBox();
      await search.fill('corner style');
      await page.getByRole('radiogroup', { name: 'Corner style' }).waitFor();
      assert.deepEqual(await tabs.getByRole('tab').allTextContents(), ['Appearance']);
      await search.press('Escape');
      await selected('Appearance');
      if (!narrow) assert.deepEqual(await groups.allTextContents(), order);
      await search.press('Enter');
      await appearance.and(page.locator(':focus')).waitFor();
      await page.keyboard.press(narrow ? 'ArrowLeft' : 'ArrowUp');
      await selected('General');
      await page.keyboard.press(narrow ? 'ArrowRight' : 'ArrowDown');
      await selected('Appearance');
      if (narrow) {
        const previous = page.getByRole('button', { name: 'Previous settings page', exact: true });
        const next = page.getByRole('button', { name: 'Next settings page', exact: true });
        await wholeTabs();
        await previous.click();
        await selected('General');
        await wholeTabs();
        assert.ok(await previous.isDisabled());
        await next.click();
        await selected('Appearance');
        await wholeTabs();
      }
      assert.deepEqual(await search.boundingBox(), pinned);
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

// Masih, 10 Nov: "Back to app", "Settings" and Search touched in his 750 px window, and so did every section heading.
test('Settings title and section headings keep room around them at every window height', async () => {
  const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, width: 1100, height: 750 }), { page } = f;
  try {
    await f.open('chat-a');
    await openSettings(page);
    for (const height of [600, 750, 1000, 1300]) {
      await page.setViewportSize({ width: 1100, height });
      await page.waitForTimeout(350);
      if (process.env.SHOTS && height === 750) await page.screenshot({ path: `${process.env.SHOTS}/settings-nav-750.png` });
      const gaps = await page.locator('.settings-nav').evaluate((nav: HTMLElement) => {
        const box = (el: Element | null) => el!.getBoundingClientRect();
        const title = box(nav.querySelector('.settings-title'));
        // The next tab can paint its whole box, not just its label.
        const headings = [...nav.querySelectorAll('.settings-section-link')].map(h => {
          const above = h.parentElement!.previousElementSibling?.lastElementChild;
          const range = document.createRange();
          range.selectNodeContents(h);
          const label = range.getBoundingClientRect();
          return { above: above ? label.top - box(above).bottom : null, below: box(h.nextElementSibling).top - label.bottom };
        });
        return { above: title.top - box(nav.querySelector('.back-link')).bottom, below: box(nav.querySelector('.search-field')).top - title.bottom, headings };
      });
      assert.ok(gaps.above >= 8 && gaps.below >= 8, `${height}px: title gaps ${JSON.stringify(gaps)}`);
      for (const heading of gaps.headings) {
        assert.ok((heading.above === null || heading.above >= 12) && heading.below >= 6,
          `${height}px: heading clearance ${JSON.stringify(heading)}`);
      }
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

// specs/settings.md S8: Search narrows the open page's rows as well as the list of pages, as the ChatGPT app's does.
test('Settings search hides the open page rows that miss its words, and brings them back when cleared', async () => {
  const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, width: 1100, height: 750 }), { page } = f;
  try {
    await f.open('chat-a');
    await openSettings(page);
    await page.getByRole('tab', { name: 'General', exact: true }).click();
    const panel = page.locator('[role="tabpanel"]:not([hidden])');
    type Row = { text: string; shown: boolean };
    const rows = (): Promise<Row[]> => panel.locator('.settings-row:not(.settings-actions)').evaluateAll((list: HTMLElement[]) =>
      list.map(row => ({ text: (row.textContent ?? '').toLowerCase(), shown: row.getClientRects().length > 0 })));
    await panel.getByText('Send shortcut', { exact: true }).waitFor();
    const all = await rows();
    await page.getByRole('searchbox', { name: 'Search settings' }).or(page.getByLabel('Search settings')).first().fill('send');
    await page.waitForTimeout(200);
    const narrowed = await rows();
    assert.ok(narrowed.some((row: Row) => row.shown), 'a matching row stays');
    assert.ok(narrowed.filter((row: Row) => row.shown).every((row: Row) => row.text.includes('send')), 'every row left mentions the word');
    assert.ok(narrowed.filter((row: Row) => row.shown).length < all.filter((row: Row) => row.shown).length, 'rows that miss it hide');
    await page.getByRole('searchbox', { name: 'Search settings' }).or(page.getByLabel('Search settings')).first().fill('');
    await page.waitForTimeout(200);
    assert.deepEqual((await rows()).map((row: Row) => row.shown), all.map((row: Row) => row.shown), 'clearing brings every row back');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Narrow Settings keeps the selected section in view and separates wide fields from compact switches', async () => {
  const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, width: 1100, height: 750 }), { page } = f;
  try {
    await f.open('chat-a');
    await openSettings(page);
    const tabs = page.getByRole('tablist', { name: 'Settings sections' });
    await tabs.getByRole('tab', { name: 'Archived chats' }).click();
    await page.setViewportSize({ width: 400, height: 750 });
    await page.locator('.settings-nav [aria-orientation="horizontal"]').waitFor();
    const strip = await tabs.evaluate((list: HTMLElement) => {
      const area = list.getBoundingClientRect();
      const selected = list.querySelector('[aria-selected="true"]')!.getBoundingClientRect();
      return {
        visible: selected.left >= area.left - 1 && selected.right <= area.right + 1,
        oneRow: list.scrollHeight <= list.clientHeight + 1 && list.scrollWidth > list.clientWidth,
      };
    });
    assert.deepEqual(strip, { visible: true, oneRow: true });
    await tabs.getByRole('tab', { name: 'Archived chats' }).press('Home');
    const general = page.getByRole('tabpanel', { name: 'General', exact: true });
    const toggle = general.getByRole('switch', { name: 'Confirm before deleting chats' });
    const field = general.getByRole('combobox', { name: 'Send shortcut' });
    const geometry = (control: HTMLElement) => {
      const box = control.getBoundingClientRect();
      const row = control.closest('.settings-row')!;
      const text = row.querySelector('.settings-row-text')!.getBoundingClientRect();
      return {
        beside: box.left >= text.right && box.top < text.bottom,
        beneath: box.top >= text.bottom + 4 && Math.abs(box.left - text.left) <= 1,
        fits: box.right <= row.getBoundingClientRect().right && box.right <= innerWidth,
      };
    };
    assert.deepEqual(await toggle.evaluate(geometry), { beside: true, beneath: false, fits: true });
    assert.deepEqual(await field.evaluate(geometry), { beside: false, beneath: true, fits: true });
    await captureReview(page, 'settings-narrow-general');
    await field.scrollIntoViewIfNeeded();
    await captureReview(page, 'settings-narrow-choices');
    await page.setViewportSize({ width: 1100, height: 750 });
    await page.locator('.settings-nav [aria-orientation="vertical"]').waitFor();
    assert.deepEqual(await field.evaluate(geometry), { beside: true, beneath: false, fits: true });
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Narrow Settings keeps search focus and restores a reachable tab after an unmatched query', async () => {
  const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, width: 1100, height: 750, colorScheme: 'dark' });
  const { page } = f;
  try {
    await f.open('chat-a');
    await openSettings(page);
    const tabs = page.getByRole('tablist', { name: 'Settings sections' });
    await tabs.getByRole('tab', { name: 'Archived chats' }).click();
    await page.setViewportSize({ width: 360, height: 640 });
    await page.locator('.settings-nav [aria-orientation="horizontal"]').waitFor();
    const search = page.getByLabel('Search settings', { exact: true });
    const panel = page.locator('.settings-page').getByRole('tabpanel');
    const focused = (element: HTMLElement) => document.activeElement === element;
    const visibleTab = async (name: string) => {
      const current = tabs.getByRole('tab', { name, exact: true, selected: true });
      await current.waitFor();
      assert.ok(await current.evaluate((tab: HTMLElement) => {
        const bounds = tab.closest('[role="tablist"]')!.getBoundingClientRect();
        const box = tab.getBoundingClientRect();
        return box.left >= Math.max(0, bounds.left) - 1 && box.right <= Math.min(innerWidth, bounds.right) + 1;
      }), name + ' stays inside the visible strip');
      return current;
    };

    await search.fill('repository');
    await visibleTab('Git & worktrees');
    assert.ok(await search.evaluate(focused));
    await search.fill('unknown-setting-4821');
    await tabs.getByText('No setting matches.').waitFor();
    assert.equal(await panel.count(), 0, 'unrelated settings cannot be changed behind an empty search');
    await page.keyboard.press('Escape');
    assert.equal(await search.inputValue(), '');
    assert.ok(await search.evaluate(focused));
    const git = await visibleTab('Git & worktrees');
    await panel.waitFor();
    await page.keyboard.press('ArrowDown');
    assert.ok(await git.evaluate(focused));
    for (const [key, name] of [['Home', 'General'], ['End', 'Archived chats']] as const) {
      await page.keyboard.press(key);
      assert.ok(await (await visibleTab(name)).evaluate(focused));
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
