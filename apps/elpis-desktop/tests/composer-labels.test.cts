import type { Locator, Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert = require('node:assert/strict');
const { fixture, CWD } = require('./parity-fixture.cts');
const { captureReview } = require('./controls.cts');

test('button visibility scrolls independently of label and restore actions on a short screen', async t => {
  const f = await fixture({ width: 1100, height: 540, colorScheme: 'dark', showScrollbars: true });
  t.after(() => f.close());
  const page: Page = f.page;
  await f.open('chat-a');
  const bar = page.getByRole('group', { name: 'Chat controls', exact: true });
  await bar.press('Shift+F10');
  const menu = page.getByRole('menu', { name: 'Chat controls', exact: true });
  const labels = menu.getByRole('menuitem', { name: 'Show labels', exact: true });
  await menu.getByText('Show buttons in chat', { exact: true }).waitFor();
  const actions = () => menu.getByRole('menuitem').evaluateAll(items => items.map(item => {
    const box = item.getBoundingClientRect();
    const frame = item.closest('[role="menu"]')!.getBoundingClientRect();
    return { top: box.top, inView: box.top >= frame.top && box.bottom <= frame.bottom };
  }));
  const before = await actions();
  assert.ok(before.length >= 4 && before.every(item => item.inView), 'all common actions appear on opening');
  await captureReview(page, 'composer-controls-short');
  await menu.getByRole('menuitemcheckbox', { name: 'RAG', exact: true }).click();
  assert.deepEqual(await actions(), before, 'scrolling to the last button keeps the actions in place');
  await labels.click();
  const submenu = page.getByRole('menu', { name: 'Show labels', exact: true });
  await submenu.getByText('Button labels', { exact: true }).waitFor();
  await captureReview(page, 'composer-controls-labels-short');
  await page.keyboard.press('Escape');
  await submenu.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.deepEqual(f.errors, []);
});

test('All icons leaves hidden controls, their label choices and a draft intact', async t => {
  const f = await fixture({ width: 1440, height: 980, storage: {
    'elpis-preferences-v1': JSON.stringify({
      hiddenComposerControls: 'permissions', showContextUsage: false,
      composerControlLabels: JSON.stringify({ permissions: false, context: true, add: true }),
    }),
  } });
  t.after(() => f.close());
  const page: Page = f.page;
  await f.open('chat-a');
  const bar = page.getByRole('group', { name: 'Chat controls', exact: true });
  const menu = page.getByRole('menu', { name: 'Chat controls', exact: true });
  const project = page.locator('.composer-meta').getByRole('button', { name: 'Change folder', exact: true });
  const agents = page.getByRole('group', { name: 'Elpis features' })
    .getByRole('button', { name: 'Subagents', exact: true });
  const add = bar.getByRole('button', { name: 'Add files and more', exact: true });
  const draft = 'Keep this draft — ادامه بده';
  await f.composer.fill(draft);
  await project.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'All icons', exact: true }).click();
  await menu.waitFor({ state: 'hidden' });
  for (const button of [add, project, agents]) {
    assert.equal((await button.innerText()).trim(), '');
    assert.ok(await button.locator('svg').first().isVisible());
  }
  assert.equal(await f.composer.inputValue(), draft);
  await captureReview(page, 'composer-all-icons');
  await page.reload();
  await f.open('chat-a');
  await f.composer.fill(draft);
  await bar.press('Shift+F10');
  await menu.getByRole('menuitem', { name: 'Icons and text', exact: true }).click();
  await menu.waitFor({ state: 'hidden' });
  assert.equal((await add.innerText()).trim(), 'Add');
  assert.equal((await agents.innerText()).trim(), 'Subagents');
  assert.equal((await project.innerText()).trim(), CWD.split('/').at(-1));
  assert.equal(await f.composer.inputValue(), draft);
  await bar.press('Shift+F10');
  for (const name of ['Permissions', 'Context usage']) {
    assert.equal(await menu.getByRole('menuitemcheckbox', { name, exact: true }).getAttribute('aria-checked'), 'false');
  }
  await menu.getByRole('menuitem', { name: 'Show labels', exact: true }).click();
  const labels = page.getByRole('menu', { name: 'Show labels', exact: true });
  assert.equal(await labels.getByRole('menuitemcheckbox', { name: 'Permissions' }).getAttribute('aria-checked'), 'false');
  assert.equal(await labels.getByRole('menuitemcheckbox', { name: 'Context usage' }).getAttribute('aria-checked'), 'true');
  assert.deepEqual(f.errors, []);
});

