import type { Locator, Page } from 'playwright-core';
type RouteOptions = { colorScheme?: string; height?: number; storage?: Record<string, string>; routes?: { '/api/settings'?: () => object; '/api/threads'?: (body: object | null, url: URL) => object | Promise<object>; '/api/threads/fresh/turns'?: () => Promise<object>; '/api/threads/chat-a/turns'?: () => Promise<object>; '/api/threads/chat-a/archive'?: () => Promise<object>; '/api/threads/chat-a/rename'?: () => Promise<object>; '/api/trash'?: (body: { threadIds: string[] }) => object | Promise<object>; '/api/trash/undo'?: () => object } };
type Fixture = { page: Page; composer: Locator; errors: string[]; posts: { path: string; body: { threadIds: string[] } }[]; open(id: string): Promise<void>; close(): Promise<void>; emit(event: string, data: object): void; listening(): boolean };
type TestWindow = typeof window & { __sentNode: Element | undefined; __loadingLines: number };
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs/promises') = require('node:fs/promises');
const path: typeof import('node:path') = require('node:path');
const os: typeof import('node:os') = require('node:os');
const { fixture, CWD }: { fixture(options?: RouteOptions): Promise<Fixture>; CWD: string } = require('./parity-fixture.cts');
const { openSettings, leaveSettings, untilTrue }: { openSettings(page: Page): Promise<void>; leaveSettings(page: Page): Promise<void>;
  untilTrue(read: () => Promise<unknown>, message: string): Promise<void> } = require('./controls.cts');

