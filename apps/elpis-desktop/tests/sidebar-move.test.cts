import type { fixture as Fixture } from './parity-fixture.cts';
import type { Page } from 'playwright-core';
const { dismissThreadMenu } = require('./controls.cts');
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture }: { fixture: typeof Fixture } = require('./parity-fixture.cts');

test('clicking Organize moves a recent chat to an existing project and back', async () => {
  const staticDir = process.env.ELPIS_STATUS_STATIC_DIR;
  const storage = { 'elpis-projects-v1': JSON.stringify({ projects: [
    { id: 'elpis', name: 'elpis', cwd: '/work/elpis' },
    { id: 'rag', name: 'rag', cwd: '/work/rag' },
    { id: 'uni', name: 'uni', cwd: '/work/uni' },
  ], selectedId: null }) };
  const f = await fixture({ ...(staticDir ? { staticDir } : {}), storage });
  const page = f.page as unknown as Page;
  const recents = page.locator('aside.sidebar section[aria-label="Recents"]');
  const project = page.locator('aside.sidebar').getByRole('group', { name: 'rag', exact: true });
  const row = () => page.locator('aside.sidebar [data-thread-id="chat-a"]').first();
  async function picker() {
    await row().hover();
    await row().getByRole('button', { name: 'Actions for Fix the parser' }).click();
    await page.getByRole('menuitem', { name: 'Organize', exact: true }).click();
    const submenu = page.getByRole('menu', { name: 'Organize', exact: true });
    await submenu.waitFor({ timeout: 2000 });
    await submenu.getByRole('menuitem', { name: 'Move to project…', exact: true }).click();
    const destinations = page.getByRole('menu', { name: 'Move to project…', exact: true });
    await destinations.waitFor();
    assert.equal(await page.getByRole('alertdialog').count(), 0);
    return destinations;
  }
  try {
    await recents.locator('[data-thread-id="chat-a"]').waitFor();
    let destinations = await picker();
    assert.ok(await destinations.getByRole('menuitem', { name: 'No project', exact: true }).isDisabled());
    await dismissThreadMenu(page);
    await destinations.waitFor({ state: 'hidden' });
    assert.equal(await recents.locator('[data-thread-id="chat-a"]').count(), 1, 'cancelling leaves the chat in Recents');
    destinations = await picker();
    await destinations.getByRole('menuitem', { name: 'rag', exact: true }).click();
    await project.locator('[data-thread-id="chat-a"]').waitFor();
    assert.equal(await recents.locator('[data-thread-id="chat-a"]').count(), 0);
    await page.reload();
    await project.locator('[data-thread-id="chat-a"]').waitFor();
    destinations = await picker();
    assert.ok(await destinations.getByRole('menuitem', { name: 'rag', exact: true }).isDisabled());
    await destinations.getByRole('menuitem', { name: 'No project', exact: true }).click();
    await recents.locator('[data-thread-id="chat-a"]').waitFor();
    assert.equal(await project.locator('[data-thread-id="chat-a"]').count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('long project menus scroll within a short window and keep mixed-language names readable', async () => {
  const projects = Array.from({ length: 32 }, (_, i) => ({ id: String(i), name: `Project ${i}`, cwd: `/work/${i}` }));
  const last = 'پروژه ' + 'release'.repeat(12);
  projects.push({ id: 'release', name: last, cwd: '/work/release' });
  const storage = {
    'elpis-projects-v1': JSON.stringify({ projects, selectedId: null }),
    'elpis-sidebar-folds-v1': JSON.stringify({ sections: { projects: true }, projects: {} }),
  };
  const staticDir = process.env.ELPIS_STATUS_STATIC_DIR;
  const f = await fixture({ ...(staticDir ? { staticDir } : {}), storage, colorScheme: 'dark', width: 1100, height: 600 });
  const page = f.page as unknown as Page;
  try {
    await page.locator('aside.sidebar [data-thread-id="chat-a"]').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Organize', exact: true }).hover();
    await page.getByRole('menuitem', { name: 'Move to project…', exact: true }).hover();
    const menu = page.getByRole('menu', { name: 'Move to project…', exact: true });
    const target = menu.getByRole('menuitem', { name: last, exact: true });
    await target.scrollIntoViewIfNeeded();
    assert.ok(await menu.evaluate(element => {
      const box = element.getBoundingClientRect();
      return element.scrollTop > 0 && element.scrollWidth <= element.clientWidth &&
        box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth;
    }));
    await target.click();
    await page.locator('aside.sidebar .project-group').filter({ hasText: last }).locator('[data-thread-id="chat-a"]').waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
