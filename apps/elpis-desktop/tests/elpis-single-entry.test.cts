// SPEC item 87: Elpis has one entry in the sidebar, the navigation's; the router's chat is never a second row among the chats.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');

const chat = (id: string, name: string, extra: object = {}) => ({
  id, name, preview: name, cwd: '/tmp/parity-fixture', model: 'sol', modelProvider: 'openai', status: { type: 'idle' },
  desktopAccess: { writable: true, mode: 'direct' }, ...extra,
});

test('the router chat opens from the Elpis entry and is not a row among the chats', async () => {
  const f = await fixture({
    threads: [chat('elpis', 'Elpis', { motherAgent: true }), chat('chat-a', 'Fix the parser')], readyThreadId: 'chat-a',
  });
  try {
    const { page } = f;
    await page.locator('.startup-splash').waitFor({ state: 'detached' });
    const rows = page.locator('aside.sidebar .thread-row');
    await rows.filter({ hasText: 'Fix the parser' }).waitFor();
    assert.equal(await rows.filter({ hasText: /^Elpis$/ }).count(), 0, 'no Elpis row among the chats');
    assert.equal(await page.locator('aside.sidebar nav[aria-label="Workspace"]').getByRole('button', { name: 'Elpis', exact: true }).count(), 1);
    await page.locator('aside.sidebar nav[aria-label="Workspace"]').getByRole('button', { name: 'Elpis', exact: true }).click();
    await page.getByRole('tab', { name: 'Elpis', exact: true }).waitFor();
    assert.deepEqual(f.errors, []);
  } finally {
    await f.close();
  }
});

// 11 Nov, Masih: "the elpis chat should have a different more attractive look I think so it's different from the rest".
// The Elpis chat is the assistant's own place: a band says what his chats are doing, the page carries a wash of the
// accent, and the message box invites what Elpis is for. An ordinary chat has none of it.
test('the Elpis chat has its own look: a band on what his chats are doing and its own invitation to write', async () => {
  const f = await fixture({
    threads: [
      chat('elpis', 'Elpis', { motherAgent: true }),
      chat('chat-a', 'Fix the parser', { status: { type: 'active', activeFlags: [] } }),
      chat('chat-b', 'Deploy site', { status: { type: 'active', activeFlags: ['waitingOnApproval'] } }),
      chat('chat-c', 'Old notes'),
    ],
    readyThreadId: 'chat-c',
  });
  try {
    const { page } = f;
    await page.locator('.startup-splash').waitFor({ state: 'detached' });
    const band = page.getByRole('status', { name: 'Your chats', exact: true });
    await page.locator('aside.sidebar .thread-row').filter({ hasText: 'Old notes' }).click();
    await page.getByRole('tab', { name: 'Old notes', exact: true }).waitFor();
    assert.equal(await band.count(), 0, 'an ordinary chat has no band');
    assert.equal(await page.locator('main.workspace.elpis-chat').count(), 0);
    // 13 Nov, Masih: "here we shouldn't have the subagents option (in this chat) because they are on by default".
    const chips = () => page.getByRole('group', { name: 'Elpis features', exact: true }).getByRole('button').allInnerTexts();
    await page.getByRole('group', { name: 'Elpis features', exact: true }).getByRole('button', { name: 'Subagents', exact: true }).waitFor();
    assert.deepEqual(await chips(), ['Smart Prune', 'Subagents', 'RAG'], 'an ordinary chat keeps the Subagents switch');
    await page.locator('aside.sidebar nav[aria-label="Workspace"]').getByRole('button', { name: 'Elpis', exact: true }).click();
    await band.waitFor();
    assert.equal((await band.innerText()).replace(/\s+/g, ' ').trim(), 'Elpis 1 needs you · 1 working · 3 chats');
    await page.locator('main.workspace.elpis-chat').waitFor();
    assert.deepEqual(await chips(), ['Smart Prune', 'RAG'], 'the Elpis chat always hands work out: no Subagents switch');
    assert.equal(await page.locator('main textarea').first().getAttribute('placeholder'), 'Ask Elpis about your chats, or hand it a job');
    const wash = await page.locator('main.workspace.elpis-chat .chat-view').evaluate((el: HTMLElement) => getComputedStyle(el).backgroundImage);
    assert.match(wash, /gradient/, 'the page carries a wash of the accent');
    if (process.env.ELPIS_SHOTS) await page.screenshot({ path: `${process.env.ELPIS_SHOTS}/elpis-chat.png` });
    assert.deepEqual(f.errors, []);
  } finally {
    await f.close();
  }
});

