import type { Page } from 'playwright-core';
import type { CodebaseFixture } from './codebase-report-fixture.cts';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture }: { fixture(options: object): Promise<{ page: Page; errors: string[]; close(): Promise<void> }> } =
  require('./parity-fixture.cts');
const { report, PROJECTS, routes }: CodebaseFixture = require('./codebase-report-fixture.cts');

test('a saved report stays sortable during a failed refresh and retries in the same section', async () => {
  const snapshot = report('demo');
  const files = Array.from({ length: 28 }, (_, i) => ['src/file-' + i + '.ts', i === 27 ? 1 : i === 26 ? 750 : 1000]);
  const day = new Date().toISOString().slice(0, 10);
  const changes = files.map((_, i) => [i, 50 - i]);
  const saved = { ...snapshot, churnFiles: files, churnLog: [[day, changes], [day, [[26, 1]]]] };
  const wait = Promise.withResolvers<void>();
  let attempts = 0;
  const f = await fixture({ width: 1320, height: 780, routes: {
    ...routes(PROJECTS, '/work/demo'),
    '/api/codebase/report': async (_: unknown, url: URL) => {
      if (url.searchParams.get('preferSaved') === '1') return { savedAt: Date.now() - 150000, report: saved };
      if (++attempts === 1) {
        await wait.promise;
        return { __http: 503, error: 'Could not refresh the repository.' };
      }
      return { ...saved, churnLog: [['2020-01-03', [[5, 120]]]] };
    },
  } });
  try {
    const { page } = f;
    await page.locator('aside.sidebar .thread-row').first().click();
    await page.locator('.nav-list').getByRole('button', { name: 'Observability', exact: true }).click();
    await page.getByRole('radio', { name: 'Codebase', exact: true }).click();
    const frame = page.frameLocator('iframe[title="Codebase"]');
    await frame.getByRole('status').filter({ hasText: 'Refreshing…' }).waitFor();
    await frame.getByRole('button', { name: 'Churn', exact: true }).click();
    const table = frame.getByRole('table', { name: 'Size today against churn' });
    const first = table.locator('tbody tr:first-child td:first-child');
    await first.waitFor();
    assert.equal(await first.innerText(), 'src/file-0.ts');
    assert.equal(await table.locator('tbody tr').count(), 25);
    const sort = (name: string) => table.getByRole('button', { name: 'Sort by ' + name, exact: true }).click();
    await sort('Churn ÷ size');
    assert.equal(await first.innerText(), 'src/file-27.ts', 'sort the full result, even rows behind Show more');
    await sort('Churn ÷ size');
    assert.equal(await first.innerText(), 'src/file-25.ts');
    await sort('Commits');
    assert.equal(await first.innerText(), 'src/file-26.ts');
    await frame.getByRole('button', { name: /Show 3 more/ }).click();
    assert.equal(await table.locator('tbody tr').count(), 28);
    wait.resolve();
    const retry = frame.getByRole('button', { name: 'Retry' });
    await retry.waitFor();
    assert.equal(await first.innerText(), 'src/file-26.ts');
    await frame.getByText('All time', { exact: true }).click();
    assert.equal(await frame.getByLabel('From', { exact: true }).inputValue(), day);
    await retry.click();
    await table.getByText('src/file-5.ts', { exact: true }).waitFor();
    await table.getByText('src/file-26.ts', { exact: true }).waitFor({ state: 'detached' });
    assert.equal(await first.innerText(), 'src/file-5.ts');
    const from = frame.getByLabel('From', { exact: true });
    assert.equal(await from.inputValue(), '2020-01-03');
    await frame.getByLabel('To', { exact: true }).fill('2020-01-04');
    assert.equal(await from.inputValue(), '2020-01-03');
    assert.equal(attempts, 2);
    assert.deepEqual(f.errors, []);
  } finally { wait.resolve(); await f.close(); }
});

test('on a first visit the file counts and navigation work before history finishes', async () => {
  const wait = Promise.withResolvers<void>();
  const { root, name, code, docs, date, commit } = report('demo');
  const f = await fixture({ width: 1320, height: 780, routes: {
    ...routes(PROJECTS, root),
    '/api/codebase/report': async (_: unknown, url: URL) => {
      if (url.searchParams.get('overview') === '1') return { overview: { root, name, code, docs, date, commit } };
      await wait.promise;
      return report('demo');
    },
  } });
  try {
    const { page } = f;
    await page.locator('aside.sidebar .thread-row').first().click();
    const draft = page.locator('.composer textarea').first();
    await draft.fill('Keep this draft');
    const nav = page.locator('.nav-list');
    await nav.getByRole('button', { name: 'Observability', exact: true }).click();
    await page.getByRole('radio', { name: 'Codebase', exact: true }).click();
    const frame = page.frameLocator('iframe[title="Codebase"]');
    await frame.getByRole('table', { name: 'Code by folder' }).waitFor();
    await frame.getByRole('button', { name: 'Docs', exact: true }).click();
    await frame.getByRole('table', { name: 'Documents by folder' }).waitFor();
    await frame.getByRole('button', { name: 'Churn', exact: true }).click();
    assert.equal(await frame.getByRole('table').count(), 0, 'no invented history');
    wait.resolve();
    await frame.getByRole('table', { name: 'Size today against churn' }).waitFor();
    await nav.getByRole('button', { name: 'Workflows', exact: true }).click();
    await page.getByRole('button', { name: 'Back to chat', exact: true }).click();
    await draft.waitFor();
    assert.equal(await draft.inputValue(), 'Keep this draft');
    assert.deepEqual(f.errors, []);
  } finally { wait.resolve(); await f.close(); }
});

test('Codebase and Smart Prune keep the same compact loading line in both themes', async () => {
  for (const colorScheme of ['light', 'dark']) {
    const wait = Promise.withResolvers<void>();
    const f = await fixture({ colorScheme, width: 1280,
      storage: { 'elpis-preferences-v1': JSON.stringify({ interfaceFont: 'serif' }) }, routes: {
      ...routes(PROJECTS, '/work/demo'),
      '/api/codebase/report': async () => { await wait.promise; return report('demo'); },
      '/api/smart-prune': async () => { await wait.promise; return { data: [], nextCursor: null }; },
    } });
    try {
      const { page } = f;
      await page.getByRole('button', { name: 'Observability', exact: true }).click();
      const style = (el: HTMLElement) => {
        const s = getComputedStyle(el);
        return [s.fontSize, s.lineHeight, s.paddingTop, s.paddingLeft, s.color, s.fontFamily];
      };
      await page.getByRole('radio', { name: 'Codebase', exact: true }).click();
      const frame = page.frameLocator('iframe[title="Codebase"]');
      const code = frame.getByRole('status').filter({ hasText: /Counting tracked files|Loading codebase/ });
      await code.waitFor();
      const dimensions = await code.evaluate(style);
      assert.equal(dimensions[5], await page.locator('body').evaluate(el => getComputedStyle(el).fontFamily));
      assert.deepEqual(dimensions.slice(0, 4), ['12px', '18px', '8px', '12px']);
      await page.getByRole('radio', { name: 'Smart Prune', exact: true }).click();
      const prune = page.getByRole('status').filter({ hasText: 'Loading prune history' });
      await prune.waitFor();
      assert.deepEqual(await prune.evaluate(style), dimensions);
      wait.resolve();
      await prune.waitFor({ state: 'hidden' });
      assert.deepEqual(f.errors, []);
    } finally { wait.resolve(); await f.close(); }
  }
});