test('label choices survive hiding and restoring controls, while Reset restores the defaults', async t => {
  const f = await fixture({
    width: 1440, height: 980,
    routes: {
      '/api/threads/chat-a/permissions': (body: unknown) => body,
      '/api/threads/chat-a/context': () => ({ threadId: 'chat-a', ledger: { used: 250, window: 1000, categories: [] } }),
    },
  });
  t.after(() => f.close());
  const page: Page = f.page;
  const bar = page.getByRole('group', { name: 'Chat controls', exact: true });
  const permissions = bar.getByRole('button', { name: 'Change permissions', exact: true });
  const add = bar.getByRole('button', { name: 'Add files and more', exact: true });
  const context = bar.getByRole('button', { name: 'Context window: 25% used', exact: true });
  const project = page.locator('.composer-meta').getByRole('button', { name: 'Change folder', exact: true });
  const agents = page.getByRole('group', { name: 'Elpis features' })
    .getByRole('button', { name: 'Subagents', exact: true });
  const menu = page.getByRole('menu', { name: 'Chat controls', exact: true });
  const labels = page.getByRole('menu', { name: 'Show labels', exact: true });
  const item = (name: string) => menu.getByRole('menuitem', { name, exact: true });
  async function toggle(list: Locator, name: string, checked: boolean) {
    const row = list.getByRole('menuitemcheckbox', { name, exact: true });
    assert.equal(await row.getAttribute('aria-checked'), String(!checked), name);
    await row.click();
    assert.equal(await row.getAttribute('aria-checked'), String(checked), name);
  }
  async function checkLabels(custom: boolean) {
    await agents.waitFor();
    await permissions.waitFor();
    await add.waitFor();
    await context.waitFor();
    await project.waitFor();
    assert.equal((await add.innerText()).trim(), custom ? 'Add' : '');
    assert.equal((await context.innerText()).trim(), custom ? 'Context' : '');
    assert.equal((await project.innerText()).trim(), custom ? '' : CWD.split('/').at(-1));
    for (const button of [context, project]) {
      assert.ok(await button.evaluate(element => {
        const icon = element.querySelector('svg')?.getBoundingClientRect();
        return !!icon?.width && element.scrollWidth <= element.clientWidth + 1;
      }), 'the icon and any requested label fit inside their control');
    }
    assert.equal((await agents.innerText()).trim(), custom ? '' : 'Subagents');
    assert.equal(Boolean((await permissions.innerText()).trim()), !custom);
    assert.equal(await agents.getAttribute('aria-pressed'), 'true');
  }

  await f.open('chat-a');
  await checkLabels(false);
  assert.equal(await permissions.getAttribute('aria-description'), 'Ask for approval');
  await project.click({ button: 'right' });
  await item('Show labels').click();
  await toggle(labels, 'Add files and more', true);
  await toggle(labels, 'Permissions', false);
  await toggle(labels, 'Context usage', true);
  await toggle(labels, 'Project name', false);
  await toggle(labels, 'Subagents', false);
  await page.keyboard.press('Escape');
  await labels.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await checkLabels(true);

  await bar.press('Shift+F10');
  await toggle(menu, 'Permissions', false);
  await toggle(menu, 'Context usage', false);
  await toggle(menu, 'Project name', false);
  await toggle(menu, 'Subagents', false);
  await page.keyboard.press('Escape');
  await page.reload();
  await f.open('chat-a');
  await page.getByRole('button', { name: 'Smart Prune', exact: true }).waitFor();
  assert.equal(await permissions.count(), 0);
  assert.equal(await bar.locator('[data-composer-control="context"]').count(), 0);
  assert.equal(await project.count(), 0);
  assert.equal(await agents.count(), 0);
  await f.composer.fill('Preserve this draft');
  const saved = page.waitForResponse('**/api/threads/chat-a/permissions');
  await f.composer.press('Shift+Tab');
  assert.deepEqual(await (await saved).json(), { permissions: 'auto' });
  await bar.press('Shift+F10');
  await item('Show all controls').click();
  await checkLabels(true);
  assert.equal(await permissions.getAttribute('aria-description'), 'Approve for me');

  await bar.press('Shift+F10');
  await toggle(menu, 'Subagents', false);
  await item('Reset controls').click();
  await checkLabels(false);
  assert.equal(await permissions.getAttribute('aria-description'), 'Approve for me');
  assert.equal(await f.composer.inputValue(), 'Preserve this draft');
  assert.deepEqual(f.errors, []);
});

