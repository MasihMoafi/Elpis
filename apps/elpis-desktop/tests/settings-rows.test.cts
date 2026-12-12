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
