// Masih, 23 Oct: "we should add the import chats options like cloudroom does." Settings → Import chats lists Claude Code and Codex with their chats, imports on press, says what happened.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { openSettings } = require('./controls.cts');

test('Import chats offers Claude Code and Codex with their chats, imports on press, reports the result and refreshes the list', async () => {
  let chats = 60, codex = 3;
  const posts: { source: string }[] = [];
  const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, routes: { '/api/import-chats': (body: { source: string } | null) => {
    if (!body) return { days: 30, atATime: 50, sources: [{ id: 'claude-code', name: 'Claude Code', chats }, { id: 'codex', name: 'Codex', chats: codex }] };
    posts.push(body);
    if (body.source === 'codex') { codex = 0; return { imported: 3, skipped: [] }; }
    chats -= 50; return { imported: 49, skipped: ['This chat is empty.'] };
  } } });
  try {
    const { page } = f; page.setDefaultTimeout(7000);
    await openSettings(page); await page.getByRole('tab', { name: 'Import chats', exact: true }).click();
    const panel = page.getByRole('tabpanel');
    await panel.getByText('Import from Claude Code, Codex or fx without changing the originals.', { exact: false }).waitFor();
    await panel.getByText('60 chats from the last 30 days; 50 at a time.').waitFor();
    assert.equal(await panel.getByRole('button', { name: 'Import Claude Code chats' }).textContent(), 'Import 50', 'one press imports at most 50');
    await panel.getByRole('button', { name: 'Import Claude Code chats' }).click();
    await panel.getByText('Imported 49 chats from Claude Code. 1 skipped: This chat is empty.').waitFor();
    assert.deepEqual(posts, [{ source: 'claude-code' }]);
    await panel.getByText('10 chats from the last 30 days.').waitFor();
    await panel.getByText('3 chats from the last 30 days.').waitFor();
    await panel.getByRole('button', { name: 'Import Codex chats' }).click();
    await panel.getByText('Imported 3 chats from Codex.').waitFor();
    assert.deepEqual(posts, [{ source: 'claude-code' }, { source: 'codex' }]);
    assert.equal(await panel.getByRole('button', { name: 'Import Codex chats' }).count(), 0);
    await panel.getByText('10 chats from the last 30 days.').waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('fx imports saved text, refreshes the count and explains an unavailable command', async () => {
  let chats = 1;
  const posts: unknown[] = [];
  const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, routes: { '/api/import-chats': (body: unknown) => {
    if (!body) return { days: 30, atATime: 50, sources: [
      { id: 'fx', name: 'fx', chats, ...(chats ? {} : { unavailable: 'fx is unavailable.' }) },
    ] };
    posts.push(body);
    chats = 0;
    return { imported: 1, skipped: [] };
  } } });
  try {
    await openSettings(f.page, 'Import chats');
    const button = f.page.getByRole('button', { name: 'Import fx chats' });
    await button.click();
    await f.page.getByText('Imported 1 chat from fx.').waitFor();
    await f.page.getByText('fx is unavailable.', { exact: true }).waitFor();
    assert.equal(await button.isDisabled(), true);
    assert.deepEqual(posts, [{ source: 'fx' }]);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('fx removes the pending batch immediately and restores skipped chats before the next scan', async () => {
  const post = Promise.withResolvers<void>(), scan = Promise.withResolvers<void>();
  let submitted = false;
  const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, routes: { '/api/import-chats': async (body: unknown) => {
    if (body) {
      submitted = true;
      await post.promise;
      return { imported: 49, skipped: ['Chat unavailable.'] };
    }
    if (submitted) await scan.promise;
    return { days: 30, atATime: 50, sources: [{ id: 'fx', name: 'fx', chats: submitted ? 12 : 60 }] };
  } } });
  try {
    const { page } = f;
    await openSettings(page, 'Import chats');
    const button = page.getByRole('button', { name: 'Import fx chats' });
    await button.click();
    await page.getByText('10 chats from the last 30 days.').waitFor({ timeout: 1500 });
    assert.equal(await button.textContent(), 'Import 10');
    assert.equal(await button.isDisabled(), true);
    assert.equal(await page.getByText(/Imported 50/).count(), 0);
    await page.getByRole('tab', { name: 'General', exact: true }).click();
    await page.getByRole('tab', { name: 'Import chats', exact: true }).click();
    assert.equal(await button.textContent(), 'Import 10', 'returning to Settings keeps the pending batch out of the list');
    post.resolve();
    await page.getByText('Imported 49 chats from fx. 1 skipped: Chat unavailable.').waitFor();
    assert.equal(await button.textContent(), 'Import 11');
    scan.resolve();
    await page.getByText('12 chats from the last 30 days.').waitFor();
    assert.deepEqual(f.errors, []);
  } finally { post.resolve(); scan.resolve(); await f.close(); }
});

