// docs/specs/codebase-dashboard.md, D1 and D9: Observability has a Codebase page for a Git project his chats use.
// 11 Nov, Masih: "there was a dashboard I had asked for in elpis ... please see that to the end".
// 13 Nov: "it says no git and I couldn't find any git projects which is odd! ... bottons too close to each other".
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { assertReachable } = require('./ui-fit.cts');
const { fixture } = require('./parity-fixture.cts');

const { report, PROJECTS, routes }: import('./codebase-report-fixture.cts').CodebaseFixture = require('./codebase-report-fixture.cts');
/** A control's left, right, top and height, in px. */
type Box = [number, number, number, number];
type Locator = {
  evaluate<T, A>(fn: (element: HTMLElement, arg: A) => T, arg: A): Promise<T>;
  locator(selector: string): Locator; first(): Locator; click(): Promise<void>; waitFor(): Promise<void>;
  filter(options: object): Locator; getByRole(role: string, options?: object): Locator;
};
type Page = { locator(selector: string): Locator; getByRole(role: string, options?: object): Locator; frameLocator(selector: string): Locator };
async function openCodebase(page: Page) {
  await page.locator('aside.sidebar .thread-row').first().click();
  await page.locator('.nav-list').getByRole('button', { name: 'Observability', exact: true }).click();
  await page.getByRole('radio', { name: 'Codebase', exact: true }).click();
}
/** The boxes of the controls `selector` finds inside a row, in page order. */
const boxes = (row: Locator, selector: string): Promise<Box[]> =>
  row.evaluate((element: HTMLElement, found: string) => [...element.querySelectorAll(found)].map(control => {
    const b = control.getBoundingClientRect();
    return [Math.round(b.left), Math.round(b.right), Math.round(b.top), Math.round(b.height)] as Box;
  }), selector);
const heading = (page: Page, text: string | RegExp) =>
  page.frameLocator('iframe[title="Codebase"]').getByRole('heading', { level: 1 }).filter({ hasText: text });

test('Churn keeps pagination on the table edges and leaves room after the ratio', async () => {
  const files = Array.from({ length: 51 }, (_, i) => [`src/file-${i}.ts`, 10 ** (i % 5)]);
  const f = await fixture({ width: 1680, height: 760, routes: {
    ...routes(PROJECTS, '/work/demo'),
    '/api/codebase/report': () => ({ ...report('demo'), churnFiles: files,
      churnLog: [[new Date().toISOString().slice(0, 10), files.map((_, i) => [i, i + 1])]] }),
  } });
  try {
    await openCodebase(f.page);
    const frame = f.page.frameLocator('iframe[title="Codebase"]');
    await frame.getByRole('button', { name: 'Churn', exact: true }).click();
    const table = frame.getByRole('table', { name: 'Size today against churn' });
    const more = frame.getByRole('button', { name: /^Show .* more/ });
    const checkAlignment = async () => table.evaluate((el: HTMLTableElement) => {
      const left = (node: Element) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getBoundingClientRect().left;
      };
      return Array.from(el.rows[0]!.cells).every((header, index) => {
        const start = left(header.querySelector('button')!);
        return Array.from(el.tBodies[0]!.rows).every(row => {
          const value = row.cells[index]!.querySelector('.report-value')!;
          const label = value.querySelector('.report-bar > span:last-child') ?? value;
          const bar = value.querySelector('[aria-hidden]');
          return Math.abs(left(label) - start) <= 1 &&
            (!bar || bar.getBoundingClientRect().left >= label.getBoundingClientRect().right);
        });
      });
    });
    assert.ok(await checkAlignment(), 'headings start above values and bars follow numbers');
    await table.getByRole('button', { name: 'Sort by Size', exact: true }).click();
    assert.ok(await checkAlignment(), 'sorting by Size keeps the same alignment');
    for (const expected of [25, 50]) {
      const bounds = await table.boundingBox();
      const button = await more.boundingBox();
      assert.ok(Math.abs(bounds.x - button.x) <= 1 && Math.abs(bounds.width - button.width) <= 1);
      assert.equal(await table.locator('tbody tr').count(), expected);
      assert.ok(await table.evaluate((el: HTMLTableElement) =>
        el.getBoundingClientRect().right - el.querySelector('td:last-child .report-value')!.getBoundingClientRect().right >= 16));
      const aligned = await more.evaluate((el: HTMLElement) => {
        const row = el.previousElementSibling!.querySelector('tbody tr')!;
        const text = (node: Node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getBoundingClientRect();
        };
        const file = text(row.querySelector('td:first-child .report-value')!);
        const end = row.querySelector('td:last-child .report-value')!.getBoundingClientRect().right;
        return Math.abs(text(el.firstChild!).left - file.left) <= 1 &&
          Math.abs(text(el.lastChild!).right - end) <= 1;
      });
      assert.ok(aligned, 'Show more starts under File and the remaining count respects the table inset');
      await more.click();
    }
    assert.equal(await table.locator('tbody tr').count(), 51);
    assert.equal(await more.count(), 0);
  } finally { await f.close(); }
});

