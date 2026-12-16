const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');

const settings = () => ({ version: 'v1', main: { model: 'sol', provider: 'openai' }, background: { model: null, provider: null },
  smartPrune: { enabled: false, explicitOverride: { available: false } }, memory: { enabled: false, generate: false, use: false, extractionModel: null, consolidationModel: null },
  options: { defaultPermissions: 'ask' }, write: { available: true, reason: '' } });

test('/config aliases open working pages; category labels never open link-only overviews', async () => {
  const f = await fixture({ routes: { '/api/settings': settings } });
  const { page, composer } = f;
  const run = async (command: string) => { await composer.fill(command); await composer.press('Enter'); };
  try {
    for (const [command, title] of ([
      ['/config', 'Configuration'], ['/config models', 'Models & accounts'],
      ['/config PeRmIsSiOnS', 'Configuration'], ['/config context', 'Personalization'],
      ['/config connections', 'MCP servers'], ['/config app', 'General'],
      ['/config git', 'Git & worktrees'], ['/config worktrees', 'Git & worktrees'],
      ['/config advanced', 'Configuration'], ['/config no-such-section', 'Configuration'],
    ] as [string, string][])) {
      await run(command);
      await page.getByRole('tabpanel', { name: title, exact: true }).waitFor();
      const nav = page.getByRole('navigation', { name: 'Settings navigation' });
      const groups = await nav.locator('.settings-nav-group').evaluateAll((groups: Element[]) => groups.map((group: Element) => ({
        label: group.querySelector('.section-label')?.textContent,
        clickable: group.querySelector('.section-label')?.matches('button, a, [role="button"], [tabindex]'),
        pages: group.querySelectorAll('[role="tab"]').length,
      })));
      assert.deepEqual(groups.map((group: { label: string | null; pages: number; clickable: boolean }) => group.label), ['Personal', 'Integrations', 'Coding', 'Archived']);
      assert.ok(groups.every((group: { label: string | null; pages: number; clickable: boolean }) => group.pages > 0 && !group.clickable), JSON.stringify(groups));
      assert.equal(await page.getByRole('button', { name: /^Open (Models & accounts|Configuration|Personalization|General)$/ }).count(), 0);
      await page.getByRole('button', { name: 'Back to app' }).click();
    }
    await run('/config');
    const search = page.getByRole('textbox', { name: 'Search settings', exact: true });
    await search.fill('memories');
    const nav = page.getByRole('navigation', { name: 'Settings navigation' });
    assert.deepEqual(await nav.getByRole('tab').allTextContents(), ['Personalization']);
    await nav.getByRole('tab', { name: 'Personalization', exact: true }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('tabpanel', { name: 'Personalization', exact: true }).waitFor();
    await search.fill('no-such-setting');
    await nav.getByText('No setting matches.', { exact: true }).waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('search reveals folded settings, preserves drafts and restores the previous disclosure state', async () => {
  const f = await fixture({ routes: { '/api/settings': settings } });
  const { page, composer } = f;
  try {
    await composer.fill('/config app'); await composer.press('Enter');
    const search = page.getByLabel('Search settings', { exact: true });
    const sidebar = page.locator('summary').filter({ hasText: 'Sidebar sections' });
    const projects = page.getByRole('switch', { name: 'Show Projects in the sidebar' });
    await sidebar.waitFor();
    assert.equal(await projects.isVisible(), false);
    await search.fill('sidebar projects');
    await projects.waitFor();
    assert.equal(await page.getByRole('switch', { name: 'Show Pinned in the sidebar' }).count(), 0);
    await search.fill('');
    await projects.waitFor({ state: 'hidden' });
    await sidebar.press('Space');
    await projects.waitFor();
    await search.fill('pinned');
    await projects.waitFor({ state: 'hidden' });
    await search.fill('');
    await projects.waitFor();
    await page.getByRole('tab', { name: 'Git & worktrees', exact: true }).click();
    const root = page.getByLabel('Worktree root', { exact: true });
    const markers = page.getByLabel('Project root markers', { exact: true });
    await root.fill('/tmp/worktrees');
    assert.equal(await markers.isVisible(), false);
    await search.fill('project root markers');
    await markers.fill('.git, .project');
    assert.equal(await root.isVisible(), false);
    await search.fill('');
    await markers.waitFor({ state: 'hidden' });
    assert.equal(await root.inputValue(), '/tmp/worktrees');
    await page.locator('summary').filter({ hasText: 'Project detection' }).press('Enter');
    assert.equal(await markers.inputValue(), '.git, .project');
    assert.deepEqual(f.posts.filter((post: { path: string }) => post.path === '/api/settings'), []);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('changing this chat’s permissions does not write the new-chats default', async () => {
  const f = await fixture({ routes: { '/api/settings': settings,
    '/api/threads/chat-a/permissions': () => ({ permissions: 'auto' }) } });
  const { page, composer } = f;
  try {
    await f.open('chat-a');
    await composer.fill('/config permissions'); await composer.press('Enter');
    await page.getByRole('button', { name: 'Change this chat permissions' }).click();
    await page.getByRole('menuitem', { name: /Approve for me/ }).waitFor();
    const saved = page.waitForResponse((response: { url(): string }) => response.url().endsWith('/api/threads/chat-a/permissions'));
    await page.getByRole('menuitem', { name: /Approve for me/ }).click();
    await saved;
    assert.deepEqual(f.posts.filter((post: { path: string; body: unknown }) => post.path === '/api/settings'), []);
    assert.deepEqual(f.posts.filter((post: { path: string; body: unknown }) => post.path.endsWith('/permissions')).map((post: { body: unknown }) => post.body), [{ permissions: 'auto' }]);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
