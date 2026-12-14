import type { fixture as Fixture } from './parity-fixture.cts';
import type { Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture, CWD }: { fixture: typeof Fixture; CWD: string } = require('./parity-fixture.cts');
const path: typeof import('node:path') = require('node:path');
const sharp: typeof import('sharp') = require('sharp');

test('accented corners end at the diagonal without a tail on tabs or messages', async () => {
  const f = await fixture({ width: 1100, height: 800 });
  const page = f.page as unknown as Page;
  try {
    await f.open('chat-a');
    for (const [name, selector, side] of [
      ['chat-tab', '.task-tab.chat-tab.active', 'bottom'],
      ['message', '.message.user', 'right'],
    ] as const) {
      const element = page.locator(selector).last();
      await element.scrollIntoViewIfNeeded();
      const cut = await element.evaluate(node => parseFloat(getComputedStyle(node).borderBottomRightRadius));
      assert.ok(cut > 0, `${name}: expected a beveled corner`);
      if (process.env.ELPIS_REVIEW_SHOTS) await element.screenshot({
        animations: 'disabled', path: path.join(process.env.ELPIS_REVIEW_SHOTS, `corner-end-${name}.png`),
      });
      // Sample the solid stroke in isolation. The shared glow intentionally fades over the corner.
      const png = await element.screenshot({
        animations: 'disabled', style: '.task-tab.chat-tab.active::before, .message.user::before { box-shadow:none!important; }',
      });
      const { data, info: { width, height, channels } } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
      const pixel = (x: number, y: number) => [0, 1, 2].map(channel => data[(y * width + x) * channels + channel] ?? 0);
      const at = side === 'bottom'
        ? [width - 1, height - Math.ceil(cut) - 2] : [width - Math.ceil(cut) - 2, height - 1];
      const away = side === 'bottom'
        ? [at[0]!, at[1]! - 4] : [at[0]! - 4, at[1]!];
      const actual = pixel(at[0]!, at[1]!), adjacent = pixel(away[0]!, away[1]!);
      assert.ok(actual.every((value, index) => Math.abs(value - adjacent[index]!) <= 8),
        `${name}: the edge beyond the diagonal has no accent tail (${actual} vs ${adjacent})`);
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

for (const colorScheme of ['light', 'dark']) {
  test(`running chats animate distinctly from finished and waiting chats (${colorScheme})`, async () => {
    const threads = [
      { id: 'chat-a', name: 'Running chat', status: { type: 'active' } },
      { id: 'chat-b', name: 'Finished chat', status: { type: 'idle' } },
      { id: 'chat-c', name: 'Waiting chat', status: { type: 'active', activeFlags: ['waitingOnUserInput'] } },
    ].map(thread => ({ ...thread, cwd: CWD }));
    const staticDir = process.env.ELPIS_STATUS_STATIC_DIR;
    const f = await fixture({ colorScheme, threads, running: true, ...(staticDir ? { staticDir } : {}) });
    // The shared fixture exposes a minimal facade; its page is a real Playwright Page.
    const page = f.page as unknown as Page;
    try {
      await f.page.locator('[data-thread-id="chat-a"] .elpis-working-mark').waitFor({ timeout: 2000 });
      const working = page.locator('[data-thread-id="chat-a"] .thread-dot[data-state="working"]');
      assert.equal(await working.getAttribute('aria-label'), 'Working', 'the working state remains accessible');
      assert.equal(await working.getAttribute('title'), null, 'the working icon must not show a native tooltip over another row');
      assert.equal(await page.locator('[data-thread-id="chat-c"] .thread-dot').getAttribute('title'), 'Needs input', 'other status labels remain available');
      const states = await f.page.evaluate(() =>
        [...document.querySelectorAll('aside.sidebar .thread-row')].map(row => ({
          id: row.getAttribute('data-thread-id'),
          state: row.querySelector('.thread-dot')?.getAttribute('data-state'),
          animated: !!row.querySelector('.elpis-working-mark'),
        })),
      );
      assert.deepEqual(states.find(row => row.id === 'chat-a'), { id: 'chat-a', state: 'working', animated: true });
      assert.deepEqual(states.find(row => row.id === 'chat-b'), { id: 'chat-b', state: 'idle', animated: false });
      assert.deepEqual(states.find(row => row.id === 'chat-c'), { id: 'chat-c', state: 'waiting', animated: false });
      const animation = await f.page.evaluate(() => {
        const mark = document.querySelector('[data-thread-id="chat-a"] .elpis-working-mark');
        const rotor = mark?.querySelector('.elpis-working-rotor');
        const dot = mark?.querySelector('.elpis-working-dot');
        return {
          shape: mark?.getAttribute('data-shape'),
          rotation: rotor && getComputedStyle(rotor).animationDuration,
          blink: dot && getComputedStyle(dot).animationDuration,
          masks: mark?.querySelectorAll('mask').length,
          spokes: rotor ? [...rotor.querySelectorAll('line')].map(line => ({
            vertex: [line.x1.baseVal.value, line.y1.baseVal.value],
            center: [line.x2.baseVal.value, line.y2.baseVal.value],
            width: getComputedStyle(line).strokeWidth,
          })) : [],
        };
      });
      const { spokes, shape, ...timing } = animation;
      assert.deepEqual(timing, { rotation: '4s', blink: '2s', masks: 0 });
      if (shape === 'hexagon') assert.deepEqual(spokes.map(spoke => spoke.vertex), [[32, 4], [56.25, 18], [56.25, 46], [32, 60], [7.75, 46], [7.75, 18]]);
      for (const spoke of spokes) {
        assert.deepEqual(spoke.center, [32, 32], 'every vertex connects to the center inside the rotating group');
        assert.equal(spoke.width, '2.5px', 'spokes remain thinner than the outline but visible at sidebar size');
      }
      for (const id of ['chat-a', 'chat-b', 'chat-c']) {
        await f.open(id);
        await page.mouse.move(0, 0);
        const fills = await page.locator('aside.sidebar .thread-row').evaluateAll(rows =>
          rows.map(row => ({ id: row.getAttribute('data-thread-id'), fill: getComputedStyle(row).backgroundColor })));
        assert.ok(fills.every(row => row.fill === 'rgba(0, 0, 0, 0)'), `selected and running chats have no persistent fill: ${JSON.stringify(fills)}`);
        const selected = page.locator(`aside.sidebar .thread-row.active[data-thread-id="${id}"]`);
        const edge = await selected.evaluate(row => ({
          shadow: getComputedStyle(row, '::after').boxShadow,
          rowShadow: getComputedStyle(row).boxShadow,
          clearsEdges: ['top', 'bottom'].every(side =>
            parseFloat(getComputedStyle(row, '::before').getPropertyValue(side)) >= 2),
          left: getComputedStyle(row, '::before').left,
          border: getComputedStyle(row, '::before').borderWidth,
          spansRow: Math.abs(parseFloat(getComputedStyle(row, '::before').width) - row.getBoundingClientRect().width) < 1,
          fill: getComputedStyle(row, '::before').backgroundColor,
          inheritsShape: getComputedStyle(row, '::before').getPropertyValue('corner-shape') ===
            getComputedStyle(row).getPropertyValue('corner-shape'),
          animation: getComputedStyle(row, '::before').animationName,
        }));
        assert.deepEqual(edge,
          { shadow: 'none', rowShadow: 'none', clearsEdges: true, left: '0px', border: '1px', inheritsShape: true,
            spansRow: true, fill: 'rgba(0, 0, 0, 0)',
            animation: id === 'chat-a' ? 'elpis-selection-pulse' : 'none' },
          `${id}: the angled outline matches the composer edge and pulses only while working`);
        const outlines = await page.locator('.thread-row.active, .task-tab.chat-tab.active').evaluateAll(rows => rows.map(row => {
          const line = getComputedStyle(row, '::before');
          return [line.borderWidth, line.borderColor, line.borderRadius, line.getPropertyValue('corner-shape')];
        }));
        assert.equal(outlines.length, 2);
        assert.deepEqual(outlines[0], outlines[1], 'the current chat uses the same outline in both places');
        if (id === 'chat-a' && process.env.ELPIS_REVIEW_SHOTS)
          await page.locator('aside.sidebar').screenshot({ path: path.join(process.env.ELPIS_REVIEW_SHOTS, `sidebar-outline-${colorScheme}.png`) });
      }
      await f.open('chat-a');
      await page.locator('.turn[data-working] .message.user').last().waitFor();
      const frames = page.locator('.thread-row.active, .task-tab.chat-tab.active, .composer, .turn[data-working] .message.user');
      const readFrames = () => frames.evaluateAll(nodes => nodes.map(node => {
        const edge = getComputedStyle(node, '::before');
        return [edge.border, edge.boxShadow, edge.animationName, edge.borderRadius, edge.getPropertyValue('corner-shape')];
      }));
      const active = await readFrames();
      assert.equal(active.length, 4);
      assert.equal(active[0]?.[2], 'elpis-selection-pulse');
      for (const frame of active) assert.deepEqual(frame, active[0], 'all four chat outlines match through both diagonals');
      await page.locator('.chat-tab.active').hover();
      const clearance = await page.locator('.chat-tab.active').evaluate(tab => {
        const strip = tab.closest('.task-tabs')!.getBoundingClientRect();
        const box = tab.getBoundingClientRect();
        return Math.min(box.left - strip.left, strip.right - box.right, box.top - strip.top, strip.bottom - box.bottom);
      });
      assert.ok(clearance >= 4, 'the scrollable strip leaves room for the active tab glow');
      assert.equal(await page.locator('.message.user').first().evaluate(node => getComputedStyle(node, '::before').animationName), 'none');
      if (process.env.ELPIS_REVIEW_SHOTS) {
        await page.evaluate(() => document.documentElement.setAttribute('data-accent', 'teal'));
        await page.screenshot({ path: path.join(process.env.ELPIS_REVIEW_SHOTS, `chat-frames-${colorScheme}.png`), animations: 'disabled' });
      }
      await page.emulateMedia({ reducedMotion: 'reduce' });
      for (const frame of await readFrames()) assert.equal(frame[2], 'none');
      assert.equal(await page.locator('.thread-row.active').evaluate(row =>
        getComputedStyle(row, '::before').animationName), 'none', 'reduced motion keeps the selection outline steady');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      f.emit('message', { method: 'thread/status/changed', params: { threadId: 'chat-a', status: { type: 'idle' } } });
      await f.page.locator('[data-thread-id="chat-a"] .elpis-working-mark').waitFor({ state: 'detached' });
      assert.equal(await page.locator('.thread-row.active').evaluate(row =>
        getComputedStyle(row, '::before').animationName), 'none', 'finishing the turn stops the outline pulse');
    } finally {
      await f.close();
    }
  });
}

for (const scenario of ['completion before list refresh', 'stale active list', 'late completion of a prior turn']) {
  test(`background chat spinner: ${scenario}`, async () => {
    const { THREADS }: { THREADS: Array<{ id: string; cwd: string }> } = require('./parity-fixture.cts');
    const { captureReview } = require('./controls.cts');
    let hold = false;
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const f = await fixture({ routes: {
      '/api/threads': async (_body, url) => {
        if (url.searchParams.has('ancestorThreadId') || url.searchParams.has('includeAgentRuns') || url.searchParams.get('archived') === 'true')
          return { data: [], nextCursor: null };
        if (hold) await pending;
        // A separate row's rename proves the renderer applied this list, even if it rejected the stale status.
        const data = THREADS.map(row => {
          if (row.id === 'chat-c' && hold) return { ...row, name: 'Updated list' };
          if (row.id === 'chat-b' && (hold || scenario === 'completion before list refresh'))
            return { ...row, status: { type: 'active' } };
          return row;
        });
        return { data, nextCursor: null };
      },
    } });
    try {
      await f.open('chat-a');
      const page = f.page as unknown as Page;
      const row = page.locator('aside.sidebar .thread-row[data-thread-id="chat-b"]');
      const spinner = row.locator('.elpis-working-mark');
      const unread = row.getByRole('button', { name: 'Unread response. Mark as read' });
      const turn = (id: string, status: 'inProgress' | 'completed') => f.emit('message', {
        method: status === 'completed' ? 'turn/completed' : 'turn/started',
        params: { threadId: 'chat-b', turn: { id, status, items: [] } },
      });
      // The first case joins a chat mid-turn and never receives turn/started or a separate idle notification.
      if (scenario !== 'completion before list refresh') turn('first', 'inProgress');
      await spinner.waitFor();
      hold = true;
      if (scenario === 'late completion of a prior turn') {
        turn('second', 'inProgress');
        turn('first', 'completed');
        // Wait for a later event on the same stream before checking that the new turn survived.
        f.emit('message', { method: 'thread/status/changed', params: { threadId: 'chat-c', status: { type: 'active' } } });
        await page.locator('aside.sidebar [data-thread-id="chat-c"] .elpis-working-mark').waitFor();
        assert.ok(await spinner.isVisible(), 'the older completion must not stop the newer turn');
        turn('second', 'completed');
      } else {
        turn('first', 'completed');
      }
      await unread.waitFor();
      if (scenario === 'stale active list') {
        release();
        await page.locator('aside.sidebar [data-thread-id="chat-c"]').getByText('Updated list', { exact: true }).waitFor();
        assert.ok(await unread.isVisible(), 'the stale active list must not restart a completed turn');
      }
      assert.equal(await spinner.count(), 0);
      assert.equal(await f.shown(), 'chat-a', 'the background chat never needed opening');
      await captureReview(page, 'sidebar-' + scenario.replaceAll(' ', '-'));
      assert.deepEqual(f.errors, []);
    } finally { release(); await f.close(); }
  });
}
