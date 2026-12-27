const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fixture } = require('./parity-fixture.cts');
const { scrollToLoadEarlier } = require('./controls.cts');

type WorkItem = { id: string; type: string; command?: string; status?: string };
type ChatTurn = [string, string, string, WorkItem[]?];

test('a sidebar switch holds a short reply in place while the start of its turn loads', async () => {
  const earlier = Promise.withResolvers<void>();
  const thread = { id: 'chat-a', name: 'History', cwd: '/history' };
  const time = 1700000000000;
  const chat: ChatTurn[] = [['last', 'Last prompt', 'Final reply']];
  const f = await fixture({ chat, height: 900, routes: {
    '/api/threads/chat-a': async (_: unknown, url: URL) => {
      if (!url.searchParams.has('cursor')) return { thread, data: [
        { turnId: 'last', startedAtMs: time + 900000, item: { id: 'answer', type: 'agentMessage', text: 'Final reply' } },
        { turnId: 'last', startedAtMs: time + 420000, item: { id: 'work', type: 'commandExecution', command: 'pwd', status: 'completed' } },
      ], nextCursor: 'earlier' };
      await earlier.promise;
      return { thread, data: [
        { turnId: 'last', startedAtMs: time, item: { id: 'prompt', type: 'userMessage', content: [{ type: 'text', text: 'Last prompt' }] } },
        ...Array.from({ length: 9 }, (_, i) => ({ turnId: 'old-' + i, item: { id: 'user-' + i, type: 'userMessage',
          content: [{ type: 'text', text: 'Older question ' + i }] } })),
      ], nextCursor: null };
    },
  } });
  try {
    await f.open('chat-b');
    await f.open('chat-a');
    await f.page.locator('.load-earlier-messages[data-loading]').waitFor();
    const reply = f.page.getByText('Final reply', { exact: true });
    const position = () => reply.evaluate((node: HTMLElement) => node.getBoundingClientRect().bottom);
    const before = await position();
    assert.doesNotMatch(await f.page.locator('.worked-for > summary').innerText(), /Worked for/);
    await f.composer.fill('Unsent draft');
    await reply.evaluate((node: HTMLElement) => window.getSelection()?.selectAllChildren(node));
    earlier.resolve();
    await f.page.getByText('Worked for 15m 0s', { exact: true }).waitFor();
    const after = await position();
    assert.ok(Math.abs(after - before) <= 1, `Reply moved from ${before} to ${after}`);
    assert.equal(await f.composer.inputValue(), 'Unsent draft');
    assert.equal(await f.page.evaluate(() => window.getSelection()?.toString().trim()), 'Final reply');
    assert.deepEqual(f.errors, []);
  } finally { earlier.resolve(); await f.close(); }
});

