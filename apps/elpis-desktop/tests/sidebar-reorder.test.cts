// Manual order in the sidebar: dragging a chat onto another reorders it (not only into a group), the order is saved on
// this computer (elpis-chat-groups-v1) and survives a reload, Pinned / each group / Recents keep their own chats, Alt+Up/Down
// does the same from the keyboard, and the first move switches Sort by to Manual from the order shown. Real pointer drags
// against tests/parity-fixture.cts, a mock bridge: no engine and no model.
const { test } = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture, CWD } = require('./parity-fixture.cts');
type Bounds = { x: number; y: number; width: number; height: number };
type Locator = {
  locator(selector: string): Locator; getByRole(role: string, options?: object): Locator; first(): Locator;
  evaluateAll<T>(fn: (rows: HTMLElement[]) => T): Promise<T>; evaluate<T>(fn: (element: HTMLElement) => T): Promise<T>;
  boundingBox(): Promise<Bounds | null>; waitFor(options?: object): Promise<void>; getAttribute(name: string): Promise<string | null>;
  click(options?: object): Promise<void>; focus(): Promise<void>;
};
type Page = {
  locator(selector: string): Locator; evaluate<T>(fn: (key: string) => T, key: string): Promise<T>;
  mouse: { move(x: number, y: number, options?: { steps: number }): Promise<void>; down(): Promise<void>; up(): Promise<void> };
};

const KEY = 'elpis-chat-groups-v1';
const LISTED = ['a', 'b', 'd', 'e', 'f'].map((letter, index) => ({ id: `chat-${letter}`, name: `Chat ${letter.toUpperCase()}`, preview: `First prompt for ${letter.toUpperCase()}`, cwd: CWD, model: 'sol', modelProvider: 'openai', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' }, createdAt: 100 + index }));
const routes = { '/api/threads': (_body: unknown, url: URL) => ({ data: url.searchParams.has('ancestorThreadId') || url.searchParams.get('archived') === 'true' ? [] : LISTED, nextCursor: null }) };
// Pinned: a, b. Recents: d, e, f. Last activity (the bridge's order).
const storage = (extra = {}) => ({
  'elpis-pinned-chats-v1': JSON.stringify(['chat-a', 'chat-b']),
  [KEY]: JSON.stringify({ groups: [], members: {}, groupBy: 'none', sortBy: 'recency', collapsed: [], ...extra }),
});
const open = (extra: object = {}, more: object = {}) => fixture({ routes, storage: storage(extra), height: 1100, ...more });

const aside = (page: Page) => page.locator('aside.sidebar');
const row = (page: Page, id: string) => aside(page).locator(`.thread-row[data-thread-id="${id}"]`).first();
const section = (page: Page, name: string) => aside(page).locator(`section[aria-label="${name}"]`);
const idsIn = (locator: Locator) => locator.locator('.thread-row').evaluateAll(rows => rows.map(element => element.dataset.threadId));
const stored = (page: Page): Promise<{ sortBy?: string; order?: string[] }> => page.evaluate(key => JSON.parse(localStorage.getItem(key) || '{}'), KEY).catch(() => ({}));
async function eventually<T>(check: () => Promise<T>, ms = 4000) {
  const deadline = Date.now() + ms;
  for (;;) { try { return await check(); } catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 50)); } }
}
const centre = async (locator: Locator) => { const box = await locator.boundingBox(); assert.ok(box); return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }; };
/** A pointer drag: down on `from`, in steps to `to` (at `where`: top or bottom half of a row, middle of a heading), optionally checking
 * the indicator before letting go. */
async function drag(page: Page, from: Locator, to: Locator, where = 'top', during?: () => Promise<void>) {
  const start = await centre(from.locator('.thread-link').first());
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.mouse.move(start.x + 4, start.y + 4, { steps: 3 });
  const end = await centre(to);
  const y = where === 'top' ? end.box.y + 3 : where === 'bottom' ? end.box.y + end.box.height - 3 : end.y;
  await page.mouse.move(end.x, y, { steps: 8 });
  if (during) await during();
  await page.mouse.up();
}