const evidence = path.join(os.homedir(), '.cache/elpis-tests/desktop-small-fixes');
const chat = (id: string, name: string, extra: object = {}) => ({ id, name, cwd: CWD, source: 'cli', model: 'sol', modelProvider: 'openai', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' }, ...extra });
const personal = chat('chat-a', 'Fix the parser');
const runs = [chat('run-a', 'Inspect the parser', { source: 'exec' }), chat('run-b', 'Review the parser', { source: { subAgent: {} }, status: { type: 'active' } })];
const settings = () => ({ main: { model: 'sol', provider: 'openai' }, providers: [{ id: 'openai', displayName: 'OpenAI' }], write: { available: false } });
const user = (page: Page) => page.locator('.message.user').filter({ hasText: 'Show this immediately.' });
const tick = (page: Page) => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

test('a chat moves to Pinned before saving and returns on refusal without losing its bookmark', async t => {
  const f = await fixture(), { page } = f;
  const gate = Promise.withResolvers<void>();
  t.after(() => { gate.resolve(); return f.close(); });
  await f.open('chat-a');
  await page.exposeFunction('holdChatPin', () => gate.promise);
  await page.evaluate(() => {
    const storage = window.elpisDesktop?.storage;
    if (!storage) throw Error('Desktop storage missing');
    storage.saveItem = async (key, value) => {
      if (key === 'elpis-pinned-chats-v1') {
        await (window as typeof window & { holdChatPin(): Promise<void> }).holdChatPin();
        throw Error('Pin refused');
      }
      storage.setItem(key, value);
    };
  });
  const row = page.locator('aside.sidebar .thread-row[data-thread-id="chat-a"] .thread-link');
  const menu = async (name: string) => {
    await row.click({ button: 'right' });
    await page.getByRole('menuitem', { name, exact: true }).click();
  };
  await menu('Pin');
  await page.locator('section[aria-label="Pinned"] [data-thread-id="chat-a"]').waitFor({ timeout: 1500 });
  await menu('Bookmark');
  gate.resolve();
  await page.getByText('Could not save pinned chats.', { exact: false }).first().waitFor();
  await page.locator('section[aria-label="Recents"] [data-thread-id="chat-a"]').waitFor();
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Remove bookmark', exact: true }).waitFor();
  assert.deepEqual(f.errors, []);
});

for (const colorScheme of ['light']) test(`Enter paints before thread creation and keeps the same message node on engine echo (${colorScheme})`, async t => {
  let releaseCreate: () => void = () => { throw Error('Create resolver missing'); }, releaseTurn: () => void = () => { throw Error('Turn resolver missing'); };
  const created = new Promise<void>(resolve => { releaseCreate = resolve; }), turned = new Promise<void>(resolve => { releaseTurn = resolve; });
  const f = await fixture({ colorScheme, routes: {
    '/api/threads': async body => body ? (await created, { thread: chat('fresh', 'New task') }) : { data: [personal], nextCursor: null },
    '/api/threads/fresh/turns': async () => { await turned; return { turn: { id: 'fresh-turn' } }; },
  } });
  t.after(async () => { releaseCreate(); releaseTurn(); await f.close(); assert.deepEqual(f.errors, []); });
  await f.page.locator('.startup-splash').waitFor({ state: 'detached' });
  await f.composer.fill('Show this immediately.'); await f.composer.press('Enter');
  await user(f.page).waitFor({ timeout: 800 });
  await fs.mkdir(evidence, { recursive: true });
  await f.page.screenshot({ path: path.join(evidence, `submitted-before-engine-${colorScheme}.png`) });
  const position = await user(f.page).boundingBox(); assert.ok(position);
  await f.page.evaluate(() => { (window as TestWindow).__sentNode = [...document.querySelectorAll('.message.user')].find(node => String(node.textContent).includes('Show this immediately.')); });
  await f.page.evaluate(() => {
    const browser = window.elpisDesktop!.browser!;
    const command = browser.command;
    browser.sessionScoped = true;
    browser.command = async (action, data) => {
      if (action === 'sessionAdopt') await new Promise<void>(resolve => Object.assign(window, { finishAdoption: resolve }));
      return command(action, data);
    };
  });
  releaseCreate();
  await f.page.waitForFunction(() => 'finishAdoption' in window);
  await tick(f.page);
  assert.equal(await user(f.page).count(), 1, 'desktop setup must not blank the message');
  await f.page.evaluate(() => (window as typeof window & { finishAdoption(): void }).finishAdoption());
  await f.page.waitForFunction(() => document.querySelector('.thread-row[data-thread-id="fresh"]'));
  f.emit('message', { method: 'item/started', params: { threadId: 'fresh', turnId: 'fresh-turn', item: { id: 'engine-user', type: 'userMessage', content: [{ type: 'text', text: 'Show this immediately.' }] } } });
  await tick(f.page);
  assert.equal(await user(f.page).count(), 1, 'the engine echo does not duplicate the submitted message');
  releaseTurn(); await f.page.waitForFunction(() => document.querySelector('textarea')?.value === ''); await tick(f.page);
  assert.equal(await f.page.evaluate(() => (window as TestWindow).__sentNode?.isConnected), true, 'the optimistic DOM node stays mounted');
  const after = await user(f.page).boundingBox(); assert.ok(after);
  assert.ok(Math.abs(after.x - position.x) < 1 && Math.abs(after.y - position.y) < 1, 'acknowledgement and echo keep the message in place');
  f.emit('message', { method: 'item/completed', params: { threadId: 'fresh', turnId: 'fresh-turn', item: { id: 'engine-user', type: 'userMessage', content: [{ type: 'text', text: 'Show this immediately.' }] } } });
  await tick(f.page); assert.equal(await user(f.page).count(), 1);
});

test('New chat leaves a pending first message behind even when creation is slow', async t => {
  const create = Promise.withResolvers<void>();
  const f = await fixture({ routes: {
    '/api/threads': async body => body ? (await create.promise, { thread: chat('fresh', 'First chat') }) : { data: [personal], nextCursor: null },
    '/api/threads/fresh/turns': async () => ({ turn: { id: 'first' } }),
  } });
  t.after(async () => { create.resolve(); await f.close(); assert.deepEqual(f.errors, []); });
  await f.composer.fill('Show this immediately.');
  await f.composer.press('Enter');
  await user(f.page).waitFor();
  await f.page.keyboard.press('Control+n');
  await tick(f.page);
  assert.equal(await user(f.page).count(), 0);
  await f.page.keyboard.type('Second draft');
  create.resolve();
  await f.page.locator('.thread-row[data-thread-id="fresh"]').waitFor();
  assert.equal(await f.composer.inputValue(), 'Second draft');
  assert.equal(await user(f.page).count(), 0);
});

test('a refused send removes the optimistic message, preserves the draft and never leaks into another chat', async t => {
  let release: () => void = () => { throw Error('Release resolver missing'); };
  const held = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture({ routes: { '/api/threads/chat-a/turns': async () => { await held; return { __http: 503, error: 'Submission refused for test.' }; } } });
  t.after(async () => { release(); await f.close(); assert.deepEqual(f.errors, []); });
  await f.open('chat-a'); await f.composer.fill('Show this immediately.'); await f.composer.press('Enter');
  await user(f.page).waitFor({ timeout: 800 });
  await f.page.locator('.thread-row[data-thread-id="chat-b"] .thread-link').click();
  assert.equal(await user(f.page).count(), 0);
  release(); await f.page.waitForTimeout(100);
  await f.open('chat-a'); await f.page.getByText('Submission refused for test.', { exact: true }).waitFor();
  assert.equal(await user(f.page).count(), 0);
  assert.equal(await f.composer.inputValue(), 'Show this immediately.');
});

test('failed thread creation removes the unsent transcript entry and preserves its draft', async t => {
  let release: () => void = () => { throw Error('Release resolver missing'); };
  const held = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture({ routes: { '/api/threads': async body => body ? (await held, { __http: 503, error: 'Could not create this chat.' }) : { data: [personal], nextCursor: null } } });
  t.after(async () => { release(); await f.close(); assert.deepEqual(f.errors, []); });
  await f.composer.fill('Show this immediately.'); await f.composer.press('Enter');
  await user(f.page).waitFor({ timeout: 800 }); release();
  await f.page.getByText('Could not create this chat.', { exact: true }).waitFor();
  assert.equal(await user(f.page).count(), 0);
  assert.equal(await f.composer.inputValue(), 'Show this immediately.');
});

test('rename changes the row and closes before the engine acknowledges it', async t => {
  let release: () => void = () => { throw Error('Release resolver missing'); };
  const held = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture({ routes: { '/api/threads/chat-a/rename': async () => { await held; return { thread: { name: 'Renamed parser' } }; } } });
  t.after(async () => { release(); await f.close(); assert.deepEqual(f.errors, []); });
  const row = f.page.locator('.thread-row[data-thread-id="chat-a"]');
  await row.getByRole('button', { name: /^Actions for / }).click();
  await f.page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  const input = f.page.getByRole('textbox', { name: 'Conversation name' });
  await input.fill('Renamed parser');
  await f.page.getByRole('button', { name: 'Save', exact: true }).click();
  await input.waitFor({ state: 'detached', timeout: 800 });
  await f.page.waitForFunction(() => document.querySelector('.thread-row[data-thread-id="chat-a"]')?.textContent?.includes('Renamed parser'), undefined, { timeout: 800 });
  release();
  await f.page.waitForTimeout(100);
  assert.match((await row.textContent()) ?? '', /Renamed parser/);
});

test('a refused rename restores the row title and reports the failure', async t => {
  let release: () => void = () => { throw Error('Release resolver missing'); };
  const held = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture({ routes: { '/api/threads/chat-a/rename': async () => { await held; return { __http: 503, error: 'Rename refused for test.' }; } } });
  t.after(async () => { release(); await f.close(); assert.deepEqual(f.errors, []); });
  const row = f.page.locator('.thread-row[data-thread-id="chat-a"]');
  await row.getByRole('button', { name: /^Actions for / }).click();
  await f.page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  const input = f.page.getByRole('textbox', { name: 'Conversation name' });
  await input.fill('Renamed parser');
  await f.page.getByRole('button', { name: 'Save', exact: true }).click();
  await input.waitFor({ state: 'detached', timeout: 800 });
  await f.page.waitForFunction(() => document.querySelector('.thread-row[data-thread-id="chat-a"]')?.textContent?.includes('Renamed parser'), undefined, { timeout: 800 });
  release();
  await f.page.getByText('Rename refused for test.').waitFor();
  await f.page.waitForFunction(() => document.querySelector('.thread-row[data-thread-id="chat-a"]')?.textContent?.includes('Fix the parser'), undefined, { timeout: 2000 });
});

test('archive hides the row before the engine acknowledges it', async t => {
  let release: () => void = () => { throw Error('Release resolver missing'); };
  const held = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture({ routes: { '/api/threads/chat-a/archive': async () => { await held; return {}; } } });
  t.after(async () => { release(); await f.close(); assert.deepEqual(f.errors, []); });
  const row = f.page.locator('.thread-row[data-thread-id="chat-a"]');
  await row.getByRole('button', { name: /^Actions for / }).click();
  await f.page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  await f.page.waitForFunction(() => !document.querySelector('.thread-row[data-thread-id="chat-a"]'), undefined, { timeout: 800 });
  release();
  await f.page.waitForTimeout(100);
  assert.equal(await row.count(), 0);
});

test('a refused archive restores the optimistically hidden row and reports the failure', async t => {
  let release: () => void = () => { throw Error('Release resolver missing'); };
  const held = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture({ routes: { '/api/threads/chat-a/archive': async () => { await held; return { __http: 503, error: 'Archive refused for test.' }; } } });
  t.after(async () => { release(); await f.close(); assert.deepEqual(f.errors, []); });
  await f.open('chat-a');
  const row = f.page.locator('.thread-row[data-thread-id="chat-a"]');
  await row.getByRole('button', { name: /^Actions for / }).click();
  await f.page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  await f.page.waitForFunction(() => !document.querySelector('.thread-row[data-thread-id="chat-a"]'), undefined, { timeout: 800 });
  await f.page.keyboard.press('Control+n');
  await f.composer.fill('Keep this draft');
  release();
  await f.page.getByText('Archive refused for test.').waitFor();
  await row.waitFor();
  assert.equal(await f.composer.inputValue(), 'Keep this draft');
});

test('delete hides the row before the bridge acknowledges it', async t => {
  let release: () => void = () => { throw Error('Release resolver missing'); };
  const held = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture({ storage: { 'elpis-preferences-v1': JSON.stringify({ confirmDeleteChats: false }) }, routes: {
    '/api/trash': async body => { await held; return { trashed: body.threadIds }; },
  } });
  t.after(async () => { release(); await f.close(); assert.deepEqual(f.errors, []); });
  const row = f.page.locator('.thread-row[data-thread-id="chat-a"]');
  await row.getByRole('button', { name: /^Actions for / }).click();
  await f.page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await f.page.waitForFunction(() => !document.querySelector('.thread-row[data-thread-id="chat-a"]'), undefined, { timeout: 800 });
  release();
  await f.page.getByRole('button', { name: 'Undo', exact: true }).waitFor();
  assert.equal(await row.count(), 0);
});

test('a refused delete restores the optimistically hidden row and reports the failure', async t => {
  let release: () => void = () => { throw Error('Release resolver missing'); };
  const held = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture({ storage: { 'elpis-preferences-v1': JSON.stringify({ confirmDeleteChats: false }) }, routes: {
    '/api/trash': async () => { await held; return { __http: 503, error: 'Delete refused for test.' }; },
  } });
  t.after(async () => { release(); await f.close(); assert.deepEqual(f.errors, []); });
  await f.open('chat-a');
  const row = f.page.locator('.thread-row[data-thread-id="chat-a"]');
  await row.getByRole('button', { name: /^Actions for / }).click();
  await f.page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await f.page.waitForFunction(() => !document.querySelector('.thread-row[data-thread-id="chat-a"]'), undefined, { timeout: 800 });
  await f.page.keyboard.press('Control+n');
  await f.composer.fill('Keep this draft');
  release();
  await f.page.getByText('Delete refused for test.').waitFor();
  await row.waitFor();
  assert.equal(await f.composer.inputValue(), 'Keep this draft');
});

const defaultPages = ['Workflows', 'Love Spot', 'Ledger', 'Elpis', 'Observability', 'Customize'];

for (const colorScheme of ['light']) test(`sidebar arrows cover navigation, Search, projects and Recents with Enter activation (${colorScheme})`, async t => {
  const f = await fixture({ colorScheme, storage: { 'elpis-projects-v1': JSON.stringify({ projects: [{ id: 'parser', name: 'Parser project', cwd: CWD }], selectedId: null }) } });
  t.after(async () => { await f.close(); assert.deepEqual(f.errors, []); });
  const { page } = f, nav = page.locator('aside.sidebar');
  await page.locator('.startup-splash').waitFor({ state: 'detached' });
  const start = nav.getByRole('button', { name: 'New chat', exact: true }); await start.focus();
  for (const name of defaultPages) {
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => String(document.activeElement?.textContent).trim()), name);
  }
  await page.keyboard.press('ArrowDown');
  assert.equal(await nav.getByLabel('Search conversations').evaluate(node => node === document.activeElement), true);
  await page.keyboard.press('ArrowDown');
  assert.match(await page.evaluate(() => String(document.activeElement?.textContent)), /Parser project/);
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => (document.activeElement?.closest('.thread-row') as HTMLElement | null)?.dataset.threadId), 'chat-a');
  await page.keyboard.press('End');
  assert.equal(await page.evaluate(() => (document.activeElement?.closest('.thread-row') as HTMLElement | null)?.dataset.threadId), 'chat-c');
  await page.keyboard.press('Enter'); await page.locator('.thread-row.active[data-thread-id="chat-c"]').first().waitFor();
  await page.keyboard.press('Home'); assert.equal(await start.evaluate(node => node === document.activeElement), true);
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'Workflow request', exact: true }).waitFor();
  await start.click();
  await nav.getByLabel('Search conversations').fill('parser'); await page.keyboard.press('Home');
  assert.equal(await nav.getByLabel('Search conversations').evaluate(node => node === document.activeElement), true, 'Home edits a nonempty search');
});