// 11 Nov, Masih: "I tried to go back and it didn't work. This is exactly the kind of shadow or silent errors I've
// begged you to solve." Edit in the Elpis chat failed in the bridge. Now Edit sends the message again, and what the
// Elpis chat cannot do (rewind, delete from here, fork, a folder, permissions) is not offered there.
test('in the Elpis chat Edit sends the message again, and what cannot work there is not offered', async () => {
  const sent: { beforeTurnId: string; text: string }[] = [];
  const mine = { turnId: 'router-1', item: { id: 'm1', type: 'userMessage', content: [{ type: 'text', text: 'send it this', text_elements: [] }] }, startedAtMs: 1794009600000 };
  const reply = { turnId: 'router-2', item: { id: 'm2', type: 'agentMessage', text: 'I can only send text.', phase: 'final_answer' }, startedAtMs: 1794009601000 };
  const later = { turnId: 'router-3', item: { id: 'm3', type: 'userMessage', content: [{ type: 'text', text: 'thanks', text_elements: [] }] }, startedAtMs: 1794009602000 };
  const f = await fixture({
    threads: [chat('elpis', 'Elpis', { motherAgent: true }), chat('chat-a', 'Fix the parser')],
    readyThreadId: 'chat-a',
    routes: {
      // The desktop returns the newest first.
      '/api/threads/elpis': () => ({ thread: chat('elpis', 'Elpis', { motherAgent: true }), data: [later, reply, mine], nextCursor: null }),
      '/api/threads/elpis/revert': (body: { beforeTurnId: string; text: string }) => { sent.push(body); return { turn: { id: 'router-4' }, routed: true, kept: true }; },
    },
  });
  try {
    const { page } = f;
    await page.locator('.startup-splash').waitFor({ state: 'detached' });
    await page.locator('aside.sidebar nav[aria-label="Workspace"]').getByRole('button', { name: 'Elpis', exact: true }).click();
    const first = page.locator('main .message.user').filter({ hasText: 'send it this' });
    await first.waitFor();
    await first.click({ button: 'right' });
    const menu = page.getByRole('menu');
    await menu.getByRole('menuitem', { name: /^Edit/ }).waitFor();
    const offered = (await menu.getByRole('menuitem').allInnerTexts()).map((name: string) => name.replace(/\s+/g, ' ').trim());
    assert.ok(!offered.some((name: string) => /Rewind|Delete|Fork/.test(name)), `no rewind, delete or fork: ${offered.join(', ')}`);
    await menu.getByRole('menuitem', { name: /^Edit/ }).click();
    await page.getByText('Sending puts this to Elpis as a new message; the messages above stay.', { exact: true }).waitFor();
    const box = page.getByRole('textbox', { name: 'Edited message', exact: true });
    await box.fill('send the note chat this');
    const form = page.getByRole('form', { name: 'Edit message', exact: true });
    assert.equal(await box.evaluate((field: HTMLTextAreaElement) => field.form?.id), await form.getAttribute('id'));
    await form.getByRole('button', { name: 'Send', exact: true }).click();
    await box.waitFor({ state: 'detached' });
    assert.deepEqual(sent, [{ beforeTurnId: 'router-1', text: 'send the note chat this' }]);
    await page.locator('main .message.user').filter({ hasText: 'thanks' }).waitFor();
    await page.locator('main .message.agent').filter({ hasText: 'I can only send text.' }).waitFor();
    await page.locator('main .message.agent').filter({ hasText: 'I can only send text.' }).click({ button: 'right' });
    const replyMenu = (await page.getByRole('menu').getByRole('menuitem').allInnerTexts()).join(', ');
    assert.ok(!/Fork|Rewind/.test(replyMenu), `a reply offers no fork or rewind: ${replyMenu}`);
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('button', { name: 'Change folder' }).count(), 0, 'no folder to change');
    assert.equal(await page.locator('main .composer').getByRole('button', { name: /access|approval/i }).count(), 0, 'no permission choice');
    assert.equal(await page.locator('main .composer').getByRole('button', { name: 'Fast mode', exact: true }).count(), 0, 'no Fast mode');
    assert.deepEqual(f.errors, []);
  } finally {
    await f.close();
  }
});

