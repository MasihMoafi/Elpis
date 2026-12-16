const test = require('node:test');
const assert = require('node:assert/strict');


const { settingsFixture, visit } = require('./settings-row-audit.cts');

test('General Speed does not offer unsupported Flex and preserves a saved unknown tier', async () => {
  for (const saved of [null, 'flex']) {
    const app = await settingsFixture('light', { routes: {
      '/api/settings': () => ({ version: 'v1', main: {}, background: {}, smartPrune: {}, memory: {}, options: { serviceTier: saved }, write: { available: true }, managed: {} }),
    } });
    try {
      await visit(app.page, 'General');
      const general = app.page.getByRole('tabpanel', { name: 'General' });
      assert.equal((await general.innerText()).match(/this device/gi)?.length, 1, 'state the default location once');
      const speed = general.getByText('Speed', { exact: true });
      assert.match(await speed.locator('..').innerText(), /new chats/i, 'the exception stays beside Speed');
      await app.page.getByLabel('Speed', { exact: true }).click();
      await app.page.getByRole('listbox').waitFor();
      assert.equal(await app.page.getByRole('option', { name: 'Flex', exact: true }).count(), 0);
      if (saved) assert.equal(await app.page.getByRole('option', { name: 'flex', exact: true }).getAttribute('aria-disabled'), 'true');
      assert.equal(app.posts.filter((post: { path: string }) => post.path === '/api/settings').length, 0, 'opening the saved tier does not rewrite it');
    } finally { await app.close(); }
  }
});

test('model fields keep their columns when custom entry opens and stack in a narrow pane', async () => {
  const { settingsBody } = require('./settings-fixture.cts');
  const app = await settingsFixture('light', { routes: {
    '/api/settings': () => settingsBody({ smartPrune: { enabled: true, explicitOverride: { available: true, version: 'p1', model: 'sol', provider: 'openai' } } }),
    '/api/models': (_: unknown, url: URL) => url.searchParams.has('provider')
      ? { __http: 502, error: 'Catalog unavailable' }
      : { data: [{ id: 'sol', model: 'sol', displayName: 'Sol' }] },
    '/api/mcp': () => ({ version: 'm1', write: { available: true }, servers: [{ name: 'rag', enabled: true, command: 'rag-mcp', transport: 'stdio', credentials: [] }] }),
    '/api/tools/rag': () => ({ stages: [{ stage: 'generation', model: 'saved' }], keys: { openrouter: false } }),
  } });
  const { page } = app;
  const catalogReads = () => app.requests.filter((request: { path: string }) => request.path === '/api/models').length;
  const center = (box: { y: number; height: number }) => box.y + box.height / 2;
  const menu = (name: string) => page.getByRole('combobox', { name, exact: true });
  const expand = (name: string) => page.getByRole('group', { name: name + ' choices', exact: true }).locator('summary').click();
  try {
    await visit(page, 'Configuration');
    const provider = menu('Pruning provider'), model = menu('Pruning model'), effort = menu('Pruning effort');
    const save = page.getByRole('button', { name: 'Save pruning model' });
    await model.scrollIntoViewIfNeeded();
    const before = await provider.boundingBox(), reads = catalogReads();
    for (const open of [false, true]) {
      if (open) await expand('Pruning model');
      const [p, m, e, s] = await Promise.all([provider, model, effort, save].map(field => field.boundingBox()));
      assert.deepEqual(p, before);
      assert.equal(center(p), center(m));
      assert.equal(center(e), center(s));
      assert.equal(catalogReads(), reads);
      assert.equal(p.x, e.x);
      assert.equal(m.x, s.x);
      assert.equal(m.width, s.width);
    }
    await page.setViewportSize({ width: 400, height: 900 });
    const input = page.getByRole('textbox', { name: 'Custom Pruning model' });
    const fields = await Promise.all([provider, model, input, effort, save].map(field => field.boundingBox()));
    for (const [index, box] of fields.entries()) {
      assert.ok(box.x >= 0 && box.x + box.width <= 400);
      if (index) assert.ok(box.y >= fields[index - 1].y + fields[index - 1].height);
    }
    await page.setViewportSize({ width: 1400, height: 900 });
    await visit(page, 'MCP servers');
    const answer = menu('RAG answer model'), reranker = menu('RAG reranker');
    await answer.waitFor();
    assert.equal(await answer.isDisabled(), true);
    assert.equal(await reranker.isEnabled(), true);
    const actions = page.getByRole('button', { name: 'Save', exact: true });
    assert.equal(await actions.count(), 2);
    const ragReads = catalogReads();
    await page.getByRole('alert').filter({ hasText: 'Catalog unavailable' }).waitFor();
    await expand('RAG answer model');
    await page.getByRole('textbox', { name: /RAG answer model/ }).fill('custom/model');
    assert.equal(await actions.first().isEnabled(), true);
    const [a, r, left, right] = await Promise.all([answer, reranker, actions.first(), actions.last()].map(field => field.boundingBox()));
    assert.equal(catalogReads(), ragReads);
    assert.equal(center(a), center(r));
    assert.equal(center(a), center(left));
    assert.equal(center(r), center(right));
    assert.equal(a.width, r.width);
    assert.equal(left.x - a.x, right.x - r.x);
    await page.setViewportSize({ width: 400, height: 900 });
    const narrow = await reranker.boundingBox();
    assert.ok(narrow.y > (await actions.first().boundingBox()).y);
    assert.equal(narrow.x, (await answer.boundingBox()).x);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('General exposes named composer controls and opens Appearance directly on a short screen', async () => {
  const app = await settingsFixture('light', { width: 1060, height: 540 });
  try {
    const page: import('playwright-core').Page = app.page;
    await visit(page, 'General');
    const general = page.getByRole('tabpanel', { name: 'General', exact: true });
    const composer = general.getByRole('region', { name: 'Composer', exact: true });
    const shortcut = composer.getByRole('combobox', { name: 'Send shortcut', exact: true });
    await shortcut.waitFor();
    await composer.getByRole('radiogroup', { name: 'Follow-up behavior', exact: true }).waitFor();
    await composer.getByRole('switch', { name: 'Show context window usage', exact: true }).waitFor();
    const appearance = general.getByRole('button', { name: 'Appearance', exact: true });
    for (const control of [appearance, shortcut]) {
      const box = await control.boundingBox();
      assert.ok(box && box.y >= 0 && box.y + box.height <= 540, 'primary settings are in view before scrolling');
    }
    await appearance.press('Enter');
    await page.getByRole('tab', { name: 'Appearance', exact: true, selected: true }).waitFor();
    const panel = page.getByRole('tabpanel', { name: 'Appearance', exact: true });
    await panel.getByRole('radiogroup', { name: 'Theme', exact: true }).waitFor();
    await panel.getByRole('radiogroup', { name: 'Interface size', exact: true }).waitFor();
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
