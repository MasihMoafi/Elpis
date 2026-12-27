import type { Locator, Page } from 'playwright-core';
type PlacementWindow = typeof window & { elpisDesktop: { storage: { getItem(key: string): string; setItem(key: string, value: string): void } }; restorePlacementStore(): void };
type Thread = { id?: string | undefined; name?: string | undefined; [key: string]: unknown };
type Route = (body: unknown, url: URL) => unknown;
type Options = { desktop?: boolean; width?: number; height?: number; threads?: Thread[]; readyThreadId?: string; storage?: Record<string, string>; staticDir?: string | undefined; colorScheme?: string; routes?: Record<string, Route> };
type ParityFixture = { page: Page; posts: { path: string; url?: string }[]; errors: string[]; open(id: string): Promise<void>; close(): Promise<void> };
const { threadMenuItem, dismissThreadMenu }: {
  dismissThreadMenu(page: Page): Promise<void>;
  threadMenuItem(page: Page, name: string): Promise<Locator>;
} = require('./controls.cts');
// Real sidebar clicks, keys and pointer drags against the exported renderer and a mock bridge.
// Owns display nesting and after-the-fact bulk project creation; engine acceptance remains separate.
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs/promises') = require('node:fs/promises');
const path: typeof import('node:path') = require('node:path');
const { fixture, CWD }: { fixture(options: Options): Promise<ParityFixture>; CWD: string } = require('./parity-fixture.cts');
const { assertUiFit }: { assertUiFit(locator: Locator, label: string): Promise<void> } = require('./ui-fit.cts');
function required<T>(value: T | null | undefined): T { assert(value !== null && value !== undefined); return value; }

const children = ['chat-b', 'chat-c', 'chat-d', 'chat-e', 'chat-f', 'chat-g'] as const;
const childIds: readonly string[] = children;
const chats = [
  ['chat-a', 'car-scraper-pro'],
  ...children.map((id, i) => [id, `BoomDeal · ${['Parser', 'Search', 'Listings', 'Prices', 'Export', 'Review'][i]}`]),
  ['chat-z', 'Unrelated chat'],
].map(([id, name]) => ({ id, name, preview: name, cwd: CWD, model: 'sol', modelProvider: 'openai', status: { type: id === 'chat-b' ? 'active' : 'idle' }, desktopAccess: { writable: true, mode: 'direct' } }));
const native = { ...chats[0], id: 'native-agent', name: 'Native worker', parentThreadId: 'chat-a', source: 'subAgentThreadSpawn', agentRole: 'explorer', status: { type: 'idle' } };
// S18, Masih 29 Oct: Background runs and the sidebar's Workflows section are off by default; these tests turn them on.
const SECTIONS = { 'elpis-preferences-v1': JSON.stringify({ showAgentRuns: true, sidebarWorkflows: true }) };
const storage = {
  ...SECTIONS,
  'elpis-projects-v1': JSON.stringify({ projects: [{ id: 'existing', name: 'Existing project', cwd: '/work/existing' }], selectedId: null }),
};
const open = (options: Options = {}) => fixture({ desktop: true, width: 1440, height: 900, threads: [...chats, native], storage,
  routes: { '/api/threads': (_body, url) => ({ data: url.searchParams.has('ancestorThreadId') ? url.searchParams.get('ancestorThreadId') === 'chat-a' ? [native] : [] : url.searchParams.get('archived') === 'true' ? [] : [...chats, native], nextCursor: null }) }, ...options });
const aside = (page: Page) => page.locator('aside.sidebar');
const row = (page: Page, id: string) => aside(page).locator(`.thread-row[data-thread-id="${id}"]`).first();
const recents = (page: Page) => aside(page).locator('section[aria-label="Recents"]');
const project = (page: Page, name: string) => aside(page).getByRole('group', { name, exact: true });
const ids = (container: Locator) => container.locator('.thread-row').evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.threadId));
async function eventually(check: () => unknown | Promise<unknown>) {
  const end = Date.now() + 5000;
  for (;;) { try { return await check(); } catch (error) { if (Date.now() > end) throw error; await new Promise(resolve => setTimeout(resolve, 40)); } }
}
async function mark(page: Page, values: readonly string[] = children) {
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  for (const id of values) await row(page, id).locator('.thread-link').click({ modifiers: ['Control'] });
}
async function action(page: Page, id: string, name: string) {
  await row(page, id).getByRole('button', { name: /^Actions for / }).click();
  await (await threadMenuItem(page, name)).click();
}
async function putUnder(page: Page, id: string = children[0], target = 'car-scraper-pro', theme?: string) {
  await action(page, id, 'Put under…');
  const menu = page.getByRole('menu', { name: 'Put under…', exact: true });
  await menu.waitFor();
  assert.equal(await page.getByRole('alertdialog').count(), 0);
  assert.equal(await menu.getByRole('menuitem', { name: /Native worker/ }).count(), 0, 'agents are not parent choices');
  if (theme) { await assertUiFit(menu, 'parent menu fits'); await shot(page, `put-under-${theme}`); }
  await menu.getByRole('menuitem', { name: target, exact: true }).click();
  await menu.waitFor({ state: 'detached' });
}
async function expandPath(page: Page, ids: string[]) {
  for (const id of ids) await row(page, id).getByRole('button', { name: /^Expand / }).click();
}
async function drag(page: Page, from: string, to: string | Locator, where = 'middle', during?: () => Promise<unknown>) {
  const source = row(page, from).locator('.thread-link'), target = typeof to === 'string' ? row(page, to) : to;
  await source.scrollIntoViewIfNeeded();
  await source.hover();
  const start = await source.boundingBox();
  assert(start);
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + start.width / 2 + 12, start.y + start.height / 2, { steps: 6 });
  await target.scrollIntoViewIfNeeded();
  const end = await target.boundingBox();
  assert(end);
  await page.mouse.move(end.x + end.width / 2, where === 'top' ? end.y + 2 : where === 'bottom' ? end.y + end.height - 2 : end.y + end.height / 2, { steps: 10 });
  // Native dragging can scroll the list during the move; aim at the row's settled position again.
  await target.hover({ position: { x: end.width / 2, y: where === 'top' ? 2 : where === 'bottom' ? end.height - 2 : end.height / 2 } });
  if (during) await during();
  await page.mouse.up();
}
const shot = async (page: Page, name: string) => {
  const dir = process.env.ELPIS_REVIEW_SHOTS || process.env.ELPIS_PARITY_SHOTS;
  if (!dir) return;
  await fs.mkdir(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `organize-${name}.png`) });
};

