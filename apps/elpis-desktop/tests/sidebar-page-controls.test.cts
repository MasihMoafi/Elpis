import type { Page } from 'playwright-core';
import type { TestContext } from 'node:test';
const { test }: typeof import('node:test') = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { openSettings, leaveSettings } = require('./controls.cts');

const pages = ['Lab', 'Workflows', 'Schedule', 'Love Spot', 'Ledger', 'Elpis', 'Observability', 'Customize'];
async function sidebarPages(t: TestContext) {
  const f = await fixture({ height: 980, storage: {
    'elpis-pinned-chats-v1': JSON.stringify(['chat-b']),
    'elpis-preferences-v1': JSON.stringify({ sidebarProjects: false }),
  } });
  t.after(async () => { await f.close(); assert.deepEqual(f.errors, []); });
  const page: Page = f.page;
  const sidebar = page.locator('aside.sidebar');
  const nav = sidebar.getByRole('navigation', { name: 'Workspace' });
  const settings = async () => {
    await openSettings(page, 'General');
    const sections = page.locator('details[aria-label="Sidebar sections"]');
    await sections.waitFor();
    if (await sections.getAttribute('open') === null) await sections.locator('summary').press('Enter');
    await toggle('Lab').waitFor();
  };
  const toggle = (name: string) => page.getByRole('switch', {
    name: name === 'Schedule' ? 'Show Schedule in the sidebar' : `Show ${name} page in the sidebar`, exact: true,
  });
  const check = async (expected: string[]) => {
    await sidebar.locator('section[aria-label="Pinned"] [data-thread-id="chat-b"]').waitFor();
    await sidebar.locator('section[aria-label="Recents"] [data-thread-id="chat-a"]').waitFor();
    assert.deepEqual(await nav.getByRole('button').allTextContents(), ['New chat', ...expected]);
  };
  const quickMenu = async () => {
    await sidebar.getByRole('button', { name: 'Sidebar sections', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Pages', exact: true }).click();
    return page.getByRole('menu', { name: 'Pages', exact: true });
  };
  return { page, nav, settings, toggle, check, quickMenu };
}

test('General can hide Schedule separately and every page while keeping New chat and chat groups', async t => {
  const { page, settings, toggle, check } = await sidebarPages(t);
  await settings();
  await toggle('Schedule').click();
  await leaveSettings(page);
  await check(pages.filter(name => name !== 'Schedule'));
  await settings();
  for (const name of pages.filter(name => name !== 'Schedule')) await toggle(name).click();
  await leaveSettings(page);
  await check([]);
  await page.reload();
  await check([]);
});

test('keyboard reordering keeps a hidden page in its original slot across reload', async t => {
  const { page, nav, settings, toggle, check } = await sidebarPages(t);
  await settings();
  await toggle('Love Spot').click();
  await leaveSettings(page);
  await nav.getByRole('button', { name: 'Ledger', exact: true }).press('Alt+ArrowUp');
  await page.reload();
  await check(['Lab', 'Ledger', 'Workflows', 'Schedule', 'Elpis', 'Observability', 'Customize']);
  await settings();
  await toggle('Love Spot').click();
  await leaveSettings(page);
  await check(['Lab', 'Ledger', 'Love Spot', 'Workflows', 'Schedule', 'Elpis', 'Observability', 'Customize']);
});

test('Pages submenu restores individual pages and resets page order without resetting chat groups', async t => {
  const { page, settings, toggle, check, quickMenu } = await sidebarPages(t);
  await settings();
  await page.getByRole('button', { name: 'Move Ledger up', exact: true }).click();
  await toggle('Lab').click();
  await toggle('Schedule').click();
  await leaveSettings(page);
  await check(['Workflows', 'Ledger', 'Love Spot', 'Elpis', 'Observability', 'Customize']);
  const menu = await quickMenu();
  await menu.getByRole('menuitemcheckbox', { name: 'Lab', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await settings();
  assert.equal(await toggle('Lab').getAttribute('aria-checked'), 'true');
  assert.equal(await toggle('Schedule').getAttribute('aria-checked'), 'false');
  await leaveSettings(page);
  await (await quickMenu()).getByRole('menuitem', { name: 'Reset pages', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await check(pages);
  await settings();
  assert.equal(await toggle('Schedule').getAttribute('aria-checked'), 'true');
  assert.equal(await page.getByRole('switch', { name: 'Show Projects in the sidebar', exact: true }).getAttribute('aria-checked'), 'false');
});
