import type { Page } from 'playwright-core';
import type { TestContext } from 'node:test';
const { test }: typeof import('node:test') = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { openSettings, leaveSettings, chooseOption, captureReview } = require('./controls.cts');

const pages = ['Workflows', 'Schedule', 'Love Spot', 'Ledger', 'Elpis', 'Observability', 'Customize'];
async function sidebarPages(t: TestContext) {
  const f = await fixture({ height: 980, routes: {
    '/api/customize': () => ({
      skills: { data: [], errors: [] },
      plugins: { data: [], write: { available: false } },
      connectors: { data: [], write: { available: false } },
    }),
  }, storage: {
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
    await display('Observability').waitFor();
  };
  const display = (name: string) => page.getByRole('combobox', { name: `${name} sidebar display`, exact: true });
  const choose = async (name: string, label: 'Icon and text' | 'Icon only' | 'Hidden') => {
    await chooseOption(display(name), { label });
    assert.equal(await display(name).innerText(), label);
  };
  const check = async (expected: string[]) => {
    await sidebar.locator('section[aria-label="Pinned"] [data-thread-id="chat-b"]').waitFor();
    await sidebar.locator('section[aria-label="Recents"] [data-thread-id="chat-a"]').waitFor();
    assert.deepEqual(await nav.getByRole('button').allTextContents(), ['New chat', ...expected.map(name => name === 'Schedule' ? '' : name)]);
  };
  const quickMenu = async () => {
    await sidebar.getByRole('button', { name: 'Sidebar sections', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Pages', exact: true }).click();
    const menu = page.getByRole('menu', { name: 'Pages', exact: true });
    await menu.getByRole('menuitemcheckbox').first().waitFor();
    assert.equal(await menu.locator('[role="menuitemcheckbox"] > svg:first-child').count(), pages.length);
    await captureReview(page, 'sidebar-page-icons');
    return menu;
  };
  return { page, nav, settings, display, choose, check, quickMenu };
}

test('General can hide Schedule separately and every page while keeping New chat and chat groups', async t => {
  const { page, settings, choose, check } = await sidebarPages(t);
  await settings();
  await choose('Schedule', 'Hidden');
  await leaveSettings(page);
  await check(pages.filter(name => name !== 'Schedule'));
  await settings();
  for (const name of pages.filter(name => name !== 'Schedule')) await choose(name, 'Hidden');
  assert.ok(await page.getByRole('button', { name: 'All icons', exact: true }).isDisabled());
  await leaveSettings(page);
  await check([]);
  await page.reload();
  await check([]);
});

test('All icons changes only visible pages and restores labels in the saved order', async t => {
  const { page, nav, settings, display, choose, check } = await sidebarPages(t);
  const order = ['Workflows', 'Schedule', 'Ledger', 'Love Spot', 'Elpis', 'Observability'];
  await settings();
  await page.getByRole('button', { name: 'Move Ledger up', exact: true }).click();
  await choose('Customize', 'Hidden');
  await choose('Observability', 'Icon only');
  await page.getByRole('button', { name: 'All icons', exact: true }).press('Enter');
  for (const name of order) assert.equal(await display(name).innerText(), 'Icon only', name);
  assert.equal(await display('Customize').innerText(), 'Hidden');
  await captureReview(page, 'sidebar-all-icons-settings');
  await leaveSettings(page);
  await page.reload();
  await nav.getByRole('button', { name: 'Schedule' }).waitFor();
  assert.deepEqual(await nav.getByRole('button').evaluateAll(rows => rows.map(row => row.getAttribute('aria-label'))),
    ['New chat', ...order]);
  await check(order.map(() => ''));
  await captureReview(page, 'sidebar-all-icons');
  await page.keyboard.press('Control+u');
  await page.getByRole('radiogroup', { name: 'Customize', exact: true }).waitFor();
  await settings();
  await page.getByRole('button', { name: 'Icons and text', exact: true }).click();
  assert.equal(await display('Customize').innerText(), 'Hidden');
  await leaveSettings(page);
  await check(order);
});

test('keyboard reordering keeps a hidden page in its original slot across reload', async t => {
  const { page, nav, settings, choose, check } = await sidebarPages(t);
  await settings();
  await choose('Love Spot', 'Hidden');
  await leaveSettings(page);
  await nav.getByRole('button', { name: 'Ledger', exact: true }).press('Alt+ArrowUp');
  await page.reload();
  await check(['Ledger', 'Workflows', 'Schedule', 'Elpis', 'Observability', 'Customize']);
  await settings();
  await choose('Love Spot', 'Icon and text');
  await leaveSettings(page);
  await check(['Ledger', 'Love Spot', 'Workflows', 'Schedule', 'Elpis', 'Observability', 'Customize']);
});

test('Pages submenu restores individual pages and resets page order without resetting chat groups', async t => {
  const { page, settings, display, choose, check, quickMenu } = await sidebarPages(t);
  await settings();
  await page.getByRole('button', { name: 'Move Ledger up', exact: true }).click();
  await choose('Observability', 'Hidden');
  await choose('Schedule', 'Hidden');
  await leaveSettings(page);
  await check(['Workflows', 'Ledger', 'Love Spot', 'Elpis', 'Customize']);
  const menu = await quickMenu();
  await menu.getByRole('menuitemcheckbox', { name: 'Observability', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await settings();
  assert.equal(await display('Observability').innerText(), 'Icon and text');
  assert.equal(await display('Schedule').innerText(), 'Hidden');
  await leaveSettings(page);
  await (await quickMenu()).getByRole('menuitem', { name: 'Reset pages', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await check(pages);
  await settings();
  assert.equal(await display('Schedule').innerText(), 'Icon only');
  assert.equal(await page.getByRole('switch', { name: 'Show Projects in the sidebar', exact: true }).getAttribute('aria-checked'), 'false');
});

test('keyboard display choices survive reload, retain page access and reset to labeled buttons', async t => {
  const { page, nav, settings, display, check, quickMenu } = await sidebarPages(t);
  await settings();
  const keyboardChoice = async (name: string, keys: string[], label: string) => {
    const trigger = display(name);
    await trigger.press('Enter');
    const list = page.getByRole('listbox');
    await list.waitFor();
    assert.deepEqual(await list.getByRole('option').allInnerTexts(), ['Icon and text', 'Icon only', 'Hidden']);
    for (const key of keys) await page.keyboard.press(key);
    await page.keyboard.press('Enter');
    await list.waitFor({ state: 'detached' });
    assert.equal(await trigger.innerText(), label);
  };
  await keyboardChoice('Observability', ['Home', 'ArrowDown'], 'Icon only');
  await keyboardChoice('Customize', ['End'], 'Hidden');
  assert.equal(await display('Schedule').innerText(), 'Icon only');
  await leaveSettings(page);
  await page.reload();
  await page.locator('.startup-splash').waitFor({ state: 'detached' });
  const button = (name: string) => nav.getByRole('button', { name, exact: true });
  const menu = await quickMenu();
  const visibility = menu.getByRole('menuitemcheckbox', { name: 'Observability', exact: true });
  assert.equal(await visibility.getAttribute('aria-checked'), 'true');
  await visibility.click();
  await page.locator('aside.sidebar nav [aria-label="Observability"]').waitFor({ state: 'detached' });
  assert.equal(await visibility.getAttribute('aria-checked'), 'false');
  await visibility.click();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  for (const name of ['Observability', 'Schedule']) {
    const icon = button(name);
    await icon.hover();
    assert.equal((await icon.innerText()).trim(), '');
    await page.getByRole('tooltip').filter({ hasText: new RegExp('^' + name) }).waitFor();
    assert.ok(await icon.locator('svg').first().isVisible());
  }
  assert.equal(await button('Customize').count(), 0);
  await button('Observability').click();
  await page.getByRole('heading', { name: 'Observability', exact: true }).first().waitFor();
  await page.keyboard.press('Control+u');
  await page.getByRole('radiogroup', { name: 'Customize', exact: true }).waitFor();
  assert.equal(await button('Customize').count(), 0, 'shortcut navigation must not unhide a page');
  await settings();
  assert.equal(await display('Observability').innerText(), 'Icon only');
  assert.equal(await display('Schedule').innerText(), 'Icon only');
  assert.equal(await display('Customize').innerText(), 'Hidden');
  await keyboardChoice('Customize', ['Home'], 'Icon and text');
  await page.getByRole('button', { name: 'Reset pages', exact: true }).click();
  await leaveSettings(page);
  await page.reload();
  await check(pages);
});