test('moved branches stay visible without claiming ownership or revealing a lead kickoff', async () => {
  const preview = 'Read /tmp/fixture/AGENTS.md before continuing with PRIVATE_KICKOFF and the rest of the assignment.';
  const lead = { ...native, name: preview.slice(0, 63) + '…', preview, status: { type: 'active' },
    source: { subAgent: { thread_spawn: { parent_thread_id: 'chat-a', agent_path: '/root/review' } } } };
  const worker = { ...lead, id: 'worker', name: 'Check', parentThreadId: lead.id,
    source: { subAgent: { thread_spawn: { parent_thread_id: lead.id } } } };
  const conflict = { ...worker, id: 'conflict', parentThreadId: 'chat-z' };
  const threads = [...chats, lead, worker, conflict];
  const f = await open({ threads, storage: { ...storage, 'elpis-chat-groups-v1': JSON.stringify({
    groups: [], members: {}, parents: { [lead.id]: 'chat-z' },
  }) }, routes: { '/api/threads': () => ({ data: threads, nextCursor: null }) } });
  try {
    await f.open('chat-z');
    const panel = f.page.locator('.team-panel');
    await panel.getByText('Main chat · 0 direct', { exact: true }).waitFor();
    assert.equal(await panel.locator('[data-thread-id="conflict"]').count(), 0);
    await panel.locator('[data-thread-id="worker"]').hover();
    const tip = f.page.getByRole('tooltip').filter({ hasText: 'Under Review' });
    await tip.waitFor();
    assert.doesNotMatch(await tip.innerText(), /PRIVATE_KICKOFF|AGENTS\.md/);
    assert.doesNotMatch(await panel.innerText(), /PRIVATE_KICKOFF|AGENTS\.md/);
    await shot(f.page, 'recorded-parent');
  } finally { await f.close(); }
});

