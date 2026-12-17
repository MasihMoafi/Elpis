// docs/specs/codebase-dashboard.md, D1 and D9: Observability has a Codebase page for a Git project his chats use.
// 11 Nov, Masih: "there was a dashboard I had asked for in elpis ... please see that to the end".
// 13 Nov: "it says no git and I couldn't find any git projects which is odd! ... bottons too close to each other".
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { assertReachable } = require('./ui-fit.cts');
const { fixture } = require('./parity-fixture.cts');

const report = (name: string) => ({
  root: `/work/${name}`, name, commit: 'abc1234', date: '2026-11-10',
  code: [{ k: 'src', v: 4200, d: '31 files' }, { k: 'tests', v: 900, d: '12 files' }],
  docs: [['docs', 4, 380]],
  churnFiles: [['src/app.ts', 300]],
  churnLog: [[new Date().toISOString().slice(0, 10), [[0, 620]]], ['2026-01-05', [[0, 40]]]],
  dups: [{ files: ['a.png', 'b.png'], bytes: 2048, kind: 'media' }],
  worktrees: [[`/work/${name}`, 120, 'main', '2026-11-10', 2]],
  review: { previous: "2026-11-01", introduced: 1, remaining: 0, resolved: 2, scanned: 4, skipped: 0,
    items: [{ file: "src/app.ts", line: 42, subject: "save", kind: "Arguments", value: 5 }] },
  git: { checkouts: [{ folder: `/work/${name}`, ignored: 1, outside: 3 }], base: "origin/main", merged: ["old"], branches: 4, stashes: 1 },
  pillars: [
    ['Documentation', [['A README', 1, 'README.md'], ['Agent instructions are in Git', 0, 'no AGENTS.md or CLAUDE.md in Git: a fresh clone has none']]],
    ['Testing', [['Tests exist', 1, '12 test files']]],
  ],
  changed: [{ check: 'A README', from: 0, to: 1 }],
  previous: '2026-11-01T10:00:00.000Z',
});
const PROJECTS = [{ root: '/work/demo', name: 'demo', usedAt: 3, committedAt: 1 }, { root: '/work/other', name: 'other', usedAt: 1, committedAt: 2 }];
/** The bridge's two Codebase routes; `current` is the project of the chat asked about. */
const routes = (projects: typeof PROJECTS, current: string | null) => ({
  '/api/codebase/projects': () => ({ projects, current }),
  '/api/codebase/report': (_body: unknown, url: URL) => {
    const project = projects.find(p => p.root === url.searchParams.get('root'));
    return project ? report(project.name) : { __http: 404, error: 'None of your chats works in this project.' };
  },
});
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
async function openProjectActivity(page: import('playwright-core').Page) {
  await page.frameLocator('iframe[title="Codebase"]').getByRole('button', { name: 'Project activity', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Project activity', exact: true });
  await dialog.waitFor();
  return dialog;
}
/** The boxes of the controls `selector` finds inside a row, in page order. */
const boxes = (row: Locator, selector: string): Promise<Box[]> =>
  row.evaluate((element: HTMLElement, found: string) => [...element.querySelectorAll(found)].map(control => {
    const b = control.getBoundingClientRect();
    return [Math.round(b.left), Math.round(b.right), Math.round(b.top), Math.round(b.height)] as Box;
  }), selector);
const heading = (page: Page, text: string | RegExp) =>
  page.frameLocator('iframe[title="Codebase"]').getByRole('heading', { level: 1 }).filter({ hasText: text });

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
    await frame.getByRole('button', { name: 'Ledger', exact: true }).click();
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

test('standalone Codebase keeps Churn and Ledger reachable through browser history and the back button', async () => {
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
    await openLedger.click();
    await ledger.getByText(root, { exact: true }).waitFor();
    await ledger.getByRole('radio', { name: 'Checklist', checked: true }).waitFor();
    await ledger.getByRole('radio', { name: 'Dependencies', exact: true }).click();
    await ledger.locator('.ledger-dependencies [data-pick=release]').waitFor();
    await page.goBack();
    await churn.waitFor();
    await openLedger.and(page.locator(':focus')).waitFor();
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
    assert.equal(await page.locator('iframe[title="Codebase"]').count(), 0);
  } finally { await f.close(); }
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
        const labels = name === 'Churn' ? ['Changes', 'Times over'] : ['Count', 'Commits in 30 days'];
        if (name === 'Code review') await table.getByText('4181', { exact: true }).waitFor();
        for (const label of labels) {
          const column = table.getByRole('columnheader', { name: label, exact: true });
          assert.ok(await column.evaluate((header: HTMLTableCellElement) => {
            const rows = header.closest('table')!.rows;
            const range = document.createRange();
            const edges = Array.from(rows, row => {
              const cell = row.cells[header.cellIndex]!;
              range.selectNodeContents(cell.querySelector('div') ?? cell);
              const rects = range.getClientRects();
              return rects.length === 1 ? rects[0]!.right : NaN;
            });
            return Math.max(...edges) - Math.min(...edges) <= 1;
          }), label + ' heading and numbers each occupy one line and share a right edge');
        }
      }
      for (const item of [title, table]) {
        const { x } = await item.boundingBox();
        assert.ok(Math.abs(edge - x) <= 1.5, name + ' should align with navigation at ' + edge + ', got ' + x);
      }
    }
    for (const width of [1450, 780, 1100]) {
      await f.page.setViewportSize({ width, height: 760 });
      await assertReachable(frame.getByRole('navigation').getByRole('button'), 'Report navigation at ' + width);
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

const { captureReview } = require('./controls.cts');

for (const colorScheme of ['light', 'dark']) test(`Codebase opens live project activity and separates checks from messages (${colorScheme})`, async () => {
  const criteria = ['Resume a session without losing its unsent message'];
  const run = { id: 'release-7', name: 'Release rehearsal', rootThreadId: 'lead', projectCwd: '/work/demo', status: 'running',
    tasks: [
      { id: 'release', title: 'Release candidate', dependsOn: ['test'], assignedThreadId: 'release-owner', status: 'blocked',
        failureReason: 'Waiting for release sign-off', acceptanceCriteria: ['Review the signed build'] },
      { id: 'patch', title: 'Restore drafts', assignedThreadId: 'chat-b', status: 'succeeded', acceptanceCriteria: criteria },
      { id: 'test', title: 'Check the resumed session', assignedThreadId: 'chat-c', kind: 'verify', status: 'succeeded',
        dependsOn: ['patch'], acceptanceCriteria: criteria, result: { summary: JSON.stringify({ passed: true, summary: 'Reopened twice and found one draft.' }) } },
      { id: 'notes', title: 'Publish notes', status: 'succeeded', assignedThreadId: 'chat-b', acceptanceCriteria: ['Read the release diff'] },
    ] };
  const f = await fixture({ width: 1440, height: 900, colorScheme, routes: {
    ...routes(PROJECTS, '/work/demo'),
    '/api/workflows/workspace': () => ({ cwd: '/work/unrelated-sandbox' }),
    '/api/workflows/history': () => ({ data: [run, { ...run, id: 'other', rootThreadId: 'other', projectCwd: '/work/other', name: 'Unrelated run' }] }),
    '/api/workflows/messages': () => ({ before: null, messages: [
      { from: 'chat-a', to: 'chat-b', source: 'sendMessage', at: 1797174004910, turn: 'tr-1', item: 'msg-7', text: 'Can you check this change?' },
    ] }),
  } });
  try {
    const { page } = f;
    await openCodebase(page);
    const view = await openProjectActivity(page);
    await view.getByText('Release rehearsal', { exact: true }).first().waitFor();
    assert.equal(await view.getByText('Unrelated run').count(), 0);
    const milestones = view.getByRole('region', { name: 'Milestones' });
    const steps = milestones.locator('li[data-stage]');
    assert.deepEqual(await steps.evaluateAll((items: HTMLElement[]) => items.map(el => el.dataset.stage)),
      ['Verified', 'Verified', 'Blocked', 'Needs evidence']);
    await steps.first().getByText('Acceptance criteria and evidence').click();
    await steps.first().getByText('Reopened twice and found one draft.').waitFor();
    const diagram = view.getByRole('region', { name: 'Agent connections' });
    assert.equal(await diagram.getByRole('button', { name: /1 message/ }).count(), 1);
    await diagram.getByRole('button', { name: /Depends on/ }).first().click();
    await diagram.getByText('Task prerequisite · No message implied').waitFor();
    await diagram.getByRole('button', { name: /1 message/ }).click();
    await diagram.getByText('Can you check this change?').waitFor();
    await diagram.getByText('Sent · Receipt unconfirmed').waitFor();
    await captureReview(page, 'roadmap-' + colorScheme);
    await page.setViewportSize({ width: 780, height: 860 });
    assert.ok(await view.evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth + 1));
    if (colorScheme === 'dark') {
      await view.getByRole('button', { name: 'Plan on Board' }).click();
      const board = page.getByRole('region', { name: 'Workflows', exact: true });
      await board.getByRole('button', { name: 'Choose project' }).filter({ hasText: 'demo' }).waitFor();
      assert.equal(await board.getByRole('button', { name: 'Choose project' }).getAttribute('title'), '/work/demo');
      assert.deepEqual(f.errors, []);
      return;
    }
    await diagram.getByRole('button', { name: 'Open source chat' }).click();
    await page.locator('.thread-row.active[data-thread-id="chat-a"]').waitFor({ state: 'attached' });
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Project activity keeps repeated task IDs, dependencies and evidence local to each stage', async () => {
  const criteria = ['Reopen the saved draft'];
  const stage = (title: string, author: string, reviewer: string, proof: string) => ({
    status: 'succeeded', tasks: [
      { id: 'write', title, kind: 'implement', ledgerTaskId: 'Drafts', assignedThreadId: author,
        status: 'succeeded', acceptanceCriteria: criteria },
      { id: 'check', title: 'Review ' + title, kind: 'verify', assignedThreadId: reviewer, dependsOn: ['write'],
        status: 'succeeded', acceptanceCriteria: criteria, result: { checks: [proof] }, evidence: ['One draft restored'] },
    ],
  });
  const next = stage('Sync draft', 'sync', 'chat-c', 'Synced remotely');
  const run = { id: 'drafts', name: 'Draft recovery', rootThreadId: 'lead', projectCwd: '/work/demo',
    ...stage('Save draft', 'writer', 'chat-b', 'Saved locally'),
    next: { status: 'failed', threadId: 'next-lead', tasks: [...next.tasks,
      { id: 'publish', title: 'Share draft', dependsOn: ['check'], status: 'blocked', failureReason: 'Missing destination' },
    ] } };
  const f = await fixture({ routes: {
    ...routes(PROJECTS.map(item => ({ ...item, hasLedger: true })), run.projectCwd),
    '/api/workflows/history': () => ({ data: [run] }),
    '/api/codebase/ledger': () => ({ tasks: [{ id: 'Drafts', title: 'Drafts', area: 'Editor', priority: 1,
      status: 'Verify', scope: ['src/Drafts'], note: '', needs: [] }] }),
  } });
  try {
    await openCodebase(f.page);
    const view = await openProjectActivity(f.page);
    const milestones = view.getByRole('region', { name: 'Milestones' });
    await milestones.getByText('After Sync draft', { exact: true }).waitFor();
    await milestones.getByText('After Save draft', { exact: true }).waitFor();
    await view.locator('.roadmap-next').filter({ hasText: /Share draft.*Missing destination/ }).waitFor();
    const receipts = view.getByRole('list', { name: 'Recorded runs' });
    await receipts.getByRole('button', { name: /Draft recovery.*Next stage.*Verified/ }).waitFor();
    assert.equal(await receipts.getByRole('button').count(), 2);
    const links = view.getByRole('region', { name: 'Agent connections' });
    await links.getByRole('button', { name: /Plan the release.*Depends on.*Sync draft/ }).waitFor();
    const writer = (title: string) => milestones.locator('li[data-stage]').filter({
      has: f.page.getByText(title, { exact: true }).and(f.page.locator('strong')),
    });
    const first = writer('Save draft'), second = writer('Sync draft');
    await first.getByText('Acceptance criteria and evidence').click();
    await second.getByText('Acceptance criteria and evidence').click();
    await first.getByText(/Saved locally/).waitFor();
    await second.getByText(/Synced remotely/).waitFor();
    assert.doesNotMatch(await second.innerText(), /Saved locally/);
    await second.getByRole('button', { name: 'Open check by Plan the release' }).click();
    await f.page.locator('.thread-row.active[data-thread-id="chat-c"]').waitFor({ state: 'attached' });
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a project without workflow runs still lists its own chats and outstanding decisions', async () => {
  const threads = [
    { id: 'chat-a', name: 'Review the draft', cwd: '/work/demo', status: { type: 'active', activeFlags: ['waitingOnApproval'] } },
    { id: 'chat-b', name: 'Unconfirmed edit', cwd: '/work/demo/sub', status: { type: 'idle' } },
    { id: 'chat-c', name: 'Other work', cwd: '/work/demo-other', status: { type: 'idle' } },
  ];
  const f = await fixture({ threads, cwd: '/work/demo', routes: { ...routes(PROJECTS, '/work/demo'),
    '/api/threads': (_body: unknown, url: URL) => ({
      data: url.searchParams.has('ancestorThreadId') || url.searchParams.get('archived') === 'true' ? [] : threads,
      nextCursor: null,
    }),
    '/api/workflows/history': () => ({ data: [] }), '/api/workflows/messages': () => ({ before: null, messages: [] }),
  } });
  try {
    const { page } = f;
    await openCodebase(page);
    const view = await openProjectActivity(page);
    await view.getByText('Needs you', { exact: true }).waitFor();
    await view.getByText('Needs review', { exact: true }).waitFor();
    f.emit('message', { method: 'turn/plan/updated', params: { threadId: 'chat-a', turnId: 'draft',
      plan: [{ step: 'Compare the submitted draft', status: 'completed' }, { step: 'Confirm the signed copy', status: 'inProgress' }] } });
    await view.getByText('Confirm the signed copy', { exact: true }).waitFor();
    await view.getByText('1 of 2 done').waitFor();
    await captureReview(page, 'chat-checkpoints');
    assert.equal(await view.getByText('Other work').count(), 0);
    assert.equal(await view.locator('[data-stage="Verified"]').count(), 0);
    await view.getByRole('button', { name: 'Unconfirmed edit' }).click();
    await page.locator('.chat-scroll[data-thread="chat-b"]').waitFor();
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
    const seed = { tasks: [{ id: 'proof', title: 'Verify release', area: 'Delivery', priority: 0, status: 'Open', note: '', needs: [] }] };
    await page.setContent(template.replace('id="seed">null', 'id="seed">' + JSON.stringify(seed)));
    await page.locator('#rows [data-mark=proof]:disabled').waitFor();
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

test('one Ledger writer waits for a confirmed worktree before creating a chat or starting work', async () => {
  const project = '/work/demo';
  const probes: (string | null)[] = [];
  let repository: boolean | undefined = false;
  const { THREADS } = require('./parity-fixture.cts');
  const f = await fixture({ width: 1440, height: 900, routes: {
    ...routes(PROJECTS.map(item => ({ ...item, hasLedger: true })), project),
    '/api/codebase/ledger': () => ({ tasks: [
      { id: 'Drafts', title: 'Restore drafts', area: 'Editor', note: '', status: 'Open', priority: 1, needs: [], scope: ['src'] },
    ] }),
    '/api/folders': () => ({ data: ['src'] }),
    '/api/repository': (_: unknown, url: URL) => {
      probes.push(url.searchParams.get('cwd'));
      return repository === undefined ? { __http: 503, error: 'Repository check unavailable' } : { repository };
    },
    '/api/threads': (body: unknown) => body
      ? { thread: { ...THREADS[0], id: '00000000-0000-0000-0000-000000000001', cwd: project } }
      : { data: THREADS, nextCursor: null },
    '/api/workflows/run': () => ({ graphId: '00000000-0000-0000-0000-000000000002' }),
    '/api/workflows': () => ({ data: [] }),
  } });
  try {
    const { page } = f;
    await openCodebase(page);
    const activity = await openProjectActivity(page);
    await activity.getByRole('button', { name: /Prepare on Board/ }).click();
    await activity.waitFor({ state: 'hidden' });
    const run = page.getByRole('button', { name: 'Run graph', exact: true });
    const launches = () => f.posts.filter(({ path }: { path: string }) =>
      ['/api/threads', '/api/canvas/plan', '/api/workflows/run'].includes(path));
    await run.click();
    await page.getByText(/Git repository with a commit/).first().waitFor();
    assert.deepEqual(launches(), []);
    repository = undefined;
    await run.click();
    await page.getByText(/Repository check unavailable/).first().waitFor();
    assert.deepEqual(launches(), []);
    repository = true;
    const sent = page.waitForResponse((response: import('playwright-core').Response) =>
      response.url().endsWith('/api/workflows/run') && response.request().method() === 'POST');
    await run.click();
    await sent;
    assert.deepEqual(probes.slice(-3), [project, project, project]);
    const posts = launches();
    assert.deepEqual(posts.map(({ path }: { path: string }) => path), ['/api/threads', '/api/workflows/run']);
    assert.equal(posts[1].body.isolation, 'worktree');
    assert.equal(posts[1].body.tasks.length, 2);
    assert.equal(posts[1].body.replan, false);
    assert.equal(posts[1].body.next, undefined);
    assert.equal(posts[1].body.autoMerge, undefined);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Ledger prepares independent work on a separate Board and keeps blocked work out', async () => {
  const task = (id: string, needs: string[] = []) => ({
    id, title: id, area: 'Editor', note: '', status: 'Open', priority: 1, needs, scope: ['src/' + id],
  });
  const project = '/work/demo';
  const rootThreadId = '00000000-0000-0000-0000-000000000001';
  let changed = false;
  const draft = { name: 'Unfinished work', request: 'Keep my draft', nodes: [], edges: [] };
  const { THREADS } = require('./parity-fixture.cts');
  const f = await fixture({ width: 1440, height: 900, storage: {
    'elpis-workflow-draft-v1': JSON.stringify(draft),
  }, routes: {
    ...routes(PROJECTS.map(item => ({ ...item, hasLedger: true })), project),
    '/api/settings': () => ({ main: { model: 'gpt-6.1-sol', provider: 'openai' }, background: {},
      smartPrune: { enabled: false, explicitOverride: {} }, memory: {}, write: { available: false, reason: '' },
      agents: { graph: 6, atOnce: 2, source: 'agents.max_threads' } }),
    '/api/codebase/ledger': () => ({ tasks: [
      task('Group'), { ...task('Drafts'), parent: 'Group', status: changed ? 'Blocked' : 'Open' },
      task('Search'), task('Export'), task('Overflow'), task('History', ['Drafts']),
      { ...task('Nested'), scope: ['src/Drafts/history'] },
      { ...task('Outside'), scope: ['../other'] },
      { ...task('Unknown'), scope: [] },
      { ...task('Review'), status: 'Verify' },
    ] }),
    '/api/folders': () => ({ data: ['src'] }),
    '/api/repository': () => ({ repository: true }),
    '/api/threads': (body: unknown) => body
      ? { thread: { ...THREADS[0], id: rootThreadId, cwd: project } }
      : { data: THREADS, nextCursor: null },
    '/api/workflows/run': () => ({ graphId: '00000000-0000-0000-0000-000000000002' }),
    '/api/workflows': () => ({ data: [] }),
  } });
  try {
    const { page } = f;
    await openCodebase(page);
    const activity = await openProjectActivity(page);
    const flow = activity.getByRole('region', { name: 'Project delivery' });
    const open = flow.getByRole('button', { name: /^Open\s*8$/ });
    await open.waitFor();
    await flow.getByRole('button', { name: /^Blocked\s*1$/ }).waitFor();
    await flow.getByText(/2 agents ready to implement/).waitFor();
    const choose = flow.getByRole('combobox', { name: 'Choose a task' });
    await choose.click();
    await page.getByRole('option', { name: /Group.*Groups child tasks/ }).waitFor();
    await page.getByRole('option', { name: /Outside.*Invalid project paths/ }).waitFor();
    await page.getByRole('option', { name: /Unknown.*No paths assigned/ }).click();
    await flow.getByText(/No paths assigned/).waitFor();
    assert.equal(await flow.getByRole('button', { name: /Prepare on Board/ }).count(), 0);
    await choose.click();
    await page.getByRole('option', { name: /Nested.*Overlaps Drafts/ }).click();
    await flow.getByRole('heading', { name: 'Nested' }).waitFor();
    await flow.getByRole('button', { name: /Prepare on Board.*2/ }).waitFor();
    await flow.getByRole('button', { name: /Search/ }).waitFor();
    await open.click();
    await flow.getByRole('button', { name: /History/ }).click();
    assert.equal(await flow.getByRole('button', { name: /Prepare on Board/ }).count(), 0);
    await flow.getByRole('button', { name: /Drafts/ }).click();
    await flow.getByRole('button', { name: /Search/ }).waitFor();
    await captureReview(page, 'ledger-delivery');
    const saved = () => page.evaluate(() => localStorage.getItem('elpis-workflow-draft-v1'));
    const before = await saved();
    await flow.getByRole('button', { name: /Prepare 3 agents on Board.*2 at once/ }).click();
    const board = page.getByRole('region', { name: 'Workflows', exact: true });
    const back = board.getByRole('button', { name: 'Return to draft' });
    await back.waitFor();
    assert.equal(JSON.parse(before).request, draft.request);
    assert.equal(await saved(), before);
    const launches = () => f.posts.filter(({ path }: { path: string }) =>
      ['/api/threads', '/api/canvas/plan', '/api/workflows/run'].includes(path));
    assert.deepEqual(launches(), [], 'preview cannot start a thread, plan or run');
    changed = true;
    await board.getByRole('button', { name: 'Run graph', exact: true }).click();
    await page.getByText(/The Ledger assignment changed/).first().waitFor();
    assert.deepEqual(launches(), [], 'a blocked assignment must not create even a coordinator chat');
    changed = false;
    const sent = page.waitForResponse((response: import('playwright-core').Response) =>
      response.url().endsWith('/api/workflows/run') && response.request().method() === 'POST');
    await board.getByRole('button', { name: 'Run graph', exact: true }).click();
    await sent;
    const posts = launches();
    assert.deepEqual(posts.map(({ path }: { path: string }) => path), ['/api/threads', '/api/workflows/run']);
    assert.equal(posts[0].body.cwd, project);
    const run = posts[1].body;
    assert.equal(run.rootThreadId, rootThreadId);
    assert.equal(run.isolation, 'worktree');
    assert.equal(run.replan, false);
    assert.equal(run.maxConcurrency, 2);
    assert.equal(run.tasks.length, 6);
    for (const id of ['Drafts', 'Search', 'Export']) {
      const writer = run.tasks.find((item: { kind: string; ledgerTaskId?: string }) =>
        item.kind === 'implement' && item.ledgerTaskId === id);
      assert.ok(writer, 'expected a writer for ' + id);
      assert.deepEqual(writer.dependsOn, []);
      assert.deepEqual(writer.writeScopes, ['src/' + id, 'agents/' + id.toLowerCase()]);
      const check = run.tasks.find((item: { kind: string; dependsOn: string[] }) =>
        item.kind === 'verify' && item.dependsOn.includes(writer.id));
      assert.ok(check, 'expected a direct check for ' + id);
      assert.deepEqual(check.dependsOn, [writer.id]);
      assert.deepEqual(check.writeScopes, ['agents/' + id.toLowerCase() + '/check']);
      for (const task of [writer, check]) {
        assert.match(task.instruction, /remote workers only/i);
        assert.match(task.instruction, /do not .*publish/i);
      }
    }
    assert.equal(await saved(), before);
    await back.click();
    await board.getByRole('button', { name: 'Choose project' }).waitFor();
    assert.equal(await board.getByRole('textbox', { name: 'Workflow request', exact: true }).inputValue(), draft.request);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Ledger shows only the selected task’s own runs and opens the exact saved attempt', async () => {
  const project = '/work/demo';
  const draft = { name: 'Unfinished work', request: 'Keep my draft', nodes: [], edges: [] };
  const writer = { id: 'writer', ledgerTaskId: 'Drafts', title: 'Restore drafts', kind: 'implement',
    dependsOn: [], acceptanceCriteria: ['Restore unsaved text'], writeScopes: ['src'], status: 'succeeded',
    assignedThreadId: 'worker', result: { candidateCommit: 'abc1234' } };
  const saved = { id: 'original', rootThreadId: 'ledger-root', projectCwd: project, name: 'Original delivery',
    status: 'succeeded', tasks: [writer, { id: 'check', kind: 'verify', title: 'Check drafts', dependsOn: ['writer'],
      assignedThreadId: 'reviewer', status: 'succeeded', acceptanceCriteria: ['Reopen drafts'],
      result: { summary: JSON.stringify({ passed: true, summary: 'Reopened unsaved text' }) } }] };
  const interrupted = { ...saved, id: 'retry', name: 'Interrupted retry', status: 'blocked',
    tasks: [{ ...writer, status: 'blocked', result: null, ledgerOutcomeUnknown: true, failureReason: 'Interrupted' }] };
  const runs = [interrupted, { ...saved, id: 'nested', projectCwd: project + '/nested', name: 'Nested delivery' },
    { ...saved, id: 'sibling', rootThreadId: 'other-root', projectCwd: '/work/other', name: 'Sibling delivery' },
    { ...saved, id: 'other', name: 'Another task', status: 'running',
      tasks: [
        { ...writer, ledgerTaskId: 'Search', status: 'running', assignedThreadId: null, threads: ['old'], result: null },
        { id: 'index', title: 'Build index', assignedThreadId: 'indexer', status: 'running', instruction: 'Private worker prompt' },
        { id: 'scan', title: 'Scan folders', assignedThreadId: 'scanner', status: 'running', progress: [{ title: 'Scanning files' }] },
      ] },
    saved];
  const f = await fixture({ width: 1440, height: 900, storage: {
    'elpis-workflow-draft-v1': JSON.stringify(draft),
  }, routes: {
    ...routes(PROJECTS.map(item => ({ ...item, hasLedger: true })), project),
    '/api/codebase/ledger': () => ({ tasks: ['Drafts', 'Search', 'History'].map((id, index) => ({
      id, title: id, priority: 1, area: 'Editor', note: '', status: 'Open', scope: ['src/' + id],
      needs: index ? ['Drafts'] : [],
    })) }),
    '/api/workflows/history': () => ({ data: runs }),
    // History still lists the retry after it disappears from the thread.
    '/api/workflows': (_: unknown, url: URL) => ({ data: runs.filter(run =>
      run.id !== interrupted.id && run.rootThreadId === url.searchParams.get('threadId')) }),
  } });
  try {
    const { page } = f;
    await openCodebase(page);
    const activity = await openProjectActivity(page);
    const flow = activity.getByRole('region', { name: 'Project delivery' });
    const receipts = flow.getByRole('list', { name: 'Recorded runs' });
    const original = receipts.getByRole('button', { name: /Original delivery.*Verified.*abc1234/ });
    await original.waitFor();
    await flow.getByText(/previous run has an unknown outcome/).waitFor();
    assert.equal(await flow.getByRole('button', { name: /Prepare on Board/ }).count(), 0);
    const retry = receipts.getByRole('button', { name: /Interrupted retry.*Outcome unknown/ });
    await retry.waitFor();
    assert.equal(await receipts.getByRole('button').count(), 2);
    const milestones = activity.getByRole('region', { name: 'Milestones' });
    await milestones.getByText('Scanning files', { exact: true }).waitFor();
    await milestones.getByText('Build index', { exact: true }).first().waitFor();
    assert.equal(await milestones.getByText('Private worker prompt').count(), 0);
    await captureReview(page, 'ledger-run-receipts');
    await flow.getByRole('button', { name: /History/ }).click();
    assert.equal(await receipts.count(), 0);
    await flow.getByRole('button', { name: /Drafts/ }).click();
    await flow.getByRole('button', { name: /Search/ }).click();
    await receipts.getByRole('button', { name: /Another task.*Starting/ }).waitFor();
    await flow.getByRole('button', { name: /Drafts/ }).click();
    await original.click();
    const board = page.getByRole('region', { name: 'Workflows', exact: true });
    await board.getByText('Saved workflow', { exact: true }).waitFor();
    assert.equal(await board.getByRole('textbox', { name: 'Graph name' }).inputValue(), saved.name);
    await activity.waitFor({ state: 'hidden' });
    await board.getByRole('button', { name: 'Project activity', exact: true }).click();
    await activity.waitFor();
    await retry.click();
    await activity.waitFor({ state: 'hidden' });
    await board.getByRole('alert').filter({ hasText: /saved workflow could not be loaded/i }).waitFor();
    assert.equal(await board.getByText('Saved workflow', { exact: true }).count(), 0);
    await board.getByRole('button', { name: 'New workflow', exact: true }).click();
    assert.equal(await board.getByRole('textbox', { name: 'Workflow request', exact: true }).inputValue(), draft.request);
    assert.deepEqual(f.posts.filter(({ path }: { path: string }) =>
      /^\/api\/(threads|canvas\/plan|workflows\/(run|.+\/resume))$/.test(path)), []);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Project activity follows a check before the team ends and rechecks delivery on return without launching work', async () => {
  const project = '/work/demo';
  const check = { id: 'check', title: 'Verify drafts', kind: 'verify', dependsOn: ['write'], status: 'running' };
  const run = { id: 'team', rootThreadId: 'ledger-root', projectCwd: project, name: 'Team', status: 'running',
    tasks: [{ id: 'write', title: 'Drafts', ledgerTaskId: 'Drafts', kind: 'implement', dependsOn: [],
      writeScopes: ['src/Drafts'], status: 'succeeded' }, check] };
  let stage = 'Verify';
  const f = await fixture({ width: 1440, height: 900, routes: {
    ...routes(PROJECTS.map(item => ({ ...item, hasLedger: true })), project),
    '/api/workflows/history': () => ({ data: [run] }),
    '/api/codebase/ledger': () => ({ tasks: ['Drafts', 'History'].map((id, index) => ({
      id, title: id, priority: 1, area: 'Editor', note: '', status: index ? 'Open' : stage,
      scope: ['src/' + id], needs: index ? ['Drafts'] : [],
    })) }),
  } });
  try {
    const { page } = f;
    await openCodebase(page);
    const activity = await openProjectActivity(page);
    const flow = activity.getByRole('region', { name: 'Project delivery' });
    const prepare = flow.getByRole('button', { name: /Prepare on Board/ });
    await flow.getByRole('button', { name: /^Needs review\s*1$/ }).waitFor();
    check.status = 'succeeded';
    stage = 'Tested';
    await page.evaluate(() => window.dispatchEvent(new Event('elpis:workflow-history')));
    await flow.getByRole('button', { name: /^Release check\s*1$/ }).waitFor();
    assert.equal(await prepare.count(), 0);
    stage = 'Installed';
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await flow.getByRole('heading', { name: 'History', exact: true }).waitFor();
    await prepare.waitFor();
    stage = 'Blocked';
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await flow.getByRole('button', { name: /^Blocked\s*2$/ }).waitFor();
    assert.equal(await prepare.count(), 0);
    assert.deepEqual(f.posts.filter(({ path }: { path: string }) =>
      /^\/api\/(threads|canvas\/plan|workflows\/(run|.+\/resume))$/.test(path)), []);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
