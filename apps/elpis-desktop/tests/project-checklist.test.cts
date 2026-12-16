const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { fixture } = require('./parity-fixture.cts');

test('Ledger exports only matching evidence and reveals a hidden prerequisite before keyboard navigation', async () => {
  const project = { root: '/work/demo', name: 'demo', hasLedger: true, usedAt: 1 };
  const tasks = [
    { id: 'base', title: 'Save snapshots', area: 'Storage', priority: 0, status: 'Live', note: 'Written to disk', needs: [] },
    { id: 'draft', title: 'Restore drafts', area: 'Editor', priority: 1, status: 'Verify', note: 'Resume after restart', needs: ['base'] },
    { id: 'cursor', title: 'Keep cursor', area: 'Editor', priority: 2, status: 'Open', note: 'Position after restart', needs: [] },
    { id: 'tabs', title: 'Reopen tabs', area: 'Layout', priority: 2, status: 'Tested', note: 'Tabs after restart', needs: [] },
    { id: 'paste', title: 'Paste text', area: 'Editor', priority: 2, status: 'Verify', note: 'Clipboard retained', needs: [] },
  ];
  const f = await fixture({ width: 1400, height: 900, routes: {
    '/api/codebase/projects': () => ({ projects: [project], current: project.root }),
    '/api/codebase/ledger': () => ({ name: project.name, tasks }),
  } });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Ledger', exact: true }).click();
    const ledger = page.locator('.project-ledger');
    const rows = ledger.locator('.ledger-rows button[data-pick]');
    const row = (id: string) => ledger.locator(`.ledger-rows button[data-pick="${id}"]`);
    const details = ledger.locator('aside.ledger-details');
    const search = ledger.getByRole('searchbox');
    const category = ledger.getByRole('combobox', { name: 'Category' });
    const proof = ledger.locator('.ledger-totals [data-slice="verify"]');

    await row('base').click();
    await page.keyboard.press('/');
    await page.keyboard.type('RESTART');
    assert.equal(await search.inputValue(), 'RESTART');
    assert.equal(await rows.count(), 3);
    await category.click();
    await page.getByRole('option', { name: 'Editor', exact: true }).click();
    assert.equal(await rows.count(), 2);
    await proof.click();
    assert.equal(await rows.count(), 1);
    await row('draft').click();
    const [download] = await Promise.all([
      page.waitForEvent('download'), ledger.getByRole('button', { name: 'Export' }).click(),
    ]);
    assert.match(download.suggestedFilename(), /\.md$/);
    const markdown = await fs.readFile(await download.path(), 'utf8');
    assert.match(markdown, /^- \[ \] .*Restore drafts/m);
    assert.match(markdown, /needs base\n  Resume after restart/);
    assert.doesNotMatch(markdown, /Save snapshots|Keep cursor|Reopen tabs|Paste text/);

    await details.getByRole('button', { name: /Save snapshots/ }).click();
    await details.getByRole('heading', { name: 'Save snapshots' }).waitFor();
    assert.equal(await search.inputValue(), '');
    assert.equal(await category.innerText(), 'All categories');
    assert.equal(await proof.getAttribute('aria-pressed'), 'false');
    assert.equal(await rows.count(), tasks.length);
    assert.equal(await row('base').getAttribute('aria-pressed'), 'true');

    await row('base').press('ArrowDown');
    await page.keyboard.press('Enter');
    await details.getByRole('heading', { name: 'Restore drafts' }).waitFor();
    assert.equal(await row('draft').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