test('slash commands temporarily open hidden controls and Escape returns typing to the composer', async t => {
  const f = await fixture({ storage: {
    'elpis-preferences-v1': JSON.stringify({ hiddenComposerControls: 'model,effort,permissions' }),
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  const page: Page = f.page;
  const composer: Locator = f.composer;
  const controls = page.locator('.composer-controls :is([data-composer-control="model"], [data-composer-control="effort"], [data-composer-control="permissions"])');
  assert.equal(await controls.count(), 0);
  for (const [command, popup] of [
    ['/model', page.getByRole('combobox', { name: 'Search models', exact: true })],
    ['/effort', page.getByRole('option', { name: 'low', exact: true })],
    ['/permissions', page.getByRole('menuitem', { name: /Ask for approval/ })],
  ] as const) {
    await composer.fill(command);
    await page.getByRole('listbox', { name: 'Slash commands' })
      .getByRole('option', { selected: true }).filter({ hasText: command }).waitFor();
    await composer.press('Enter');
    if (command === '/permissions') {
      const permissions = controls.and(page.locator('[aria-label="Change permissions"]'));
      await permissions.waitFor();
      await permissions.and(page.locator('[aria-expanded="true"]')).waitFor();
      await page.getByRole('menu').getByText('Ask for approval', { exact: true }).waitFor();
    }
    await popup.waitFor();
    await page.waitForFunction(() => document.activeElement?.closest('[role="listbox"],[role="menu"],[role="dialog"],input[role="combobox"]') != null);
    await page.keyboard.press('Escape');
    await popup.waitFor({ state: 'detached' });
    await controls.first().waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.activeElement?.matches('.composer textarea'));
    await page.keyboard.type('Still typing');
    assert.equal(await composer.inputValue(), 'Still typing', command);
  }
  assert.equal(f.posts.some((post: { path: string }) => post.path.endsWith('/turns')), false);
  assert.deepEqual(f.errors, []);
});

test('cancelling /yolo with permissions hidden returns to the draft without changing access', async t => {
  const f = await fixture({ storage: {
    'elpis-preferences-v1': JSON.stringify({ hiddenComposerControls: 'permissions' }),
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  const page: Page = f.page;
  const composer: Locator = f.composer;
  const trigger = page.locator('.composer-controls [data-composer-control="permissions"]');
  assert.equal(await trigger.count(), 0);
  await composer.fill('/yolo');
  await composer.press('Enter');
  await page.getByRole('menuitem').filter({ hasText: 'Bypass permissions' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Bypass permissions?' });
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
  await cancel.and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'detached' });
  await trigger.waitFor({ state: 'detached' });
  await composer.and(page.locator(':focus')).waitFor();
  await page.keyboard.type('Keep current access');
  assert.equal(await composer.inputValue(), 'Keep current access');
  assert.deepEqual(f.posts.filter((post: { path: string }) => /\/(permissions|turns)$/.test(post.path)), []);
  assert.deepEqual(f.errors, []);
});

test('right-click icons identify every control separately from checked state in both menus', async t => {
  const f = await fixture({ width: 1376, height: 776, deviceScaleFactor: 1.8, storage: {
    'elpis-preferences-v1': JSON.stringify({ interfaceFont: 'serif', interfaceSize: 's', selectedPalette: 'palette-teal', cornerStyle: 'rounded' }),
  } });
  t.after(() => f.close());
  const page: Page = f.page;
  await f.open('chat-a');
  const menu = page.getByRole('menu', { name: 'Chat controls', exact: true });
  const bar = page.getByRole('group', { name: 'Chat controls', exact: true });
  await f.composer.fill('Keep this draft');
  await bar.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'All icons', exact: true }).click();
  await menu.waitFor({ state: 'hidden' });
  await page.reload();
  await f.open('chat-a');
  await bar.getByRole('button', { name: 'Add files and more', exact: true }).click({ button: 'right' });
  const checkIcons = async (popup: Locator) => {
    const rows = popup.getByRole('menuitemcheckbox');
    await rows.first().waitFor();
    const metrics = await rows.evaluateAll(items => items.map(row => {
      const icon = row.querySelector(':scope > [data-control-symbol] :is(img,svg)')?.getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      const check = row.querySelector('.hud-menu-check')?.getBoundingClientRect();
      return {
        // Device scaling may represent a 16px rect as 15.99997px.
        centered: !!icon && Math.abs(icon.width - 16) < 0.01 && Math.abs(icon.height - 16) < 0.01 &&
          Math.abs(icon.y + icon.height / 2 - bounds.y - bounds.height / 2) <= 1,
        checked: row.getAttribute('aria-checked') === 'true',
        mark: !!check && check.left > bounds.x + bounds.width / 2,
      };
    }));
    assert.equal(metrics.length, 17);
    assert.ok(metrics.every(item => item.centered && item.checked === item.mark), JSON.stringify(metrics));
  };
  await checkIcons(menu);
  await captureReview(page, 'chat-icons-restored');
  const plus = menu.getByRole('menuitemcheckbox', { name: 'Add files and more' });
  await plus.click();
  await checkIcons(menu);
  assert.equal(await plus.getAttribute('aria-checked'), 'false');
  await plus.click();
  await menu.getByRole('menuitem', { name: 'Show labels', exact: true }).click();
  await checkIcons(page.getByRole('menu', { name: 'Show labels', exact: true }));
  await captureReview(page, 'chat-icons-labels');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert.equal(await f.composer.inputValue(), 'Keep this draft');
  assert.deepEqual(f.errors, []);
});
