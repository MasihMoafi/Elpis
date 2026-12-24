// Masih, 23 Oct (screenshot of the sidebar): "I should be able to collapse these as well"; then "When I say change one thing I want it to apply to all those similar elements in the UI." So: every section heading of the sidebar folds, and a new heading that does not breaks this test.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { fixture, CWD } = require('./parity-fixture.cts');
const { chooseTheme, leaveSettings, openSettings } = require('./controls.cts');

test('sidebar visibility survives reload and leaves project membership, pins and search intact', async () => {
  const f = await fixture({ storage: {
    'elpis-projects-v1': JSON.stringify({ projects: [{ id: 'notes', name: 'Notes', cwd: CWD }], selectedId: null }),
    'elpis-project-chats-v1': JSON.stringify({ 'chat-a': 'notes' }),
    'elpis-pinned-chats-v1': JSON.stringify(['chat-b']),
  } });
  try {
    const { page } = f;
    const section = (name: string) => page.locator(`aside.sidebar section[aria-label="${name}"]`);
    const toggle = (name: string) => page.getByRole('switch', { name: `Show ${name} in the sidebar`, exact: true }).click();
    await section('Projects').waitFor();
    await openSettings(page, 'General');
    await page.locator('summary').filter({ hasText: 'Sidebar sections' }).press('Enter');
    await toggle('Projects');
    await toggle('Pinned');
    await leaveSettings(page);
    await page.reload();
    await section('Recents').waitFor();
    assert.equal(await section('Pinned').count(), 0);
    assert.equal(await section('Projects').count(), 0);
    assert.equal(await section('Recents').locator('[data-thread-id="chat-a"]').count(), 0);
    const search = page.getByRole('textbox', { name: 'Search conversations' });
    await search.fill('parser');
    await section('Results').locator('[data-thread-id="chat-a"]').waitFor();
    await search.fill('');
    await openSettings(page, 'General');
    await page.locator('summary').filter({ hasText: 'Sidebar sections' }).press('Enter');
    await toggle('Projects');
    await toggle('Pinned');
    await leaveSettings(page);
    await section('Projects').getByText('Notes', { exact: true }).waitFor();
    await section('Pinned').locator('[data-thread-id="chat-b"]').waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

async function settledSidebar(page: import('playwright-core').Page) {
  await page.waitForFunction(() => {
    const element = document.querySelector<HTMLElement>('.thread-list');
    if (!element) return false;
    const geometry = JSON.stringify([element.clientHeight, element.scrollHeight, element.scrollTop,
      ...[...element.querySelectorAll('.thread-row, .section-label-row, .sidebar-group-row, .thread-more')].map(row => {
        const box = row.getBoundingClientRect(); return [box.top, box.bottom];
      })]);
    const previous = Reflect.get(element, '__settledGeometry') as { geometry: string; frames: number } | undefined;
    const frames = previous?.geometry === geometry ? previous.frames + 1 : 0;
    Reflect.set(element, '__settledGeometry', { geometry, frames });
    return frames >= 3;
  }, undefined, { polling: 'raf' });
}

const chat = (id: string, name: string) => ({ id, name, preview: name, cwd: CWD, model: 'sol', modelProvider: 'openai', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } });
const threads = Array.from({ length: 16 }, (_, index) => chat(`chat-${String.fromCharCode(97 + index)}`, `${String.fromCharCode(65 + index)} chat`));
const routes: Record<string, (_body: unknown, url: URL) => object> = { '/api/threads': (_body, url) => ({ data: url.searchParams.get('archived') === 'true' ? [] : threads, nextCursor: null }) };
for (const thread of threads) {
  routes[`/api/threads/${thread.id}`] = () => ({ thread, data: [], nextCursor: null });
  routes[`/api/threads/${thread.id}/resume`] = () => ({ thread, activeTurnId: null });
}

test('sidebar actions stay in one column with the Schedule icon when the list starts scrolling', async () => {
  const f = await fixture({ height: 1500, showScrollbars: true, routes, storage: { 'elpis-sidebar-width': '200' } });
  try {
    const { page } = f;
    const sidebar = page.locator('aside.sidebar');
    const row = sidebar.locator('.thread-row').first();
    const check = async (width: number, scrolling: boolean) => {
      assert.equal((await sidebar.boundingBox()).width, width);
      assert.equal(await sidebar.getByRole('button', { name: 'Schedule', exact: true }).innerText(), '');
      await settledSidebar(page);
      const positions = await sidebar.evaluate((root: HTMLElement) => {
        const list = root.querySelector('.thread-list')!;
        const centre = (selector: string) => {
          const box = root.querySelector(selector)!.getBoundingClientRect();
          return box.left + box.width / 2;
        };
        return {
          scrolling: list.scrollHeight > list.clientHeight,
          collapse: centre('.sidebar-toggle svg'),
          schedule: centre('[aria-label="Schedule"] svg'),
          menu: centre('.thread-actions svg'),
          filter: centre('.group-sort svg'),
          settings: centre('[aria-label="Settings"] svg'),
        };
      });
      assert.equal(positions.scrolling, scrolling);
      const { collapse, schedule, menu, filter, settings } = positions;
      for (const x of [schedule, menu, filter, settings]) assert.ok(Math.abs(x - collapse) <= .5, JSON.stringify(positions));
    };
    await row.hover();
    await check(200, false);
    await sidebar.getByRole('separator', { name: 'Resize sidebar' }).dblclick();
    await page.setViewportSize({ width: 1130, height: 660 });
    await row.locator('.thread-actions').focus();
    await check(256, true);
  } finally { await f.close(); }
});

test('section icons keep headings accessible, fold with the keyboard and survive reload at minimum width', async () => {
  const chats = [
    { ...chat('chat-a', 'drills'), forkedFromId: 'original' },
    chat('chat-b', 'Love Spot · Draft'),
    { ...chat('chat-c', 'A recent chat'), status: { type: 'active' } },
  ];
  const f = await fixture({ threads: chats, height: 960, storage: {
    'elpis-sidebar-width': '200',
    'elpis-pinned-chats-v1': JSON.stringify(['chat-a']),
    'elpis-projects-v1': JSON.stringify({ projects: [{ id: 'notes', name: 'Notes', cwd: CWD }], selectedId: null }),
  } });
  try {
    const { page } = f;
    const sidebar = page.locator('aside.sidebar');
    const heading = (name: string) => sidebar.locator('.thread-list').getByRole('button', { name, exact: true });
    const changeMode = async () => {
      await sidebar.getByRole('button', { name: 'Sidebar sections' }).click();
      await page.getByRole('menuitemcheckbox', { name: 'Use section icons' }).click();
      await page.keyboard.press('Escape');
    };
    const pinned = heading('Pinned');
    const link = sidebar.locator('[data-thread-id="chat-a"] .thread-link');
    await link.waitFor();
    assert.equal((await sidebar.boundingBox())?.width, 200);
    assert.equal(await link.innerText(), 'drills');
    assert.equal(await pinned.getAttribute('title'), 'Pinned');
    const wheel = sidebar.locator('[data-thread-id="chat-c"] .elpis-working-mark');
    await wheel.waitFor();
    // A rotated square's bounding box grows at intermediate angles. Measure it aligned with its slot.
    await wheel.evaluate((icon: Element) => {
      for (const animation of icon.getAnimations()) {
        animation.pause();
        animation.currentTime = 0;
      }
    });
    const mark = await wheel.boundingBox();
    assert.deepEqual(mark, await sidebar.locator('[data-thread-id="chat-c"] .thread-dot[data-state="working"]').boundingBox());
    const title = await sidebar.locator('[data-thread-id="chat-c"] .thread-title').boundingBox();
    const labelGap = title.x - mark.x - mark.width;
    const search = await sidebar.getByRole('textbox', { name: 'Search conversations' }).boundingBox();
    const magnifier = await sidebar.locator('.search-field > svg').boundingBox();
    assert.equal(search.x - magnifier.x - magnifier.width, labelGap, 'Search and chat titles leave the same room after the icon');
    for (const name of ['Pinned', 'Love Spot', 'Projects', 'Recents']) {
      const button = heading(name);
      await button.hover();
      await page.getByRole('tooltip').filter({ hasText: name }).waitFor();
      assert.ok(!await button.getAttribute('title'), 'no second native tooltip');
      assert.ok(!new RegExp(name, 'i').test(await button.innerText()));
      const icon = await button.locator('svg:not(.section-chevron)').boundingBox();
      const count = await button.locator('.section-count').boundingBox();
      assert.deepEqual([icon.x, icon.width, icon.height], [mark.x, mark.width, mark.height], name);
      assert.equal(count.x - icon.x - icon.width, labelGap, name);
    }
    if (process.env.ELPIS_REVIEW_SHOTS) {
      await sidebar.screenshot({ path: path.join(process.env.ELPIS_REVIEW_SHOTS, 'sidebar-section-icons.png'), animations: 'disabled' });
    }
    await pinned.press('Enter');
    await link.waitFor({ state: 'detached' });
    assert.equal((await pinned.innerText()).trim(), '1');
    await page.reload();
    await pinned.waitFor();
    assert.equal(await pinned.getAttribute('aria-expanded'), 'false');
    assert.equal(await pinned.getAttribute('title'), 'Pinned');
    await pinned.press('Space');
    await link.waitFor();
    assert.equal(await link.innerText(), 'drills');
    await changeMode();
    assert.match(await pinned.innerText(), /Pinned/i);
    await page.reload();
    await pinned.waitFor();
    assert.match(await pinned.innerText(), /Pinned/i);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('reopening Recents leaves Pinned and Love Spot in place until the user scrolls', async () => {
  const f = await fixture({ height: 900, showScrollbars: true,
    threads: [chat('love', 'Love Spot · Draft'), ...threads],
    storage: { 'elpis-pinned-chats-v1': JSON.stringify(['chat-a']) },
  });
  try {
    const { page } = f, list = page.locator('.thread-list');
    const recents = list.getByRole('button', { name: 'Recents', exact: true });
    const clickChevron = async () => {
      const box = await recents.locator('.section-chevron').boundingBox();
      assert.ok(box);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    };
    const first = list.locator('section[aria-label="Recents"] .thread-row').first();
    const positions = () => list.evaluate((element: HTMLElement) => {
      const view = element.getBoundingClientRect();
      const headings = ['Pinned', 'Love Spot', 'Recents'].map(name =>
        element.querySelector(`button[aria-label="${name}"]`)!.getBoundingClientRect().top);
      return { top: view.top, bottom: view.bottom, headings };
    });
    await first.waitFor();
    await settledSidebar(page);
    await list.evaluate((element: HTMLElement) => { element.scrollTop = 0; });
    await settledSidebar(page);
    const before = await positions();
    assert.ok(before.headings.every((y: number) => y >= before.top && y < before.bottom));
    await clickChevron();
    await first.waitFor({ state: 'detached' });
    await settledSidebar(page);
    assert.deepEqual(await positions(), before);
    await clickChevron();
    await first.waitFor();
    await settledSidebar(page);
    assert.deepEqual(await positions(), before);
    await first.hover();
    await page.mouse.wheel(0, 120);
    await page.waitForFunction(() => document.querySelector('.thread-list')!.scrollTop > 0);
    const landed = await list.evaluate((element: HTMLElement) => element.scrollTop);
    await settledSidebar(page);
    assert.equal(await list.evaluate((element: HTMLElement) => element.scrollTop), landed, 'no extra animation after a wheel tick');
    assert.ok((await positions()).headings[0] < before.top);
    await page.mouse.wheel(0, -120);
    await page.waitForFunction(() => document.querySelector('.thread-list')!.scrollTop === 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Colorful gives sidebar titles stable colours without changing manual choices or activity', async () => {
  const f = await fixture({ routes, height: 900, storage: {
    'elpis-conversation-colours-v1': JSON.stringify({ 'chat-a': 'teal', 'chat-b': 'teal' }),
  } });
  try {
    const { page } = f;
    const toggle = async () => {
      await openSettings(page, 'Appearance');
      await page.getByRole('switch', { name: 'Colorful', exact: true }).click();
      await leaveSettings(page);
    };
    const titles = page.locator('aside.sidebar .thread-row .thread-title');
    const colours = async () => {
      await titles.first().waitFor();
      return titles.evaluateAll((items: Element[]) => Object.fromEntries(items.map(item =>
        [item.closest<HTMLElement>('.thread-row')!.dataset.threadId, getComputedStyle(item).color])));
    };
    const dot = () => page.locator('aside.sidebar [data-thread-id="chat-a"] .thread-dot')
      .evaluate((item: Element) => getComputedStyle(item).borderColor);
    const original = await colours(), status = await dot();
    await toggle();
    const painted = await colours();
    assert.ok(new Set(Object.values(painted)).size > 2);
    assert.equal(painted['chat-a'], painted['chat-b'], 'matching manual colours take priority');
    assert.equal(await dot(), status);
    await page.reload();
    assert.deepEqual(await colours(), painted);
    await toggle();
    assert.deepEqual(await colours(), original);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('long sidebar lists keep every visible chat row and heading whole at rest, through resize and at scroll ends', async () => {
  const makeChat = (id: string, name: string, extra: { parentThreadId?: string } = {}) => ({ id, name, preview: name, cwd: CWD, model: 'sol', modelProvider: 'openai', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' }, ...extra });
  const parent = makeChat('chat-a', 'Recover the longest customer conversation from last week and compare all follow-up notes');
  const projectChat = makeChat('project-chat', 'Write the implementation plan for the cross-service migration and its rollback');
  const loveChat = makeChat('love-chat', 'Love Spot · Review the approved designs and send the final update');
  const recent = Array.from({ length: 20 }, (_, i) => makeChat(`recent-${i}`, `A long recent conversation title ${i + 1}: inspect the saved context and keep the complete row visible`));
  const child = makeChat('agent-child', 'Nested agent with a deliberately long title', { parentThreadId: parent.id });
  const grandchild = makeChat('agent-grandchild', 'Third level review agent', { parentThreadId: child.id });
  const roots = [parent, projectChat, loveChat, ...recent];
  const descendants: Record<string, ReturnType<typeof makeChat>[]> = { [parent.id]: [child], [child.id]: [grandchild] };
  const routesWithChildren = { '/api/threads': (_body: unknown, url: URL) => ({
    data: url.searchParams.has('ancestorThreadId') ? descendants[url.searchParams.get('ancestorThreadId') ?? ''] ?? [] : roots,
    nextCursor: null,
  }) };
  const f = await fixture({ width: 820, height: 1185, staticDir: process.env.ELPIS_RENDERER_OUT, threads: roots, readyThreadId: parent.id, routes: routesWithChildren, storage: {
    'elpis-sidebar-width': '376',
    'elpis-preferences-v1': JSON.stringify({ interfaceSize: 'l' }),
    'elpis-projects-v1': JSON.stringify({ projects: [
      { id: 'p1', name: 'Long running project name', cwd: CWD },
      { id: 'p2', name: 'Empty project', cwd: CWD + '/empty' },
    ], selectedId: null }),
    'elpis-project-chats-v1': JSON.stringify({ [projectChat.id]: 'p1' }),
  } });
  try {
    const { page } = f, list = page.locator('.thread-list');
    await page.locator('.startup-splash').waitFor({ state: 'detached' });
    const checkRows = async (label: string, rowHeight?: number) => {
      const geometry = await list.evaluate((element: HTMLElement) => {
        const viewport = element.getBoundingClientRect();
        const rows = [...element.querySelectorAll<HTMLElement>('.thread-row, .section-label-row, .sidebar-group-row, .sidebar-group-empty, .thread-more')].map(row => ({
          id: row.dataset.threadId || (row.textContent?.trim() ?? ''),
          chat: row.matches('.thread-row'),
          top: row.getBoundingClientRect().top,
          bottom: row.getBoundingClientRect().bottom,
        }));
        return {
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
          overflowX: getComputedStyle(element).overflowX,
          scrollTop: element.scrollTop,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
          viewportTop: viewport.top,
          viewportBottom: viewport.bottom,
          visible: rows.filter(row => row.bottom > viewport.top + .5 && row.top < viewport.bottom - .5),
        };
      });
      assert.ok(geometry.scrollWidth <= geometry.clientWidth + 1, `${label}: no horizontal overflow (${geometry.scrollWidth}/${geometry.clientWidth}, ${geometry.overflowX})`);
      const partial = geometry.visible.filter((row: { top: number; bottom: number }) => row.top < geometry.viewportTop - .5 || row.bottom > geometry.viewportBottom + .5);
      assert.ok(Math.abs(geometry.visible[0].top - geometry.viewportTop) <= .5, `${label}: the top edge starts on a row (${geometry.visible[0].top}/${geometry.viewportTop})`);
      assert.ok(partial.length === 0, `${label}: partial=${JSON.stringify(partial)}, viewport=${geometry.viewportTop}-${geometry.viewportBottom}, scroll=${geometry.scrollTop}/${geometry.scrollHeight - geometry.clientHeight}`);
      assert.ok(geometry.visible.some((row: { top: number; bottom: number; chat: boolean }) => row.chat && row.top >= geometry.viewportTop - .5 && row.bottom <= geometry.viewportBottom + .5), `${label}: at least one whole chat row fits`);
      if (rowHeight) {
        assert.equal(geometry.clientHeight % rowHeight, 0, `${label}: whole rows fit the list`);
        assert.equal(geometry.scrollTop % rowHeight, 0, `${label}: scrolling stops on a row`);
        for (const row of geometry.visible) {
          if (row.chat) assert.equal(row.bottom - row.top, rowHeight, `${label}: ${row.id} height`);
        }
      }
    };
    await checkRows('initial');
    await page.locator(`.thread-row[data-thread-id="${parent.id}"] .thread-link`).click();
    await page.locator(`.thread-row.active[data-thread-id="${parent.id}"]`).waitFor();
    const active = list.locator('.thread-row.active').first();
    for (const block of ['end', 'start'] as const) {
      await active.evaluate((row: HTMLElement, block: ScrollLogicalPosition) => row.scrollIntoView({ block }), block);
      await settledSidebar(page);
      const clearance = await active.evaluate((row: HTMLElement) => {
        const view = row.closest('.thread-list')!.getBoundingClientRect(), box = row.getBoundingClientRect();
        const frame = getComputedStyle(row, '::before');
        return Math.min(box.top - view.top + parseFloat(frame.top), view.bottom - box.bottom + parseFloat(frame.bottom));
      });
      assert.ok(clearance >= 2, `the whole selection outline clears the ${block} of the chat list`);
    }
    await page.locator(`.thread-row[data-thread-id="${parent.id}"]`).getByRole('button', { name: /^Expand agents in/ }).click();
    await page.locator(`.thread-row[data-thread-id="${child.id}"]`).getByRole('button', { name: /^Expand agents in/ }).click();
    await page.locator(`.thread-row[data-thread-id="${grandchild.id}"]`).waitFor();
    for (const height of [674, 534]) {
      await page.setViewportSize({ width: 820, height });
      await settledSidebar(page);
      if (height === 674 && process.env.SIDEBAR_FIT_SHOT) await page.screenshot({ path: process.env.SIDEBAR_FIT_SHOT });
      await checkRows(`expanded at ${height}px`);
      const maxScroll = await list.evaluate((element: HTMLElement) => Math.max(0, element.scrollHeight - element.clientHeight));
      // 9 Nov recording: the list's bottom edge moved by a row at every stop.
      const bottom = async () => list.evaluate((element: HTMLElement) => element.getBoundingClientRect().bottom);
      const restingBottom = await bottom();
      for (const [position, scrollTop] of [['middle', Math.round(maxScroll / 2)], ['end', maxScroll]] as [string, number][]) {
        await list.evaluate((element: HTMLElement, top: number) => { element.scrollTop = top; }, scrollTop);
        await settledSidebar(page);
        await checkRows(`${position} at ${height}px`);
        assert.equal(await bottom(), restingBottom, `${position} at ${height}px: bottom edge stays put`);
      }
      if (height === 534) {
        await page.evaluate(() => {
          Reflect.set(window, '__keyboardChildGeometry', new Promise(resolve => {
            const timeout = setTimeout(() => resolve(null), 1000);
            const onFocus = (event: FocusEvent) => {
              const row = (event.target instanceof Element ? event.target : null)?.closest<HTMLElement>('.thread-row');
              if (row?.dataset.threadId !== 'agent-child') return;
              document.removeEventListener('focusin', onFocus);
              clearTimeout(timeout);
              requestAnimationFrame(() => requestAnimationFrame(() => {
                const box = row.getBoundingClientRect(), viewElement = document.querySelector('.thread-list');
                if (!viewElement) { resolve(null); return; }
                const view = viewElement.getBoundingClientRect();
                resolve({ active: document.activeElement === row.querySelector('.thread-link'), top: box.top, bottom: box.bottom, viewTop: view.top, viewBottom: view.bottom });
              }));
            };
            document.addEventListener('focusin', onFocus);
          }));
        });
        await page.locator('.thread-row[data-thread-id="chat-a"] .thread-link').focus();
        await page.keyboard.press('ArrowDown');
        const keyboardRow = await page.evaluate(() => Reflect.get(window, '__keyboardChildGeometry'));
        assert.ok(keyboardRow, 'ArrowDown must focus the boundary child chat');
        assert.ok(keyboardRow.active, 'the child chat link receives focus');
        assert.ok(keyboardRow.top >= keyboardRow.viewTop - .5 && keyboardRow.bottom <= keyboardRow.viewBottom + .5, `keyboard focus reveals the complete child row: ${JSON.stringify(keyboardRow)}`);
      }
      if (height === 674) {
        await openSettings(page);
        await leaveSettings(page);
        await settledSidebar(page);
        await checkRows('after Settings roundtrip');
        await chooseTheme(page, 'dark');
        await settledSidebar(page);
        await checkRows('after theme change');
        for (const [size, pixels] of [['Small', 40], ['Medium', 44], ['Large', 48]] as const) {
          await openSettings(page, 'Appearance');
          await page.getByRole('radiogroup', { name: 'Interface size', exact: true })
            .getByRole('radio', { name: size, exact: true }).click();
          await leaveSettings(page);
          await settledSidebar(page);
          await checkRows(`after changing to ${size}`, pixels);
          await list.locator('[data-thread-id="recent-4"]').scrollIntoViewIfNeeded();
          await settledSidebar(page);
          await list.hover();
          for (const delta of [pixels, -pixels]) {
            const before = await list.evaluate((element: HTMLElement) => element.scrollTop);
            await page.mouse.wheel(0, delta);
            await page.waitForFunction((top: number) => document.querySelector('.thread-list')?.scrollTop === top, before + delta);
            await settledSidebar(page);
            await checkRows(`${size} after scrolling ${delta}px`, pixels);
          }
        }
      }
      const last = list.locator('.thread-row').last();
      await last.scrollIntoViewIfNeeded();
      await settledSidebar(page);
      const lastGeometry = await last.evaluate((row: HTMLElement) => {
        const list = row.closest<HTMLElement>('.thread-list');
        if (!list) throw new Error('Thread list is missing');
        const rowBox = row.getBoundingClientRect(), listBox = list.getBoundingClientRect();
        return { visible: rowBox.top >= listBox.top - .5 && rowBox.bottom <= listBox.bottom + .5, height: rowBox.height, top: rowBox.top, bottom: rowBox.bottom, viewport: listBox.height, listTop: listBox.top, listBottom: listBox.bottom, scrollTop: list.scrollTop, maxScroll: list.scrollHeight - list.clientHeight };
      });
      assert.equal(lastGeometry.visible, true, `the final chat stays reachable as a complete ${lastGeometry.height}px row at ${height}px: ${JSON.stringify(lastGeometry)}`);
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('command ink aligns with the reply and the sidebar keeps its centered arrow and full read target', async () => {
  const parent = chat('chat-a', 'Planning');
  const child = { ...chat('child', 'Research'), parentThreadId: parent.id };
  const command = {
    id: 'check', type: 'commandExecution', command: 'pwd', cwd: CWD, status: 'completed',
    exitCode: 0, aggregatedOutput: CWD, commandActions: [{ type: 'unknown', command: 'pwd' }],
  };
  const f = await fixture({ height: 960, storage: { 'elpis-sidebar-width': '200' },
    threads: [parent, child, chat('chat-b', 'Notes')], chat: [['t1', 'Check the directory', 'Done.', [command]]] });
  try {
    const { page } = f;
    await f.open(parent.id);
    await page.locator('.worked-for > summary').click();
    const summary = page.locator('.activity-group > summary');
    await summary.hover();
    const row = page.locator('.thread-row[data-thread-id="chat-a"]');
    const toggle = row.getByRole('button', { name: /agents in Planning/ });
    await toggle.hover();
    const spacing = (container: import('playwright-core').Locator, icon: string, next: string) =>
      container.evaluate(async (element, [icon, next]) => {
        const glyph = element.querySelector(icon)!;
        await Promise.allSettled(glyph.getAnimations().map(animation => animation.finished));
        const box = element.getBoundingClientRect();
        const arrow = glyph.getBoundingClientRect();
        const neighbour = element.querySelector(next)!.getBoundingClientRect();
        return [arrow.width, arrow.left - box.left, arrow.top - box.top, box.bottom - arrow.bottom, neighbour.left - arrow.right] as const;
      }, [icon, next] as const);
    const commandSpacing = await spacing(summary, 'svg', '.activity-group-label');
    assert.equal(commandSpacing[0], 14);
    assert.equal(commandSpacing[2], commandSpacing[3], 'command arrow is vertically centered');
    assert.ok(commandSpacing[1] > 0 && commandSpacing[4] > 0, JSON.stringify(commandSpacing));
    const inkLeft = await summary.locator('svg path').first().evaluate((path: SVGPathElement) => {
      const matrix = path.getScreenCTM()!;
      const radius = parseFloat(getComputedStyle(path).strokeWidth) * Math.hypot(matrix.a, matrix.b) / 2;
      return path.getBoundingClientRect().left - radius;
    });
    const replyLeft = await page.getByText('Done.', { exact: true }).evaluate((reply: Element) => {
      const text = document.createRange();
      text.selectNodeContents(reply);
      return text.getBoundingClientRect().left;
    });
    assert.ok(Math.abs(inkLeft - replyLeft) <= .5, `command ink ${inkLeft} aligns with reply ${replyLeft}`);
    const check = async () => {
      const [width, left, top, bottom, gap] = await spacing(row, 'button[aria-expanded] svg', '.conversation-state-slot');
      assert.deepEqual([width, left, gap], [14, 8, 2]);
      assert.equal(top, bottom, 'the arrow stays centered in the chat row');
      const targets = await row.evaluate((element: HTMLElement) => {
        const slot = element.querySelector('.conversation-state-slot')!.getBoundingClientRect();
        const link = element.querySelector('.thread-link')!.getBoundingClientRect();
        const hit = (x: number) => document.elementFromPoint(x, slot.top + slot.height / 2)?.closest('button');
        return [hit(slot.left + 1), hit(slot.right - 1), hit(link.left + 1)].map(button => button?.dataset.slot);
      });
      assert.deepEqual(targets, ['thread-dot', 'thread-dot', 'chat-row'], 'the read button fills its column and leaves the title clickable');
      const leaf = page.locator('.thread-row[data-thread-id="chat-b"]');
      for (const selector of ['.thread-dot', '.thread-title']) {
        assert.equal((await row.locator(selector).boundingBox()).x, (await leaf.locator(selector).boundingBox()).x);
      }
    };
    await check();
    const box = await toggle.boundingBox();
    await page.mouse.click(box.x + box.width - 1, box.y + box.height / 2);
    const nested = page.locator('.thread-row[data-thread-id="child"]');
    await nested.waitFor();
    await check();
    await toggle.press('Space');
    await nested.waitFor({ state: 'detached' });
    await check();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('section order survives hiding, restoring and reloading without moving chats', async () => {
  const f = await fixture({ height: 920, storage: { 'elpis-pinned-chats-v1': JSON.stringify(['chat-b']) } });
  try {
    const page: import('playwright-core').Page = f.page;
    const sidebar = page.locator('aside.sidebar');
    const pinned = sidebar.locator('[data-section="pinned"]');
    const recent = sidebar.locator('[data-section="recents"]');
    const order = () => sidebar.locator('.section-toggle[data-section]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-section')));
    await pinned.waitFor();
    await pinned.press('Alt+ArrowDown');
    assert.deepEqual(await order(), ['recents', 'pinned']);
    await recent.click({ button: 'right' });
    const check = page.getByRole('menuitemcheckbox', { name: 'Pinned', exact: true });
    await check.waitFor();
    if (process.env.ELPIS_REVIEW_SHOTS) await page.screenshot({ path: path.join(process.env.ELPIS_REVIEW_SHOTS, 'section-menu.png') });
    await check.click();
    await pinned.waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
    await sidebar.getByRole('button', { name: 'Sidebar sections', exact: true }).click();
    await check.click();
    await page.keyboard.press('Escape');
    await page.reload();
    await pinned.waitFor();
    assert.deepEqual(await order(), ['recents', 'pinned']);
    await pinned.dragTo(recent, { targetPosition: { x: 8, y: 2 } });
    assert.deepEqual(await order(), ['pinned', 'recents']);
    await sidebar.locator('section[aria-label="Pinned"] [data-thread-id="chat-b"]').waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
