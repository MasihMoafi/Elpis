const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, THREADS } = require('./parity-fixture.cts');
const { apply } = require('../lib/attention-state.cts');
const visibility = (page: import('playwright-core').Page, visible: boolean, focused = visible) => page.evaluate((value: { visible: boolean; focused: boolean }) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: value.visible ? 'visible' : 'hidden' });
  Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => value.focused });
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event(value.focused ? 'focus' : 'blur'));
}, { visible, focused });

test('a chat dot toggles without navigation and revisiting the visible chat reads it', async () => {
  const f = await fixture(), { page } = f;
  try {
    await f.open('chat-a');
    const row = (id: string) => page.locator(`aside.sidebar .thread-row[data-thread-id="${id}"]`).first();
    const hollow = (id: string) => row(id).getByRole('button', { name: /Mark as unread$/ });
    const filled = (id: string) => row(id).getByRole('button', { name: /Mark as read$/ });
    await hollow('chat-b').click();
    await filled('chat-b').waitFor();
    assert.equal(await f.shown(), 'chat-a');
    await filled('chat-b').press('Space');
    await hollow('chat-b').waitFor();
    assert.equal(await f.shown(), 'chat-a');
    f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-a',
      turn: { id: 't4', status: 'interrupted', items: [] } } });
    await page.locator('.turn-stopped').filter({ hasText: 'Stopped.' }).waitFor();
    await page.getByText('All green.', { exact: true }).waitFor();
    await hollow('chat-a').press('Enter');
    await filled('chat-a').waitFor();
    await visibility(page, false);
    await visibility(page, true);
    await filled('chat-a').waitFor();
    await row('chat-a').locator('.thread-link').click();
    await hollow('chat-a').waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('reselecting a stale current chat fetches its missing final reply without losing the draft', async () => {
  const f = await fixture(), { page } = f;
  try {
    await f.open('chat-a');
    await page.getByText('All green.', { exact: true }).waitFor();
    await f.composer.fill('Keep this draft');
    f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-a',
      turn: { id: 'later', status: 'completed', items: [] } } });
    const row = page.locator('aside.sidebar .thread-row[data-thread-id="chat-a"]').first();
    await row.locator('.thread-dot[data-state="unread"]').waitFor();
    f.turns.push(['later', 'Continue', 'Now visible']);
    await row.locator('.thread-link').click();
    await page.getByText('Now visible', { exact: true }).waitFor();
    await row.locator('.thread-dot[data-state="idle"]').waitFor();
    assert.equal(await f.composer.inputValue(), 'Keep this draft');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('standalone compaction is silent, but a reply after automatic compaction still needs attention', async () => {
  const f = await fixture(), { page } = f;
  const state = () => page.evaluate(() => JSON.parse(localStorage.getItem('elpis-chat-attention-v1') || '{}').chats?.['chat-a']);
  const compact = (id: string, reply = false) => {
    const send = (method: string, params: object) => f.emit('message', { method, params: { threadId: 'chat-a', ...params } });
    send('turn/started', { turn: { id, status: 'inProgress', items: [] } });
    send('item/completed', { turnId: id, item: { id: 'summary-' + id, type: 'contextCompaction' } });
    if (reply) send('item/completed', { turnId: id, item: { id: 'reply-' + id, type: 'agentMessage', text: 'Answer after compaction' } });
    send('turn/completed', { turn: { id, status: 'completed', items: [] } });
  };
  try {
    await f.open('chat-a');
    const dot = page.locator('.thread-row.active .thread-dot').first();
    await dot.click();
    await visibility(page, false);
    compact('silent');
    compact('mixed', true);
    await page.getByText('Answer after compaction', { exact: true }).waitFor();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('elpis-chat-attention-v1') || '{}').chats?.['chat-a']?.replies?.mixed === false);
    const saved = await state();
    assert.equal(saved.replies.silent, undefined);
    assert.equal(saved.manual, true);
    await visibility(page, true);
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('elpis-chat-attention-v1') || '{}').chats?.['chat-a']?.replies?.mixed === true);
    assert.equal((await state()).manual, true);
    await dot.click();
    await page.locator('.thread-row.active .thread-dot[data-state="idle"]').waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('background replies remain unread until their own visible chat regains focus', async () => {
  const f = await fixture(), { page } = f;
  try {
    await f.open('chat-a');
    await visibility(page, false);
    const finish = (threadId: string, id: string) => {
      f.emit('message', { method: 'item/completed', params: { threadId, turnId: id,
        item: { id: `reply-${id}`, type: 'agentMessage', text: `Reply ${id}` } } });
      f.emit('message', { method: 'turn/completed', params: { threadId, turn: { id, status: 'completed', items: [] } } });
    };
    finish('chat-a', 'hidden-a');
    finish('chat-b', 'hidden-b');
    const unread = () => page.evaluate(() => JSON.parse(localStorage.getItem('elpis-chat-attention-v1') || '{}').unread || []);
    await page.waitForFunction(() => {
      const ids = JSON.parse(localStorage.getItem('elpis-chat-attention-v1') || '{}').unread || [];
      return ids.includes('chat-b');
    }, undefined, { timeout: 3000 });
    assert.ok((await unread()).includes('chat-a'), 'the selected chat completed while hidden and stays unread');
    f.emit('message', { method: 'turn/started', params: { threadId: 'chat-b', turn: { id: 'next', status: 'inProgress', items: [] } } });
    await page.waitForTimeout(100);
    assert.ok((await unread()).includes('chat-b'), 'starting another turn does not mark the earlier reply read');
    await visibility(page, true);
    await page.waitForFunction(() => {
      const ids = JSON.parse(localStorage.getItem('elpis-chat-attention-v1') || '{}').unread || [];
      return !ids.includes('chat-a') && ids.includes('chat-b');
    });
    assert.deepEqual(await unread(), ['chat-b']);
    await visibility(page, true, false);
    finish('chat-a', 'unfocused-a');
    await page.waitForFunction(() => (JSON.parse(localStorage.getItem('elpis-chat-attention-v1') || '{}').unread || []).includes('chat-a'));
    await visibility(page, true, true);
    await page.waitForFunction(() => !(JSON.parse(localStorage.getItem('elpis-chat-attention-v1') || '{}').unread || []).includes('chat-a'));
    await page.locator('.thread-row[data-thread-id="chat-a"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Mark as unread/ }).click();
    await page.waitForFunction(() => (JSON.parse(localStorage.getItem('elpis-chat-attention-v1') || '{}').unread || []).includes('chat-a'));
    await visibility(page, false);
    finish('chat-a', 'manual-unread');
    await page.waitForTimeout(100);
    await visibility(page, true);
    await page.waitForTimeout(100);
    assert.ok((await unread()).includes('chat-a'), 'manual unread is retained on refocus');
    await f.open('chat-b');
    await f.open('chat-a');
    await page.waitForFunction(() => !(JSON.parse(localStorage.getItem('elpis-chat-attention-v1') || '{}').unread || []).includes('chat-a'));
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('opening a Love Spot chat reads the displayed board answer without clearing a newer reply from another window', async () => {
  const thread = { ...THREADS[0], id: 'love-chat', name: 'Love Spot' };
  const key = 'elpis-chat-attention-v1';
  const complete = (turn: string) => ({ kind: 'complete', id: thread.id, turn, read: false, plan: false });
  const first = apply(null, complete('board'));
  const later = apply(first, complete('chat'));
  const f = await fixture({
    threads: [...THREADS, thread], storage: { [key]: first },
    loveScene: { elements: [{ id: 'love-face-board', type: 'image', customData: { boardAnswerThread: thread.id } }],
      files: {}, appState: {}, page: { name: 'Current page', session: 'fixture-page' } },
    routes: { '/api/threads/love-chat': () => ({ thread, nextCursor: null,
      data: [{ turnId: 'board', item: { id: 'answer', type: 'agentMessage', text: 'On the board' } }] }) },
  }), { page } = f;
  try {
    const board = page.locator('.nav-list .love-unread');
    const chat = page.locator('aside [data-thread-id="love-chat"] .thread-dot[data-state="unread"]');
    await board.waitFor();
    // The other window has committed its completion, but its storage event has not arrived here yet.
    await page.evaluate((value: string) => localStorage.setItem('elpis-chat-attention-v1', value), later);
    await f.open(thread.id);
    await page.getByText('On the board', { exact: true }).waitFor();
    await board.waitFor({ state: 'detached' });
    await chat.waitFor();
    await page.reload();
    await chat.waitFor();
    await f.open(thread.id);
    await page.getByText('On the board', { exact: true }).waitFor();
    assert.equal(await board.count(), 0);
    f.emit('message', { method: 'item/completed', params: { threadId: thread.id, turnId: 'chat',
      item: { id: 'new-answer', type: 'agentMessage', text: 'Just arrived' } } });
    await page.getByText('Just arrived', { exact: true }).waitFor();
    await chat.waitFor({ state: 'detached' });
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a hidden Love Spot board retains its reply until the board is visible again', async () => {
  const matilda = { ...THREADS[0], id: 'matilda-chat', name: 'Love Spot', preview: 'Love Spot' };
  const loveScene = {
    elements: [{ id: 'love-face-hidden-love', type: 'image', customData: { boardAnswerThread: matilda.id } }],
    files: {}, appState: {}, page: { name: 'Current page', session: 'fixture-page' },
  };
  const f = await fixture({ threads: [...THREADS, matilda], loveScene }), { page } = f;
  try {
    await page.locator('aside.sidebar nav[aria-label="Workspace"]').getByRole('button', { name: 'Love Spot', exact: true }).click();
    await page.locator('section.love-spot').waitFor();
    await visibility(page, false);
    f.emit('message', { method: 'turn/completed', params: { threadId: 'matilda-chat', turn: { id: 'hidden-love', status: 'completed', items: [] } } });
    await page.waitForFunction(() => (JSON.parse(localStorage.getItem('elpis-chat-attention-v1') || '{}').unread || []).includes('matilda-chat'));
    await visibility(page, true);
    await page.waitForFunction(() => !(JSON.parse(localStorage.getItem('elpis-chat-attention-v1') || '{}').unread || []).includes('matilda-chat'));
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('failed, slow and stale history loads retain unread until the matching reply is displayed', async () => {
  let mode: 'fail' | 'slow' = 'fail', turn = 'reply-one', release: (() => void) | undefined;
  let gate = Promise.resolve();
  const hold = () => { gate = new Promise<void>(resolve => { release = resolve; }); };
  const initial = apply(null, { kind: 'unread', id: 'chat-b' });
  const f = await fixture({ storage: { 'elpis-chat-attention-v1': initial }, routes: {
    '/api/threads/chat-b': async () => {
      if (mode === 'fail') return { __http: 500, error: 'History unavailable' };
      const current = turn;
      await gate;
      return { thread: THREADS[1], data: [{ turnId: current,
        item: { id: `answer-${current}`, type: 'agentMessage', text: `Displayed ${current}` } }], nextCursor: null };
    },
  } }), { page } = f;
  const finish = (id: string) => f.emit('message', { method: 'turn/completed',
    params: { threadId: 'chat-b', turn: { id, status: 'completed', items: [] } } });
  const unread = () => page.evaluate(() => JSON.parse(localStorage.getItem('elpis-chat-attention-v1') || '{}').unread || []);
  try {
    await f.open('chat-a');
    finish('reply-one');
    await page.waitForFunction(() => (JSON.parse(localStorage.getItem('elpis-chat-attention-v1') || '{}').unread || []).includes('chat-b'));
    await f.open('chat-b');
    await page.getByText(/History unavailable/).waitFor();
    assert.ok((await unread()).includes('chat-b'), 'failed history did not mark the chat read');
    await f.open('chat-a');
    mode = 'slow'; hold();
    await f.open('chat-b');
    assert.ok((await unread()).includes('chat-b'), 'an unfinished load did not mark it read');
    release?.();
    await page.getByText('Displayed reply-one', { exact: true }).waitFor();
    await page.waitForFunction(() => !(JSON.parse(localStorage.getItem('elpis-chat-attention-v1') || '{}').unread || []).includes('chat-b'));

    f.emit('message', { method: 'item/completed', params: { threadId: 'chat-b', turnId: 'reply-two',
      item: { id: 'progress-two', type: 'agentMessage', phase: 'commentary', text: 'Still working' } } });
    await page.getByText('Still working', { exact: true }).waitFor();
    await f.open('chat-a');
    turn = 'reply-two'; finish(turn); hold();
    await page.waitForFunction(() => (JSON.parse(localStorage.getItem('elpis-chat-attention-v1') || '{}').unread || []).includes('chat-b'));
    await f.open('chat-b');
    await page.getByText('Displayed reply-one', { exact: true }).waitFor();
    assert.ok((await unread()).includes('chat-b'), 'older cached text cannot clear a newer reply');
    await f.open('chat-c');
    release?.();
    await page.waitForTimeout(150);
    assert.ok((await unread()).includes('chat-b'), 'a stale response after switching cannot mark it read');
    assert.deepEqual(f.errors, []);
  } finally { release?.(); await f.close(); }
});

test('a newly created chat reads its first reply when that reply appears', async () => {
  const created = { ...THREADS[0], id: 'fresh-chat', name: 'Fresh chat' };
  let started = false;
  const f = await fixture({ routes: {
    '/api/threads': (body: unknown, url: URL) => body ? (started = true, { thread: created }) :
      { data: url.searchParams.has('ancestorThreadId') ? [] : [...THREADS, ...(started ? [created] : [])], nextCursor: null },
    '/api/threads/fresh-chat/turns': () => ({ turn: { id: 'fresh-turn' } }),
  } }), { page } = f;
  try {
    await f.composer.fill('Start a new chat');
    const sent = page.waitForResponse((response: { url(): string }) => response.url().endsWith('/fresh-chat/turns'));
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await sent;
    f.emit('message', { method: 'item/completed', params: { threadId: 'fresh-chat', turnId: 'fresh-turn',
      item: { id: 'fresh-answer', type: 'agentMessage', text: 'Fresh answer' } } });
    f.emit('message', { method: 'turn/completed', params: { threadId: 'fresh-chat',
      turn: { id: 'fresh-turn', status: 'completed', items: [] } } });
    await page.getByText('Fresh answer', { exact: true }).waitFor();
    await page.waitForFunction(() => {
      const value = JSON.parse(localStorage.getItem('elpis-chat-attention-v1') || '{}');
      return value.chats?.['fresh-chat']?.replies?.['fresh-turn'] === true;
    });
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