test('Clear shows the empty chat before the bridge responds and restores the original on failure', async () => {
  const original = chat('elpis', 'Elpis', { motherAgent: true });
  const fresh = chat('fresh', 'Elpis', { motherAgent: true, previousElpisChatId: original.id });
  const message = { turnId: 'earlier', item: { id: 'm1', type: 'agentMessage', text: 'Still recoverable' } };
  let release: ((response: object) => void) | undefined;
  let received: (() => void) | undefined;
  const f = await fixture({
    threads: [original, chat('chat-a', 'Ordinary chat'), fresh],
    readyThreadId: 'chat-a',
    routes: {
      '/api/threads/elpis': () => ({ thread: original, data: [message], nextCursor: null }),
      '/api/threads/fresh': () => ({ thread: fresh, data: [], nextCursor: null }),
      '/api/mother-agent/clear': () => new Promise(resolve => { release = resolve; received?.(); }),
    },
  });
  try {
    const { page } = f;
    await page.locator('aside.sidebar button[data-nav-page="mother"]').click();
    const old = page.getByText('Still recoverable', { exact: true });
    const empty = page.getByRole('heading', { name: 'This conversation has no messages yet.' });
    await old.waitFor();
    for (const result of [{ __http: 409, error: 'Router busy; try again' }, { thread: fresh }]) {
      const sent = new Promise<void>(resolve => { received = resolve; });
      await page.getByRole('button', { name: 'Clear chat', exact: true }).click();
      await sent;
      await empty.waitFor();
      assert.equal(await old.isVisible(), false);
      assert.equal(await page.getByRole('button', { name: 'Clearing…' }).locator('.elpis-working-mark').isVisible(), true);
      assert.equal(await f.composer.evaluate((node: HTMLElement) => document.activeElement === node), true);
      await page.keyboard.type('error' in result ? 'Next draft' : ' continues');
      await page.keyboard.press('Enter');
      assert.equal(f.posts.some((post: { path: string }) => post.path.endsWith('/turns')), false);
      if (!release) throw new Error("Missing held clear request");
      release(result);
      if ('error' in result) {
        await old.waitFor();
        assert.equal(await f.composer.inputValue(), 'Next draft');
      }
    }
    await page.getByRole('button', { name: 'Previous chat', exact: true }).waitFor();
    await empty.waitFor();
    assert.equal(await f.composer.inputValue(), 'Next draft continues');
    assert.equal(f.posts.some((post: { path: string }) => post.path.endsWith('/turns')), false);
    assert.equal(await old.isVisible(), false);
    assert.deepEqual(f.errors, []);
  } finally { release?.({ __http: 409, error: 'Closing fixture' }); await f.close(); }
});

test('the router shows one animated working mark while its send is still in flight', async () => {
  const router = chat('elpis', 'Elpis', { motherAgent: true });
  const held = Promise.withResolvers<object>();
  const f = await fixture({
    threads: [router, chat('chat-a', 'Ordinary chat')], readyThreadId: 'chat-a',
    routes: { '/api/threads/elpis/turns': () => held.promise },
  });
  try {
    await f.page.locator('aside.sidebar button[data-nav-page="mother"]').click();
    await f.page.getByPlaceholder('Ask Elpis about your chats, or hand it a job').waitFor();
    await f.composer.fill('Sample router request');
    await f.composer.press('Enter');
    const mark = f.page.locator('.composer-working .turn-working .elpis-working-mark');
    await mark.waitFor();
    assert.equal(await mark.count(), 1);
    assert.equal(await mark.evaluate((el: Element) => getComputedStyle(el).animationPlayState), 'running');
    assert.notEqual(await mark.evaluate((el: Element) => getComputedStyle(el).animationName), 'none');
    held.resolve({ __http: 409, error: 'Router unavailable' });
    await mark.waitFor({ state: 'hidden' });
  } finally { held.resolve({ __http: 409, error: 'Closing fixture' }); await f.close(); }
});

