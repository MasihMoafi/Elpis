const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fixture, CWD } = require('./parity-fixture.cts');
const { captureReview } = require('./controls.cts');
const { assertUiFit } = require('./ui-fit.cts');

type Locator = { click(options?: object): Promise<void>; press(key: string): Promise<void>; innerText(): Promise<string>; inputValue(): Promise<string>; getAttribute(name: string): Promise<string | null>; count(): Promise<number>; waitFor(options?: object): Promise<void>; allInnerTexts(): Promise<string[]>; locator(selector: string, options?: object): Locator; getByRole(role: string, options?: object): Locator; getByText(text: string | RegExp, options?: object): Locator; getByLabel(text: string, options?: object): Locator; page(): Page };
type Page = { locator(selector: string, options?: object): Locator; getByRole(role: string, options?: object): Locator; getByText(text: string, options?: object): Locator; keyboard: { press(key: string): Promise<void> }; screenshot(options: object): Promise<void> };
type Body = { action: string; mode: string };
type Fixture = { page: Page; composer: Locator & { fill(text: string): Promise<void> }; turns: string[][]; posts: { path: string; body: Body }[]; errors: unknown[]; open(id: string): Promise<void>; close(): Promise<void>; emit(name: string, data: object): void };
type Mode = 'both' | 'conversation' | 'code';