test('a week reveals its files and read-only Ledger keeps the project and prerequisite path', async () => {
  const f = await fixture({ width: 1320, height: 840, routes: {
    ...routes(PROJECTS, '/work/demo'),
    '/api/codebase/report': () => {
      const day = new Date().toISOString().slice(0, 10);
      return { ...report('demo'), churnLog: [[day, [[0, 600]]], [day, [[0, 20]]]] };
    },
    '/api/codebase/ledger': (_: unknown, url: URL) => ({
      name: url.searchParams.get('root'), tasks: [
        { id: 'one', title: 'Restore drafts', area: 'Editing', priority: 0, status: 'Verify', note: 'Reload', needs: [] },
        { id: 'two', title: 'Retry sending', area: 'Editing', priority: 1, status: 'Open', note: 'Reconnect', needs: ['one'] },
      ],
    }),
  } });
  try {
    const p = f.page;
    await openCodebase(p);
    const frame = p.frameLocator('iframe[title="Codebase"]');
    const changes = frame.getByRole('region', { name: 'Source changes by week' });
    await changes.getByText('620', { exact: true }).waitFor();
    await changes.getByText('2', { exact: true }).waitFor();
    await changes.locator('.source-weeks button').first().click();
    await changes.getByText('No recorded edits in this week.').waitFor();
    assert.equal(await frame.getByRole('button', { name: /^(Ledger|(Project )?Activity)$/i }).count(), 0);
    assert.equal(await p.getByRole('radio', { name: 'Ledger', exact: true }).count(), 0);
    const entry = p.getByRole('button', { name: 'Ledger', exact: true });
    assert.equal(await entry.count(), 1);
    await entry.click();
    const ledger = p.locator('.project-ledger');
    await ledger.locator('.ledger-project').filter({ hasText: '/work/demo' }).waitFor();
    const mark = ledger.locator('.ledger-rows [data-mark=one]');
    assert.equal(await mark.isDisabled(), true);
    await mark.evaluate((control: HTMLElement) => control.click());
    assert.equal(await mark.isChecked(), false);
    await ledger.getByRole('button', { name: 'Trace this path' }).click();
    const graph = ledger.locator('.ledger-dependencies');
    const details = ledger.locator('.ledger-details');
    const checklist = ledger.getByRole('radio', { name: 'Checklist', exact: true });
    const dependencies = ledger.getByRole('radio', { name: 'Dependencies', exact: true });
    const search = ledger.getByRole('searchbox');
    await graph.locator('[data-pick=one][aria-pressed=true]').waitFor();
    assert.equal(await p.locator('.project-ledger iframe, iframe[title="Project ledger"]').count(), 0);
    assert.equal(await dependencies.getAttribute('aria-checked'), 'true');
    await graph.locator('[data-pick=one]').press('ArrowDown');
    assert.equal(await graph.locator('[data-pick=two]').evaluate((el: HTMLElement) => el === document.activeElement), true);
    await p.keyboard.press('Enter');
    await details.getByRole('heading', { name: 'Retry sending', exact: true }).waitFor();
    await checklist.click();
    assert.equal(await checklist.getAttribute('aria-checked'), 'true');
    await ledger.getByRole('button', { name: /Retry sending/, pressed: true }).waitFor();
    await details.getByText('Reconnect', { exact: true }).waitFor();

    await search.fill('Reconnect');
    await dependencies.click();
    await graph.locator('[data-pick=two][aria-pressed=true]').waitFor();
    await graph.locator('[data-pick=one]').waitFor();
    await details.getByRole('heading', { name: 'Retry sending', exact: true }).waitFor();
    assert.equal(await search.inputValue(), 'Reconnect');
    await search.fill('Reload');
    await details.getByRole('heading', { name: 'Restore drafts', exact: true }).waitFor();
    await checklist.click();
    assert.equal(await search.inputValue(), 'Reload');
    await ledger.getByRole('button', { name: /Restore drafts/, pressed: true }).waitFor();
    assert.equal(await ledger.locator('.ledger-rows [data-mark=two]').count(), 0);

    const selectProject = async (name: string) => {
      await p.getByRole('combobox', { name: 'Project' }).click();
      await p.locator(`[data-project-root="/work/${name}"]`).click();
      await ledger.locator('.ledger-project').filter({ hasText: '/work/' + name }).waitFor();
    };
    await selectProject('other');
    assert.equal(await mark.isChecked(), false);
    await selectProject('demo');
    assert.equal(await mark.isChecked(), false);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('standalone Codebase has no duplicate Ledger entry and honors earlier bookmarks and browser history', async () => {
  const root = '/work/demo';
  const f = await fixture({ desktop: false, routes: {
    ...routes(PROJECTS, root),
    '/api/codebase/ledger': (_: unknown, url: URL) => ({
      name: url.searchParams.get('root'),
      tasks: [{ id: 'release', title: 'Review release', area: 'Delivery', priority: 0, status: 'Open', note: '', needs: [] }],
    }),
  } });
  try {
    const { page } = f;
    const url = new URL('/codebase/report.html?root=' + encodeURIComponent(root) + '#churn', page.url());
    await page.goto(url.href);
    const churn = page.getByRole('main', { name: 'Churn', exact: true });
    const openLedger = page.getByRole('button', { name: 'Ledger', exact: true });
    const ledger = page.getByRole('region', { name: 'Project ledger', exact: true });
    await churn.waitFor();
    assert.equal(await openLedger.count(), 0);
    await page.evaluate(() => { location.hash = 'ledger'; });
    await ledger.getByText(root, { exact: true }).waitFor();
    await ledger.getByRole('radio', { name: 'Checklist', checked: true }).waitFor();
    await ledger.getByRole('radio', { name: 'Dependencies', exact: true }).click();
    await ledger.locator('.ledger-dependencies [data-pick=release]').waitFor();
    await page.goBack();
    await churn.waitFor();
    await page.getByRole('button', { name: 'Churn', exact: true }).and(page.locator(':focus')).waitFor();
    assert.equal(page.url(), url.href);
    await page.goForward();
    await ledger.getByText(root, { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Back to Codebase', exact: true }).click();
    await churn.waitFor();
    assert.equal(page.url(), url.href);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('old Ledger bookmarks open the requested native view without loading a report or trapping browser Back', async () => {
  const name = 'Design + QA #2 & tools';
  const root = '/work/' + name;
  const reports: (string | null)[] = [];
  const f = await fixture({ desktop: false, colorScheme: 'light', storage: { 'elpis-theme': 'dark' }, routes: {
    '/api/codebase/report': (_: unknown, url: URL) => {
      reports.push(url.searchParams.get('root'));
      return report(name);
    },
    '/api/codebase/ledger': (_: unknown, url: URL) => ({
      name: url.searchParams.get('root'),
      tasks: [{ id: 'release', title: 'Review release', area: 'Delivery', priority: 0, status: 'Open', note: '', needs: [] }],
    }),
  } });
  try {
    const { page } = f;
    const origin = new URL(page.url()).origin;
    const before = f.posts.length;
    await page.goto(origin + '/codebase/report.html?root=' + encodeURIComponent(root) + '#roadmap');
    const checklist = page.getByRole('region', { name: 'Project ledger', exact: true });
    await checklist.getByRole('radio', { name: 'Checklist', exact: true, checked: true }).waitFor();
    await checklist.getByText(root, { exact: true }).waitFor();
    assert.deepEqual(reports, [], 'an old Roadmap link opens the Ledger without reading the report');
    assert.deepEqual(f.posts.slice(before).filter(({ path }: { path: string }) =>
      /^\/api\/(threads|canvas\/plan|workflows\/(run|.+\/resume))$/.test(path)), []);
    for (const [hash, view] of [['#ledger', 'Checklist'], ['#dependencies', 'Dependencies']] as const) {
      const previous = reports.length;
      const start = origin + '/codebase/report.html';
      await page.goto(start);
      const legacy = origin + '/codebase/ledger.html?root=' + encodeURIComponent(root);
      await page.goto(legacy + (hash === '#ledger' ? '' : hash), { waitUntil: 'commit' });
      const ledger = page.getByRole('region', { name: 'Project ledger', exact: true });
      await ledger.getByRole('radio', { name: view, exact: true, checked: true }).waitFor();
      await ledger.getByText(root, { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'dark');
      const landed = new URL(page.url());
      assert.equal(landed.origin, origin);
      assert.equal(landed.pathname, '/codebase/report.html');
      assert.equal(landed.searchParams.get('root'), root);
      assert.equal(landed.hash, hash);
      assert.equal(reports.length, previous);
      await page.goBack();
      assert.equal(page.url(), start, 'the redirect must replace the old bookmark in history');
      await page.goForward();
      await ledger.getByRole('radio', { name: view, exact: true, checked: true }).waitFor();
      assert.equal(reports.length, previous);
      await page.getByRole('button', { name: 'Back to Codebase', exact: true }).click();
      await page.getByRole('main', { name: 'Code', exact: true }).waitFor();
      assert.deepEqual(reports.slice(previous), [root]);
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Observability shows code, churn for chosen dates and repository setup evidence for the selected project', async () => {
  const f = await fixture({ width: 1300, height: 850, routes: routes(PROJECTS, '/work/demo') });
  try {
    const { page } = f;
    await openCodebase(page);
    const frame = page.frameLocator('iframe[title="Codebase"]');
    await heading(page, 'demo holds 5,100 lines of code and data · 82% is in src').waitFor();
    if (process.env.ELPIS_REVIEW_SHOTS) await page.screenshot({ path: process.env.ELPIS_REVIEW_SHOTS + '/codebase-aligned.png' });
    await frame.getByRole('button', { name: 'Code', exact: true }).press('Tab');
    const churn = frame.getByRole('button', { name: 'Churn', exact: true });
    assert.ok(await churn.evaluate((el: HTMLElement) => el === document.activeElement));
    await page.keyboard.press('Enter');
    await frame.getByRole('heading', { level: 1 }).filter({ hasText: /Churn reached 1.5× file size in 1 of 1 file/ }).waitFor();
    await frame.getByText('620', { exact: true }).first().waitFor();
    const dates = frame.getByRole('radiogroup', { name: 'Dates' });
    const month = dates.getByRole('radio', { name: '30 days', exact: true });
    assert.equal(await month.getAttribute('aria-checked'), 'true');
    await month.press('End');
    await dates.getByRole('radio', { name: 'All time', exact: true, checked: true }).waitFor();
    await frame.getByRole('cell', { name: '660', exact: true }).waitFor();
    assert.equal(await month.getAttribute('aria-checked'), 'false');
    // The date fields and the presets are 32 px controls, 8 px apart inside a group and 16 px between groups.
    const range = await boxes(frame.locator('.range'), 'input, [role="radiogroup"]');
    assert.deepEqual(range.map(([, , , height]) => height), [32, 32, 32]);
    // Whether the presets fit beside the dates depends on the font; beside them or below, they keep clear of them.
    const [, to, presets] = range as [Box, Box, Box];
    assert.ok(presets[2] === to[2] ? presets[0] - to[1] >= 16 : presets[2] - (to[2] + to[3]) >= 8, `presets clear of the dates: ${JSON.stringify(range)}`);
    const start = frame.getByRole('textbox', { name: 'From', exact: true });
    await start.fill('2026-02-30');
    await frame.getByRole('alert').filter({ hasText: 'YYYY-MM-DD' }).waitFor();
    assert.equal(await dates.getByRole('radio', { checked: true }).count(), 0);
    await start.fill('2026-01-05');
    const calendar = frame.getByRole('button', { name: 'From calendar' });
    await calendar.press('Enter');
    await frame.getByRole('gridcell', { selected: true, name: '5', exact: true }).press('ArrowRight');
    await page.keyboard.press('Enter');
    assert.equal(await start.inputValue(), '2026-01-06');
    await frame.getByRole('cell', { name: '620', exact: true }).waitFor();
    await frame.getByRole('button', { name: /^Code review/ }).click();
    await heading(page, '1 new · 2 cleared · 0 still present').waitFor();
    await frame.getByText('Test outcome unknown', { exact: true }).waitFor();
    await frame.getByText('src/app.ts:42', { exact: true }).waitFor();
    await frame.getByRole('button', { name: /^Worktrees/ }).click();
    await frame.getByText('Ignored', { exact: true }).waitFor();
    await frame.getByText('Outside', { exact: true }).waitFor();
    await frame.getByRole('button', { name: 'Repository setup' }).click();
    await heading(page, 'demo · Repository setup').waitFor();
    await frame.getByText(/They do not establish how the app behaves or renders/).waitFor();
    await frame.getByText('no AGENTS.md or CLAUDE.md in Git: a fresh clone has none', { exact: true }).waitFor();
    await frame.getByText('Changed since the report of 2026-11-01', { exact: true }).waitFor();
    // The bar: chooser and page switch are one 32 px row, 12 px apart; the switch never wraps.
    const bar = await boxes(page.locator('.observability-bar'), '[aria-label="Project"], [role="radiogroup"]');
    assert.deepEqual(bar.map(([, , top, height]) => [top, height]), [[bar[0]![2], 32], [bar[0]![2], 32]], JSON.stringify(bar));
    assert.equal(bar[1]![0] - bar[0]![1], 12);
    if (process.env.ELPIS_SHOTS) await page.screenshot({ path: `${process.env.ELPIS_SHOTS}/codebase-readiness.png` });
    // He picks another project; the page reads it and the choice is kept on this device.
    await page.getByRole('combobox', { name: 'Project' }).click();
    await page.locator('[data-project-root="/work/other"]').click();
    await heading(page, /^other holds 5,100 lines/).waitFor();
    assert.equal(await page.evaluate(() => (window as unknown as { elpisDesktop: { storage: Storage } }).elpisDesktop.storage.getItem('elpis-codebase-project-v1')), '/work/other');
    await page.getByRole('radio', { name: 'Trajectory', exact: true }).click();
    await page.locator('iframe[title="Trajectory"]').waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

// F3, 14 Nov: with Elpis chosen and its report showing, the bar still said "This chat's folder is not a Git project",
// and with nothing chosen the chooser opened on the first project by name. The order: his last choice, the chat's own
// project, the most recent commit.
const LINE = /not a Git project/;
for (const [current, why] of [[null, 'a chat without Git'], ['/work/demo', 'a chat in another project']] as const)
  test(`he opens on the project he chose last, in ${why}, and no line says "not a Git project"`, async () => {
    const f = await fixture({ routes: routes(PROJECTS, current), storage: { 'elpis-codebase-project-v1': '/work/other' } });
    try {
      const { page } = f;
      await openCodebase(page);
      await heading(page, /^other holds/).waitFor();
      assert.equal(await page.getByRole('combobox', { name: 'Project' }).innerText(), 'other');
      assert.equal(await page.locator('.observability').getByText(LINE).count(), 0);
    } finally { await f.close(); }
  });

test('with no choice and no Git in the chat, the page opens on the project with the most recent commit', async () => {
  const recent = [
    { root: '/work/artface-demo', name: 'artface-demo', usedAt: 0, committedAt: 100 },
    { root: '/work/Elpis', name: 'Elpis', usedAt: 0, committedAt: 300 },
    { root: '/work/rustidian', name: 'rustidian', usedAt: 0, committedAt: 200 },
  ];
  const f = await fixture({ routes: routes(recent, null) });
  try {
    const { page } = f;
    await openCodebase(page);
    await heading(page, /^Elpis holds/).waitFor();
    assert.equal(await page.getByRole('combobox', { name: 'Project' }).innerText(), 'Elpis');
    assert.equal(await page.locator('.observability').getByText(LINE).count(), 0);
  } finally { await f.close(); }
});

test('with no Git project in any chat, the page keeps the plain sentence and the chooser', async () => {
  const f = await fixture({ routes: routes([], null) });
  try {
    const { page } = f;
    await openCodebase(page);
    await page.getByText("This chat's folder is not a Git project, and none of your chats works in one yet.", { exact: true }).waitFor();
    const chooser = page.getByRole('combobox', { name: 'Project' });
    assert.equal(await chooser.innerText(), 'No Git projects');
    assert.equal(await chooser.isDisabled(), true);
    assert.equal(await page.getByRole('button', { name: 'Add repository', exact: true }).count(), 0, 'no folder dialog on this client');
    assert.equal(await page.locator('iframe[title="Codebase"]').count(), 0);
  } finally { await f.close(); }
});

function connectRepositoryDialog() {
  const desktop = window as typeof window & { elpisDesktop: object; pickRepository: () => Promise<(typeof PROJECTS)[number] | null> };
  Object.assign(desktop.elpisDesktop, { addCodebaseRepository: desktop.pickRepository });
}

test('an empty Codebase lets him cancel, recover from an invalid folder and open a repository without starting a chat', async () => {
  const projects: typeof PROJECTS = [];
  const repo = { root: '/work/Notes + UI #2', name: 'Notes + UI #2', usedAt: 4, committedAt: 1 };
  const f = await fixture({ routes: routes(projects, null) });
  try {
    const { page } = f;
    let attempts = 0;
    await page.exposeFunction('pickRepository', () => {
      attempts++;
      if (attempts === 1) return null;
      if (attempts === 2) throw Error("Error invoking remote method 'add-repository': Error: Choose a Git repository.");
      projects.push(repo);
      return repo;
    });
    await page.evaluate(connectRepositoryDialog);
    await page.locator('.nav-list').getByRole('button', { name: 'Observability', exact: true }).click();
    await page.getByRole('radio', { name: 'Codebase', exact: true }).click();
    const chooser = page.getByRole('combobox', { name: 'Project', exact: true });
    const add = page.getByRole('button', { name: 'Add repository', exact: true });
    const error = page.getByText('Choose a Git repository.', { exact: true });
    await chooser.filter({ hasText: 'No Git projects' }).waitFor();
    await add.click();
    await add.click({ trial: true });
    assert.equal(attempts, 1);
    assert.equal(await page.locator('.observability').getByRole('alert').count(), 0);
    assert.equal(await chooser.innerText(), 'No Git projects');
    await add.click();
    await error.waitFor();
    assert.equal(await chooser.isDisabled(), true);
    assert.equal(await page.locator('iframe[title="Codebase"]').count(), 0);
    await add.click();
    await heading(page, /^Notes \+ UI #2 holds/).waitFor();
    assert.equal(await chooser.innerText(), repo.name);
    assert.equal(await error.count(), 0);
    assert.equal(f.posts.some(({ path }: { path: string }) => path === '/api/threads'), false);
    await page.getByRole('radio', { name: 'Trajectory', exact: true }).click();
    await page.getByRole('combobox', { name: 'Chat', exact: true }).waitFor();
    assert.equal(await add.count(), 0);
    await page.locator('.nav-list').getByRole('button', { name: 'Ledger', exact: true }).click();
    await chooser.waitFor();
    assert.equal(await add.count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('adding a repository survives a late project list, repeat additions and reopening', async () => {
  const demo = PROJECTS[0]!, other = PROJECTS[1]!;
  const projects = [demo];
  const pending = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const f = await fixture({ routes: {
    ...routes(projects, demo.root),
    '/api/codebase/projects': async (_: unknown, url: URL) => {
      const snapshot = projects.slice();
      if (!url.searchParams.has('ledger') && snapshot.length === 1) {
        started.resolve();
        await pending.promise;
      }
      return { projects: snapshot, current: demo.root };
    },
  } });
  try {
    const { page } = f;
    await page.exposeFunction('pickRepository', async () => {
      await started.promise;
      if (!projects.includes(other)) projects.push(other);
      return other;
    });
    await page.evaluate(connectRepositoryDialog);
    await openCodebase(page);
    const add = page.getByRole('button', { name: 'Add repository', exact: true });
    const chooser = page.getByRole('combobox', { name: 'Project', exact: true });
    await add.click();
    await heading(page, /^other holds/).waitFor();
    pending.resolve();
    await chooser.click();
    const original = page.locator('[data-project-root="/work/demo"]');
    await original.waitFor();
    assert.equal(await chooser.innerText(), other.name);
    await original.click();
    await heading(page, /^demo holds/).waitFor();
    await add.click();
    await heading(page, /^other holds/).waitFor();
    await chooser.click();
    await original.waitFor();
    assert.equal(await page.locator('[data-project-root="/work/other"]').count(), 1);
    await page.reload();
    await page.evaluate(connectRepositoryDialog);
    await openCodebase(page);
    await heading(page, /^other holds/).waitFor();
    assert.equal(await chooser.innerText(), other.name);
    assert.deepEqual(f.errors, []);
  } finally { started.resolve(); pending.resolve(); await f.close(); }
});

test('each report opens in sight with reachable navigation', async () => {
  const file = 'src/' + 'long-folder-name/'.repeat(5) + 'ویرایش.ts';
  const copies = Array.from({ length: 10 }, (_, index) => `copy-${index}/${file}`);
  const demo = report('demo');
  demo.review.items = [
    { file, line: 1, subject: '', kind: 'File lines', value: 4181 },
    { file, line: 42, subject: copies[0]!, kind: 'Repeated lines', value: 8 },
  ];
  const f = await fixture({ width: 1100, height: 760, routes: {
    ...routes(PROJECTS, '/work/demo'),
    '/api/codebase/report': () => ({ ...demo, churnFiles: [[file, 300]],
      dups: [{ files: copies, bytes: 2048, kind: 'media' }] }),
  } });
  try {
    await openCodebase(f.page);
    const frame = f.page.frameLocator('iframe[title="Codebase"]');
    const section = (name: string) => frame.getByRole('button', { name, exact: true });
    for (const name of ['Code', 'Churn', 'Docs', 'Worktrees', 'Code review', 'Repository setup', 'Duplicates']) {
      await section(name).click();
      await frame.getByRole('main', { name, exact: true }).waitFor();
      const title = frame.getByRole('heading', { level: 1 });
      const visible = await title.evaluate((el: HTMLElement) => {
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.bottom <= innerHeight && r.right <= innerWidth && el.contains(document.elementFromPoint(r.x + 2, r.y + 2));
      });
      assert.ok(visible, name + ' heading should be visible before scrolling');
      const edge = (await section('Code').boundingBox()).x;
      const table = frame.getByRole('table').first();
      if (name === 'Churn' || name === 'Code review') {
        const labels = name === 'Churn' ? ['Size', 'Churn', 'Commits', 'Churn ÷ size'] : ['Count', 'Commits in 30 days'];
        if (name === 'Code review') await table.getByText('4181', { exact: true }).waitFor();
        for (const label of labels) {
          const column = table.getByRole('columnheader', { name: label, exact: true });
          assert.ok(await column.evaluate((header: HTMLTableCellElement) => {
            const rows = header.closest('table')!.rows;
            const range = document.createRange();
            const edges = Array.from(rows, row => {
              const cell = row.cells[header.cellIndex]!;
              range.selectNodeContents(cell.querySelector('.report-bar > span:last-child, .report-sort') ?? cell.querySelector('.report-value') ?? cell);
              const rects = range.getClientRects();
              return rects.length === 1 ? rects[0]!.left : NaN;
            });
            return Math.max(...edges) - Math.min(...edges) <= 1;
          }), label + ' heading and numbers each occupy one line and share a left edge');
        }
      }
      for (const item of [title, table]) {
        const { x } = await item.boundingBox();
        assert.ok(Math.abs(edge - x) <= 1.5, name + ' should align with navigation at ' + edge + ', got ' + x);
      }
    }
    for (const width of [1450, 780, 1100]) {
      await f.page.setViewportSize({ width, height: 760 });
      await assertReachable(frame.getByRole('navigation', { name: 'Codebase sections' }).locator('button:visible, [role=combobox]:visible'), 'Report navigation at ' + width);
    }
    await f.page.setViewportSize({ width: 360, height: 700 });
    const main = frame.getByRole('main');
    const nav = frame.getByRole('navigation', { name: 'Codebase sections' });
    const bounds = await nav.boundingBox();
    const paths = frame.getByRole('table', { name: 'Identical files' }).getByText(/copy-\d+\/src\//);
    const starts = await paths.evaluateAll((items: HTMLElement[]) => items.map(item => item.getBoundingClientRect().left));
    assert.equal(starts.length, copies.length);
    assert.equal(new Set(starts).size, 1, 'all paths in one cell stay in the value column');
    await paths.last().scrollIntoViewIfNeeded();
    assert.ok(await main.evaluate((el: HTMLElement) => el.scrollTop > 0));
    assert.deepEqual(await nav.boundingBox(), bounds, 'navigation stays in place over a long list');
    const picker = nav.getByRole('combobox', { name: 'Report section' });
    const choose = async (name: string) => {
      await picker.click();
      await frame.getByRole('option', { name, exact: true }).click();
    };
    const navControls = await boxes(nav, 'button:not(.report-tab)');
    assert.ok(navControls.every(([, , top, height]) =>
      Math.abs(top + height / 2 - navControls[0]![2] - navControls[0]![3] / 2) <= 1), 'the section picker and actions stay on one line');
    await choose('Code');
    await frame.getByRole('main', { name: 'Code', exact: true }).waitFor();
    assert.equal(await main.evaluate((el: HTMLElement) => el.scrollTop), 0);
    const fullPath = main.getByText(file, { exact: true });
    await fullPath.waitFor();
    assert.ok(await fullPath.evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth + 1), 'the whole file path wraps');
    assert.equal(await main.getByRole('button', { name: /lines changed$/ }).count(), 8);
    for (const name of ['Churn', 'Worktrees', 'Code review', 'Repository setup', 'Duplicates']) {
      await choose(name);
      await frame.getByRole('main', { name, exact: true }).waitFor();
      assert.ok(await main.evaluate((el: HTMLElement) =>
        [el, ...el.querySelectorAll('.settings-rows, .report-table, .source-activity, .range')].every(item =>
          item.scrollWidth <= item.clientWidth + 1)), name + ' fits a narrow pane without clipping');
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Code review and repository setup distinguish a matching test result from a failed run', async () => {
  const f = await fixture({ desktop: false, routes: {
    '/api/codebase/report': (_body: unknown, url: URL) => {
      const failed = url.searchParams.get('root') === '/work/other';
      return { ...report(failed ? 'other' : 'demo'),
        verification: failed ? null : { files: 1, passed: 1 },
        verificationFailure: failed ? { files: ['tests/editor.test.cts'] } : null };
    },
  } });
  try {
    const { page } = f;
    const origin = new URL(page.url()).origin;
    await page.goto(origin + '/codebase/report.html?root=%2Fwork%2Fdemo#review');
    await page.getByText('Desktop test results', { exact: true }).waitFor();
    await page.getByText(/1 test passed in 1 file at abc1234/).waitFor();
    await page.goto(origin + '/codebase/report.html?root=%2Fwork%2Fother#ready');
    await page.getByRole('heading', { name: 'other · Repository setup' }).waitFor();
    await page.getByText('Desktop checks failed', { exact: true }).waitFor();
    await page.getByText(/records failures in tests\/editor\.test\.cts/).waitFor();
    assert.equal(await page.getByText(/test passed|Test outcome unknown/).count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});


test('the sidebar Ledger opens a project with tasks even when Code remembers an empty project', async () => {
  const f = await fixture({
    storage: { 'elpis-codebase-project-v1': '/work/other' },
    routes: {
      '/api/codebase/projects': (_: unknown, url: URL) => ({
        current: null,
        projects: PROJECTS.map(p => ({ ...p, hasLedger: url.searchParams.has('ledger') && p.name === 'demo' })),
      }),
      '/api/codebase/ledger': (_: unknown, url: URL) => ({
        name: url.searchParams.get('root'),
        tasks: [{ id: 'todo', title: 'Review queue', area: 'Delivery', priority: 0, status: 'Open', note: '', needs: [] }],
      }),
    },
  });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Ledger', exact: true }).click();
    const ledger = page.locator('.project-ledger');
    await ledger.locator('.ledger-project').filter({ hasText: '/work/demo' }).waitFor();
    await ledger.locator('.ledger-rows [data-mark=todo]').waitFor();
    assert.equal(await page.getByRole('combobox', { name: 'Project' }).innerText(), 'demo');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

for (const colorScheme of ['light', 'dark']) test(`Ledger keeps the project and filters aligned with desktop controls (${colorScheme})`, async () => {
  const name = 'Long project name '.repeat(8).trim();
  const f = await fixture({
    colorScheme,
    storage: { 'elpis-preferences-v1': JSON.stringify({ interfaceFont: 'serif', interfaceSize: 'l' }) },
    routes: {
      '/api/codebase/projects': () => ({ projects: [{ ...PROJECTS[0], name, hasLedger: true }] }),
      '/api/codebase/ledger': () => ({
        name, asOf: '2026-11-10',
        tasks: [{ id: 'todo', title: 'Review queue', area: 'Delivery', priority: 0, status: 'Open', note: '', needs: [] }],
      }),
    },
  });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Ledger', exact: true }).click();
    const ledger = page.locator('.project-ledger');
    await ledger.getByText('Review queue', { exact: true }).first().waitFor();
    for (const width of [1450, 780]) {
      await page.setViewportSize({ width, height: 850 });
      const [label, chooser] = await boxes(page.locator('.observability-bar'), ':scope > span, [aria-label="Project"]') as [Box, Box];
      assert.ok(Math.abs(label[2] + label[3] / 2 - chooser[2] - chooser[3] / 2) <= 1, 'Project stays centered beside a long selection');
      const [arrow] = await boxes(page.locator('.observability-bar'), '[aria-label="Project"] > svg') as [Box];
      assert.equal(arrow[1] - arrow[0], arrow[3], 'A long project name must not squeeze the arrow');
      const filters = await boxes(ledger.locator('.ledger-filters'), ':scope > .search-field, :scope > button');
      assert.deepEqual(filters.map(box => box[3]), Array(5).fill(chooser[3]));
      const [title, stamp] = await boxes(ledger.locator('.ledger-header'), 'h1, .ledger-stamp') as [Box, Box];
      assert.ok(stamp[0] === title[0] && stamp[2] >= title[2] + title[3] - 1, 'Date stays under the title');
    }
    const appearance = (el: HTMLElement) => {
      const style = getComputedStyle(el);
      return [style.fontFamily, style.fontSize, style.borderRadius, style.getPropertyValue('corner-shape')];
    };
    const chooser = page.getByRole('combobox', { name: 'Project' });
    for (const view of ['Dependencies', 'Checklist']) {
      await ledger.getByRole('radio', { name: view, exact: true }).click();
      await ledger.locator(view === 'Dependencies' ? '.ledger-dependencies [data-pick=todo]' : '.ledger-rows [data-mark=todo]').waitFor();
      for (const corners of ['cut', 'sharp', 'rounded', 'cut']) {
        await page.evaluate((value: string) => { document.documentElement.dataset.corners = value; }, corners);
        assert.deepEqual(await ledger.getByRole('combobox', { name: 'Category' }).evaluate(appearance), await chooser.evaluate(appearance));
      }
    }
    await ledger.getByRole('searchbox').fill('absent');
    await ledger.getByText(/No matches/).waitFor();
    await ledger.getByRole('button', { name: 'Reset' }).click();
    await ledger.locator('.ledger-rows [data-mark=todo]').waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a saved checklist opened over the local preview server reads its own task data', async () => {
  const f = await fixture();
  try {
    const { page } = f;
    const template = await page.evaluate(async () => (await fetch('/codebase/ledger.html')).text());
    const note = 'Verified in https://example.com/verification/runs/' + 'a'.repeat(64);
    const seed = { tasks: [{ id: 'proof', title: 'Verify release', area: 'Delivery', priority: 0, status: 'Open', note, needs: [] }] };
    await page.setContent(template.replace('id="seed">null', 'id="seed">' + JSON.stringify(seed)));
    await page.locator('#rows [data-mark=proof]:disabled').waitFor();
    const detail = page.locator('#detail');
    for (const width of [1280, 900, 400]) {
      await page.setViewportSize({ width, height: 800 });
      assert.equal(await detail.locator('p').innerText(), note);
      assert.ok(await detail.evaluate((panel: HTMLElement) => panel.scrollWidth <= panel.clientWidth),
        `Evidence must fit the details column at ${width}px`);
    }
    await page.locator('#find').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.search')!).outlineStyle), 'solid');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#find')!).outlineStyle), 'none');
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), colorScheme);
    }
    assert.equal(await page.getByText('Choose a project to open its ledger.').count(), 0);
  } finally { await f.close(); }
});

test('Ledger separates grouping from prerequisites and suggests only independent work', async () => {
  const f = await fixture();
  try {
    const { page } = f;
    const template = await page.evaluate(async () => (await fetch('/codebase/ledger.html')).text());
    const task = (id: string, scope: string[], needs: string[] = [], status = 'Open', parent?: string) =>
      ({ id, title: id, scope, needs, status, parent, area: 'Editor', note: '', priority: 1 });
    const group = task('group', ['editor']);
    const tasks = [
      task('base', [], [], 'Live'), task('prior', [], ['base'], 'Installed'),
      group, task('draft', ['editor/input'], ['prior'], 'Verify', 'group'),
      task('nested', ['editor/input/history']), task('shared', ['report'], ['base']),
      task('unknown', []), task('waiting', ['theme'], ['draft']), task('decision', ['api'], [], 'Decision'),
      task('ready', ['terminal']), task('collision', ['terminal/bin']),
    ];
    const show = () => page.setContent(template.replace('id="seed">null', 'id="seed">' + JSON.stringify({ tasks })));
    await show();
    await page.locator('#rows button[data-pick=group]').click();
    await page.locator('#detail button[data-go=draft]').click();
    await page.locator('#detail button[data-go=group]').waitFor();
    assert.deepEqual(await page.locator('#parallel button').allTextContents(), ['↗ready']);
    await page.getByRole('button', { name: 'Trace this path' }).click();
    assert.equal(await page.locator('#graph [data-pick=group]').count(), 0);
    assert.equal(await page.locator('#graph [data-pick=base]').count(), 1);
    group.parent = 'draft';
    await page.goto('about:blank');
    await show();
    await page.getByText(/Circular parent/).waitFor();
  } finally { await f.close(); }
});
