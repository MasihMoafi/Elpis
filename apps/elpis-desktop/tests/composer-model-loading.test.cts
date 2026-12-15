import type { Locator, Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture }: {
  fixture(options: { colorScheme: string; routes: { '/api/models': () => Promise<object> } }):
    Promise<{ page: Page; composer: Locator; errors: string[]; emit(event: string, data: object): void; close(): Promise<void> }>;
} = require('./parity-fixture.cts');

for (const colorScheme of ['light', 'dark']) {
  test(`New chat keeps model loading in the picker and the draft editable (${colorScheme})`, async () => {
    const initial = Promise.withResolvers<void>(), refresh = Promise.withResolvers<void>();
    let pending = initial;
    const f = await fixture({ colorScheme, routes: {
      '/api/models': async () => {
        await pending.promise;
        return { data: [{ id: 'sol', model: 'sol', displayName: 'Sol' }] };
      },
    } });
    try {
      const { page, composer } = f;
      const chat = page.locator('.empty-chat');
      const loading = chat.getByRole('combobox', { name: 'Loading models…', exact: true });
      const ready = chat.getByRole('combobox', { name: 'Model', exact: true });
      const floating = page.getByRole('status').filter({ hasText: 'Loading models' });
      await loading.waitFor();
      assert.equal(await loading.getAttribute('title'), 'Loading models…');
      assert.equal(await floating.count(), 0);
      await composer.fill('Draft while loading');
      initial.resolve();
      await ready.waitFor();
      assert.equal(await composer.inputValue(), 'Draft while loading');
      assert.ok(await composer.evaluate(node => document.activeElement === node));

      const before = await ready.boundingBox();
      pending = refresh;
      const request = page.waitForRequest(request => new URL(request.url()).pathname === '/api/models');
      f.emit('account', {});
      await request;
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      assert.equal(await floating.count(), 0);
      assert.equal(await loading.count(), 0);
      assert.deepEqual(await ready.boundingBox(), before);
      assert.deepEqual(f.errors, []);
    } finally {
      initial.resolve();
      refresh.resolve();
      await f.close();
    }
  });
}