for (const colorScheme of ['light']) test(`Agent runs hide persistently from menu and Settings, and history deletion confirms and undoes (${colorScheme})`, async t => {
  let listed = [personal, ...runs], deleted: typeof listed = [];
  // S18, Masih 29 Oct: Background runs is off by default; this test turns it on, then hides it again.
  const f = await fixture({ colorScheme, height: 900, storage: { 'elpis-preferences-v1': JSON.stringify({ confirmDeleteChats: false, showAgentRuns: true }) }, routes: {
    '/api/settings': settings,
    '/api/threads': (_body, url) => ({ data: url.searchParams.has('ancestorThreadId') ? [] : listed, nextCursor: null }),
    '/api/trash': body => { deleted = listed.filter(thread => body.threadIds.includes(thread.id)); listed = listed.filter(thread => !body.threadIds.includes(thread.id)); return { trashed: deleted.map(thread => thread.id) }; },
    '/api/trash/undo': () => { listed.push(...deleted); return { threads: deleted }; },
  } });
  t.after(async () => { await f.close(); assert.deepEqual(f.errors, []); });
  const { page } = f, menu = () => page.getByRole('button', { name: 'Agent runs actions', exact: true });
  await page.locator('.startup-splash').waitFor({ state: 'detached' });
  await menu().click();
  await fs.mkdir(evidence, { recursive: true });
  await page.screenshot({ path: path.join(evidence, `agent-runs-menu-${colorScheme}.png`) });
  await page.getByRole('menuitem', { name: 'Hide Agent runs', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: /Agent runs \(/ }).count(), 0);
  await page.reload(); await openSettings(page);
  await page.getByText('Sidebar sections', { exact: true }).click();
  const setting = page.getByRole('switch', { name: 'Show Agent runs in sidebar', exact: true });
  assert.equal(await setting.getAttribute('aria-checked'), 'false'); await setting.click();
  await setting.click(); assert.equal(await setting.getAttribute('aria-checked'), 'false');
  await setting.click(); await leaveSettings(page);
  await menu().click(); await page.getByRole('menuitem', { name: 'Delete Agent run history…', exact: true }).click();
  const dialog = page.getByRole('alertdialog'); await dialog.waitFor();
  assert.equal(f.posts.filter(post => post.path === '/api/trash').length, 0);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(f.posts.filter(post => post.path === '/api/trash').length, 0);
  await menu().click(); await page.getByRole('menuitem', { name: 'Delete Agent run history…', exact: true }).click();
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('button', { name: 'Undo', exact: true }).waitFor();
  const deletedPost = f.posts.find(post => post.path === '/api/trash'); assert.ok(deletedPost); assert.deepEqual(deletedPost.body.threadIds, ['run-a', 'run-b']);
  assert.equal(await page.locator('.thread-row[data-thread-id="chat-a"]').count(), 1);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByRole('button', { name: 'Agent runs (2)', exact: true }).waitFor();
});

