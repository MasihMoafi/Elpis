// A100/A102: the exported renderer, using the real bridge's status shapes and saved attention keys.
// This is a mock-bridge regression check; sidebar-order-real.cjs exercises the packaged app separately.
const { test } = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture, CWD } = require('./parity-fixture.cts');
const { drag } = require('./settings-reorder-check.cts');
const { openSettings } = require('./controls.cts');
type Locator = { locator(selector: string): Locator; evaluateAll<T>(fn: (rows: HTMLElement[]) => T): Promise<T>; evaluate<T>(fn: (row: HTMLElement) => T): Promise<T>; hover(): Promise<void>; click(): Promise<void>; waitFor(): Promise<void>; count(): Promise<number>; getAttribute(name: string): Promise<string | null> };
type Page = { locator(selector: string): Locator };
type Chat = { id: string; name: string; cwd: string; updatedAt: number; status: { type: string; activeFlags?: string[] } };
const row = (page: Page, id: string) => page.locator(`aside.sidebar .thread-row[data-thread-id="${id}"]`);
const ids = (locator: Locator) => locator.locator('.thread-row').evaluateAll(rows => rows.map(row => row.dataset.threadId));
const section = (page: Page, name: string) => page.locator(`aside.sidebar section[aria-label="${name}"]`);
async function eventually<T>(check: () => Promise<T>, _message?: string) {
  const end = Date.now() + 4000;
  for (;;) { try { return await check(); } catch (error) { if (Date.now() > end) throw error; await new Promise(resolve => setTimeout(resolve, 30)); } }
}
const chat = (id: string, updatedAt: number, status: Chat['status'] = { type: 'idle' }): Chat => ({ id, name: id, cwd: CWD, updatedAt, status });
function open(chats: Chat[], storage: Record<string, string> = {}, extra: Record<string, (body: unknown, url: URL) => unknown> = {}) {
  return fixture({ storage, routes: {
    '/api/threads': (_body: unknown, url: URL) => ({ data: url.searchParams.has('ancestorThreadId') || url.searchParams.get('archived') === 'true' ? [] : chats, nextCursor: null }),
    ...Object.fromEntries(chats.map(thread => [`/api/threads/${thread.id}`, () => ({ thread, data: [], nextCursor: null })])),
    ...extra,
  } });
}
const attention = (unread: string[]) => ({ 'elpis-chat-attention-v1': JSON.stringify({ unread, plans: {} }) });