test('switching away during Clear keeps the pending text and file with the fresh Elpis chat', async () => {
  const original = chat('elpis', 'Elpis', { motherAgent: true });
  const fresh = chat('fresh', 'Elpis', { motherAgent: true, previousElpisChatId: original.id });
  const held = Promise.withResolvers<object>();
  const f = await fixture({
    threads: [original, chat('chat-a', 'Ordinary chat'), fresh],
    routes: {
      '/api/threads/elpis': () => ({ thread: original, data: [
        { turnId: 'earlier', item: { id: 'm1', type: 'agentMessage', text: 'Original message' } },
      ], nextCursor: null }),
      '/api/mother-agent/clear': () => held.promise,
    },
  });
  try {
    const { page, composer } = f;
    const elpis = page.locator('aside.sidebar button[data-nav-page="mother"]');
    const originalMessage = page.getByText('Original message', { exact: true });
    const file = page.getByRole('button', { name: 'Remove notes.txt', exact: true });
    await elpis.click();
    await originalMessage.waitFor();
    await page.getByRole('button', { name: 'Clear chat', exact: true }).dblclick();
    await page.getByRole('button', { name: 'Clearing…' }).waitFor();
    await composer.fill('Draft for the fresh chat');
    await page.getByLabel('Choose files', { exact: true }).setInputFiles({
      name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Fresh notes'),
    });
    await file.waitFor();
    await composer.press('Enter');
    await f.open('chat-a');
    await composer.fill('Other chat draft');
    held.resolve({ thread: fresh });
    await page.locator('aside.sidebar .thread-row[data-thread-id="elpis"]').waitFor();
    assert.equal(await f.shown(), 'chat-a');
    assert.equal(await composer.inputValue(), 'Other chat draft');
    assert.equal(await file.isVisible(), false);
    await elpis.click();
    const previous = page.getByRole('button', { name: 'Previous chat', exact: true });
    await previous.waitFor();
    assert.equal(await composer.inputValue(), 'Draft for the fresh chat');
    await file.waitFor();
    await previous.click();
    await originalMessage.waitFor();
    assert.equal(await composer.inputValue(), '');
    assert.equal(await file.isVisible(), false);
    assert.equal(f.posts.filter((post: { path: string }) => post.path === '/api/mother-agent/clear').length, 1);
    assert.equal(f.posts.some((post: { path: string }) => post.path.endsWith('/turns')), false);
    assert.deepEqual(f.errors, []);
  } finally { held.resolve({ __http: 409, error: 'Closing fixture' }); await f.close(); }
});