test('large Agent runs groups delete a labeled batch within the existing trash limit', async t => {
  const many = Array.from({ length: 105 }, (_, i) => chat(`run-${i}`, `Task ${i}`, { source: 'exec' }));
  // S18, Masih 29 Oct: Background runs is off by default.
  const f = await fixture({ storage: { 'elpis-preferences-v1': JSON.stringify({ showAgentRuns: true }) }, routes: {
    '/api/threads': (_body, url) => ({ data: url.searchParams.has('ancestorThreadId') ? [] : [personal, ...many], nextCursor: null }),
    '/api/trash': body => ({ trashed: body.threadIds }),
  } });
  t.after(async () => { await f.close(); assert.deepEqual(f.errors, []); });
  await f.page.getByRole('button', { name: 'Agent runs actions', exact: true }).click();
  await f.page.getByRole('menuitem', { name: 'Delete 100 Agent runs…', exact: true }).click();
  const dialog = f.page.getByRole('alertdialog');
  await dialog.getByText('Delete 100 chats?', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await f.page.getByRole('button', { name: 'Agent runs (5)', exact: true }).waitFor();
  const deletedPost = f.posts.find(post => post.path === '/api/trash'); assert.ok(deletedPost); const ids = deletedPost.body.threadIds;
  assert.equal(ids.length, 100); assert.equal(ids.includes('chat-a'), false);
});

test('sidebar pages reorder by drag and drop and by Alt+Arrow, and keep their order after a reload', async t => {
  const f = await fixture();
  t.after(async () => { await f.close(); assert.deepEqual(f.errors, []); });
  const { page } = f, nav = page.getByRole('navigation', { name: 'Workspace', exact: true });
  await page.locator('.startup-splash').waitFor({ state: 'detached' });
  const order = () => nav.locator('.new-chat, [data-nav-page]').allInnerTexts().then(names => names.map(name => name.trim()));
  assert.deepEqual(await order(),
      ['New chat', ...defaultPages]);
  await nav.getByRole('button', { name: 'Love Spot', exact: true }).dragTo(nav.getByRole('button', { name: 'Workflows', exact: true }), { targetPosition: { x: 20, y: 4 } });
  assert.deepEqual(await order(),
      ['New chat', 'Love Spot', 'Workflows', 'Ledger', 'Elpis', 'Observability', 'Customize'], 'dropped on the top half of Workflows, it goes above Workflows');
  await nav.getByRole('button', { name: 'Customize', exact: true }).focus();
  await page.keyboard.press('Alt+ArrowUp'); await page.keyboard.press('Alt+ArrowUp');
  assert.deepEqual(await order(),
      ['New chat', 'Love Spot', 'Workflows', 'Ledger', 'Customize', 'Elpis', 'Observability'], 'Alt+Up moves the focused page up');
  // Moving the button drops its focus; components/reorder.tsx puts it back a frame after the move is saved.
  await untilTrue(async () => (await page.evaluate(() => String(document.activeElement?.textContent).trim())) === 'Customize', 'focus stays on the moved page');
  await nav.getByRole('button', { name: 'Elpis', exact: true }).focus();
  await page.keyboard.press('Alt+ArrowDown');
  assert.deepEqual(await order(),
      ['New chat', 'Love Spot', 'Workflows', 'Ledger', 'Customize', 'Observability', 'Elpis'], 'Elpis reorders with the same keys');
  await page.reload(); await page.locator('.startup-splash').waitFor({ state: 'detached' });
  assert.deepEqual(await order(),
      ['New chat', 'Love Spot', 'Workflows', 'Ledger', 'Customize', 'Observability', 'Elpis'], 'the order, including Elpis, is saved');
});

// P6: during a turn the bridge sends account events (usage updates); each reloads the model list. A "Loading models…"
// line inserted above the chat for that moment pushed the whole conversation down and back: the shake in Masih's recording.
test('a background model refresh leaves the chat still: no Loading models line once models are known', async t => {
  const f = await fixture();
  t.after(async () => { await f.close(); assert.deepEqual(f.errors, []); });
  const { page } = f;
  await f.open('chat-a');
  await page.getByRole('status').filter({ hasText: 'Loading models' }).waitFor({ state: 'detached' });
  for (const end = Date.now() + 5000; !f.listening() && Date.now() < end;) await page.waitForTimeout(20);
  await page.evaluate(() => {
    const target = window as TestWindow; target.__loadingLines = 0;
    new MutationObserver(() => { if ([...document.querySelectorAll('[role=status]')].some(node => String(node.textContent).includes('Loading models'))) target.__loadingLines++; })
      .observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  const message = page.locator('.message').first(), before = await message.boundingBox();
  for (let n = 0; n < 3; n++) {
    const reloaded = page.waitForResponse(response => new URL(response.url()).pathname === '/api/models');
    f.emit('account', {}); await reloaded; await page.waitForTimeout(100);
  }
  assert.equal(await page.evaluate(() => (window as TestWindow).__loadingLines), 0, 'a refresh with models already shown inserts no line above the chat');
  assert.deepEqual(await message.boundingBox(), before, 'the conversation does not move');
});
