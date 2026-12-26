// The sidebar as in the ChatGPT and Claude apps: add a project folder, close and reopen the sidebar, D to delete,
// arrow keys, Ctrl/Shift selection and the row's hover actions. It runs as the desktop app does (title bar, chat tabs) and
// presses the keys a person does: Ctrl and Shift are held on the keyboard while the mouse clicks. Synthetic HTTP/SSE;
// no engine or provider calls.
const { test } = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const http: typeof import('node:http') = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(process.env.ELPIS_PLAYWRIGHT_PACKAGE || 'playwright');
const { leaveSettings, openSettings } = require('./controls.cts');
const { fakeDesktop } = require('./fake-desktop.cts');
const root = path.resolve(__dirname, '../out');
async function eventually<T>(check: () => Promise<T>) {
  const deadline = Date.now() + 4000;
  for (;;) { try { return await check(); } catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 40)); } }
}

test('sidebar: projects, toggle, D to delete, arrows, Ctrl/Shift selection, hover actions', async () => {
  const names = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'];
  const threads: { id: string; name: string; preview: string; cwd?: string; model: string; modelProvider?: string; status: { type: string } }[] = names.map(name => ({ id: name.toLowerCase(), name, preview: name, cwd: '/tmp/elpis-sidebar-fixture', model: 'gpt-6-luna', modelProvider: 'openai', status: { type: 'idle' } }));
  const deleted: string[] = [], creates: unknown[] = [];
  const server = http.createServer((req, res) => { void (async () => {
    assert.ok(req.url); const url = new URL(req.url, 'http://localhost'); let raw = ''; for await (const chunk of req) raw += chunk;
    const json = (value: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
    const id = url.pathname.split('/')[3], thread = threads.find(item => item.id === id);
    if (url.pathname === '/api/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('event: connection\ndata: {"connected":true}\n\n'); return; }
    if (url.pathname === '/api/health') return json({ connected: true });
    if (url.pathname === '/api/models') return json({ data: [{ id: 'luna', model: 'gpt-6-luna', displayName: 'Luna 6' }], nextCursor: null });
    if (url.pathname === '/api/threads' && req.method === 'POST') {
      const body = JSON.parse(raw); creates.push(body);
      const made = { id: `made-${creates.length}`, name: 'New chat', preview: '', model: 'gpt-6-luna', status: { type: 'idle' } };
      threads.unshift(made);
      return json({ thread: made });
    }
    if (url.pathname === '/api/threads') return json({ data: url.searchParams.get('ancestorThreadId') ? [] : threads.filter(item => !deleted.includes(item.id)), nextCursor: null });
    if (url.pathname === '/api/trash') { const { threadIds } = JSON.parse(raw); deleted.push(...threadIds); return json({ trashed: threadIds }); }
    if (url.pathname.endsWith('/delete')) { assert.ok(id); deleted.push(id); return json({ deleted: true, alsoDeleted: [] }); }
    if (url.pathname.endsWith('/resume')) return json({ thread, activeTurnId: null });
    if (thread) return json({ thread, data: [], nextCursor: null });
    if (url.pathname.startsWith('/api/')) return json({});
    try { const file = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname); const content = await fs.readFile(file); res.setHeader('content-type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.svg') ? 'image/svg+xml' : 'text/html'); res.end(content); } catch { res.statusCode = 404; res.end(); }
  })().catch(error => { res.destroy(error); }); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const browser = await chromium.launch({ executablePath: process.env.ELPIS_CHROMIUM || undefined, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); page.setDefaultTimeout(6000);
    const errors: string[] = []; page.on('pageerror', (error: Error) => errors.push(error.message));
    // The desktop bridge, with its native folder chooser: each call returns the next queued folder (null = cancelled).
    await page.addInitScript(fakeDesktop);
    await page.addInitScript(() => { window.__folders = []; const desktop = window.elpisDesktop; if (!desktop) throw Error('Desktop bridge is unavailable'); desktop.chooseFolder = async () => window.__folders.shift() ?? null; });
    await page.goto(`http://127.0.0.1:${address.port}/#token=fixture`);
    const aside = page.locator('aside.sidebar');
    const row = (id: string) => page.locator(`.thread-list .thread-row[data-thread-id="${id}"]`).first();
    const link = (id: string) => row(id).locator('.thread-link');
    const focusedRow = () => page.evaluate(() => document.activeElement?.closest('.thread-row')?.getAttribute('data-thread-id') ?? null);
    const selectedRows = async () => [...new Set(await page.locator('.thread-list .thread-row.selected').evaluateAll((rows: HTMLElement[]) => rows.map(item => item.getAttribute('data-thread-id'))))];
    // The chat shown: its tab, and its sidebar row marked active.
    const shown = async () => { const ids = await page.locator('.thread-list .thread-row.active').evaluateAll((rows: HTMLElement[]) => [...new Set(rows.map(item => item.getAttribute('data-thread-id')))]); return ids.length === 1 ? names.find(name => name.toLowerCase() === ids[0]) : ids.join(','); };
    const withKey = async (key: string, click: () => Promise<void>) => { await page.keyboard.down(key); try { await click(); } finally { await page.keyboard.up(key); } };
    const dialog = page.getByRole('alertdialog');
    await link('alpha').waitFor();

    const threadList = page.locator('.thread-list');
    const listBox = await threadList.boundingBox(); assert.ok(listBox);
    const { overflowX, overflowY } = await threadList.evaluate((element: HTMLElement) => {
      const style = getComputedStyle(element);
      return { overflowX: style.overflowX, overflowY: style.overflowY };
    });
    await page.mouse.move(listBox.x + listBox.width / 2, listBox.y + listBox.height / 2);
    await page.mouse.wheel(240, 0);
    const scrollLeft = await threadList.evaluate((element: HTMLElement) => element.scrollLeft);
    assert.equal(overflowX, 'hidden', 'the sidebar thread list only scrolls vertically');
    assert.equal(overflowY, 'auto', 'the sidebar thread list still scrolls vertically');
    assert.equal(scrollLeft, 0, 'horizontal mouse-wheel input does not move the thread list');

    // 1. One click on "Add new project" opens the native chooser; the folder becomes a project named after it, selected.
    const add = aside.getByRole('button', { name: 'Add new project', exact: true });
    assert.notEqual(await add.evaluate((element: HTMLElement) => getComputedStyle(element).opacity), '0', '"Add new project" is visible without hovering');
    await page.evaluate(() => window.__folders.push(null)); await add.click();
    await page.waitForTimeout(150); assert.equal(await aside.locator('.project-row').count(), 0, 'cancelling the chooser adds nothing');
    await page.evaluate(() => window.__folders.push('/tmp/work/elpis-sidebar-project')); await add.click();
    await aside.locator('.project-row').filter({ hasText: 'elpis-sidebar-project' }).waitFor();
    await eventually(async () => assert.equal(await page.locator('.empty-state h2').innerText(), 'What should we build in elpis-sidebar-project?'));
    assert.equal(await dialog.count(), 0, 'no name dialog: the folder name is the project name');
    await page.evaluate(() => window.__folders.push('/tmp/work/second-project'));
    await page.getByRole('button', { name: 'Choose project', exact: true }).click(); await page.getByRole('menuitem', { name: 'New project…', exact: true }).click();
    await aside.locator('.project-row').filter({ hasText: 'second-project' }).waitFor();
    assert.match(await page.getByRole('button', { name: 'Choose project', exact: true }).innerText(), /second-project/);
    await page.getByRole('button', { name: 'Project actions for second-project', exact: true }).click(); await page.getByRole('menuitem', { name: 'Edit…', exact: true }).click();
    const folderCheck = Promise.withResolvers<void>();
    await page.exposeFunction('holdFolderCheck', () => folderCheck.promise);
    await page.evaluate(() => {
      const desktop = window.elpisDesktop;
      if (!desktop) throw Error('Desktop missing');
      desktop.projectFolder = async folder => {
        await (window as typeof window & { holdFolderCheck(): Promise<void> }).holdFolderCheck();
        return folder;
      };
    });
    await page.getByLabel('Project name').fill('Renamed project'); await page.getByRole('button', { name: 'Save project', exact: true }).click();
    try {
      await page.locator('aside.sidebar .project-row').filter({ hasText: 'Renamed project' }).waitFor();
      assert.ok(await page.getByLabel('Project name').isVisible(), 'the name appears before the folder check finishes');
    } finally { folderCheck.resolve(); }
    await page.getByLabel('Project name').waitFor({ state: 'hidden' });
    await aside.locator('.project-row').filter({ hasText: 'Renamed project' }).waitFor();

    // 2. The sidebar closes to the right of its brand and reopens from the title bar; Ctrl+B does the same.
    const close = page.getByRole('button', { name: 'Close sidebar', exact: true }), open = page.getByRole('button', { name: 'Open sidebar', exact: true });
    const box = await close.boundingBox(), brand = await aside.locator('.brand-home').boundingBox(), sidebar = await aside.boundingBox();
    assert.ok(box && brand && box.x >= brand.x + brand.width && box.x + box.width <= sidebar.x + sidebar.width && Math.abs(box.y + box.height / 2 - brand.y - brand.height / 2) <= 1, `the close control aligns after the brand (${JSON.stringify({ box, brand, sidebar })})`);
    await close.click(); await aside.waitFor({ state: 'hidden' });
    const reopen = await open.boundingBox(); assert.ok(reopen && reopen.x < 80 && reopen.y < 60, `the reopen button sits at the top left (${JSON.stringify(reopen)})`);
    await open.click(); await aside.waitFor({ state: 'visible' });
    await page.keyboard.press('Control+b'); await aside.waitFor({ state: 'hidden' });
    await page.keyboard.press('Control+b'); await aside.waitFor({ state: 'visible' });

    // 3. Row hover shows only the "…" menu, which holds Pin, Bookmark and Archive (R83, 27 Oct: no duplicate inline actions); showing agents is a worded menu item, offered only to a chat that has agents.
    await row('alpha').hover();
    assert.deepEqual(await row('alpha').getByRole('button').evaluateAll((buttons: HTMLElement[]) => buttons.map(button => button.getAttribute('aria-label') || (button.textContent ?? '').trim())),
      ['Read. Mark as unread', 'Alpha', 'Actions for Alpha'], 'the permanent read toggle is separate from the hover menu');
    await row('alpha').getByRole('button', { name: 'Actions for Alpha', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Rename', exact: true }).waitFor();
    for (const item of ['Pin', 'Bookmark', 'Archive']) assert.equal(await page.getByRole('menuitem', { name: item, exact: true }).count(), 1, `${item} is in the row's menu`);
    assert.equal(await page.getByRole('menuitem', { name: 'Show agents', exact: true }).count(), 0, 'a chat with no agents offers no Show agents');
    await page.keyboard.press('Escape');
    // D in a chat's menu, opened by "…" or by right-click, picks Delete (Claude's shortcut); Cancel deletes nothing.
    for (const open of [() => row('alpha').getByRole('button', { name: 'Actions for Alpha', exact: true }).click(), () => link('alpha').click({ button: 'right' })]) {
      await open(); await page.getByRole('menuitem', { name: /^Delete/ }).waitFor();
      await page.waitForFunction(() => document.activeElement?.closest('[role="menu"]')); // the open menu has the keyboard, as for a person
      await page.keyboard.press('d'); await dialog.getByText('Delete “Alpha”?').waitFor();
      assert.equal(await page.getByRole('menu').count(), 0, 'the menu closes');
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    }

    // A clicked chat is ready to type. Only D on a keyboard-focused row asks to delete.
    await link('bravo').click(); await eventually(async () => assert.equal(await shown(), 'Bravo'));
    await page.keyboard.press('d');
    assert.equal(await page.getByLabel('Message Elpis').inputValue(), 'd');
    assert.equal(await dialog.count(), 0);
    await link('bravo').focus();
    assert.equal(await focusedRow(), 'bravo');
    await page.keyboard.press('d');
    await dialog.getByText('Delete “Bravo”?').waitFor();
    const skip = dialog.getByRole('checkbox', { name: 'Don’t show me this again' }); assert.equal(await skip.isChecked(), false);
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await row('bravo').waitFor({ state: 'detached' }); assert.deepEqual(deleted, ['bravo']);
    await page.getByLabel('Message Elpis').fill('add a d'); assert.equal(await dialog.count(), 0, 'D in the composer types');

    // 5. Arrow keys move focus and open the chat at once, as in ChatGPT; Enter is not needed.
    await link('alpha').click(); await eventually(async () => assert.equal(await shown(), 'Alpha'));
    await page.keyboard.press('ArrowDown'); assert.equal(await focusedRow(), 'charlie'); await eventually(async () => assert.equal(await shown(), 'Charlie'));
    await page.keyboard.press('ArrowDown'); assert.equal(await focusedRow(), 'delta'); await eventually(async () => assert.equal(await shown(), 'Delta'));
    await page.keyboard.press('ArrowUp'); assert.equal(await focusedRow(), 'charlie'); await eventually(async () => assert.equal(await shown(), 'Charlie'));

    // 6. Ctrl+click adds to the selection, Escape clears it, Shift+click selects a range; D deletes them all after one confirmation.
    await link('alpha').click();
    await withKey('Control', () => link('delta').click());
    assert.deepEqual(await selectedRows(), ['alpha', 'delta']);
    await page.keyboard.press('Escape'); assert.deepEqual(await selectedRows(), []);
    await link('alpha').click(); await withKey('Shift', () => link('delta').click());
    assert.deepEqual(await selectedRows(), ['alpha', 'charlie', 'delta']);
    assert.equal(await page.evaluate(() => String(getSelection())), '', 'Shift+click selects chats, not the text between them');
    await page.keyboard.press('d');
    await dialog.getByText('Delete 3 chats?').waitFor();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(deleted, ['bravo'], 'Cancel deletes nothing');
    // Delete in a selected row's menu acts on the whole selection.
    await row('charlie').hover(); await row('charlie').getByRole('button', { name: 'Actions for Charlie', exact: true }).click(); await page.getByRole('menuitem', { name: /^Delete/ }).click();
    await dialog.getByText('Delete 3 chats?').waitFor();
    await dialog.getByRole('checkbox', { name: 'Don’t show me this again' }).check();
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await eventually(async () => assert.deepEqual([...deleted].sort(), ['alpha', 'bravo', 'charlie', 'delta']));
    await dialog.waitFor({ state: 'hidden' }); assert.deepEqual(await selectedRows(), []);
    assert.equal(await page.evaluate(() => { const value = localStorage.getItem('elpis-preferences-v1'); if (value === null) throw Error('Preferences are missing'); return JSON.parse(value).confirmDeleteChats; }), false);

    // 7. With confirmation off, D deletes at once; Settings → General turns it back on.
    await link('echo').click(); await eventually(async () => assert.equal(await shown(), 'Echo'));
    await link('echo').focus();
    await page.keyboard.press('d');
    await eventually(async () => assert.ok(deleted.includes('echo'))); assert.equal(await dialog.count(), 0, 'no confirmation once turned off');
    await openSettings(page);
    const confirm = page.getByRole('switch', { name: 'Confirm before deleting chats', exact: true });
    assert.equal(await confirm.getAttribute('aria-checked'), 'false'); await confirm.click();
    await eventually(async () => assert.equal(await page.evaluate(() => { const value = localStorage.getItem('elpis-preferences-v1'); if (value === null) throw Error('Preferences are missing'); return JSON.parse(value).confirmDeleteChats; }), true));
    await leaveSettings(page);
    // The D key works in a Persian layout too, where it types ی.
    await link('foxtrot').focus(); await page.evaluate(() => { const active = document.activeElement; if (!active) throw Error('No focused element'); return active.dispatchEvent(new KeyboardEvent('keydown', { key: 'ی', code: 'KeyD', bubbles: true })); });
    await dialog.getByText('Delete “Foxtrot”?').waitFor();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();

    assert.equal(creates.length, 0, 'the sidebar creates no chat by itself');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); server.close(); }
});