for (const existing of ['', 'Already writing here']) {
  test(`Clear resolves with the fresh chat already open and its composer ${existing ? 'occupied' : 'empty'}`, async () => {
    const original = chat('elpis', 'Elpis', { motherAgent: true });
    const fresh = chat('fresh', 'New conversation');
    const held = Promise.withResolvers<object>();
    const f = await fixture({
      threads: [original, chat('chat-a', 'Ordinary chat'), fresh],
      routes: {
        '/api/threads/elpis': () => ({ thread: original, data: [
          { turnId: 'earlier', item: { id: 'm1', type: 'agentMessage', text: 'Original message' } },
        ], nextCursor: null }),
        '/api/mother-agent/clear': () => held.promise,
      },
    });
    try {
      const { page, composer } = f;
      const elpis = page.locator('aside.sidebar button[data-nav-page="mother"]');
      await elpis.click();
      await page.getByText('Original message', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Clear chat', exact: true }).click();
      await page.getByRole('button', { name: 'Clearing…' }).waitFor();
      await composer.fill('Draft during Clear');
      await f.open('fresh');
      if (existing) await composer.fill(existing);
      held.resolve({ thread: { ...fresh, motherAgent: true, previousElpisChatId: original.id } });
      await page.locator('aside.sidebar .thread-row[data-thread-id="elpis"]').waitFor();
      assert.equal(await composer.inputValue(), existing || 'Draft during Clear');
      if (existing) {
        await page.getByText('Recover unsent message', { exact: true }).click();
        await page.getByText('Draft during Clear', { exact: true }).waitFor();
        await composer.fill('');
        await page.getByRole('button', { name: 'Use in composer' }).click();
      }
      await f.open('chat-a');
      await elpis.click();
      assert.equal(await composer.inputValue(), 'Draft during Clear');
      assert.deepEqual(f.errors, []);
    } finally { held.resolve({ __http: 409, error: 'Closing fixture' }); await f.close(); }
  });
}

for (const occupied of [false, true]) {
  test(`a file still being read when Clear finishes follows the ${occupied ? 'recovery' : 'fresh'} draft across reload`, async () => {
    const original = chat('elpis', 'Original conversation');
    const fresh = chat('fresh', 'Elpis', { motherAgent: true, previousElpisChatId: original.id });
    const other = chat('chat-a', 'Ordinary chat');
    const clear = Promise.withResolvers<object>();
    const extract = Promise.withResolvers<object>();
    let cleared = false;
    const source = () => ({ ...original, motherAgent: !cleared });
    const destination = () => cleared ? fresh : chat('fresh', 'New conversation');
    const f = await fixture({
      threads: [original, other, fresh],
      routes: {
        '/api/threads': (_body: unknown, url: URL) => ({
          data: url.searchParams.has('ancestorThreadId') ? [] : [source(), other, destination()], nextCursor: null,
        }),
        '/api/threads/elpis': () => ({ thread: source(), data: [
          { turnId: 'earlier', item: { id: 'm1', type: 'agentMessage', text: 'Original history' } },
        ], nextCursor: null }),
        '/api/threads/elpis/resume': () => ({ thread: source(), activeTurnId: null }),
        '/api/threads/fresh': () => ({ thread: destination(), data: [], nextCursor: null }),
        '/api/threads/fresh/resume': () => ({ thread: destination(), activeTurnId: null }),
        '/api/mother-agent/clear': () => clear.promise,
        '/api/attachments/extract': () => extract.promise,
      },
    });
    try {
      const { page, composer } = f;
      if (occupied) {
        await f.open('fresh');
        await composer.fill('Existing destination draft');
      }
      const elpis = page.locator('aside.sidebar button[data-nav-page="mother"]');
      const history = page.getByText('Original history', { exact: true });
      const previous = page.getByRole('button', { name: 'Previous chat', exact: true });
      const file = page.getByRole('button', { name: 'Remove notes.pdf', exact: true });
      await elpis.click();
      await history.waitFor();
      await page.getByRole('button', { name: 'Clear chat', exact: true }).click();
      await page.getByRole('button', { name: 'Clearing…' }).waitFor();
      await page.getByLabel('Choose files', { exact: true }).setInputFiles({
        name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-synthetic'),
      });
      const reading = page.getByText('Reading files…', { exact: true });
      await reading.waitFor();
      await composer.press('Enter');
      cleared = true;
      clear.resolve({ thread: fresh });
      await previous.waitFor();
      await f.open('chat-a');
      await composer.fill('Unrelated draft');
      extract.resolve({ attachment: { id: 'pdf-notes', name: 'notes.pdf', type: 'text', mimeType: 'text/plain', text: 'File contents' } });
      await reading.waitFor({ state: 'hidden' });
      assert.equal(await file.isVisible(), false);
      assert.equal(await composer.inputValue(), 'Unrelated draft');
      await page.reload();
      await elpis.click();
      await previous.waitFor();
      assert.equal(await history.isVisible(), false);
      if (occupied) {
        assert.equal(await composer.inputValue(), 'Existing destination draft');
        assert.equal(await file.isVisible(), false);
        await page.getByText('Recover unsent message', { exact: true }).click();
        await page.getByText('Files: notes.pdf', { exact: true }).waitFor();
        await composer.fill('');
        await page.getByRole('button', { name: 'Use in composer' }).click();
      }
      await file.waitFor();
      await previous.click();
      await history.waitFor();
      assert.equal(await file.isVisible(), false);
      assert.equal(f.posts.some((post: { path: string }) => post.path.endsWith('/turns')), false);
      assert.deepEqual(f.errors, []);
    } finally {
      clear.resolve({ __http: 409, error: 'Closing fixture' });
      extract.resolve({ __http: 409, error: 'Closing fixture' });
      await f.close();
    }
  });
}