test('dragging reorders Recents with a visible drop line, saves a manual order, and keeps it after a reload', async () => {
  const f = await open(), { page } = f;
  try {
    await row(page, 'chat-f').waitFor();
    assert.deepEqual(await idsIn(section(page, 'Recents')), ['chat-d', 'chat-e', 'chat-f']);
    await drag(page, row(page, 'chat-f'), row(page, 'chat-d'), 'top', async () => {
      await eventually(async () => assert.equal(await row(page, 'chat-d').getAttribute('data-drop'), 'before'));
      const line = await row(page, 'chat-d').evaluate(element => getComputedStyle(element).boxShadow);
      assert.match(line, /inset/, `a line is drawn where it will land: ${line}`);
      assert.equal(await row(page, 'chat-e').getAttribute('data-drop'), null, 'only the target shows it');
    });
    await eventually(async () => assert.deepEqual(await idsIn(section(page, 'Recents')), ['chat-f', 'chat-d', 'chat-e']));
    assert.equal(await row(page, 'chat-d').getAttribute('data-drop'), null, 'the line is gone after the drop');
    const state = await stored(page);
    assert.equal(state.sortBy, 'manual'); assert.ok(state.order); assert.deepEqual(state.order.slice(0, 5).sort(), LISTED.map(chat => chat.id));
    // The lower half drops after the target.
    await drag(page, row(page, 'chat-f'), row(page, 'chat-e'), 'bottom', async () => {
      await eventually(async () => assert.equal(await row(page, 'chat-e').getAttribute('data-drop'), 'after'));
    });
    await eventually(async () => assert.deepEqual(await idsIn(section(page, 'Recents')), ['chat-d', 'chat-e', 'chat-f']));
    await drag(page, row(page, 'chat-e'), row(page, 'chat-d'), 'top');
    await eventually(async () => assert.deepEqual(await idsIn(section(page, 'Recents')), ['chat-e', 'chat-d', 'chat-f']));
    await page.reload(); await row(page, 'chat-d').waitFor();
    assert.deepEqual(await idsIn(section(page, 'Recents')), ['chat-e', 'chat-d', 'chat-f'], 'the order survives a reload');
    assert.deepEqual(await idsIn(section(page, 'Pinned')), ['chat-a', 'chat-b']);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a fast drag shows only the latest insertion line before the next paint and clears it on cancel', async () => {
  const f = await open(), { page } = f;
  try {
    await row(page, 'chat-f').waitFor();
    // Send all moves in one browser task so a delayed preview cannot catch up between assertions.
    const marks = await section(page, 'Recents').evaluate(element => {
      const [first, second, source] = element.querySelectorAll<HTMLElement>('.thread-row');
      if (!first || !second || !source) throw new Error('Expected three recent chats');
      const dataTransfer = new DataTransfer();
      const send = (target: HTMLElement, type: string, bottom = false) => {
        const box = target.getBoundingClientRect();
        target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer,
          clientX: box.left + box.width / 2, clientY: bottom ? box.bottom - 3 : box.top + 3 }));
        return [first.dataset.drop ?? null, second.dataset.drop ?? null, source.hasAttribute('data-dragging')];
      };
      send(source, 'dragstart');
      return [send(first, 'dragover'), send(second, 'dragover', true), send(second, 'dragover'), send(source, 'dragend')];
    });
    assert.deepEqual(marks, [['before', null, true], [null, 'after', true], [null, 'before', true], [null, null, false]]);
    assert.deepEqual(await idsIn(section(page, 'Recents')), ['chat-d', 'chat-e', 'chat-f']);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('holding a dragged chat at either edge scrolls the sidebar until release', async () => {
  const template = LISTED[0];
  assert.ok(template);
  const extra = Array.from({ length: 60 }, (_, i) => ({ ...template, id: `extra-${i}`, name: `Extra ${i}` }));
  const threads = LISTED.concat(extra);
  const f = await fixture({ threads, storage: storage(), height: 760 }), { page } = f;
  try {
    const list = aside(page).locator('.thread-list');
    const start = await centre(row(page, 'chat-d').locator('.thread-link'));
    const view = await centre(list);
    const scrollTop = () => list.evaluate(element => element.scrollTop);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x, start.y + 10, { steps: 3 });
    await page.mouse.move(view.x, view.box.y + view.box.height - 14, { steps: 4 });
    // The pointer stays still while multiple rows pass underneath.
    await eventually(async () => assert.ok(await scrollTop() > 14 * start.box.height));
    const down = await scrollTop();
    await page.mouse.move(view.x, view.box.y + 14, { steps: 3 });
    await eventually(async () => assert.ok(await scrollTop() < down - 2 * start.box.height));
    await list.evaluate(element => {
      element.addEventListener('drop', () => { element.dataset.observedDrop = 'yes'; }, { once: true, capture: true });
    });
    await page.mouse.up();
    assert.equal(await list.getAttribute('data-observed-drop'), 'yes', 'the chat was released on an accepted target');
    const positions = await list.evaluate(async element => {
      const samples = [];
      for (let frame = 0; frame < 12; frame++) {
        await new Promise(requestAnimationFrame);
        samples.push(element.scrollTop);
      }
      return samples;
    });
    assert.ok((positions[0] ?? 0) > start.box.height, 'release occurred away from the top scroll limit');
    assert.ok(Math.max(...positions) - Math.min(...positions) <= start.box.height, 'only a final row snap is allowed');
    assert.equal(await list.evaluate(element => element.querySelector('[data-dragging], [data-drop]') === null), true);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Pinned reorders inside itself only; a pinned chat cannot be dropped among Recents, nor a recent among Pinned', async () => {
  const f = await open(), { page } = f;
  try {
    await row(page, 'chat-b').waitFor();
    await drag(page, row(page, 'chat-b'), row(page, 'chat-a'), 'top');
    await eventually(async () => assert.deepEqual(await idsIn(section(page, 'Pinned')), ['chat-b', 'chat-a']));
    // Refused: no line over the target, nothing moves, nothing is saved as a move.
    await drag(page, row(page, 'chat-a'), row(page, 'chat-e'), 'top', async () => assert.equal(await row(page, 'chat-e').getAttribute('data-drop'), null, 'no drop line where a drop is refused'));
    await drag(page, row(page, 'chat-e'), row(page, 'chat-b'), 'top', async () => assert.equal(await row(page, 'chat-b').getAttribute('data-drop'), null));
    assert.deepEqual(await idsIn(section(page, 'Pinned')), ['chat-b', 'chat-a'], 'pinned chats are still pinned, in their order');
    assert.deepEqual(await idsIn(section(page, 'Recents')), ['chat-d', 'chat-e', 'chat-f']);
    assert.deepEqual(JSON.parse(await page.evaluate(() => localStorage.getItem('elpis-pinned-chats-v1'))), ['chat-a', 'chat-b'], 'pins themselves are untouched');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('the first move from a sorted list switches Sort by to Manual from the order shown, and Manual is a choice in the menu', async () => {
  const f = await open({ sortBy: 'name', groupBy: 'none', members: {} }), { page } = f;
  try {
    await row(page, 'chat-f').waitFor();
    assert.deepEqual(await idsIn(section(page, 'Recents')), ['chat-d', 'chat-e', 'chat-f'], 'sorted A to Z (Pinned shown apart)');
    await drag(page, row(page, 'chat-f'), row(page, 'chat-d'), 'top');
    await eventually(async () => assert.deepEqual(await idsIn(section(page, 'Recents')), ['chat-f', 'chat-d', 'chat-e'], 'only the dragged chat moved; the others kept the order they showed'));
    await aside(page).getByRole('button', { name: 'Sort chats' }).click();
    assert.equal(await page.getByRole('menuitemradio', { name: /^Manual/ }).getAttribute('aria-checked'), 'true');
    await page.getByRole('menuitemradio', { name: 'Name', exact: true }).click();
    await eventually(async () => assert.deepEqual(await idsIn(section(page, 'Recents')), ['chat-d', 'chat-e', 'chat-f'], 'choosing Name sorts again'));
    await page.getByRole('menuitemradio', { name: /^Manual/ }).click();
    await eventually(async () => assert.deepEqual(await idsIn(section(page, 'Recents')), ['chat-f', 'chat-d', 'chat-e'], 'Manual brings the saved order back'));
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('private, missing and malformed chat summaries never reveal raw prompts or files', async () => {
  const chats = LISTED.map(chat => chat.id === 'chat-a'
    ? { ...chat, cwd: '/tmp/love-spot', preview: 'Private promptFile: Love Spot notes.txt synthetic notes' }
    : chat);
  const saved = { 'chat-a': 'Obsolete private summary', 'chat-f': 'An invalid summary with too many words to show' };
  const f = await open({}, { storage: { ...storage(), 'elpis-matilda-summaries-v1': JSON.stringify(saved) },
    routes: { '/api/threads': () => ({ data: chats, nextCursor: null }) } });
  try {
    const page: import('playwright-core').Page = f.page;
    for (const id of ['chat-a', 'chat-d', 'chat-f']) {
      const link = page.locator('aside.sidebar [data-thread-id="' + id + '"] .thread-link').first();
      await link.hover();
      await link.focus();
      await page.waitForTimeout(500);
      assert.equal(await page.getByRole('tooltip').count(), 0);
      assert.doesNotMatch(await link.evaluate(node => node.outerHTML), /private summary|Private prompt|synthetic notes|First prompt|invalid summary/);
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Alt+Up/Down reorders the focused chat inside its section and keeps focus; plain arrows, F2 and the context menu are unaffected', async () => {
  const f = await open({}, { storage: { ...storage(), 'elpis-matilda-summaries-v1': JSON.stringify({ 'chat-e': 'Compare launch plans' }) } });
  const { page } = f;
  try {
    const link = (id: string) => row(page, id).locator('.thread-link');
    await row(page, 'chat-e').waitFor();
    await page.locator('aside.sidebar [data-thread-id="chat-e"] .thread-title').first().hover();
    await page.getByRole('tooltip').filter({ hasText: 'Compare launch plans' }).waitFor();
    await link('chat-e').click();
    await eventually(async () => assert.ok(await page.evaluate(() => document.activeElement?.matches('.composer textarea'))));
    await page.keyboard.press('Alt+ArrowUp');
    await eventually(async () => assert.deepEqual(await idsIn(section(page, 'Recents')), ['chat-e', 'chat-d', 'chat-f']));
    // Moving the row drops its focus; components/reorder.tsx puts it back a frame after the move is saved.
    const focusedRow = () => page.evaluate(() => document.activeElement?.closest<HTMLElement>('.thread-row')?.dataset.threadId);
    await eventually(async () => assert.equal(await focusedRow(), 'chat-e', 'focus stays on the moved chat'));
    await page.keyboard.press('Alt+ArrowUp'); // already first in Recents: it does not jump into the group above
    assert.deepEqual(await idsIn(section(page, 'Recents')), ['chat-e', 'chat-d', 'chat-f']);
    await page.keyboard.press('Alt+ArrowDown'); await page.keyboard.press('Alt+ArrowDown'); await page.keyboard.press('Alt+ArrowDown');
    await eventually(async () => assert.deepEqual(await idsIn(section(page, 'Recents')), ['chat-d', 'chat-f', 'chat-e']));
    await link('chat-b').focus(); await page.keyboard.press('Alt+ArrowUp');
    await eventually(async () => assert.deepEqual(await idsIn(section(page, 'Pinned')), ['chat-b', 'chat-a']));
    await page.keyboard.press('Alt+ArrowUp'); assert.deepEqual(await idsIn(section(page, 'Pinned')), ['chat-b', 'chat-a'], 'the first pinned chat stays first');
    const state = await stored(page); assert.equal(state.sortBy, 'manual');
    await page.reload(); await row(page, 'chat-d').waitFor();
    assert.deepEqual(await idsIn(section(page, 'Recents')), ['chat-d', 'chat-f', 'chat-e']);
    assert.deepEqual(await idsIn(section(page, 'Pinned')), ['chat-b', 'chat-a']);
    // A plain arrow still opens the neighbour; F2 still renames the focused row; right-click still opens the menu.
    await link('chat-d').focus(); await page.keyboard.press('ArrowDown');
    await eventually(async () => assert.equal(await page.evaluate(() => document.activeElement?.closest<HTMLElement>('.thread-row')?.dataset.threadId), 'chat-f'));
    await page.keyboard.press('F2');
    const dialog = page.getByRole('alertdialog'); await dialog.getByLabel('Conversation name').waitFor();
    assert.equal(await dialog.getByLabel('Conversation name').inputValue(), 'Chat F');
    await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
    await row(page, 'chat-d').click({ button: 'right' });
    await page.getByRole('menu').first().waitFor();
    assert.match(await page.getByRole('menu').first().getByRole('menuitem').first().innerText(), /^Archive/);
    assert.equal(await page.getByRole('menuitem', { name: 'Rename' }).count(), 1);
    await page.keyboard.press('Escape');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('typing is untouched: Alt+Up/Down and F2 in the search box reorder and rename nothing; a search list cannot be dragged', async () => {
  const f = await open(), { page } = f;
  try {
    await row(page, 'chat-d').waitFor();
    const before = await idsIn(section(page, 'Recents'));
    const search = page.getByRole('searchbox').first().or(page.getByPlaceholder(/search/i).first());
    await search.fill('Chat'); await page.keyboard.press('Alt+ArrowUp'); await page.keyboard.press('F2');
    assert.equal(await page.getByRole('alertdialog').count(), 0);
    assert.equal(await row(page, 'chat-d').getAttribute('draggable'), null, 'search results are not draggable');
    await search.fill('');
    assert.deepEqual(await idsIn(section(page, 'Recents')), before);
    assert.equal(await row(page, 'chat-d').getAttribute('draggable'), 'true');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('manual order keeps working chats first and retains the idle order after reload', async () => {
  const working = LISTED.map(chat => chat.id === 'chat-d' ? { ...chat, status: { type: 'active', activeFlags: [] } } : chat);
  const f = await fixture({ routes: { '/api/threads': (_body: unknown, url: URL) => ({ data: url.searchParams.has('ancestorThreadId') || url.searchParams.get('archived') === 'true' ? [] : working, nextCursor: null }) }, storage: storage(), height: 1100 }), { page } = f;
  try {
    await row(page, 'chat-f').waitFor();
    assert.equal((await idsIn(section(page, 'Recents')))[0], 'chat-d', 'a working chat comes first while the list is sorted');
    await drag(page, row(page, 'chat-f'), row(page, 'chat-d'), 'top');
    await eventually(async () => assert.deepEqual(await idsIn(section(page, 'Recents')), ['chat-d', 'chat-f', 'chat-e']));
    await page.reload(); await row(page, 'chat-d').waitFor();
    assert.deepEqual(await idsIn(section(page, 'Recents')), ['chat-d', 'chat-f', 'chat-e'], 'and after a reload');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
