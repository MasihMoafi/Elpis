const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { fixture } = require('./parity-fixture.cts');

test('Ledger opens from the listing, stays readable during a slow return and never mixes project responses', async () => {
  const projects = ['demo', 'other'].map(name => ({ root: '/work/' + name, name, usedAt: 1, hasLedger: true }));
  const snapshot = (name: string) => ({ name, tasks: [
    { id: 'release', title: name + ' release', area: 'Delivery', priority: 1, status: 'Open', note: '', needs: [] },
  ] });
  let unlock!: () => void;
  const blocked = new Promise<void>(resolve => { unlock = resolve; });
  let slow = false;
  let otherName = 'Other';
  const reads: string[] = [];
  const f = await fixture({ routes: {
    '/api/codebase/projects': async (_: unknown, url: URL) => {
      if (slow) await blocked;
      return { projects, current: '/work/demo', initialLedger: url.searchParams.has('includeLedger')
        ? { root: '/work/demo', data: snapshot('Demo') } : undefined };
    },
    '/api/codebase/ledger': async (_: unknown, url: URL) => {
      const root = url.searchParams.get('root');
      reads.push(root ?? '');
      if (root === '/work/other') return snapshot(otherName);
      if (slow) await blocked;
      return snapshot('Updated demo');
    },
  } });
  try {
    const { page } = f;
    const chat = page.locator('.thread-row[data-thread-id="chat-a"] .thread-link');
    const ledger = page.locator('.nav-list').getByRole('button', { name: 'Ledger', exact: true });
    const heading = (name: string) => page.locator('.ledger-details').getByRole('heading', { name, exact: true });
    await chat.click();
    await ledger.click();
    await heading('Demo release').waitFor();
    assert.deepEqual(reads, [], 'initial checklist does not require a second request');
    await chat.click();
    await page.locator('.project-ledger').waitFor({ state: 'detached' });
    slow = true;
    const started = (path: string) => page.waitForRequest((request: { url(): string }) => new URL(request.url()).pathname === path);
    await Promise.all([started('/api/codebase/projects'), started('/api/codebase/ledger'), ledger.click()]);
    await heading('Demo release').waitFor();
    await page.getByRole('combobox', { name: 'Project' }).click();
    await page.locator('[data-project-root="/work/other"]').click();
    await heading('Other release').waitFor();
    const refreshed = page.waitForResponse((response: { url(): string }) => new URL(response.url()).pathname === '/api/codebase/projects');
    unlock();
    await refreshed;
    otherName = 'Refreshed other';
    await page.getByRole('button', { name: 'Refresh project ledger' }).click();
    await heading('Refreshed other release').waitFor();
    assert.equal(await page.getByRole('combobox', { name: 'Project' }).innerText(), 'other');
    assert.equal(await heading('Other release').count(), 0);
    assert.equal(await page.getByText('Updated demo release', { exact: true }).count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { unlock(); await f.close(); }
});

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

    await rows.first().waitFor();
    await page.setViewportSize({ width: 690, height: 780 });
    const initial = await ledger.evaluate(async (panel: HTMLElement) => {
      await document.fonts.ready;
      const controls = panel.querySelectorAll('.ledger-totals [data-slice], .ledger-rows button[data-pick]');
      const visible = await new Promise<Element[]>(resolve => {
        const observer = new IntersectionObserver(entries => {
          observer.disconnect();
          resolve(entries.filter(entry => entry.intersectionRatio >= 0.999).map(entry => entry.target));
        });
        controls.forEach(control => observer.observe(control));
      });
      return {
        scroll: [window.scrollY, panel.scrollTop, panel.querySelector('.ledger-rows')?.scrollTop],
        totals: visible.filter(el => el.hasAttribute('data-slice')).length,
        tasks: visible.filter(el => el.hasAttribute('data-pick')).length,
      };
    });
    assert.deepEqual(initial.scroll, [0, 0, 0]);
    assert.equal(initial.totals, 4);
    assert.ok(initial.tasks >= 2, 'at least two complete task buttons fit before scrolling at 690 by 780');
    await page.setViewportSize({ width: 1400, height: 900 });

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

    assert.equal(await row('base').evaluate((el: HTMLElement) => el === document.activeElement), true);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await details.getByRole('heading', { name: 'Restore drafts' }).waitFor();
    assert.equal(await row('draft').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Ledger retries an empty project and invalid prerequisite without leaving the selected project', async () => {
  const project = { root: '/work/demo', name: 'demo', hasLedger: true, usedAt: 1 };
  const draft = { id: 'draft', title: 'Restore drafts', area: 'Editor', priority: 1, status: 'Open', note: 'Recover unsent text' };
  let tasks: (typeof draft & { needs: string[] })[] = [];
  const f = await fixture({ routes: {
    '/api/codebase/projects': () => ({ projects: [project], current: project.root }),
    '/api/codebase/ledger': (_: unknown, url: URL) => url.searchParams.get('root') === project.root
      ? { name: project.name, tasks } : { __http: 404, error: 'Unknown project' },
  } });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Ledger', exact: true }).click();
    const view = page.locator('.observability[data-view="ledger"]');
    const empty = view.getByRole('status').filter({ hasText: /no ledger yet/ });
    await empty.waitFor();
    tasks = [{ ...draft, needs: ['missing'] }];
    await empty.getByRole('button', { name: 'Retry' }).click();
    const invalid = view.getByRole('alert').filter({ hasText: /prerequisite is missing/i });
    await invalid.waitFor();
    assert.equal(await view.locator('.project-ledger').count(), 0);

    tasks = [{ ...draft, needs: [] }];
    await invalid.getByRole('button', { name: 'Retry' }).click();
    await view.locator('.project-ledger').getByRole('heading', { name: draft.title }).waitFor();
    await view.getByText(draft.note, { exact: true }).waitFor();
    assert.equal(await view.getByRole('button', { name: 'Retry' }).count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Ledger traces through prerequisites and dependents, keeps refreshed evidence and clears empty results', async () => {
  const project = { root: '/work/demo', name: 'demo', hasLedger: true, usedAt: 1 };
  const task = (id: string, title: string, needs: string[], note = '') =>
    ({ id, title, needs, note, area: 'Editor', status: 'Open', priority: 1 });
  const review = task('review', 'Check recovery', ['restore'], 'Check pending');
  const tasks = [
    task('disk', 'Open storage', []), task('save', 'Save text', ['disk']),
    task('restore', 'Restore text', ['save'], 'Recover the unsent draft'), review,
    task('ship', 'Release editor', ['review']), task('history', 'Browse past versions', ['save']),
  ];
  let response = tasks;
  const f = await fixture({ width: 1400, height: 900, routes: {
    '/api/codebase/projects': () => ({ projects: [project], current: project.root }),
    '/api/codebase/ledger': () => ({ name: project.name, tasks: response }),
  } });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Ledger', exact: true }).click();
    const ledger = page.locator('.project-ledger');
    const details = ledger.locator('.ledger-details');
    const search = ledger.getByRole('searchbox');
    const graph = ledger.locator('.ledger-dependencies');
    const nodes = () => graph.locator('[data-pick]').evaluateAll((buttons: HTMLElement[]) => buttons.map(el => el.dataset.pick));
    const dependencies = ledger.getByRole('radio', { name: 'Dependencies', exact: true });
    const checklist = ledger.getByRole('radio', { name: 'Checklist', exact: true });
    await search.fill('unsent draft');
    await dependencies.click();
    await details.getByRole('heading', { name: 'Restore text' }).waitFor();
    assert.deepEqual(await nodes(), ['disk', 'save', 'restore'], 'search includes prerequisite context');
    assert.equal(await graph.getByRole('button', { name: /Prerequisite outside the current filters/ }).count(), 2);

    await details.getByRole('button', { name: 'Trace this path' }).click();
    assert.equal(await search.inputValue(), '');
    const path = ['disk', 'save', 'restore', 'review', 'ship'];
    assert.deepEqual(await nodes(), path, 'a shared prerequisite does not bring in a sibling');
    await graph.locator('[data-pick="restore"]').press('ArrowDown');
    await graph.locator('[data-pick="review"]:focus').waitFor();
    assert.equal(await graph.locator('[data-pick="restore"]').getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Enter');
    await details.getByText('Check pending', { exact: true }).waitFor();
    review.note = 'Reopened twice and recovered every character';
    const refresh = ledger.getByRole('button', { name: 'Refresh project ledger' });
    await refresh.click();
    await details.getByText(review.note, { exact: true }).waitFor();
    assert.equal(await dependencies.getAttribute('aria-checked'), 'true');
    assert.deepEqual(await nodes(), path, 'refresh preserves the trace');

    response = [task('review', 'Check recovery', ['missing'], 'Incomplete update')];
    await refresh.click();
    const warning = ledger.getByRole('alert').filter({ hasText: 'Showing the previous ledger' });
    await warning.waitFor();
    assert.match(await warning.innerText(), /prerequisite is missing/i);
    assert.deepEqual(await nodes(), path, 'invalid data cannot replace the last valid trace');
    assert.equal(await graph.locator('[data-pick="review"]').getAttribute('aria-pressed'), 'true');
    await details.getByText(review.note, { exact: true }).waitFor();

    review.note = 'Recovery verified after a fresh restart';
    response = tasks;
    await refresh.click();
    await details.getByText(review.note, { exact: true }).waitFor();
    assert.equal(await warning.count(), 0);
    assert.deepEqual(await nodes(), path);
    await checklist.click();
    await ledger.locator('.ledger-rows [data-pick="review"][aria-pressed="true"]').waitFor();
    await details.getByText(review.note, { exact: true }).waitFor();

    await dependencies.click();
    await search.fill('absent evidence');
    await ledger.getByText(/No matches/).waitFor();
    assert.deepEqual(await nodes(), []);
    assert.equal(await details.count(), 0, 'no evidence from a previous selection');
    await ledger.getByRole('button', { name: 'Reset', exact: true }).click();
    await graph.locator('[data-pick="history"]').waitFor();
    assert.equal((await nodes()).length, tasks.length);
    await checklist.click();
    await ledger.locator('.ledger-rows [data-pick="history"]').waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a long dependency map scrolls separately from the visible selected task and priority key', async () => {
  const project = { root: '/work/demo', name: 'Demo', hasLedger: true, usedAt: 1 };
  const tasks = Array.from({ length: 298 }, (_, i) => ({
    id: 'step-' + i, title: 'Review step ' + i, needs: i ? ['step-' + (i - 1)] : [],
    priority: i % 4, area: 'Editor', status: 'Open', note: 'Evidence ' + i,
  }));
  const f = await fixture({ width: 1420, height: 800, routes: {
    '/api/codebase/projects': () => ({ projects: [project], current: project.root }),
    '/api/codebase/ledger': () => ({ name: project.name, tasks }),
  } });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Ledger', exact: true }).click();
    const ledger = page.locator('.project-ledger');
    await ledger.getByRole('radio', { name: 'Dependencies', exact: true }).click();
    const graph = ledger.locator('.ledger-dependencies');
    const details = ledger.locator('.ledger-details');
    for (const id of [160, 297, 15]) {
      await graph.locator('[data-pick="step-' + id + '"]').click();
      const heading = details.getByRole('heading', { name: 'Review step ' + id, exact: true });
      await heading.waitFor();
      assert.equal(await heading.evaluate((el: HTMLElement) => {
        const rect = el.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= innerHeight && el.contains(document.elementFromPoint(rect.left + 5, rect.top + 5));
      }), true, 'evidence stays visible when selecting a distant row');
      assert.equal(await ledger.evaluate((el: HTMLElement) => el.scrollTop), 0);
      assert.equal(await details.evaluate((el: HTMLElement) => el.scrollTop), 0);
    }
    const key = details.getByRole('region', { name: 'Dependency key' });
    for (const priority of ['Critical', 'High', 'Normal', 'Later']) await key.getByText(priority, { exact: true }).waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