test('the Agents panel follows an agent taken out and put under another chat', async () => {
  const worker = { ...native, status: { type: 'active' } }, threads = [...chats, worker];
  const f = await open({ threads, staticDir: process.env.ELPIS_TEST_STATIC_DIR || undefined, routes: { '/api/threads': (_body, url) => ({
    data: url.searchParams.has('ancestorThreadId') ? url.searchParams.get('ancestorThreadId') === 'chat-a' ? [worker] : [] :
      url.searchParams.get('archived') === 'true' ? [] : threads, nextCursor: null,
  }) } });
  const { page } = f, panelWorker = () => page.locator('.team-panel [data-thread-id="native-agent"]');
  try {
    await f.open('chat-a');
    await panelWorker().waitFor();
    await row(page, 'chat-a').getByRole('button', { name: /^Expand agents/ }).click();
    await action(page, 'native-agent', 'Unnest chat');
    await eventually(async () => assert.equal(await row(page, 'native-agent').getAttribute('data-depth'), '0'));
    await eventually(async () => assert.equal(await panelWorker().count(), 0, 'the old parent stops showing the moved agent'));
    await page.reload();
    await f.open('chat-a');
    assert.equal(await panelWorker().count(), 0, 'the saved placement still wins over the runtime parent');
    await putUnder(page, 'native-agent', 'Unrelated chat');
    await f.open('chat-z');
    await panelWorker().waitFor();
    await f.open('chat-a');
    assert.equal(await panelWorker().count(), 0, 'the old parent does not regain the agent after reparenting');
    assert.equal(f.posts.some(({ path }) => path.startsWith('/api/threads/native-agent/')), false, 'placement does not write to the runtime agent');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('workflow descendants and manual branches use the same recursive placement and corrupt cycles stay visible', async () => {
  const tree = ['flow-root', 'flow-step', 'flow-grandchild', 'latest-step', 'other-root', 'other-step', 'older-step', 'manual-root', 'manual-child', 'manual-branch', 'manual-leaf', 'cycle-a', 'cycle-b'].map(id => ({ id, name: id, source: 'cli', model: 'sol', modelProvider: 'openai', status: { type: 'idle' },
    ...(id === 'flow-step' || id === 'latest-step' ? { parentThreadId: 'flow-root' } : id === 'flow-grandchild' ? { parentThreadId: 'flow-step' } : id === 'other-step' || id === 'older-step' ? { parentThreadId: 'other-root' } : {}) }));
  const f = await fixture({ desktop: true, threads: tree, readyThreadId: 'flow-root',
    storage: { ...SECTIONS, 'elpis-sidebar-folds-v1': JSON.stringify({ sections: { workflows: false }, projects: {} }),
      'elpis-chat-groups-v1': JSON.stringify({ groups: [], members: {}, groupBy: 'none', sortBy: 'recency', collapsed: [], order: [], parents: { 'manual-child': 'manual-root', 'manual-branch': 'manual-root', 'manual-leaf': 'manual-branch', 'cycle-a': 'cycle-b', 'cycle-b': 'cycle-a' } }) },
    routes: { '/api/workflows/history': () => ({ data: [
      { id: 'flow-run', rootThreadId: 'flow-root', name: 'Older workflow', startedAt: 1, status: 'succeeded', tasks: [{ id: 'step', title: 'flow-step', assignedThreadId: 'flow-step' }, { id: 'grandchild', title: 'flow-grandchild', assignedThreadId: 'flow-grandchild' }] },
      { id: 'latest-run', rootThreadId: 'flow-root', name: 'Latest workflow', startedAt: 2, status: 'succeeded', tasks: [{ id: 'latest', title: 'latest-step', assignedThreadId: 'latest-step' }] },
      { id: 'other-old-run', rootThreadId: 'other-root', name: 'Earlier destination', startedAt: 1, status: 'succeeded', tasks: [{ id: 'older', title: 'older-step', assignedThreadId: 'older-step' }] },
      { id: 'other-run', rootThreadId: 'other-root', name: 'Current destination', startedAt: 2, status: 'succeeded', tasks: [{ id: 'other', title: 'other-step', assignedThreadId: 'other-step' }] },
    ] }), '/api/threads': (_body, url) => ({ data: url.searchParams.has('ancestorThreadId') || url.searchParams.get('archived') === 'true' ? [] : tree.filter(thread => thread.name.toLowerCase().includes((url.searchParams.get('searchTerm') ?? '').toLowerCase())), nextCursor: null }) } });
  const { page } = f;
  const runRow = (id: string) => aside(page).locator(`.thread-row[data-workflow-run="${id}"]`);
  try {
    for (const id of ['flow-run', 'latest-run']) await runRow(id).getByRole('button', { name: /^Expand / }).waitFor();
    assert.equal(await row(page, 'flow-step').count(), 0, 'workflow branches start collapsed');
    assert.equal(await row(page, 'manual-child').count(), 0, 'manual branches start collapsed');
    await runRow('flow-run').getByRole('button', { name: /^Expand / }).click();
    await expandPath(page, ['flow-step', 'manual-root', 'manual-branch']);
    await eventually(async () => assert.equal(await row(page, 'flow-grandchild').getAttribute('data-depth'), '2'));
    await row(page, 'manual-child').waitFor(); await row(page, 'cycle-a').waitFor(); await row(page, 'cycle-b').waitFor();
    await drag(page, 'manual-child', 'flow-step', 'middle', async () => {
      await eventually(async () => assert.equal(await row(page, 'flow-step').getAttribute('data-drop'), 'into', 'the workflow step accepts the middle drop before release'));
    });
    await eventually(async () => assert.equal(await row(page, 'manual-child').getAttribute('data-depth'), '2'));
    await putUnder(page, 'flow-grandchild', 'other-root');
    await eventually(async () => assert.equal(await row(page, 'flow-grandchild').getAttribute('data-depth'), '1', 'a step moved to another workflow root remains visible'));
    assert.equal(await runRow('other-run').getByRole('button', { name: /^Collapse / }).count(), 1, 'a foreign step is admitted by the latest destination run');
    assert.equal(await runRow('other-old-run').getByRole('button', { name: /^Expand / }).count(), 1, 'the destination older run keeps its own members');
    assert.equal(await aside(page).locator('.thread-row[data-thread-id="flow-grandchild"]').count(), 1);
    await page.reload();
    assert.equal(await row(page, 'flow-grandchild').count(), 0, 'a cross-workflow placement reloads collapsed');
    await runRow('other-run').getByRole('button', { name: /^Expand / }).click();
    await row(page, 'flow-grandchild').waitFor();
    assert.equal(await aside(page).locator('.thread-row[data-thread-id="flow-grandchild"]').count(), 1, 'the moved step is restored once under its new root');
    assert.equal(await row(page, 'flow-grandchild').getAttribute('data-depth'), '1');
    await putUnder(page, 'flow-grandchild', 'flow-root');
    await eventually(async () => assert.equal(await row(page, 'flow-grandchild').getAttribute('data-depth'), '1', 'moving directly back to its original root reveals its owning older run'));
    assert.equal(await runRow('flow-run').getByRole('button', { name: /^Collapse / }).count(), 1);
    assert.equal(await runRow('latest-run').getByRole('button', { name: /^Expand / }).count(), 1);
    await drag(page, 'flow-grandchild', 'flow-step');
    await eventually(async () => assert.equal(await row(page, 'flow-grandchild').getAttribute('data-depth'), '2', 'moving back reveals the original workflow run and native parent'));
    assert.equal(await runRow('flow-run').getByRole('button', { name: /^Collapse / }).count(), 1);
    assert.equal(await runRow('latest-run').getByRole('button', { name: /^Expand / }).count(), 1, 'restoring an older step does not open the newer source run');
    assert.equal(await aside(page).locator('.thread-row[data-thread-id="flow-grandchild"]').count(), 1);
    await expandPath(page, ['manual-root', 'manual-branch']);
    await action(page, 'flow-grandchild', 'Unnest chat');
    await eventually(async () => assert.equal(await row(page, 'flow-grandchild').getAttribute('data-depth'), '0'));
    await runRow('flow-run').getByRole('button', { name: /^Collapse / }).click();
    assert.equal(await row(page, 'flow-step').count(), 0);
    await action(page, 'cycle-a', 'Put under…');
    const destinations = page.getByRole('menu', { name: 'Put under…', exact: true });
    await destinations.getByRole('menuitem', { name: 'flow-root', exact: true }).waitFor();
    assert.equal(await destinations.getByRole('menuitem', { name: /^(flow-step|flow-grandchild|other-step|latest-step)$/ }).count(), 0,
      'workflow helpers stay out of the menu even after Unnest chat or collapsing their run');
    await destinations.getByRole('menuitem', { name: 'manual-branch', exact: true }).click();
    await eventually(async () => assert.equal(await row(page, 'cycle-a').getAttribute('data-depth'), '2', 'manually nested chats remain valid destinations'));
    await drag(page, 'manual-root', runRow('latest-run'));
    await runRow('latest-run').getByRole('button', { name: /^Collapse / }).waitFor();
    assert.equal(await runRow('flow-run').getByRole('button', { name: /^Expand / }).count(), 1);
    assert.equal(await runRow('latest-run').getByRole('button', { name: /^Collapse / }).count(), 1, 'a direct root drop opens the latest run');
    for (const [id, level] of [['manual-root', 1], ['manual-branch', 2], ['manual-leaf', 3]] as const) await eventually(async () => assert.equal(await row(page, id).getAttribute('data-depth'), String(level), 'a successful drop opens the collapsed workflow run and shows the moved subtree'));
    await page.reload();
    for (const id of ['flow-run', 'latest-run']) await runRow(id).getByRole('button', { name: /^Expand / }).waitFor();
    assert.equal(await row(page, 'manual-child').count(), 0, 'reloading keeps the new relationship without reopening its ancestors');
    assert.equal(await row(page, 'manual-root').count(), 0, 'the workflow run starts collapsed again after reload');
    await runRow('flow-run').getByRole('button', { name: /^Expand / }).click();
    await expandPath(page, ['flow-step']);
    await runRow('latest-run').getByRole('button', { name: /^Expand / }).click();
    await expandPath(page, ['manual-root', 'manual-branch']);
    await eventually(async () => assert.equal(await row(page, 'manual-child').getAttribute('data-depth'), '2'));
    assert.equal(await row(page, 'manual-leaf').getAttribute('data-depth'), '3', 'the moved subtree keeps its saved placement after explicit expansion');
    assert.equal(await row(page, 'flow-grandchild').getAttribute('data-depth'), '0');
    await page.getByLabel('Search conversations', { exact: true }).fill('flow');
    const results = aside(page).locator('section[aria-label="Results"]');
    await eventually(async () => assert.equal(await results.locator('.thread-row').count(), 4, 'both runs of the matching root and its two matching step chats remain searchable'));
    assert.equal(await results.locator('.thread-row.child').count(), 0, 'recursive matches stay flat while searching');
    assert.equal(f.posts.some(post => /\/(parent|folder|permissions|turns|steer)$/.test(post.path)), false);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('successful placement reveals folded workflow, project and group destinations; refusal preserves their folds', async () => {
  const tree = ['chat-a', 'workflow-parent', 'workflow-step', 'project-parent', 'group-parent', 'untouched-parent'].map(id => ({ id, name: id, source: 'cli', model: 'sol', modelProvider: 'openai', status: { type: 'idle' } }));
  const f = await fixture({ desktop: true, threads: tree, width: 1440, height: 900, storage: { ...storage,
    'elpis-project-chats-v1': JSON.stringify({ 'project-parent': 'existing' }),
    'elpis-sidebar-folds-v1': JSON.stringify({ sections: { workflows: true, projects: true, groups: true }, projects: { existing: true } }),
    'elpis-chat-groups-v1': JSON.stringify({ groups: [{ id: 'target', name: 'Target group' }, { id: 'untouched', name: 'Untouched group' }], members: { 'group-parent': 'target', 'untouched-parent': 'untouched' }, groupBy: 'custom', sortBy: 'recency', collapsed: ['target', 'untouched'], order: [] }) },
    routes: { '/api/workflows/history': () => ({ data: [{ id: 'folded-run', rootThreadId: 'workflow-parent', name: 'Folded workflow', status: 'succeeded', tasks: [{ id: 'step', assignedThreadId: 'workflow-step' }] }] }) } });
  const { page } = f, section = (name: string) => aside(page).locator('.thread-list').getByRole('button', { name, exact: true, includeHidden: true });
  try {
    const before = await page.evaluate(() => ({ groups: (window as PlacementWindow).elpisDesktop.storage.getItem('elpis-chat-groups-v1'), folds: (window as PlacementWindow).elpisDesktop.storage.getItem('elpis-sidebar-folds-v1') }));
    await page.evaluate(() => { const store = (window as PlacementWindow).elpisDesktop.storage, save = store.setItem; (window as PlacementWindow).restorePlacementStore = () => { store.setItem = save; }; store.setItem = (key, value) => { if (key === 'elpis-chat-groups-v1') throw Error('Placement refused'); return save(key, value); }; });
    await putUnder(page, 'chat-a', 'workflow-parent');
    await page.getByRole('alert').filter({ hasText: 'Could not save chat placement' }).waitFor();
    for (const name of ['Workflows', 'Projects']) assert.equal(await section(name).getAttribute('aria-expanded'), 'false', 'a refused placement does not unfold a section');
    assert.deepEqual(await page.evaluate(() => ({ groups: (window as PlacementWindow).elpisDesktop.storage.getItem('elpis-chat-groups-v1'), folds: (window as PlacementWindow).elpisDesktop.storage.getItem('elpis-sidebar-folds-v1') })), before);
    await page.evaluate(() => (window as PlacementWindow).restorePlacementStore());
    for (const [target, name] of [['workflow-parent', 'Workflows'], ['project-parent', 'Projects']] as const) {
      await putUnder(page, 'chat-a', target);
      await eventually(async () => assert.equal(await row(page, 'chat-a').getAttribute('data-depth'), '1', `${name} reveals its destination after the placement saves`));
      assert.equal(await section(name).getAttribute('aria-expanded'), 'true');
      assert.equal(await aside(page).locator('.thread-row[data-thread-id="chat-a"]').count(), 1);
    }
    assert.equal(await project(page, 'Existing project').getByRole('button', { name: 'Existing project', exact: true }).getAttribute('aria-expanded'), 'true');
    await putUnder(page, 'workflow-step', 'untouched-parent');
    await section('Workflows').click();
    assert.equal(await section('Workflows').getAttribute('aria-expanded'), 'false');
    const memberships = await page.evaluate(() => (window as PlacementWindow).elpisDesktop.storage.getItem('elpis-project-chats-v1'));
    await action(page, 'workflow-step', 'Unnest chat');
    await eventually(async () => assert.equal(await row(page, 'workflow-step').getAttribute('data-depth'), '0', 'Unnest chat reveals the step in its folded origin section'));
    assert.equal(await section('Workflows').getAttribute('aria-expanded'), 'true');
    assert.equal(await aside(page).locator('.thread-row[data-thread-id="workflow-step"]').count(), 1);
    assert.equal(await page.evaluate(() => (window as PlacementWindow).elpisDesktop.storage.getItem('elpis-project-chats-v1')), memberships, 'Unnest chat preserves project membership');
    await page.reload(); await row(page, 'project-parent').waitFor();
    assert.equal(await row(page, 'workflow-step').getAttribute('data-depth'), '0', 'the explicit root placement survives reload');
    assert.equal(await row(page, 'chat-a').count(), 0, 'revealing section and group folds does not persist an expanded chat branch');
    await expandPath(page, ['project-parent']); await row(page, 'chat-a').waitFor();
    assert.equal(await aside(page).locator('.thread-row[data-thread-id="chat-a"]').count(), 1);
    assert.equal(f.posts.some(post => /\/(parent|folder|permissions|turns|steer)$/.test(post.path)), false);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('ordinary recursive branches expose the second child and grandchild pages without Background runs', async () => {
  const make = (id: string, name: string, parentThreadId?: string) => ({ id, name, ...(parentThreadId ? { parentThreadId } : {}), source: 'cli', model: 'sol', modelProvider: 'openai', status: { type: 'idle' } });
  const root = make('paged-root', 'Pagination root');
  const workers = Array.from({ length: 101 }, (_, i) => make(`paged-worker-${i}`, `Pagination worker ${i}`, root.id));
  const firstWorker = workers[0], laterWorker = workers[99], lastWorker = workers[100]; assert(firstWorker && laterWorker && lastWorker);
  const grandchildren = Array.from({ length: 101 }, (_, i) => make(`paged-grandchild-${i}`, `Pagination grandchild ${i}`, firstWorker.id));
  const laterGrandchild = grandchildren[99], lastGrandchild = grandchildren[100]; assert(laterGrandchild && lastGrandchild);
  const reads: { parent: string; cursor: string | null; limit: string | null }[] = [];
  const f = await fixture({ desktop: true, threads: [root, firstWorker], readyThreadId: root.id, width: 1440, height: 900,
    routes: { '/api/threads': (_body, url) => {
      const parent = url.searchParams.get('ancestorThreadId'), cursor = url.searchParams.get('cursor');
      if (!parent) return { data: url.searchParams.get('archived') === 'true' ? [] : [root, firstWorker], nextCursor: null };
      reads.push({ parent, cursor, limit: url.searchParams.get('limit') });
      const children = parent === root.id ? workers : parent === firstWorker.id ? grandchildren : [];
      return { data: cursor ? children.slice(100) : children.slice(0, 100), nextCursor: !cursor && children.length > 100 ? 'second-page' : null };
    } } });
  const { page } = f;
  try {
    await expandPath(page, [root.id]);
    await row(page, laterWorker.id).waitFor();
    const moreRoot = aside(page).getByRole('button', { name: 'More agents from Pagination root', exact: true });
    await moreRoot.waitFor(); assert.equal(await row(page, lastWorker.id).count(), 0);
    assert.equal(await aside(page).getByRole('region', { name: 'Agent runs', exact: true }).count(), 0);
    await moreRoot.click(); await row(page, lastWorker.id).waitFor();
    assert.equal(await row(page, lastWorker.id).getAttribute('data-depth'), '1');
    assert.equal(await moreRoot.count(), 0);
    await row(page, firstWorker.id).getByRole('button', { name: /^Expand agents/ }).click();
    await row(page, laterGrandchild.id).waitFor();
    const moreGrandchildren = aside(page).getByRole('button', { name: 'More agents from Pagination worker 0', exact: true });
    await moreGrandchildren.click(); await row(page, lastGrandchild.id).waitFor();
    assert.equal(await row(page, lastGrandchild.id).getAttribute('data-depth'), '2');
    assert.equal(await moreGrandchildren.count(), 0);
    for (const parent of [root.id, firstWorker.id]) assert.ok(reads.some(read => read.parent === parent && read.cursor === 'second-page' && read.limit === '100'));
    assert.equal(await aside(page).locator('.thread-row').count(), 203, 'both pages at both generations stay visible once');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a refused final order save leaves the subtree, projects, order and selection unchanged', async () => {
  const tree = [{ id: 'save-parent', name: 'Project parent' }, { id: 'save-child', name: 'Moving child', parentThreadId: 'save-parent' }, { id: 'save-grandchild', name: 'Moving grandchild', parentThreadId: 'save-child' }, { id: 'save-target', name: 'Recent target' }]
    .map(thread => ({ ...thread, source: 'cli', model: 'sol', modelProvider: 'openai', status: { type: 'idle' } }));
  // 694: the default 660 plus Observability's sidebar row (5 Nov), so the drop target stays in view.
  const f = await fixture({ desktop: true, height: 694, threads: tree, readyThreadId: 'save-parent', storage: { ...storage,
    'elpis-project-chats-v1': JSON.stringify({ 'save-parent': 'existing', 'save-child': 'existing', 'save-grandchild': 'existing' }),
    'elpis-chat-groups-v1': JSON.stringify({ groups: [], members: {}, groupBy: 'none', sortBy: 'recency', collapsed: [], order: ['save-target', 'save-parent', 'save-child', 'save-grandchild'] }) } });
  const { page } = f;
  try {
    await expandPath(page, ['save-parent', 'save-child']);
    await mark(page, ['save-child', 'save-grandchild']);
    const before = await page.evaluate(() => ({ groups: (window as PlacementWindow).elpisDesktop.storage.getItem('elpis-chat-groups-v1'), projects: (window as PlacementWindow).elpisDesktop.storage.getItem('elpis-project-chats-v1') }));
    await page.evaluate(() => {
      const store = (window as PlacementWindow).elpisDesktop.storage, setItem = store.setItem;
      (window as PlacementWindow).restorePlacementStore = () => { store.setItem = setItem; };
      store.setItem = (key, value) => {
        // The old two-stage drag saved its parent first, then failed while saving Manual order.
        if (key === 'elpis-chat-groups-v1' && JSON.parse(value).sortBy === 'manual') throw Error('Final order write refused');
        return setItem(key, value);
      };
    });
    await drag(page, 'save-child', 'save-target', 'top', async () => {
      await shot(page, 'refused-order-hover');
      await eventually(async () => assert.equal(await row(page, 'save-target').getAttribute('data-drop'), 'before', 'the visible recent row accepts the edge drop before the store refuses it'));
    });
    await page.getByRole('alert').filter({ hasText: 'Could not save chat placement' }).waitFor();
    assert.equal(await row(page, 'save-child').getAttribute('data-depth'), '1');
    assert.equal(await row(page, 'save-grandchild').getAttribute('data-depth'), '2');
    assert.equal(await aside(page).locator('.thread-row.selected').count(), 2, 'a refused placement keeps the selected branch');
    const after = await page.evaluate(() => ({ groups: (window as PlacementWindow).elpisDesktop.storage.getItem('elpis-chat-groups-v1'), projects: (window as PlacementWindow).elpisDesktop.storage.getItem('elpis-project-chats-v1') }));
    assert.deepEqual(after, before, 'no intermediate placement or project membership was committed');
    assert.deepEqual((await ids(project(page, 'Existing project'))).sort(), ['save-child', 'save-grandchild', 'save-parent']);
    await page.evaluate(() => (window as PlacementWindow).restorePlacementStore());
    await drag(page, 'save-child', 'save-target', 'top');
    await eventually(async () => assert.equal(await row(page, 'save-child').getAttribute('data-depth'), '0'));
    assert.equal(await row(page, 'save-grandchild').getAttribute('data-depth'), '1');
    await page.reload(); await eventually(async () => assert.equal(await row(page, 'save-child').getAttribute('data-depth'), '0'));
    assert.equal(await row(page, 'save-grandchild').count(), 0);
    await expandPath(page, ['save-child']);
    assert.equal(await row(page, 'save-grandchild').getAttribute('data-depth'), '1', 'the saved subtree returns when explicitly expanded');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

for (const colorScheme of ['light']) test(`six chats nest, fold, persist, take out, then form a new project (${colorScheme})`, async () => {
  const f = await open({ colorScheme }), { page } = f;
  try {
    await mark(page);
    await putUnder(page, children[0], 'car-scraper-pro', colorScheme);
    await eventually(async () => assert.equal(await aside(page).locator('.thread-row.child').count(), 7));
    for (const id of children) {
      assert.equal(await row(page, id).getAttribute('class').then(value => required(value).includes('child')), true);
      assert.equal(await row(page, id).evaluate(el => getComputedStyle(el).paddingLeft), await row(page, 'native-agent').evaluate(el => getComputedStyle(el).paddingLeft), 'same indent as native agents');
      assert.equal(await aside(page).locator(`.thread-row[data-thread-id="${id}"]`).count(), 1);
    }
    await assertUiFit(aside(page), 'nested chats fit');
    await shot(page, `nested-${colorScheme}`);
    await row(page, 'chat-a').getByRole('button', { name: /^Collapse .*car-scraper-pro/ }).click();
    assert.equal(await row(page, children[0]).count(), 0, 'collapse hides display children');
    await row(page, 'chat-a').getByRole('button', { name: /^Expand .*car-scraper-pro/ }).click();
    await row(page, children[0]).waitFor();
    await page.reload();
    await row(page, 'chat-a').waitFor();
    assert.equal(await row(page, children[0]).count(), 0, 'saved relationships return with the chat branch collapsed');
    await expandPath(page, ['chat-a']);
    await row(page, children[0]).waitFor();
    await row(page, 'chat-a').getByRole('button', { name: /^Collapse .*car-scraper-pro/ }).click();
    await page.reload();
    assert.equal(await row(page, children[0]).count(), 0, 'every reload starts chat branches collapsed');
    await row(page, 'chat-a').getByRole('button', { name: /^Expand .*car-scraper-pro/ }).click();
    await page.getByLabel('Search conversations', { exact: true }).fill('BoomDeal');
    const results = aside(page).locator('section[aria-label="Results"]');
    await eventually(async () => assert.equal(await results.locator('.thread-row').count(), 6));
    assert.equal(await results.locator('.thread-row.child').count(), 0, 'search hits remain flat');
    await page.getByLabel('Search conversations', { exact: true }).fill('');
    await row(page, children[0]).waitFor();
    await mark(page);
    await action(page, children[0], 'Unnest chat');
    await eventually(async () => assert.equal(await aside(page).locator('.thread-row.child').count(), 1));
    await mark(page);
    await action(page, children[0], 'New project from these…');
    const dialog = page.getByRole('alertdialog', { name: 'New project', exact: true });
    await dialog.getByLabel('Project name', { exact: true }).fill('BoomDeal');
    await dialog.getByRole('combobox', { name: 'Working folder', exact: true }).click();
    await page.getByRole('option', { name: CWD, exact: true }).click();
    await assertUiFit(dialog, 'project folder choices fit');
    await shot(page, `project-dialog-${colorScheme}`);
    await dialog.getByRole('button', { name: 'Save project', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    await eventually(async () => assert.deepEqual((await ids(project(page, 'BoomDeal'))).sort(), children));
    assert.deepEqual(await ids(recents(page)), ['chat-a', 'native-agent', 'chat-z'], 'only unrelated root and expanded native agent remain in Recents');
    await assertUiFit(aside(page), 'new project fits');
    await shot(page, `project-${colorScheme}`);
    await page.reload();
    await eventually(async () => assert.deepEqual((await ids(project(page, 'BoomDeal'))).sort(), children));
    assert.equal(f.posts.some(post => /\/(folder|parent|turns)$/.test(post.url || post.path || '')), false, 'organizing must not change engine folders or turns');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('middle drag nests every marked chat; edge and keyboard moves reorder; cycles are refused and nested parents are available', async () => {
  const f = await open(), { page } = f;
  try {
    await mark(page);
    await drag(page, children[0], 'chat-a', 'middle', async () => eventually(async () => assert.equal(await row(page, 'chat-a').getAttribute('data-drop'), 'into')));
    await eventually(async () => assert.equal(await aside(page).locator('.thread-row.child').count(), 7));
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await drag(page, 'chat-a', children[0]);
    assert.equal(await row(page, 'chat-a').getAttribute('class').then(value => required(value).includes('child')), false, 'a parent cannot become its own descendant');
    const parents = page.getByRole('menu', { name: 'Put under…', exact: true });
    await action(page, 'chat-a', 'Put under…');
    await parents.getByRole('menuitem', { name: 'Unrelated chat', exact: true }).waitFor();
    assert.equal(await parents.getByRole('menuitem', { name: /^BoomDeal/ }).count(), 0, 'descendants are excluded');
    await dismissThreadMenu(page);
    await action(page, 'chat-z', 'Put under…');
    await parents.getByRole('menuitem', { name: 'car-scraper-pro', exact: true }).waitFor();
    assert.equal(await parents.getByRole('menuitem', { name: 'Unrelated chat', exact: true }).count(), 0, 'self is excluded');
    assert.equal(await parents.getByRole('menuitem', { name: /^BoomDeal/ }).count(), 6, 'nested chats can parent another branch');
    await dismissThreadMenu(page);
    await drag(page, 'chat-g', 'chat-c', 'top');
    await eventually(async () => { const list = await ids(recents(page)); assert.equal(list.indexOf('chat-g') + 1, list.indexOf('chat-c')); });
    assert.equal(await row(page, 'chat-g').getAttribute('class').then(value => required(value).includes('child')), true, 'edge reorder inside a parent keeps nesting');
    await row(page, 'chat-g').locator('.thread-link').press('Alt+ArrowDown');
    await eventually(async () => { const list = await ids(recents(page)); assert.equal(list.indexOf('chat-c') + 1, list.indexOf('chat-g')); });
    await mark(page);
    await action(page, children[0], 'Unnest chat');
    await eventually(async () => assert.equal(await aside(page).locator('.thread-row.child').count(), 1, 'Unnest chat restores ordinary rows; native agents keep their parent'));
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('bulk project moves include running chats, fail without partial changes, and can be reversed', async () => {
  const f = await open(), { page } = f;
  try {
    await mark(page);
    await action(page, children[0], 'Move to project…');
    const destinations = page.getByRole('menu', { name: 'Move to project…', exact: true });
    await page.evaluate(() => { (window as PlacementWindow).elpisDesktop.storage.saveItem = async () => { throw Error('Membership write refused'); }; });
    await destinations.getByRole('menuitem', { name: 'Existing project', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'Membership write refused' }).waitFor();
    assert.deepEqual(await ids(project(page, 'Existing project')), []);
    assert.equal((await ids(recents(page))).filter(id => typeof id === 'string' && childIds.includes(id)).length, 6);
    await page.evaluate(() => { delete (window as PlacementWindow).elpisDesktop.storage.saveItem; });
    await action(page, children[0], 'Move to project…');
    await destinations.getByRole('menuitem', { name: 'Existing project', exact: true }).click();
    await eventually(async () => assert.deepEqual((await ids(project(page, 'Existing project'))).sort(), children));
    assert.equal(await row(page, 'chat-b').locator('.thread-dot').getAttribute('data-state'), 'working');
    await mark(page);
    await action(page, children[0], 'Move to project…');
    await page.getByRole('menu', { name: 'Move to project…' }).getByRole('menuitem', { name: 'No project', exact: true }).click();
    await eventually(async () => assert.deepEqual(await ids(project(page, 'Existing project')), []));
    await page.reload();
    await row(page, children[0]).waitFor();
    assert.equal((await ids(recents(page))).filter(id => typeof id === 'string' && childIds.includes(id)).length, 6);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('moving a nested child to a project detaches it; moving its parent carries its remaining children', async () => {
  const f = await open(), { page } = f;
  try {
    await mark(page); await putUnder(page);
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await action(page, children[0], 'Move to project…');
    await page.getByRole('menu', { name: 'Move to project…' }).getByRole('menuitem', { name: 'Existing project', exact: true }).click();
    await project(page, 'Existing project').locator(`[data-thread-id="${children[0]}"]`).waitFor();
    assert.equal(await row(page, children[0]).getAttribute('class').then(value => required(value).includes('child')), false);
    await action(page, 'chat-a', 'Move to project…');
    await page.getByRole('menu', { name: 'Move to project…' }).getByRole('menuitem', { name: 'Existing project', exact: true }).click();
    await eventually(async () => assert.equal((await ids(project(page, 'Existing project'))).length, 8));
    assert.deepEqual(await ids(recents(page)), ['chat-z']);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('new-project cancellation and membership failure leave no project or moved chats', async () => {
  const f = await open(), { page } = f;
  try {
    await mark(page); await action(page, children[0], 'New project from these…');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).click();
    assert.equal(await aside(page).locator('.project-group').count(), 1);
    await action(page, children[0], 'New project from these…');
    const dialog = page.getByRole('alertdialog', { name: 'New project', exact: true });
    await dialog.getByLabel('Project name', { exact: true }).fill('Will fail');
    await dialog.getByRole('combobox', { name: 'Working folder', exact: true }).click();
    await page.getByRole('option', { name: CWD, exact: true }).click();
    await page.evaluate(() => { (window as PlacementWindow).elpisDesktop.storage.saveItem = async (key, value) => { if (key === 'elpis-project-chats-v1') throw Error('Membership write refused'); localStorage.setItem(key, value); }; });
    await dialog.getByRole('button', { name: 'Save project', exact: true }).click();
    await dialog.getByRole('alert').filter({ hasText: 'Membership write refused' }).waitFor();
    assert.equal(await aside(page).locator('.project-group').count(), 1, 'failed membership rolls the new project back');
    assert.equal((await ids(recents(page))).filter(id => typeof id === 'string' && childIds.includes(id)).length, 6);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.reload();
    await row(page, children[0]).waitFor();
    assert.equal(await aside(page).locator('.project-group').count(), 1, 'no orphan project after reload');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

for (const desktop of [true, false]) test(`single-chat organizing actions are shared by row and ${desktop ? 'tab' : 'header'} menus`, async () => {
  const f = await open({ desktop }), { page } = f;
  try {
    await f.open('chat-z');
    for (const trigger of [row(page, 'chat-z').getByRole('button', { name: 'Actions for Unrelated chat', exact: true }), page.locator('.workspace-header').getByRole('button', { name: 'Chat actions', exact: true })]) {
      await trigger.click();
      await (await threadMenuItem(page, 'Put under…')).waitFor();
      for (const name of ['Put under…', 'Move to project…', 'New project from this chat…']) assert.equal(await page.getByRole('menuitem', { name, exact: true }).count(), 1, name);
      await page.getByRole('menuitem', { name: 'Put under…', exact: true }).click();
      await page.getByRole('menu', { name: 'Put under…' }).getByRole('menuitem', { name: 'car-scraper-pro', exact: true }).waitFor();
      await dismissThreadMenu(page);
    }
    await row(page, 'chat-a').getByRole('button', { name: /^Expand agents/ }).click();
    // An agent is named task first, then its role (efcdecd60, 31 Oct, "agent order"): "Native worker · [explorer]".
    await row(page, 'native-agent').getByRole('button', { name: 'Actions for Native worker · [explorer]', exact: true }).click();
    await page.getByRole('menu').waitFor();
    for (const name of ['Put under…', 'Move to project…', 'New project from this chat…', 'Unnest chat']) assert.equal(await (await threadMenuItem(page, name)).count(), 1, 'native agents share the same display organization actions');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
