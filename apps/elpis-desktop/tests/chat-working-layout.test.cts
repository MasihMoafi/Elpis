import type { Page } from 'playwright-core';

const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { CHAT_DISTANCES: gapsPx }: typeof import('./chat-distances.cts') = require('./chat-distances.cts');
const { fixture }: typeof import('./parity-fixture.cts') = require('./parity-fixture.cts');

const cases = [
  ['reading', 1100, false],
  ['latest message', 1100, true],
  ['narrow window', 800, false],
] as const;

for (const [name, width, atBottom] of cases) test(`working status keeps the layout steady: ${name}`, async () => {
  const chat: [string, string, string][] = Array.from(
    { length: 20 },
    (_, i) => [`t${i}`, `Prompt ${i}`, `Reply ${i}: ${'text '.repeat(80)}`],
  );
  const f = await fixture({ chat, width, height: 750 });
  try {
    await f.open('chat-a');
    const page = f.page as unknown as Page;
    await page.locator('.chat-scroll').evaluate((element: HTMLElement, bottom: boolean) => {
      element.scrollTop = bottom ? element.scrollHeight : element.scrollHeight / 2;
    }, atBottom);
    await page.waitForTimeout(300);
    const geometry = () => page.evaluate(() => {
      const scroll = document.querySelector<HTMLElement>('.chat-scroll')!;
      const composer = document.querySelector<HTMLElement>('.composer')!;
      return {
        height: scroll.clientHeight,
        top: scroll.scrollTop,
        gap: scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight,
        composer: composer.getBoundingClientRect().top,
      };
    });
    const replyToComposer = () => page.locator('.chat-content [data-reply-end] .message-actions').last().evaluate(row => {
      const frame = document.querySelector('.composer-frame')!;
      const box = frame.getClientRects()[0] ?? frame.querySelector('form.composer')!.getBoundingClientRect();
      // A scroller stops on a device pixel. The final row can end between pixels.
      const scroll = row.closest('.chat-scroll')!;
      const end = scroll.getBoundingClientRect().bottom - parseFloat(getComputedStyle(scroll).paddingBottom);
      const offset = end - row.closest('.chat-content')!.getBoundingClientRect().bottom;
      return { distance: box.top - row.getBoundingClientRect().bottom, offset, pixel: 1 / devicePixelRatio };
    });
    const checkClearance = async () => {
      const { distance, offset, pixel } = await replyToComposer();
      assert.ok(Math.abs(offset) <= pixel, `the latest reply is ${offset}px from the end of the scroll area`);
      assert.equal(Math.round(distance - offset), 34, 'the last reply keeps its original clearance above the composer');
    };
    const checkToggle = async (working: boolean) => {
      const bounds = await page.locator('.composer-toggle').evaluate(toggle => {
        const button = toggle.getBoundingClientRect();
        const frame = toggle.closest('.composer-frame')!;
        const box = frame.getClientRects()[0] ?? toggle.closest('form')!.getBoundingClientRect();
        const status = document.querySelector('.composer-working .turn-working')?.getBoundingClientRect();
        return {
          gap: box.top - button.bottom,
          horizontal: (button.left + button.right - box.left - box.right) / 2,
          vertical: status && (button.top + button.bottom - status.top - status.bottom) / 2,
        };
      });
      assert.ok(bounds.gap >= 4, 'Hide chat box clears the outer frame');
      assert.ok(Math.abs(bounds.horizontal) < 1, 'Hide chat box stays centred over the draft');
      if (working) assert.ok(bounds.vertical !== undefined && Math.abs(bounds.vertical) < 1, 'aligned with Working');
    };
    await checkToggle(false);
    const before = await geometry();
    if (atBottom) await checkClearance();
    f.emit('message', { method: 'turn/started', params: { threadId: 'chat-a', turn: { id: 't19' } } });
    await page.locator('.composer-working .turn-working').waitFor();
    await page.waitForTimeout(300);
    await checkToggle(true);
    const started = await geometry();
    assert.equal(started.height, before.height, 'starting work does not resize the transcript');
    assert.equal(started.composer, before.composer, 'starting work does not move the composer');
    if (!atBottom) assert.equal(started.top, before.top, 'starting work preserves the reading place');
    else assert.ok(started.gap <= 2, 'starting work keeps the newest message in view');
    f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-a', turn: { id: 't19', status: 'completed' } } });
    await page.locator('.composer-working .turn-working').waitFor({ state: 'detached' });
    await page.waitForTimeout(300);
    await checkToggle(false);
    const ended = await geometry();
    if (atBottom) await checkClearance();
    assert.equal(ended.height, before.height, 'ending work does not resize the transcript');
    assert.equal(ended.composer, before.composer, 'ending work does not move the composer');
    if (!atBottom) assert.equal(ended.top, before.top, 'ending work preserves the reading place');
    else assert.ok(ended.gap <= 2, 'ending work keeps the newest message in view');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a short finished answer sits as close to the composer as a saved reply', async () => {
  const f = await fixture({ width: 960, height: 900 });
  try {
    await f.open('chat-a');
    const page = f.page as unknown as Page;
    const composer = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
    const clearance = () => page.locator('.chat-content [data-reply-end] .message-actions').last().evaluate(row =>
      document.querySelector('.composer')!.getBoundingClientRect().top - row.getBoundingClientRect().bottom);
    const saved = await clearance();
    await composer.fill('Compare the two titles.');
    await composer.press('Enter');
    await page.locator('.turn[data-working]').waitFor();
    const ids = { threadId: 'chat-a', turnId: 't-new' };
    const item = { id: 'answer', type: 'agentMessage', text: 'They match.' };
    f.emit('message', { method: 'item/completed', params: { ...ids, item } });
    f.emit('message', { method: 'turn/completed', params: {
      threadId: ids.threadId, turn: { id: ids.turnId, status: 'completed' },
    } });
    await page.locator('[data-reply-end]').filter({ hasText: item.text }).waitFor();
    await composer.fill('What about the highlights?');
    const finished = await clearance();
    assert.ok(Math.abs(finished - saved) <= 1, `saved and just-finished reply gaps: ${saved}px and ${finished}px`);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

for (const [count, colorScheme] of [[1, 'light'], [12, 'dark']] as const) {
  test(`elapsed time stays clear of ${count} background processes in a narrow chat`, async () => {
    const start = Date.UTC(2026, 0, 1);
    const jobs = Array.from({ length: count }, (_, i) => ({
      itemId: `job-${i}`, processId: String(i), cwd: '/work', command: `watch file-${i}`,
    }));
    const f = await fixture({
      running: true, colorScheme, chat: [['t4', 'Watch files', 'Watching files.', [], start]],
      routes: { '/api/threads/chat-a/background-processes': () => ({ data: jobs, nextCursor: null }) },
    });
    try {
      const page = f.page as unknown as Page;
      await page.clock.setFixedTime(start + 59_000);
      await f.open('chat-a');
      await page.setViewportSize({ width: 350, height: 750 });
      const summary = page.locator('.background-processes > summary');
      await summary.waitFor();
      const timer = page.locator('.composer-working .live-timer');
      for (const [seconds, text] of [[59, '59s'], [654, '10m 54s'], [3600, '1h 0m 0s']] as const) {
        await page.clock.setFixedTime(start + seconds * 1000);
        await timer.filter({ hasText: text }).waitFor();
        const time = await timer.boundingBox(), control = await summary.boundingBox();
        assert.ok(time && control && time.x + time.width + 8 <= control.x, `${text} has room before the disclosure`);
      }
      await summary.press('Enter');
      await page.getByText('watch file-0', { exact: true }).waitFor();
      const panel = await page.locator('.background-processes').boundingBox(), time = await timer.boundingBox();
      assert.ok(panel && time && panel.y + panel.height <= time.y, 'opening logs keeps the timer visible');
      await summary.click();
      await page.getByText('watch file-0', { exact: true }).waitFor({ state: 'hidden' });
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  });
}

test('the last prompt keeps its actions clear of Working and the interrupted-turn notice', async () => {
  const thread = { id: 'chat-a', name: 'Pending reply', cwd: '/tmp/parity-fixture', status: { type: 'active' } };
  const f = await fixture({
    width: 800, height: 700, running: true,
    routes: { '/api/threads/chat-a': () => ({ thread, nextCursor: null, data: [
      { turnId: 't4', item: { id: 'pending', type: 'userMessage', content: [{ type: 'text', text: 'Please continue. '.repeat(11) }] } },
      { turnId: 't3', item: { id: 'previous', type: 'agentMessage', text: 'An earlier reply. '.repeat(400) } },
    ] }) },
  });
  try {
    const page = f.page as unknown as Page;
    await page.locator('.thread-row[data-thread-id="chat-a"] .thread-link').click();
    const actions = page.locator('.user-turn .message-actions');
    await actions.getByRole('button', { name: 'More message actions' }).waitFor();
    await page.locator('.composer-working .turn-working').waitFor();
    const distance = (selector: string) => actions.evaluate((row, next) => {
      const after = document.querySelector(next)!.getBoundingClientRect();
      return after.top - row.getBoundingClientRect().bottom;
    }, selector);
    const scroll = page.locator('.chat-scroll');
    const gap = () => scroll.evaluate(s => s.scrollHeight - s.clientHeight - s.scrollTop);
    for (const width of [985, 910, 840, 800]) {
      await page.setViewportSize({ width, height: 700 });
      await page.waitForFunction(() => {
        const s = document.querySelector('.chat-scroll')!;
        return s.scrollHeight - s.clientHeight - s.scrollTop <= 1;
      });
    }
    const working = await distance('.composer-working .turn-working');
    assert.ok(working >= 8 && working <= 24, `the actions stay close to and clear of Working (${working}px)`);
    await scroll.evaluate(s => { s.scrollTop -= 150; });
    await page.waitForFunction(() => {
      const s = document.querySelector('.chat-scroll')!;
      return s.scrollHeight - s.clientHeight - s.scrollTop > 100;
    });
    await page.setViewportSize({ width: 790, height: 700 });
    await page.waitForTimeout(100);
    assert.ok(await gap() > 50, 'resizing while reading leaves the reader above the bottom');
    await scroll.evaluate(s => { s.scrollTop = s.scrollHeight; });
    f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-a', turn: { id: 't4', status: 'interrupted' } } });
    await page.locator('.turn-stopped').waitFor();
    const within = await actions.evaluate(row =>
      row.getBoundingClientRect().top - row.closest('.user-turn')!.querySelector('.message.user')!.getBoundingClientRect().bottom);
    const stopped = await distance('.turn-stopped');
    assert.equal(within, gapsPx.actions, 'actions stay with their prompt');
    assert.equal(stopped, gapsPx.speaker, 'the stopped notice follows the same gap as a reply');
    assert.ok(stopped > within, 'the interrupted status is visually separate from the prompt');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('the last collapsed command group keeps the same clearance above Working while typing', async () => {
  const thread = { id: 'chat-a', name: 'Running', cwd: '/tmp/parity-fixture', status: { type: 'active' } };
  const f = await fixture({
    width: 1100, height: 700, running: true,
    routes: { '/api/threads/chat-a': () => ({ thread, nextCursor: null, data: [
      ...[3, 2, 1].map(n => ({ turnId: 't4', item: {
        id: 'cmd' + n, type: 'commandExecution', command: 'echo ' + n, status: 'completed', exitCode: 0,
      } })),
      { turnId: 't4', item: { id: 'pending', type: 'userMessage', content: [{ type: 'text', text: 'Read this.' }] } },
      { turnId: 't3', item: { id: 'previous', type: 'agentMessage', text: 'An earlier reply. '.repeat(400) } },
    ] }) },
  });
  try {
    const page = f.page as unknown as Page;
    await page.locator('.thread-row[data-thread-id="chat-a"] .thread-link').click();
    const summary = page.locator('.activity-group > summary').last();
    await summary.waitFor();
    await page.locator('.composer-working .turn-working').waitFor();
    for (const draft of ['', 'A long draft. '.repeat(35), 'Short draft']) {
      await page.locator('.composer textarea').fill(draft);
      await page.locator('.chat-scroll').evaluate(scroll => { scroll.scrollTop = scroll.scrollHeight; });
      const gap = await summary.evaluate(row =>
        document.querySelector('.composer-working .turn-working')!.getBoundingClientRect().top - row.getBoundingClientRect().bottom);
      assert.ok(gap >= 3 && gap <= 12, 'clearance above Working: ' + gap);
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