test('dragging a settings page previews only its label and releases the preview after the drop', async () => {
  const f = await fixture({ width: 1200, height: 1000 });
  const page: import('playwright-core').Page = f.page;
  try {
    await openSettings(page, 'General');
    const sections = page.locator('details[aria-label="Sidebar sections"]');
    if (await sections.getAttribute('open') === null) await sections.locator('summary').press('Enter');
    const titles = sections.locator('[draggable="true"] .settings-row-title');
    const preview = await page.evaluateHandle(() => {
      const original = DataTransfer.prototype.setDragImage;
      const snapshot = { text: '', width: 0, height: 0, children: 0, element: null as Element | null };
      DataTransfer.prototype.setDragImage = function (element, x, y) {
        const { width, height } = element.getBoundingClientRect();
        Object.assign(snapshot, { text: element.textContent, width, height, children: element.childElementCount, element });
        original.call(this, element, x, y);
      };
      return snapshot;
    });
    await drag(page, titles.filter({ hasText: 'Love Spot' }), titles.filter({ hasText: 'Workflows' }));
    await eventually(async () => assert.equal(await titles.first().innerText(), 'Love Spot'));
    const image = await preview.evaluate(({ text, width, height, children }) => ({ text, width, height, children }));
    assert.equal(image.text, 'Love Spot');
    assert.equal(image.children, 0);
    assert.ok(image.width > 0 && image.width < 300 && image.height > 0 && image.height < 50, JSON.stringify(image));
    await eventually(async () => assert.equal(await preview.evaluate(state => state.element?.isConnected), false));
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

for (const list of ['Recents', 'Work']) test(`dropping within ${list} immediately saves the order without waiting for project membership`, async () => {
  const chats = [chat('chat-a', 30), chat('chat-b', 20), chat('chat-c', 10)];
  const membership = list === 'Work' ? Object.fromEntries(chats.map(item => [item.id, 'g'])) : {};
  const f = await open(chats, {
    'elpis-projects-v1': JSON.stringify({ projects: [{ id: 'g', name: 'Work', cwd: CWD }], selectedId: null }),
    'elpis-project-chats-v1': JSON.stringify(membership),
  }), { page } = f;
  try {
    const rows = list === 'Work' ? page.getByRole('group', { name: list, exact: true }) : section(page, list);
    await eventually(async () => assert.deepEqual(await ids(rows), ['chat-a', 'chat-b', 'chat-c']));
    await page.evaluate(() => {
      window.elpisDesktop!.storage!.saveItem = async (key, value) => {
        if (key === 'elpis-project-chats-v1') {
          sessionStorage.setItem('membership-pending', 'yes');
          await new Promise<void>(() => {});
        }
        localStorage.setItem(key, value);
      };
    });
    await drag(page, row(page, 'chat-c'), row(page, 'chat-a'));
    const expected = ['chat-c', 'chat-a', 'chat-b'];
    assert.deepEqual(await ids(rows), expected, 'the drop takes effect with the pointer still in the list');
    assert.equal(await page.evaluate(() => sessionStorage.getItem('membership-pending')), null);
    await page.reload();
    await eventually(async () => assert.deepEqual(await ids(rows), expected));
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('elpis-project-chats-v1') ?? 'null')), membership);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('new chats share a list refresh and retry when status changes precede storage', async () => {
  const chats = [chat('chat-a', 10)];
  let tracking = false;
  let lists = 0;
  const f = await fixture({ routes: {
    '/api/threads': (_body: unknown, url: URL) => {
      if (url.searchParams.has('ancestorThreadId') || url.searchParams.get('archived') === 'true') return { data: [], nextCursor: null };
      if (tracking && !url.searchParams.has('includeAgentRuns')) lists++;
      return { data: chats, nextCursor: null };
    },
  } });
  try {
    await f.open('chat-a');
    const announce = (threadId: string) =>
      f.emit('message', { method: 'thread/status/changed', params: { threadId, status: { type: 'idle' } } });
    tracking = true;
    for (const id of ['late-a', 'late-b', 'late-a', 'late-b']) announce(id);
    await eventually(async () => assert.ok(lists > 0));
    assert.equal(lists, 1);
    chats.push(chat('late-a', 20), chat('late-b', 30));
    await row(f.page, 'late-a').waitFor();
    await row(f.page, 'late-b').waitFor();
    announce('chat-a');
    await f.page.waitForTimeout(1200);
    assert.equal(lists, 2, 'one shared retry should find both chats and stop polling');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('short turns show work in place and sustained work rises after the pointer leaves', async () => {
  const active = chat('chat-d', 10);
  const chats = [chat('chat-a', 40, { type: 'active' }), chat('idle-a', 30), chat('idle-b', 20), active];
  const f = await open(chats, {}, {
    [`/api/threads/${active.id}/resume`]: () => ({ thread: active, activeTurnId: null }),
  }), { page } = f;
  try {
    await page.clock.install();
    await f.open(active.id);
    await page.mouse.move(700, 300);
    await page.clock.fastForward(500);
    const recents = section(page, 'Recents');
    const before = chats.map(thread => thread.id);
    const status = async (type: string) => {
      active.status = { type };
      f.emit('message', { method: 'thread/status/changed', params: { threadId: active.id, status: active.status } });
      await eventually(async () => assert.equal(await row(page, active.id).locator('.thread-dot').getAttribute('data-state'),
        type === 'active' ? 'working' : 'idle'));
    };
    await eventually(async () => assert.deepEqual(await ids(recents), before));
    await status('active');
    assert.deepEqual(await ids(recents), before);
    await page.clock.fastForward(11_000);
    assert.deepEqual(await ids(recents), before);
    await status('idle');
    assert.deepEqual(await ids(recents), before);
    await status('active');
    await page.clock.fastForward(6_000);
    assert.deepEqual(await ids(recents), before, 'a previous turn cannot promote the next one');
    await row(page, active.id).hover();
    await page.clock.fastForward(12_000);
    assert.deepEqual(await ids(recents), before, 'the selected row stays under the pointer');
    await page.mouse.move(700, 300);
    await eventually(async () => assert.deepEqual(await ids(recents), ['chat-a', 'chat-d', 'idle-a', 'idle-b']));
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

for (const sortBy of ['recency', 'manual']) test(`working ungrouped chats rise above idle chats while the pointer is over the sidebar (${sortBy})`, async () => {
  const chats = [chat('chat-a', 50, { type: 'active' }), chat('idle-a', 40), chat('idle-b', 30), chat('chat-d', 20), chat('idle-c', 10)];
  const groups = { groups: [], members: {}, groupBy: 'none', sortBy, collapsed: [], order: [...chats.map(item => item.id), ...Array.from({ length: 299 }, (_, index) => `old-${index}`)] };
  const f = await open(chats, { 'elpis-chat-groups-v1': JSON.stringify(groups) }), { page } = f;
  try {
    await eventually(async () => assert.deepEqual(await ids(section(page, 'Recents')), ['chat-a', 'idle-a', 'idle-b', 'chat-d', 'idle-c']));
    await row(page, 'idle-b').hover();
    f.emit('message', { method: 'thread/status/changed', params: { threadId: 'chat-d', status: { type: 'active' } } });
    await eventually(async () => assert.equal(await row(page, 'chat-d').locator('.thread-dot').getAttribute('data-state'), 'working'));
    await eventually(async () => assert.deepEqual(await ids(section(page, 'Recents')), ['chat-a', 'chat-d', 'idle-a', 'idle-b', 'idle-c']));
    f.emit('message', { method: 'thread/status/changed', params: { threadId: 'chat-d', status: { type: 'idle' } } });
    await eventually(async () => assert.deepEqual(await ids(section(page, 'Recents')), ['chat-a', 'idle-a', 'idle-b', 'chat-d', 'idle-c']));
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

// 1 Nov, Masih: "the unread chat that's just finished should show after the working chats; no idle chat should sit in
// between them". It rose while working under the pointer; finishing must not drop it back among idle chats.
test('a chat that finishes unread while the pointer is over the sidebar stays right after the working chats', async () => {
  const chats = [chat('chat-a', 50, { type: 'active' }), chat('idle-a', 40), chat('idle-b', 30), chat('chat-d', 20), chat('chat-e', 15), chat('idle-c', 10)];
  const f = await open(chats), { page } = f;
  try {
    const recents = section(page, 'Recents');
    await eventually(async () => assert.deepEqual(await ids(recents), ['chat-a', 'idle-a', 'idle-b', 'chat-d', 'chat-e', 'idle-c']));
    await row(page, 'idle-b').hover();
    // The bridge's list follows the events, as it does in the app.
    const status = (id: string, type: string) => { const found = chats.find(item => item.id === id); assert.ok(found); found.status = { type }; f.emit('message', { method: 'thread/status/changed', params: { threadId: id, status: { type } } }); };
    status('chat-d', 'active'); status('chat-e', 'active');
    await eventually(async () => assert.deepEqual(await ids(recents), ['chat-a', 'chat-d', 'chat-e', 'idle-a', 'idle-b', 'idle-c']));
    f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-d', turn: { id: 'done', status: 'completed', items: [] } } });
    status('chat-d', 'idle');
    await eventually(async () => assert.equal(await row(page, 'chat-d').locator('.thread-dot').getAttribute('data-state'), 'unread'));
    await eventually(async () => assert.deepEqual(await ids(recents), ['chat-a', 'chat-e', 'chat-d', 'idle-a', 'idle-b', 'idle-c']), 'working first, then the finished unread chat, then idle');
    await page.mouse.move(700, 300);
    await eventually(async () => assert.deepEqual((await ids(recents)).slice(0, 3), ['chat-a', 'chat-e', 'chat-d']), 'the same order once the pointer leaves');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a working child stays below its explicitly grouped parent', async () => {
  const chats = [chat('chat-a', 30, { type: 'active' }), chat('parent', 20), chat('child', 10, { type: 'active' })];
  const groups = { groups: [], members: {}, groupBy: 'none', sortBy: 'manual', collapsed: [], order: ['parent', 'child', 'chat-a'], parents: { child: 'parent' } };
  const f = await open(chats, { 'elpis-chat-groups-v1': JSON.stringify(groups) }), { page } = f;
  try {
    await eventually(async () => assert.deepEqual(await ids(section(page, 'Recents')), ['chat-a', 'parent']));
    await page.getByRole('button', { name: 'Expand chats in parent' }).click();
    await eventually(async () => assert.deepEqual(await ids(section(page, 'Recents')), ['chat-a', 'parent', 'child']));
    assert.equal(await row(page, 'child').getAttribute('data-depth'), '1');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('A102: bridge recency changes reorder idle chats outside interaction; equal timestamps keep their place', async () => {
  const chats = [chat('chat-a', 10), chat('chat-b', 30), chat('chat-c', 30)];
  const f = await open(chats);
  try {
    await eventually(async () => assert.deepEqual(await ids(section(f.page, 'Recents')), ['chat-b', 'chat-c', 'chat-a']));
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

// Masih, 23 Oct: the Session Manager was deleted. A chat it once used, and any chat named like it, lists as an ordinary chat.
test('a chat the removed Session Manager used is listed like any other', async () => {
  const f = await open([chat('chat-a', 20), { ...chat('chat-b', 10), name: 'Session Manager' }], { 'elpis-session-manager-v1': 'chat-b' });
  try {
    assert.deepEqual(await ids(section(f.page, 'Recents')), ['chat-a', 'chat-b']);
    assert.equal(await f.page.getByRole('switch', { name: 'Session Manager', exact: true }).count(), 0, 'no Session Manager switch');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('A102: archived unseen/waiting chats never enter the live list; a not-loaded unseen chat does', async () => {
  const live = [chat('chat-a', 20), chat('unseen', 10, { type: 'notLoaded' })];
  const archived = chat('archived', 100, { type: 'active', activeFlags: ['waitingOnApproval'] });
  const f = await open(live, attention(['archived', 'unseen']), { '/api/threads': (_body, url) => ({ data: url.searchParams.get('archived') === 'true' ? [archived] : live, nextCursor: null }) });
  try {
    await eventually(async () => assert.deepEqual(await ids(section(f.page, 'Recents')), ['unseen', 'chat-a']));
    assert.equal(await row(f.page, 'archived').count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('A102: working chats come first, then waiting and unseen replies; errors and seen replies keep their place', async () => {
  const chats = [chat('chat-a', 100), chat('working', 90, { type: 'active' }), chat('error', 80, { type: 'systemError' }), chat('done', 20), chat('question', 10, { type: 'active', activeFlags: ['waitingOnUserInput'] }), chat('approval', 5, { type: 'active', activeFlags: ['waitingOnApproval'] })];
  const f = await open(chats, attention(['done', 'working', 'error']), {
    '/api/threads/done': () => ({ thread: chats[3], data: [{ turnId: 'done-turn',
      item: { id: 'done-answer', type: 'agentMessage', text: 'Completed answer' } }], nextCursor: null }),
  });
  try {
    const recents = section(f.page, 'Recents');
    await eventually(async () => assert.deepEqual(await ids(recents), ['working', 'question', 'approval', 'done', 'chat-a', 'error']));
    f.emit('approval', { id: 'ap', ownerThreadId: 'chat-a', method: 'item/tool/requestUserInput', params: { questions: [] } });
    await eventually(async () => assert.deepEqual(await ids(recents), ['working', 'chat-a', 'question', 'approval', 'done', 'error']));
    f.emit('approvalResolved', { id: 'ap' });
    await eventually(async () => assert.deepEqual((await ids(recents)).slice(0, 2), ['working', 'question']));
    await row(f.page, 'done').locator('.thread-link').click();
    await f.page.mouse.move(700, 300);
    await eventually(async () => assert.equal(await row(f.page, 'done').locator('.conversation-status').count(), 0));
    // The pointer's exit releases the held order after 300 ms (9b04ee7d4, 3 Nov).
    await eventually(async () => assert.deepEqual(await ids(recents), ['working', 'question', 'approval', 'chat-a', 'error', 'done']));
    await f.page.reload();
    await row(f.page, 'chat-a').waitFor();
    assert.equal(await row(f.page, 'done').locator('.conversation-status').count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('A102: Pinned stays separate; project and custom groups use the same priority', async () => {
  const chats = [chat('chat-a', 100), chat('recent', 90), chat('done', 20), chat('wait', 10, { type: 'active', activeFlags: ['waitingOnApproval'] }), chat('pin', 1)];
  {
    const storage = { ...attention(['done']), 'elpis-pinned-chats-v1': '["pin"]',
      'elpis-projects-v1': JSON.stringify({ projects: [{ id: 'g', name: 'Work', cwd: CWD }], selectedId: null }), 'elpis-project-chats-v1': JSON.stringify({ recent: 'g', done: 'g', wait: 'g' }) };
    const f = await open(chats, storage);
    try {
      await eventually(async () => assert.deepEqual(await ids(f.page.getByRole('group', { name: 'Work', exact: true })), ['wait', 'done', 'recent']));
      assert.deepEqual(await ids(section(f.page, 'Pinned')), ['pin']);
      assert.equal(await section(f.page, 'Pinned').evaluate((pinned: HTMLElement) => {
        const projects = pinned.parentElement?.querySelector('section[aria-label="Projects"]');
        return !!projects && pinned.getBoundingClientRect().bottom <= projects.getBoundingClientRect().top;
      }), true, 'pinned chats stay above the expanded project list');
      assert.deepEqual(await ids(section(f.page, 'Recents')), ['chat-a']);
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  }
});

test('A102: status updates and reading cannot move rows under the pointer, including a held click outside', async () => {
  const chats = [chat('chat-a', 30), chat('chat-b', 20), chat('chat-c', 10)];
  let completed = false;
  const f = await open(chats, {}, { '/api/threads/chat-c': () => ({ thread: chats[2],
    data: completed ? [{ turnId: 'done', item: { id: 'done-reply', type: 'agentMessage', text: 'Completed reply' } }] : [],
    nextCursor: null }) });
  const { page } = f;
  try {
    const recents = section(page, 'Recents');
    await row(page, 'chat-a').locator('.thread-link').hover();
    const before = await ids(recents);
    await page.mouse.down();
    completed = true;
    f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-c', turn: { id: 'done', status: 'completed', items: [] } } });
    await eventually(async () => assert.equal(await row(page, 'chat-c').locator('.thread-dot').getAttribute('data-state'), 'unread'));
    assert.deepEqual(await ids(recents), before);
    await page.mouse.up();
    assert.equal(await row(page, 'chat-a').evaluate(row => row.classList.contains('active')), true, 'the intended chat receives the click');
    assert.deepEqual(await ids(recents), before);
    await page.mouse.down(); await page.mouse.move(700, 300);
    assert.deepEqual(await ids(recents), before, 'leaving with a button held keeps the positions');
    await page.mouse.move(100, 480);
    assert.deepEqual(await ids(recents), before, 'reentering with the button held keeps the same positions');
    await page.mouse.move(700, 300);
    await page.mouse.up();
    await eventually(async () => assert.deepEqual(await ids(recents), ['chat-c', 'chat-a', 'chat-b']));
    await row(page, 'chat-c').locator('.thread-link').click();
    assert.deepEqual(await ids(recents), ['chat-c', 'chat-a', 'chat-b'], 'reading does not move the clicked row until the pointer leaves');
    await page.getByText('Completed reply', { exact: true }).waitFor();
    await page.mouse.move(700, 300);
    await eventually(async () => assert.deepEqual(await ids(recents), ['chat-a', 'chat-b', 'chat-c']));
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('A102: newly loaded chats append during interaction and keep their positions until release', async () => {
  const chats = [chat('chat-a', 30), chat('chat-b', 20), chat('chat-c', 10)];
  const f = await open(chats), { page } = f;
  try {
    const recents = section(page, 'Recents');
    await row(page, 'chat-a').locator('.thread-link').hover();
    chats.push(chat('new-1', 40));
    f.emit('message', { method: 'thread/status/changed', params: { threadId: 'new-1', status: { type: 'idle' } } });
    await eventually(async () => assert.deepEqual(await ids(recents), ['chat-a', 'chat-b', 'chat-c', 'new-1']));
    chats.push(chat('new-2', 50, { type: 'active', activeFlags: ['waitingOnApproval'] }));
    f.emit('message', { method: 'thread/status/changed', params: { threadId: 'new-2', status: { type: 'active', activeFlags: ['waitingOnApproval'] } } });
    await eventually(async () => assert.deepEqual(await ids(recents), ['chat-a', 'chat-b', 'chat-c', 'new-1', 'new-2']));
    await page.mouse.move(700, 300);
    await eventually(async () => assert.deepEqual(await ids(recents), ['new-2', 'new-1', 'chat-a', 'chat-b', 'chat-c']));
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