for (const colorScheme of ['light']) {
  test(`earlier messages remain reachable across compaction and a refused page · ${colorScheme}`, async () => {
    const chat: ChatTurn[] = Array.from({ length: 26 }, (_, index) => [`t${index}`, `History prompt ${index}`, `History reply ${index}`]);
    chat[12] = ['t12', '/compact', '', [{ id: 'compact', type: 'commandExecution', command: 'Compact conversation', status: 'completed' }]];
    chat[15] = ['t15', '/compact keep the code', 'Compaction failed: try again.', [{ id: 'failed-compact', type: 'commandExecution', command: 'Compact conversation', status: 'failed' }]];
    const automaticTurn = chat[19];
    if (!automaticTurn) throw new Error('Missing automatic compaction turn');
    automaticTurn[3] = [{ id: 'automatic-compact', type: 'contextCompaction' }];
    const entries = chat.flatMap(([turnId, prompt, reply, work = []], index) => [
      { turnId, item: { id: `u-${turnId}`, type: 'userMessage', content: [{ type: 'text', text: prompt }] } },
      ...work.map(item => ({ turnId, item })),
      ...(reply ? [{ turnId, item: { id: `a-${turnId}`, type: 'agentMessage', text: reply } }] : []),
    ].map((entry, position) => ({ ...entry, startedAtMs: 1700000000000 + index * 10000 + position, completedAtMs: 1700000000000 + index * 10000 + position + 1 })));
    let rejectNext = true;
    const reads: number[] = [];
    // Keep the first four exchanges scrollable so this case exercises a reader
    // deliberately moving up. A first page that fits is covered separately below.
    const f = await fixture({ desktop: true, width: 1440, height: 800, colorScheme, chat, routes: {
      '/api/threads/chat-a': (_body: unknown, url: URL) => {
        const cursor = Number(url.searchParams.get('cursor') ?? 0);
        reads.push(cursor);
        if (cursor && rejectNext) { rejectNext = false; return { __http: 503, error: 'Earlier page temporarily unavailable' }; }
        const data = [...entries].reverse().slice(cursor, cursor + 8);
        return { thread: { id: 'chat-a', name: 'History', cwd: '/history', model: 'claude/opus' }, data, nextCursor: cursor + data.length < entries.length ? String(cursor + data.length) : null };
      },
    } });
    try {
      await f.open('chat-a');
      await f.page.locator('.prompt-rail[data-indexed="true"]').waitFor();
      // 31 Oct: history loads as the chat scrolls to its top; there is no button.
      const earlier = f.page.locator('.load-earlier-messages');
      await earlier.waitFor({ state: 'attached' });
      assert.equal(await f.page.getByRole('button', { name: /load earlier/i }).count(), 0, 'no button for earlier messages');
      if (process.env.ELPIS_HISTORY_SPACING_SHOTS) {
        await fs.mkdir(process.env.ELPIS_HISTORY_SPACING_SHOTS, { recursive: true });
        await earlier.scrollIntoViewIfNeeded();
        await f.page.screenshot({ path: path.join(process.env.ELPIS_HISTORY_SPACING_SHOTS, `history-spacing-${colorScheme}.png`) });
      }
      assert.equal(await f.page.getByText('History prompt 0', { exact: true }).count(), 0, 'opening shows only the latest page');
      const latest = await f.page.locator('.message.user').allTextContents();
      assert.equal(reads.includes(8), false, 'before scrolling there is no request for an older page');
      await scrollToLoadEarlier(f.page);
      await f.page.getByText('Earlier page temporarily unavailable', { exact: true }).waitFor();
      assert.deepEqual(await f.page.locator('.message.user').allTextContents(), latest, 'a refused page preserves loaded messages');
      await f.page.waitForTimeout(400);
      assert.deepEqual(await f.page.locator('.message.user').allTextContents(), latest, 'a refused page is not asked for again and again');
      await f.page.getByRole('button', { name: 'Dismiss error', exact: true }).click();
      // specs/chat-scrolling.md C3: loading an earlier page keeps the message under the reader where it was. Its place is
      // recorded every frame; the last frame before the new messages arrived is compared with the settled place after.
      const anchorText = ((await f.page.locator('.message.user').first().textContent()) ?? '').trim();
      const shownBefore = await f.page.locator('.message.user').count();
      await f.page.evaluate((text: string) => {
        const w = window as unknown as { __c3: [number, number][] };
        w.__c3 = [];
        const tick = () => {
          const target = [...document.querySelectorAll('.message.user')].find(e => (e.textContent ?? '').trim() === text);
          if (target) w.__c3.push([document.querySelectorAll('.message.user').length, target.getBoundingClientRect().top]);
          if (w.__c3.length < 400) requestAnimationFrame(tick);
        };
        tick();
      }, anchorText);
      await f.page.locator('.chat-scroll').evaluate((node: HTMLElement) => { node.scrollTop = 0; });
      await f.page.waitForFunction((n: number) => document.querySelectorAll('.message.user').length > n, shownBefore);
      await f.page.waitForTimeout(500);
      const frames: [number, number][] = await f.page.evaluate(() => (window as unknown as { __c3: [number, number][] }).__c3);
      const before = frames.filter(([count]) => count === shownBefore).at(-1)?.[1] ?? NaN, after = frames.at(-1)?.[1] ?? NaN;
      assert.ok(Math.abs(after - before) <= 1, `C3: the reader's message stays put (${before} -> ${after})`);
      for (let page = 0; page < 6 && await earlier.count(); page++) await scrollToLoadEarlier(f.page);
      assert.equal(await earlier.count(), 0, 'loading stops only at the first page');
      assert.equal(await f.page.getByText('History prompt 0', { exact: true }).isVisible(), true);
      assert.deepEqual((await f.page.locator('.message.user').allTextContents()).map((text: string) => text.trim()), chat.filter((_, index) => index !== 12).map(turn => turn[1]));
      const markers = f.page.locator('.context-event').filter({ hasText: 'Compacted the context' });
      assert.equal(await markers.count(), 2);
      for (const marker of await markers.all()) assert.equal(await marker.isVisible(), true, 'manual and automatic compactions stay outside collapsed activity');
      assert.equal(await f.page.locator('.message.user').filter({ hasText: '/compact' }).count(), 1, 'a failed compact keeps its prompt and failure, rather than reporting success');
      assert.equal(reads.filter(cursor => cursor === 8).length, 2, 'retry starts at the failed cursor');
      await f.page.locator('.chat-scroll').evaluate((element: HTMLElement) => { element.scrollTop = 0; });
      await f.page.getByText('History prompt 0', { exact: true }).scrollIntoViewIfNeeded();
      await f.page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const shots = path.join(process.env.HOME, '.cache/elpis-shots');
      await fs.mkdir(shots, { recursive: true });
      await f.page.screenshot({ path: path.join(shots, `history-paging-${colorScheme}.png`) });
      await markers.first().scrollIntoViewIfNeeded();
      await f.page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await f.page.screenshot({ path: path.join(shots, `history-compact-${colorScheme}.png`) });
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  });

  test('a short first page fills upward once and holds a refused page until dismissal', async () => {
    const chat: ChatTurn[] = Array.from({ length: 14 }, (_, i) => [`t${i}`, `Question ${i}`, `Reply ${i}`]);
    const entries = chat.flatMap(([turnId, prompt, reply]) => [
      { turnId, item: { id: 'u-' + turnId, type: 'userMessage', content: [{ type: 'text', text: prompt }] } },
      { turnId, item: { id: 'a-' + turnId, type: 'agentMessage', text: reply } },
    ]).reverse();
    const thread = { id: 'chat-a', name: 'History', cwd: '/history', model: 'claude/opus' };
    let older = 0;
    // Keep all three turns and the earlier-page marker in view with the roomier message spacing.
    const f = await fixture({ width: 1440, height: 1080, chat, routes: {
      '/api/threads/chat-a': async (_: unknown, url: URL) => {
        if (!url.searchParams.has('cursor')) return { thread, data: entries.slice(0, 6), nextCursor: '6' };
        if (++older === 1) {
          await new Promise(resolve => setTimeout(resolve, 200));
          return { __http: 503, error: 'First page refused' };
        }
        return { thread, data: entries.slice(6), nextCursor: null };
      },
    } });
    try {
      await f.open('chat-a');
      await f.page.getByText('First page refused', { exact: true }).waitFor();
      await f.page.waitForTimeout(300);
      assert.equal(older, 1);
      assert.equal(await f.page.locator('.message.user').count(), 3);
      await f.page.getByRole('button', { name: 'Dismiss error', exact: true }).click();
      await f.page.getByText('Question 2', { exact: true }).waitFor({ state: 'attached' });
      assert.equal(older, 2);
      await f.page.waitForFunction(() => {
        const s = document.querySelector('.chat-scroll');
        return s && s.scrollHeight - s.scrollTop - s.clientHeight <= 2;
      });
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  });
}

for (const colorScheme of ['light']) {
  test(`a chat whose earliest part is missing says so where its history begins · ${colorScheme}`, async () => {
    // His rust-obsidian chat (24 Oct): the engine opens what remains and marks every page (earliestHistoryMissing).
    const chat = Array.from({ length: 12 }, (_, index) => [`t${index}`, `Remaining prompt ${index}`, `Remaining reply ${index}`]);
    const entries = chat.flatMap(([turnId, prompt, reply]) => [
      { turnId, item: { id: `u-${turnId}`, type: 'userMessage', content: [{ type: 'text', text: prompt }] } },
      { turnId, item: { id: `a-${turnId}`, type: 'agentMessage', text: reply } },
    ]);
    const page = (id: string, missing: boolean) => (_body: unknown, url: URL) => {
      const cursor = Number(url.searchParams.get('cursor') ?? 0), data = [...entries].reverse().slice(cursor, cursor + 10);
      return { thread: { id, name: id, cwd: '/history', model: 'gpt-5.5' }, data, nextCursor: cursor + data.length < entries.length ? String(cursor + data.length) : null, ...(missing ? { earliestHistoryMissing: true } : {}) };
    };
    const f = await fixture({ desktop: true, width: 1440, height: 900, colorScheme, chat, routes: { '/api/threads/chat-a': page('chat-a', true) } });
    try {
      await f.open('chat-a');
      const note = f.page.getByRole('note').filter({ hasText: 'The earliest part of this chat is missing' });
      const earlier = f.page.locator('.load-earlier-messages');
      await earlier.waitFor({ state: 'attached' });
      assert.equal(await note.count(), 0, 'not before the start of what remains is shown');
      for (let page = 0; page < 10 && await earlier.count(); page++) await scrollToLoadEarlier(f.page);
      await note.waitFor();
      assert.equal(await note.count(), 1);
      const [noteTop, firstTop] = await Promise.all([note.boundingBox(), f.page.getByText('Remaining prompt 0', { exact: true }).boundingBox()]);
      assert.ok(noteTop.y < firstTop.y, 'the note sits above the first message that remains');
      await note.scrollIntoViewIfNeeded();
      const shots = path.join(process.env.HOME, '.cache/elpis-shots');
      await fs.mkdir(shots, { recursive: true });
      await f.page.screenshot({ path: path.join(shots, `history-missing-earlier-${colorScheme}.png`) });
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  });
}

test('missing source exposes retained messages or an unavailable notice without a composer or Continue', async () => {
  for (const recovered of [true, false]) {
    const reason = recovered
      ? 'This chat’s source file is missing. Retained messages are read-only and may have gaps, including recent messages. Restore the source file to continue this chat.'
      : 'This chat’s source file is missing, and its retained messages could not be recovered. Restore the source file to read or continue this chat.';
    const f = await fixture({ routes: {
      '/api/threads/chat-b': () => ({
        thread: { id: 'chat-b', name: 'Missing source', cwd: '/history', status: { type: 'notLoaded' },
          desktopAccess: { writable: false, mode: 'unavailable', canContinue: false, reason } },
        data: recovered ? [{ turnId: 'retained', item: { id: 'saved', type: 'agentMessage', text: 'Retained evidence' } }] : [],
        nextCursor: null, earliestHistoryMissing: true,
      }),
    } });
    try {
      await f.open('chat-b');
      await f.page.getByText(reason, { exact: true }).waitFor();
      assert.equal(await f.composer.count(), 0);
      assert.equal(await f.page.getByRole('button', { name: 'Continue here', exact: true }).count(), 0);
      assert.equal(await f.page.getByText('Retained evidence', { exact: true }).count(), recovered ? 1 : 0);
      await f.page.getByRole('note').filter({ hasText: recovered ? 'Messages may be missing anywhere' : 'no retained messages could be loaded' }).waitFor();
      assert.equal(await f.page.getByRole('heading', { name: 'This conversation has no messages yet.', exact: true }).count(), 0);
      assert.equal(await f.page.getByRole('heading', { name: 'This chat’s messages are unavailable.', exact: true }).count(), recovered ? 0 : 1);
      assert.equal(f.requests.some((request: { path: string }) => request.path === '/api/threads/chat-b/resume'), false);
      await f.open('chat-a');
      await f.composer.waitFor();
      assert.equal(await f.page.getByText(reason, { exact: true }).count(), 0);
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  }
});

test('a complete chat shows no missing-history note', async () => {
  const chat = [['t0', 'Whole prompt', 'Whole reply']];
  const entries = [{ turnId: 't0', item: { id: 'u-t0', type: 'userMessage', content: [{ type: 'text', text: 'Whole prompt' }] } }, { turnId: 't0', item: { id: 'a-t0', type: 'agentMessage', text: 'Whole reply' } }];
  const f = await fixture({ desktop: true, width: 1440, height: 900, chat, routes: { '/api/threads/chat-a': () => ({ thread: { id: 'chat-a', name: 'Whole', cwd: '/history', model: 'gpt-5.5' }, data: [...entries].reverse(), nextCursor: null }) } });
  try {
    await f.open('chat-a');
    await f.page.getByText('Whole reply', { exact: true }).waitFor();
    assert.equal(await f.page.getByText('The earliest part of this chat is missing').count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

for (const more of [false, true]) test(`an unanswered question in a split page survives reopening, further history: ${more}`, async () => {
  const thread = { id: 'chat-a', name: 'History', cwd: '/history', model: 'sol' };
  const pageOf = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, index) => {
    const n = first + index;
    return [
      { turnId: 'p' + n, item: { id: 'u' + n, type: 'userMessage', content: [{ type: 'text', text: 'History request ' + n }] } },
      { turnId: 'p' + n, item: { id: 'a' + n, type: 'agentMessage', text: n === 25 ? 'All green.' : 'Reply ' + n + '. ' + 'Some detail. '.repeat(60),
        ...(n === 1 ? { delivery: 'async', phase: 'final_answer', questions: [{ title: 'What should we keep?', options: ['First choice', 'Second choice'] }] } : {}) } },
    ];
  }).flat().reverse();
  const f = await fixture({ width: 1160, height: 660, routes: {
    '/api/threads/chat-a': (_: unknown, url: URL) => {
      const cursor = url.searchParams.get('cursor');
      if (cursor === 'split') return { thread, data: pageOf(1, 15), nextCursor: more ? 'before' : null };
      if (cursor === 'before') return { thread, data: pageOf(0, 0), nextCursor: null };
      return { thread, data: pageOf(16, 25), nextCursor: 'split' };
    },
  } });
  try {
    await f.open('chat-a');
    const messages = f.page.locator('.chat-content .message.user');
    await messages.last().waitFor();
    await scrollToLoadEarlier(f.page);
    assert.equal(await messages.count(), 20);
    await f.open('chat-b');
    await f.open('chat-a');
    await f.page.locator('.chat-content').getByText('History request 6', { exact: true }).waitFor();
    await scrollToLoadEarlier(f.page);
    await f.page.getByRole('radio', { name: 'First choice', exact: true }).waitFor();
    const seen = await messages.allTextContents();
    assert.equal(new Set(seen).size, more ? 26 : 25);
    assert.equal(seen.length, new Set(seen).size);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