const preview = { available: true, version: 'checked', files: ['src/parser.ts'], added: 1, removed: 1, diff: 'diff --git a/src/parser.ts b/src/parser.ts\n--- a/src/parser.ts\n+++ b/src/parser.ts\n@@ -1 +1 @@\n-after\n+before\n' };
async function openRewind(f: Fixture) {
  await f.page.locator('.message.user', { hasText: 'Add tests.' }).click({ button: 'right' });
  await f.page.getByRole('menuitem', { name: 'Rewind to here' }).click();
  return f.page.getByRole('alertdialog');
}
async function chooseRestore(dialog: Locator, mode: Mode) {
  const select = dialog.getByLabel('Restore', { exact: true }); await select.press('Enter');
  await dialog.page().getByRole('option', { name: { both: 'Code and conversation', conversation: 'Conversation only', code: 'Code only' }[mode], exact: true }).click();
  assert.equal(await select.innerText(), { both: 'Code and conversation', conversation: 'Conversation only', code: 'Code only' }[mode]);
}
for (const mode of ['both', 'conversation', 'code'] as const) test(`rewind ${mode}: selects restore scope with real keys, previews files and sends the confirmed version`, async () => {
  let action: 'undo' | 'redo' | undefined; const f: Fixture = await fixture({ routes: {
    '/api/threads/chat-a/rewind': (body: Body) => {
      if (body.action === 'preview') return preview;
      if (body.action === 'status') return { action };
      if (body.action === 'restore') { if (body.mode !== 'code') f.turns.length = 2; action = body.mode === 'code' ? undefined : 'undo'; return { rewound: true, mode: body.mode, undo: action }; }
      if (body.action === 'undo') { f.turns.push(['t3', 'Add tests.', 'Added three tests.'], ['t4', 'Run them.', 'All green.']); action = 'redo'; return { undo: action }; }
      if (body.action === 'redo') { f.turns.length = 2; action = 'undo'; return { undo: action }; }
    },
  } });
  try {
    await f.open('chat-a'); const dialog = await openRewind(f);
    await chooseRestore(dialog, mode);
    if (mode !== 'conversation') { await dialog.getByText('1 file', { exact: false }).waitFor(); assert.match(await dialog.innerText(), /\+1.*−1/s); await dialog.getByText('View changes').click(); await dialog.getByText('+before', { exact: true }).waitFor(); }
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click(); assert.equal(f.posts.filter(p => p.body.action === 'restore').length, 0);
    const again = await openRewind(f); await chooseRestore(again, mode);
    await again.getByRole('button', { name: 'Rewind', exact: true }).click(); await again.waitFor({ state: 'hidden' });
    assert.deepEqual(f.posts.find(p => p.body.action === 'restore')?.body, {
      action: 'restore', beforeTurnId: 't3', mode,
      ...(mode === 'code' ? {} : { keepVersion: true }),
      ...(mode === 'conversation' ? {} : { version: 'checked' }),
    });
    if (mode === 'code') { await f.page.getByText('All green.', { exact: true }).waitFor(); assert.equal(await f.composer.inputValue(), ''); }
    else {
      await f.page.getByText('All green.', { exact: true }).waitFor({ state: 'hidden' }); assert.equal(await f.composer.inputValue(), 'Add tests.');
      await f.page.getByRole('button', { name: 'Undo rewind', exact: true }).click(); await f.page.getByText('All green.', { exact: true }).waitFor();
      await f.page.getByRole('button', { name: 'Redo rewind', exact: true }).click(); await f.page.getByText('All green.', { exact: true }).waitFor({ state: 'hidden' });
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('missing snapshot allows conversation only; a failed restore stays reviewable in the dialog', async () => {
  const f = await fixture({ routes: { '/api/threads/chat-a/rewind': (body: Body) => body.action === 'preview' ? { available: false, reason: 'No file checkpoint for this message.' } : { __http: 409, error: 'The conversation changed. Try again.' } } });
  try { await f.open('chat-a'); const dialog = await openRewind(f); const restore = dialog.getByLabel('Restore', { exact: true });
    await restore.waitFor(); assert.equal(await restore.innerText(), 'Conversation only');
    await restore.click(); assert.equal(await f.page.getByRole('option', { name: 'Code only', exact: true }).getAttribute('aria-disabled'), 'true'); await f.page.keyboard.press('Escape');
    await dialog.getByRole('button', { name: 'Rewind', exact: true }).click(); await dialog.getByRole('alert').getByText('The conversation changed. Try again.').waitFor();
    await f.page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' }); await f.page.getByText('All green.', { exact: true }).waitFor();
  } finally { await f.close(); }
});

for (const colorScheme of ['light']) for (const [width, height] of [[900, 700]] as const) test(`rewind fits ${colorScheme} ${width}×${height}`, async () => {
  const f = await fixture({ colorScheme, width, height, routes: { '/api/threads/chat-a/rewind': () => preview } });
  try { await f.open('chat-a'); const dialog = await openRewind(f); await dialog.getByLabel('Restore', { exact: true }).waitFor(); await dialog.getByText('View changes').click(); await assertUiFit(dialog, 'rewind dialog');
    const dir = path.resolve('../../.tmp/rewind'); await fs.mkdir(dir, { recursive: true }); await f.page.screenshot({ path: path.join(dir, `${colorScheme}-${width}.png`) });
  } finally { await f.close(); }
});

test('a stopped turn edits and rewinds each visible message when recorded items arrive out of order', async () => {
  const f = await fixture({ routes: {
    '/api/threads/chat-a/rewind': (body: Body) => body.action === 'preview' ? { available: false, reason: 'No checkpoint' } : {},
  } });
  try {
    await f.open('chat-a');
    for (const text of ['original message', 'first follow-up', 'second follow-up']) {
      await f.composer.fill(text); await f.composer.press('Enter');
      await f.page.locator('.user-turn', { hasText: text }).waitFor();
      if (text === 'original message') await f.page.getByRole('button', { name: 'Stop response', exact: true }).waitFor();
    }
    const item = (id: string, text: string) => f.emit('message', { method: 'item/completed', params: { threadId: 'chat-a', turnId: 't-new', item: { id, type: 'userMessage', content: [{ type: 'text', text, text_elements: [] }] } } });
    item('follow-1', 'first follow-up'); item('follow-2', 'second follow-up');
    f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-a', turn: { id: 't-new', status: 'interrupted' } } });
    await f.page.getByText('Stopped. The reply above is where it was when the turn was stopped.').waitFor();
    const first = f.page.locator('.user-turn', { hasText: 'original message' });
    const edit = f.page.getByRole('textbox', { name: 'Edited message', exact: true });
    const recorded = f.page.locator('.user-turn', { hasText: 'first follow-up' });
    await recorded.getByRole('button', { name: 'Edit message', exact: true }).click();
    assert.equal(await edit.inputValue(), 'first follow-up');
    await edit.press('Escape');
    await first.getByRole('button', { name: 'Edit message', exact: true }).click();
    await edit.fill('Draft before confirmation');
    await edit.press('Enter');
    assert.equal(f.posts.some((post: { path: string }) => post.path.endsWith('/revert')), false);
    assert.equal(await edit.inputValue(), 'Draft before confirmation');
    item('original', 'original message');
    await f.page.locator('.message-edit-actions button[type=submit]:enabled').waitFor();
    assert.equal(await edit.inputValue(), 'Draft before confirmation');
    await edit.press('Escape');
    await first.getByRole('button', { name: 'Edit message', exact: true }).waitFor();
    await first.locator('.message.user').click({ button: 'right' });
    await f.page.getByRole('menuitem', { name: 'Rewind to here', exact: true }).click();
    const dialog = f.page.getByRole('alertdialog');
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /original message/, `message order: ${(await f.page.locator('.user-turn').allInnerTexts()).join(' | ')}`);
    await f.page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
    await first.getByRole('button', { name: 'Edit message', exact: true }).click();
    assert.equal(await f.page.getByRole('textbox', { name: 'Edited message', exact: true }).inputValue(), 'original message');
    await f.page.keyboard.press('Escape');
    for (const [id, text] of [['follow-1', 'first follow-up'], ['follow-2', 'second follow-up']] as const) {
      const row = f.page.locator('.user-turn', { hasText: text });
      await row.locator('.message.user').click({ button: 'right' });
      await f.page.getByRole('menuitem', { name: 'Rewind to here', exact: true }).click();
      await dialog.getByText(text, { exact: true }).waitFor();
      await dialog.getByText('No checkpoint', { exact: true }).waitFor();
      assert.deepEqual(f.posts.filter((p: { body: Body }) => p.body.action === 'preview').at(-1)?.body, {
        action: 'preview', beforeTurnId: 't-new', beforeUserMessageId: id,
      });
      await f.page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
      await row.getByRole('button', { name: 'Edit message', exact: true }).click();
      assert.equal(await f.page.getByRole('textbox', { name: 'Edited message', exact: true }).inputValue(), text);
      await f.page.keyboard.press('Escape');
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

// 3 Nov, Masih: "delete should be available too - to delete messages".
test('Delete message removes the newest exchange (conversation only), leaves the composer empty and can be undone; older messages offer Delete from here', async () => {
  let action: 'undo' | 'redo' | undefined; const f: Fixture = await fixture({ routes: {
    '/api/threads/chat-a/rewind': (body: Body) => {
      if (body.action === 'status') return { action };
      if (body.action === 'restore') { f.turns.length = 3; action = 'undo'; return { rewound: true, mode: body.mode, undo: action }; }
      if (body.action === 'undo') { f.turns.push(['t4', 'Run them.', 'All green.']); action = 'redo'; return { undo: action }; }
    },
  } });
  try {
    await f.open('chat-a');
    await f.page.locator('.message.user', { hasText: 'Add tests.' }).click({ button: 'right' });
    await f.page.getByRole('menuitem', { name: 'Delete from here', exact: true }).waitFor();
    await f.page.keyboard.press('Escape');
    await f.page.locator('.message.user', { hasText: 'Run them.' }).click({ button: 'right' });
    await f.page.getByRole('menuitem', { name: 'Delete message', exact: true }).click();
    await f.page.getByText('All green.', { exact: true }).waitFor({ state: 'hidden' });
    assert.deepEqual(f.posts.find(p => p.body.action === 'restore')?.body, { action: 'restore', beforeTurnId: 't4', mode: 'conversation' });
    assert.equal(await f.composer.inputValue(), '', 'a deleted message does not come back as a draft');
    await f.page.getByRole('button', { name: 'Undo rewind', exact: true }).click(); await f.page.getByText('All green.', { exact: true }).waitFor();
  } finally { await f?.close(); }
});

test('confirmed rewind accepts typing before resume completes, keeping send locked and the edited draft intact', async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let restored = false;
  const f: Fixture = await fixture({ routes: {
    '/api/threads/chat-a/rewind': (body: Body) => {
      if (body.action === 'preview') return { available: false };
      if (body.action === 'restore') {
        restored = true;
        f.turns.length = 2;
        return { rewound: true, undo: 'undo' };
      }
      return {};
    },
    '/api/threads/chat-a/resume': async () => {
      if (restored) await held;
      return { thread: { id: 'chat-a', name: 'Fix the parser' }, activeTurnId: null };
    },
  } });
  try {
    await f.open('chat-a');
    const dialog = await openRewind(f);
    await dialog.getByRole('button', { name: 'Rewind', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await f.page.locator('textarea[aria-label="Message Elpis"]:focus').waitFor();
    assert.equal(await f.composer.inputValue(), 'Add tests.');
    await f.page.keyboard.press('End');
    await f.page.keyboard.press('x');
    assert.equal(await f.composer.inputValue(), 'Add tests.x');
    assert.equal(await f.page.locator('button[aria-label="Send message"]:disabled').count(), 1);
    release();
    await f.page.locator('button[aria-label="Send message"]:enabled').waitFor();
    assert.equal(await f.composer.inputValue(), 'Add tests.x');
    assert.deepEqual(f.errors, []);
  } finally { release(); await f.close(); }
});

test('Delete message is optimistic while its undoable conversation rewind is confirmed', async () => {
  let releaseRestore!: () => void; const held = new Promise<void>(resolve => { releaseRestore = resolve });
  const f: Fixture = await fixture({ routes: { '/api/threads/chat-a/rewind': async (body: Body) => {
    if (body.action === 'status') return { action: undefined };
    if (body.action === 'restore') { await held; f.turns.length = 3; return { rewound: true, mode: body.mode, undo: 'undo' }; }
  } } });
  try {
    await f.open('chat-a');
    await f.page.locator('.message.user', { hasText: 'Run them.' }).click({ button: 'right' });
    await f.page.getByRole('menuitem', { name: 'Delete message', exact: true }).click();
    await f.page.getByText('All green.', { exact: true }).waitFor({ state: 'hidden', timeout: 800 });
    assert.equal(f.posts.filter(p => p.body.action === 'restore').length, 1);
    releaseRestore();
    await f.page.getByRole('button', { name: 'Undo rewind', exact: true }).waitFor();
    assert.equal(await f.composer.inputValue(), '');
  } finally { releaseRestore(); await f.close(); }
});

test('a refused optimistic Delete message restores the exchange and reports the refusal', async () => {
  let releaseRestore!: () => void; const held = new Promise<void>(resolve => { releaseRestore = resolve });
  const f: Fixture = await fixture({ routes: { '/api/threads/chat-a/rewind': async (body: Body) => {
    if (body.action === 'status') return { action: undefined };
    if (body.action === 'restore') { await held; return { __http: 409, error: 'Delete refused for test.' }; }
  } } });
  try {
    await f.open('chat-a');
    await f.page.locator('.message.user', { hasText: 'Run them.' }).click({ button: 'right' });
    await f.page.getByRole('menuitem', { name: 'Delete message', exact: true }).click();
    await f.page.getByText('All green.', { exact: true }).waitFor({ state: 'hidden', timeout: 800 });
    releaseRestore();
    await f.page.getByText('All green.', { exact: true }).waitFor();
    await f.page.getByRole('alert').getByText('Delete refused for test.', { exact: false }).waitFor();
    assert.deepEqual(f.posts.filter(p => p.body.action === 'restore').length, 1);
  } finally { releaseRestore(); await f.close(); }
});

test('Regenerate reply acknowledges immediately without claiming the replacement finished', async () => {
  let releaseRevert!: () => void; const held = new Promise<void>(resolve => { releaseRevert = resolve });
  const f: Fixture = await fixture({ routes: { '/api/threads/chat-a/revert': async () => {
    await held; f.turns.length = 3; return { rewound: true, beforeTurnId: 't4', turn: { id: 't-new' } };
  } } });
  try {
    await f.open('chat-a');
    await f.page.getByRole('button', { name: 'Regenerate reply', exact: true }).click();
    await f.page.getByRole('status').getByText('Replacing the conversation…', { exact: true }).waitFor();
    await f.page.getByText('All green.', { exact: true }).waitFor();
    releaseRevert();
    await f.page.getByText('All green.', { exact: true }).waitFor({ state: 'hidden' });
    assert.equal(f.posts.filter(p => p.path === '/api/threads/chat-a/revert').length, 1);
  } finally { releaseRevert(); await f.close(); }
});

test('a continued chat hides just one message locally, across reload, and leaves the source intact', async () => {
  const source = { id: 'chat-b', name: 'Original', cwd: CWD, status: { type: 'idle' } };
  const f = await fixture({
    threads: [{ ...source, id: 'chat-a', name: 'drills', forkedFromId: source.id }, source],
    routes: { '/api/threads/chat-b': () => ({ thread: source, data: [
      { turnId: 't3', item: { id: 'u-t3', type: 'userMessage', content: [{ type: 'text', text: 'Add tests.' }] } },
    ], nextCursor: null }) },
  });
  const { page } = f;
  try {
    await f.open('chat-a');
    const prompt = page.locator('.message.user', { hasText: 'Add tests.' });
    await prompt.click({ button: 'right' });
    assert.equal(await page.getByRole('menuitem', { name: 'Delete from here' }).count(), 0);
    await page.getByRole('menuitem', { name: 'Hide this message in this chat', exact: true }).click();
    await prompt.waitFor({ state: 'detached' });
    await page.locator('.message.agent', { hasText: 'Added three tests.' }).waitFor();
    await page.getByText('All green.', { exact: true }).waitFor();
    await f.open('chat-b');
    await prompt.waitFor();
    await f.open('chat-a');
    await page.reload();
    await f.open('chat-a');
    await page.getByText('Hidden only in this chat on this device.', { exact: true }).waitFor();
    assert.equal(await prompt.count(), 0);
    await page.getByText('Hidden only in this chat on this device.', { exact: true }).scrollIntoViewIfNeeded();
    await captureReview(page, 'continued-hidden-message');
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await prompt.waitFor();
    assert.equal(f.posts.some(({ path, body }: { path: string; body: { action?: string } }) =>
      path.endsWith('/revert') || path.endsWith('/turns') || body?.action === 'restore'), false);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a continued chat can hide a finished reply while a later turn runs, with keyboard undo and redo', async () => {
  const f = await fixture({ running: true, threads: [
    { id: 'chat-a', name: 'drills', cwd: CWD, forkedFromId: 'original', status: { type: 'active' } },
  ] });
  const { page } = f;
  try {
    await f.open('chat-a');
    const hide = page.getByRole('menuitem', { name: 'Hide this message in this chat', exact: true });
    await page.locator('.message.agent', { hasText: 'All green.' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy text', exact: true }).waitFor();
    assert.equal(await hide.count(), 0);
    await page.keyboard.press('Escape');
    const reply = page.locator('.message.agent', { hasText: 'Added three tests.' });
    await reply.hover();
    await reply.getByRole('button', { name: 'More message actions' }).click();
    await hide.waitFor();
    await captureReview(page, 'continued-hide-reply-menu');
    await hide.click();
    await reply.waitFor({ state: 'detached' });
    await page.locator('.message.agent', { hasText: 'All green.' }).click();
    await page.keyboard.press('Control+z');
    await reply.waitFor();
    await page.keyboard.press('Control+Shift+z');
    await reply.waitFor({ state: 'detached' });
    await page.getByText('All green.', { exact: true }).waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a failed local hide keeps the message visible without falling back to rewind', async () => {
  const f = await fixture({ threads: [
    { id: 'chat-a', name: 'drills', cwd: CWD, forkedFromId: 'original', status: { type: 'idle' } },
  ], storage: { 'elpis-hidden-messages-v1:chat-a': 'invalid' } });
  try {
    await f.open('chat-a');
    const prompt = f.page.locator('.message.user', { hasText: 'Run them.' });
    await prompt.click({ button: 'right' });
    await f.page.getByRole('menuitem', { name: 'Hide this message in this chat', exact: true }).click();
    await f.page.getByText('Could not save message visibility on this device.', { exact: true }).waitFor();
    await prompt.waitFor();
    assert.equal(f.posts.some(({ body }: { body: { action?: string } }) => body?.action === 'restore'), false);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
