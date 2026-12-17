// Observability is a sidebar page again (5 Nov, Masih: "I don't see an observability in Elpis gui ... it already was there
// with a logo I had approved"); it was retired on 21 Oct (A132). Exported-renderer checks of the page list and saved order.
const { test } = require('node:test');
const assert = require('node:assert/strict');


const { fixture } = require('./parity-fixture.cts');

const names = { experimentLab: 'Lab', canvas: 'Workflows', loveSpot: 'Love Spot', observability: 'Observability', customize: 'Customize' };
const nav = (page: { locator(selector: string): { getByRole(role: string): { allTextContents(): Promise<string[]> } } }) => page.locator('aside.sidebar nav[aria-label="Workspace"]');
const labels = (page: Parameters<typeof nav>[0]) => nav(page).getByRole('button').allTextContents();

test('a saved order with Observability keeps its place, and a saved Observability view still lets a chat open', async () => {
  const order: (keyof typeof names)[] = ['customize', 'loveSpot', 'observability', 'canvas', 'experimentLab'];
  const f = await fixture({ storage: { 'elpis-preferences-v1': JSON.stringify({ navOrder: order.join(','), view: 'observability' }) } });
  try {
    for (let reload = 0; reload < 2; reload++) {
      if (reload) await f.page.reload();
      await f.page.locator('.startup-splash').waitFor({ state: 'detached' });
      const pages = order.flatMap(id => id === 'canvas' ? [names[id], ''] : [names[id]]);
      assert.deepEqual(await labels(f.page), ['New chat', ...pages, 'Ledger', 'Elpis'],
        'Ledger follows the saved pages and Schedule stays with Workflows');
      assert.equal(await f.page.locator('aside.sidebar nav [aria-label="Schedule"] svg').count(), 1);
      await f.open('chat-a');
      assert.equal(await f.composer.isVisible(), true);
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
