const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { captureReview, untilTrue } = require('./controls.cts');

test('customizing the composer keeps the draft and feature states, and survives a reload', async () => {
  const f = await fixture();
  try {
    const { page, composer } = f;
    await f.open('chat-a');
    await composer.fill('Draft پیش‌نویس');
    const features = page.getByRole('group', { name: 'Elpis features' });
    const agents = features.getByRole('button', { name: 'Subagents' });
    await agents.waitFor();
    assert.equal(await agents.getAttribute('aria-pressed'), 'true');
    await page.getByRole('button', { name: 'Change folder', exact: true }).click({ button: 'right' });
    for (const name of ['RAG', 'Project name', 'Permissions', 'Model']) {
      const row = page.getByRole('menuitemcheckbox', { name, exact: true });
      await row.click();
      assert.equal(await row.getAttribute('aria-checked'), 'false');
    }
    await captureReview(page, 'composer-visibility-choices');
    await page.keyboard.press('Escape');
    assert.equal(await composer.inputValue(), 'Draft پیش‌نویس');
    await page.reload();
    await f.open('chat-a');
    await agents.waitFor();
    assert.equal(await agents.getAttribute('aria-pressed'), 'true');
    await features.getByRole('button', { name: 'Smart Prune' }).waitFor();
    assert.equal(await features.getByRole('button', { name: 'RAG' }).count(), 0);
    assert.equal(await page.locator('.composer-meta .project-chip, .composer-controls .model-picker-trigger, .composer-controls [aria-label="Change permissions"]').count(), 0);
    await page.getByRole('combobox', { name: 'Reasoning effort' }).waitFor();
    assert.equal(f.posts.some((post: { path: string }) => post.path.endsWith('/context/switches')), false);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('the empty toolbar can restore everything on a narrow screen and hidden Send still accepts Enter', async () => {
  const f = await fixture({ colorScheme: 'dark' });
  try {
    const { page, composer } = f;
    await f.open('chat-a');
    await page.setViewportSize({ width: 720, height: 540 });
    const bar = page.locator('.composer .composer-controls');
    const footer = page.locator('.composer-meta');
    const checkFrame = async () => {
      await footer.locator('.feature-chip').first().waitFor();
      const bounds = await footer.evaluate((element: HTMLElement) => {
        const box = element.getBoundingClientRect();
        const input = document.querySelector('.composer')!.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          aligned: box.left === input.left && box.right === input.right,
          framed: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth]
            .every(width => parseFloat(width) > 0),
          contained: [...element.querySelectorAll('button')].every(button => {
            const rect = button.getBoundingClientRect();
            return rect.left > box.left && rect.right < box.right && rect.top > box.top && rect.bottom < box.bottom;
          }),
        };
      });
      assert.deepEqual(bounds, { aligned: true, framed: true, contained: true });
    };
    await checkFrame();
    await bar.click({ button: 'right', position: { x: 2, y: 2 } });
    const rows = page.getByRole('menuitemcheckbox');
    await rows.first().waitFor();
    for (const row of await rows.all()) await row.click();
    await page.keyboard.press('Escape');
    assert.equal(await bar.locator('button:visible').count(), 0);
    assert.equal(await page.locator('.composer-meta button:visible').count(), 0);
    assert.equal(await footer.isVisible(), false);
    await composer.fill('Send from keyboard');
    await composer.press('Enter');
    await untilTrue(async () => f.posts.some((post: { path: string; body: { text?: string } }) =>
      post.path === '/api/threads/chat-a/turns' && post.body.text === 'Send from keyboard'), 'Enter still sends with Send hidden');
    await captureReview(page, 'composer-visibility-empty');
    await bar.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Show all controls', exact: true }).click();
    await bar.getByRole('button', { name: 'Add files and more' }).waitFor();
    await bar.getByRole('button', { name: 'Change permissions' }).waitFor();
    await checkFrame();
    await captureReview(page, 'composer-visibility-restored');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Smooth keeps a hidden footer collapsed unless a live warning is visible', async () => {
  const f = await fixture({
    storage: { 'elpis-preferences-v1': JSON.stringify({
      cornerStyle: 'rounded', hiddenComposerControls: 'project,branch,smartPrune,subagents,rag',
    }) },
    routes: { '/api/threads/chat-a/resume': () => ({ __http: 503, error: { message: 'Live feed unavailable' } }) },
  });
  try {
    const { page } = f;
    await f.open('chat-a');
    await page.locator('html[data-corners="rounded"]').waitFor();
    const footer = page.locator('.composer-meta');
    const warning = footer.getByText(/Not following live .*Live feed unavailable/);
    await warning.waitFor();
    assert.equal(await footer.getByRole('button').count(), 0);
    await page.setViewportSize({ width: 720, height: 540 });
    await footer.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1130, height: 660 });
    await warning.waitFor();
    await f.open('chat-b');
    await footer.waitFor({ state: 'hidden' });
    await page.getByRole('group', { name: 'Chat controls' }).press('Shift+F10');
    await page.getByRole('menuitemcheckbox', { name: 'Subagents', exact: true }).click();
    await page.keyboard.press('Escape');
    await footer.getByRole('button', { name: 'Subagents' }).waitFor();
    assert.equal(await footer.getByRole('button').count(), 1);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('right-click in the text field keeps native editing and keyboard users can customize the toolbar', async () => {
  const f = await fixture();
  try {
    const { page, composer } = f;
    await f.open('chat-a');
    await page.evaluate(() => {
      // As in Electron, native editing and Change this live in the host's context menu.
      const desktop = Reflect.get(window, 'elpisDesktop');
      if (!desktop) throw Error('Desktop bridge missing');
      Reflect.set(desktop, 'improve', { onPoint: () => () => {} });
      window.addEventListener('contextmenu', event => queueMicrotask(() => {
        Reflect.set(window, 'cancelledEditMenu', event.defaultPrevented);
      }), { once: true });
    });
    await composer.fill('Keep this');
    await composer.click({ button: 'right' });
    assert.equal(await page.evaluate(() => Reflect.get(window, 'cancelledEditMenu')), false);
    assert.equal(await page.getByRole('menuitemcheckbox').count(), 0);
    await page.locator('.composer .composer-controls').press('Shift+F10');
    const add = page.getByRole('menuitemcheckbox', { name: 'Add files and more' });
    await add.waitFor();
    await page.keyboard.press('Home');
    await page.keyboard.press('Space');
    assert.equal(await add.getAttribute('aria-checked'), 'false');
    await page.keyboard.press('Escape');
    assert.equal(await composer.inputValue(), 'Keep this');
    assert.equal(await page.locator('.composer-plus').count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Zen customizes the plain composer separately and resets to no controls', async () => {
  const f = await fixture({ storage: { 'elpis-preferences-v1': JSON.stringify({
    hiddenComposerControls: 'send', composerControlLabels: JSON.stringify({ add: true }),
  }) } });
  try {
    const { page, composer } = f;
    await f.open('chat-a');
    const leaf = page.getByRole('button', { name: 'Zen', exact: true });
    const menu = page.getByRole('menu', { name: 'Chat controls', exact: true });
    const labels = page.getByRole('menu', { name: 'Show labels', exact: true });
    const item = (name: string) => menu.getByRole('menuitem', { name, exact: true });
    const send = page.locator('.composer .send-button');
    const add = page.locator('.composer .composer-plus');
    const customize = async () => {
      await composer.click({ button: 'right' });
      await menu.waitFor();
    };
    await composer.fill('Draft پیش‌نویس');
    await leaf.click();
    await customize();
    assert.equal(await menu.locator('[role="menuitemcheckbox"][aria-checked="true"]').count(), 0);
    await item('Show labels').click();
    await labels.waitFor();
    assert.equal(await labels.locator('[role="menuitemcheckbox"][aria-checked="true"]').count(), 0);
    await page.keyboard.press('Escape');
    await labels.waitFor({ state: 'hidden' });
    const row = menu.getByRole('menuitemcheckbox', { name: 'Send', exact: true });
    await row.click();
    assert.equal(await row.getAttribute('aria-checked'), 'true');
    assert.equal((await send.innerText()).trim(), '');
    await item('Show labels').click();
    await labels.getByRole('menuitemcheckbox', { name: 'Send', exact: true }).click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    assert.equal((await send.innerText()).trim(), 'Send');
    assert.equal(await add.count(), 0);
    await leaf.click();
    assert.equal(await send.count(), 0);
    assert.equal((await add.innerText()).trim(), 'Add');
    await leaf.click();
    assert.equal((await send.innerText()).trim(), 'Send');
    await send.click({ button: 'right' });
    await item('Show all controls').click();
    await add.waitFor();
    await page.locator('.composer-meta .feature-chip').first().waitFor();
    await customize();
    await item('Reset controls').click();
    await page.locator('.composer-controls').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.composer-meta button:visible').count(), 0);
    assert.equal(await composer.inputValue(), 'Draft پیش‌نویس');
    await customize();
    assert.equal(await menu.locator('[role="menuitemcheckbox"][aria-checked="true"]').count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
