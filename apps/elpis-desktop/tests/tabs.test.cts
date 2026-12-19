// Chat tabs across the top, like Obsidian's, and a right-hand side panel of terminal and browser tabs.
// The exported UI against a fake desktop bridge (browser, terminal and storage); synthetic HTTP/SSE, no shell,
// engine or provider. Screenshots go to $ELPIS_TABS_SHOTS when it is set.
const { test } = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const http: typeof import('node:http') = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(process.env.ELPIS_PLAYWRIGHT_PACKAGE || 'playwright');
const { chooseOption, controlValue, guardDesktopStore } = require('./controls.cts');
const { fakeDesktop } = require('./fake-desktop.cts');
const root = path.resolve(__dirname, '../out');
const shots = process.env.ELPIS_TABS_SHOTS;
type Locator = {
  nth(index: number): Locator;
  evaluateAll<T>(read: (elements: Element[]) => T): Promise<T>;
  getByRole(role: string, options?: object): Locator;
  waitFor(): Promise<void>;
  click(options?: object): Promise<void>;
  count(): Promise<number>;
  fill(value: string): Promise<void>;
  press(key: string): Promise<void>;
};
type Page = { getByRole(role: string, options?: object): Locator; reload(): Promise<void> };
type FixtureArgs = { page: Page; link(id: string): Locator; strip: Locator; names(): Promise<string[]>; shown(): Promise<string>; composer: Locator; posts: string[]; reads: string[]; shoot(name: string): Promise<void>; terminal(): Promise<unknown>; commands(): Promise<string[]>; port: number };
type TestWindow = Window & { __terminal?: unknown; __commands?: { action: string }[] };
async function eventually<T>(check: () => Promise<T>, _message?: string) {
  const deadline = Date.now() + 4000;
  for (;;) { try { return await check(); } catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 40)); } }
}