test('a refused import restores its count and keeps the reason through a rescan until retry', async () => {
  const refusal = Promise.withResolvers<void>();
  let attempts = 0;
  const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, routes: { '/api/import-chats': async (body: unknown) => {
    if (!body) return { days: 30, atATime: 50, sources: [{ id: 'codex', name: 'Codex', chats: attempts > 1 ? 0 : 2 }] };
    if (++attempts === 1) {
      await refusal.promise;
      return { __http: 409, error: 'An import is already running.' };
    }
    return { imported: 2, skipped: [] };
  } } });
  try {
    const { page } = f;
    await openSettings(page, 'Import chats');
    const button = page.getByRole('button', { name: 'Import Codex chats' });
    await button.press('Enter');
    await button.waitFor({ state: 'detached', timeout: 1500 });
    assert.equal(await page.getByText(/Imported 2/).count(), 0);
    const refreshed = page.waitForResponse((response: { url(): string; request(): { method(): string } }) =>
      response.url().endsWith('/api/import-chats') && response.request().method() === 'GET');
    refusal.resolve();
    await refreshed;
    const failure = page.getByText(/An import is already running/);
    await failure.waitFor({ timeout: 1500 });
    assert.equal(await button.textContent(), 'Import 2');
    await button.click();
    await page.getByText('Imported 2 chats from Codex.').waitFor();
    assert.equal(await failure.count(), 0);
    assert.equal(await button.count(), 0);
    assert.equal(attempts, 2);
    assert.deepEqual(f.errors, []);
  } finally { refusal.resolve(); await f.close(); }
});

// Live check, 28 Oct: chats that arrived while the window was open (or an import made elsewhere) left the old counts in place;
// switching tabs or leaving Settings kept them, and only a reload showed the new ones.
test('the counts are read again each time Import chats is shown, not only when the window loads', async () => {
  let chats = 0, reads = 0;
  const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, routes: { '/api/import-chats': (body: { source: string } | null) => {
    if (body) return { imported: 0, skipped: [] };
    reads++; return { days: 30, atATime: 50, sources: [{ id: 'claude-code', name: 'Claude Code', chats }, { id: 'codex', name: 'Codex', chats: 0 }] };
  } } });
  try {
    const { page } = f; page.setDefaultTimeout(7000);
    await openSettings(page, 'Import chats');
    const panel = page.locator('#settings-panel-import');
    await panel.getByText('No chats to import', { exact: true }).waitFor();
    chats = 2;
    await page.getByRole('tab', { name: 'General', exact: true }).click();
    const hidden = reads;
    await page.waitForTimeout(300);
    assert.equal(reads, hidden, 'a hidden Import chats page does not read the counts');
    await page.getByRole('tab', { name: 'Import chats', exact: true }).click();
    await panel.getByText('2 chats from the last 30 days.').waitFor();
    chats = 1;
    await openSettings(page, 'Import chats');
    await panel.getByText('1 chat from the last 30 days.').waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