async function fixture(run: (args: FixtureArgs) => Promise<void>, { width = 1320, height = 860, duplicateTitles = false } = {}) {
  const threads = [
    { id: 'chat-one', name: 'Fix the parser', preview: 'Fix the parser', cwd: '/work/parser', model: 'gpt-6-luna', modelProvider: 'openai', status: { type: 'idle' } },
    { id: 'chat-two', name: 'Write the docs', preview: 'Write the docs', cwd: '/work/docs', model: 'gpt-6-luna', modelProvider: 'openai', status: { type: 'idle' } },
    { id: 'chat-three', name: 'Plan the release', preview: 'Plan the release', cwd: '/work/release', model: 'gpt-6-luna', modelProvider: 'openai', status: { type: 'idle' } },
  ];
  if (duplicateTitles) {
    Object.assign(threads[0]!, { name: 'Elpis', preview: 'Inspect the scroll position after closing a panel' });
    Object.assign(threads[1]!, { name: 'Elpis', preview: '## Open tabs: file.ts\n## My request for Codex:\nDo not expose this editor request' });
    Object.assign(threads[2]!, { name: 'elpis', preview: 'Hey, can you organize these notes?' });
  }
  const posts: string[] = [], reads: string[] = [];
  const server = http.createServer((req, res) => { void (async () => {
    assert.ok(req.url); const url = new URL(req.url, 'http://localhost');
    for await (const _chunk of req) { /* Drain the request before responding. */ }
    const json = (value: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
    const thread = threads.find(item => item.id === url.pathname.split('/')[3]);
    if (req.method === 'POST') posts.push(url.pathname);
    if (url.pathname === '/api/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('event: connection\ndata: {"connected":true}\n\n'); return; }
    if (url.pathname === '/api/health') return json({ connected: true });
    if (url.pathname === '/api/models') return json({
      data: [{ id: 'luna', model: 'gpt-6-luna', displayName: 'Luna 6', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }],
      nextCursor: null,
    });
    if (url.pathname === '/api/threads') return json({ data: url.searchParams.get('ancestorThreadId') ? [] : threads, nextCursor: null });
    if (url.pathname.endsWith('/resume')) return json({ thread, activeTurnId: null });
    if (thread && req.method === 'GET') reads.push(thread.id);
    if (thread) return json({ thread, data: [], nextCursor: null });
    if (url.pathname.startsWith('/api/')) return json({});
    try { const file = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname); const content = await fs.readFile(file); res.setHeader('content-type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.svg') ? 'image/svg+xml' : 'text/html'); res.end(content); } catch { res.statusCode = 404; res.end(); }
  })().catch(error => { res.destroy(error); }); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const browser = await chromium.launch({ executablePath: process.env.ELPIS_CHROMIUM || undefined, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width, height } }); page.setDefaultTimeout(6000);
    const errors: string[] = []; page.on('pageerror', (error: Error) => errors.push(error.message));
    await guardDesktopStore(page);
    await page.addInitScript(fakeDesktop);
    if (duplicateTitles) await page.addInitScript(() => {
      localStorage.setItem('elpis-matilda-summaries-v1', JSON.stringify({
        'chat-one': 'Sidebar scrolling',
        'chat-two': 'صفحه‌کلید فارسی',
      }));
    });
    await page.goto(`http://127.0.0.1:${address.port}/#token=fixture`);
    await page.locator('.thread-row[data-thread-id="chat-one"] .thread-link').waitFor();
    const link = (id: string) => page.locator(`.thread-row[data-thread-id="${id}"] .thread-link`);
    const strip = page.getByRole('tablist', { name: 'Chat tabs' });
    const names = async () => (await strip.getByRole('tab').allInnerTexts()).map((text: string) => text.trim());
    const shown = async () => strip.getByRole('tab', { selected: true }).innerText();
    const composer = page.getByLabel('Message Elpis');
    const shoot = async (name: string) => { if (shots) { await fs.mkdir(shots, { recursive: true }); await page.locator('.startup-splash').waitFor({ state: 'detached' }); await page.waitForTimeout(400); await page.screenshot({ path: path.join(shots, `${name}.png`) }); } };
    await run({ page, link, strip, names, shown, composer, posts, reads, shoot, terminal: () => page.evaluate(() => (window as TestWindow).__terminal), commands: () => page.evaluate(() => { const commands = (window as TestWindow).__commands; if (!commands) throw Error('Commands are unavailable'); return commands.map(item => item.action); }), port: address.port });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
}

test('only exact duplicate names get topic hints and rename edits just the saved name', () => fixture(async ({ page, link, names, shoot }) => {
  const labels = ['Elpis · Sidebar scrolling', 'Elpis · صفحه‌کلید فارسی', 'elpis'];
  const hints = ['Sidebar scrolling', 'صفحه‌کلید فارسی', null];
  for (const [index, id] of ['chat-one', 'chat-two', 'chat-three'].entries()) {
    const row = link(id);
    assert.deepEqual(await row.evaluateAll(links => links.map(item => item.getAttribute('title'))), [hints[index]]);
    assert.deepEqual(await row.evaluateAll(links => links.map(item => item.querySelector('.thread-title')?.textContent)), [labels[index]]);
    await row.click(index ? { button: 'middle' } : {});
  }
  await eventually(async () => assert.deepEqual(await names(), labels));
  await shoot('distinct-chat-topics');
  await link('chat-one').press('F2');
  const input = page.getByRole('textbox', { name: 'Conversation name' });
  await input.waitFor();
  assert.deepEqual(await input.evaluateAll(inputs => inputs.map(item => (item as HTMLInputElement).value)), ['Elpis']);
  await input.press('Escape');
}, { duplicateTitles: true }));

test('model and effort stay in their own draft tab', () => fixture(async ({ page, strip }) => {
  const model = page.getByRole('combobox', { name: 'Model', exact: true });
  const effort = page.getByRole('combobox', { name: 'Reasoning effort', exact: true });
  await chooseOption(model, 'gpt-6-luna');
  await chooseOption(effort, 'high');
  await page.getByRole('button', { name: 'New chat tab', exact: true }).click();
  await eventually(async () => assert.equal(await controlValue(model), ''));
  await strip.getByRole('tab').nth(0).click();
  await eventually(async () => assert.equal(await controlValue(model), 'gpt-6-luna'));
  assert.equal(await controlValue(effort), 'high');
}));

test('/clear keeps fresh typing through tab changes and reload without replacing the New chat draft', () => fixture(async ({ page, link, strip, composer, posts }) => {
  await composer.fill('Draft before opening the parser');
  await link('chat-one').click();
  await strip.getByRole('tab', { name: 'Fix the parser' }).waitFor();
  await composer.fill('/clear');
  await page.getByRole('listbox', { name: 'Slash commands' }).waitFor();
  await composer.press('Enter');
  await strip.getByRole('tab', { name: 'New chat' }).waitFor();
  assert.equal(await controlValue(composer), '');
  await composer.fill('Fresh draft');
  await page.getByRole('button', { name: 'New chat tab', exact: true }).click();
  assert.equal(await controlValue(composer), '');
  await composer.fill('Sibling draft');
  const tabs = strip.getByRole('tab');
  await tabs.nth(0).click();
  await eventually(async () => assert.equal(await controlValue(composer), 'Fresh draft'));
  await page.reload();
  await eventually(async () => assert.equal(await controlValue(composer), 'Fresh draft'));
  await tabs.nth(1).click();
  await eventually(async () => assert.equal(await controlValue(composer), 'Sibling draft'));
  await tabs.nth(0).click();
  await link('chat-one').click();
  await strip.getByRole('tab', { name: 'Fix the parser' }).waitFor();
  assert.equal(await controlValue(composer), '', 'the original chat does not retain the slash command');
  await page.getByRole('button', { name: 'New chat', exact: true }).nth(0).click();
  await eventually(async () => assert.equal(await controlValue(composer), 'Draft before opening the parser'));
  assert.deepEqual(posts.filter(path => path === '/api/threads' || path.endsWith('/turns')), []);
}));

test('the top strip holds chats: + opens an empty sibling chat, a tab switches to its chat, drafts stay with their chat', () => fixture(async ({ page, link, strip, names, shown, composer, posts }) => {
  assert.deepEqual(await names(), ['New chat']);
  await link('chat-one').click();
  await strip.getByRole('tab', { name: 'Fix the parser' }).waitFor();
  assert.deepEqual(await names(), ['Fix the parser'], 'a sidebar click opens the chat in the shown tab');
  await composer.fill('draft for the parser');
  await page.getByRole('button', { name: 'New chat tab', exact: true }).click();
  await eventually(async () => assert.deepEqual(await names(), ['Fix the parser', 'New chat']));
  assert.equal(await shown(), 'New chat');
  assert.equal(await controlValue(composer), '', 'the new tab is an empty chat');
  await composer.fill('draft in the empty tab');
  await strip.getByRole('tab', { name: 'Fix the parser' }).click();
  await eventually(async () => assert.equal(await controlValue(composer), 'draft for the parser'));
  await strip.getByRole('tab', { name: 'New chat' }).click();
  await eventually(async () => assert.equal(await controlValue(composer), 'draft in the empty tab'));
  // Another chat from the sidebar replaces the shown (empty) tab's content; the first tab is untouched.
  await link('chat-two').click();
  await eventually(async () => assert.deepEqual(await names(), ['Fix the parser', 'Write the docs']));
  assert.equal(await shown(), 'Write the docs');
  assert.equal(await strip.getByRole('tab').count(), 2, 'terminals and pages never join this strip');
  assert.deepEqual(posts.filter(path => path === '/api/threads' || /fork|agent/.test(path)), [], 'a tab is not a new server-side chat, fork or agent');
}));

test('middle-click on a sidebar chat opens it in its own tab; an open chat brings its tab forward instead of opening twice', () => fixture(async ({ link, names, shown }) => {
  await link('chat-one').click();
  await link('chat-two').click({ button: 'middle' });
  await eventually(async () => assert.deepEqual(await names(), ['Fix the parser', 'Write the docs']));
  assert.equal(await shown(), 'Write the docs');
  await link('chat-one').click();
  await eventually(async () => assert.equal(await shown(), 'Fix the parser'));
  assert.deepEqual(await names(), ['Fix the parser', 'Write the docs']);
  await link('chat-two').click({ button: 'middle' });
  await eventually(async () => assert.equal(await shown(), 'Write the docs'));
  assert.equal((await names()).length, 2);
  await link('chat-three').click();
  await eventually(async () => assert.deepEqual(await names(), ['Fix the parser', 'Plan the release']), 'a plain click replaces only the shown tab');
}));

test('a divider separates idle tabs without covering the active chat glow', () => fixture(async ({ page, link }) => {
  const browserPage = page as unknown as import('playwright-core').Page;
  await link('chat-one').click();
  await link('chat-two').click({ button: 'middle' });
  await link('chat-three').click({ button: 'middle' });
  const tabs = browserPage.getByRole('tablist', { name: 'Chat tabs' }).getByRole('tab');
  await tabs.nth(2).waitFor();
  // Compare just the gap before the last tab as the pointer enters it.
  const gap = async () => {
    const box = await tabs.nth(2).locator('..').boundingBox();
    assert.ok(box);
    return browserPage.screenshot({ animations: 'disabled', clip: {
      x: Math.round(box.x) - 2, y: Math.round(box.y + box.height / 2) - 2, width: 2, height: 4,
    } });
  };
  await tabs.nth(0).click();
  const idle = await gap();
  await tabs.nth(2).hover();
  assert.notDeepEqual(await gap(), idle, 'the divider between idle tabs clears on hover');
  await tabs.nth(1).click();
  const active = await gap();
  await tabs.nth(2).hover();
  assert.deepEqual(await gap(), active, 'the active edge stays clear with or without hover');
}));

test('chat tabs toggle, extend and add ranges; close others keeps the group without deleting chats', () => fixture(async ({ page, link, strip, names, posts }) => {
  await link('chat-one').click();
  await link('chat-two').click({ button: 'middle' });
  await link('chat-three').click({ button: 'middle' });
  await page.getByRole('button', { name: 'New chat tab', exact: true }).click();
  const [first, second, third, fourth] = await names();
  const tab = (name: string) => strip.getByRole('tab', { name, exact: true });
  const widths = await strip.getByRole('tab').evaluateAll(tabs => tabs.map(t => t.parentElement!.getBoundingClientRect().width));
  assert.equal(widths.length, 4);
  assert.ok(Math.max(...widths) - Math.min(...widths) <= 1, 'short, active, background and draft tabs share the row evenly');
  await tab(first!).click();
  await tab(third!).click({ modifiers: ['Control'] });
  assert.equal(await strip.getByRole('tab', { selected: true }).count(), 2);
  await tab(fourth!).click({ modifiers: ['Control', 'Shift'] });
  assert.equal(await strip.getByRole('tab', { selected: true }).count(), 3);
  await tab(third!).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close other tabs', exact: true }).click();
  assert.deepEqual(await names(), [first, third, fourth]);
  await tab(first!).click();
  await tab(third!).click({ modifiers: ['Shift'] });
  assert.equal(await strip.getByRole('tab', { selected: true }).count(), 2);
  await tab(fourth!).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close tab', exact: true }).waitFor();
  const firstItem = await page.getByRole('menu').evaluateAll(menus =>
    menus.map(menu => menu.querySelector('[role="separator"], [role="menuitem"]')?.getAttribute('role')));
  assert.deepEqual(firstItem, ['menuitem'], 'the first action has no divider above it');
  await page.getByRole('menuitem', { name: 'Close other tabs', exact: true }).click();
  assert.deepEqual(await names(), [fourth]);
  await page.reload();
  await tab(fourth!).waitFor();
  assert.deepEqual(await names(), [fourth]);
  await link('chat-two').click();
  await tab(second!).waitFor();
  assert.ok(!posts.some(url => /archive|delete/.test(url)));
}));

test('open tabs and the shown one are kept across a restart; drafts of a chat come back with its tab', () => fixture(async ({ page, link, names, shown, composer, reads }) => {
  await link('chat-one').click();
  await link('chat-two').click({ button: 'middle' });
  await link('chat-three').click({ button: 'middle' });
  await page.getByRole('tab', { name: 'Write the docs' }).click();
  await composer.fill('unsent words');
  await eventually(async () => assert.equal(await shown(), 'Write the docs'));
  reads.length = 0;
  await page.reload();
  await page.getByRole('tablist', { name: 'Chat tabs' }).getByRole('tab', { name: 'Plan the release' }).waitFor();
  assert.deepEqual(await names(), ['Fix the parser', 'Write the docs', 'Plan the release']);
  assert.equal(await shown(), 'Write the docs');
  await eventually(async () => assert.equal(await controlValue(composer), 'unsent words'));
  assert.ok(reads.includes('chat-two'), 'the shown tab’s chat is loaded again');
}));
