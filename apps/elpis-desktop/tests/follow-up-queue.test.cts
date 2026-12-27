// Queue or steer, per message, as Claude's desktop app has it (read from its source): while a turn runs, Enter sends the
// message into the run and Ctrl+Enter or Alt+Enter queues it for later (Settings → General → Follow-up behavior swaps the two); the
// send button's tooltip names both keys and its "More send options" menu does the other one with the mouse; queued
// messages wait above the box, count themselves ("2 messages queued"), collapse into a stack, and can be sent now,
// edited in the composer or removed. Real key presses. Local bridge fixture; no engine or model.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { pasteImage } = require('./paste-image.cts');
const { leaveSettings, openSettings } = require('./controls.cts');
import type { Locator, Page } from 'playwright-core';
type Fixture = { page: Page; composer: Locator; posts: { path: string; body: { text: string } }[]; errors: unknown[]; open(id: string): Promise<void>; close(): Promise<void>; emit(name: string, data: object): void };

async function using(options: object, run: (f: Fixture) => Promise<void>) {
  const f: Fixture = await fixture({ running: true, ...options });
  try {
    await f.open('chat-a');
    await f.page.getByRole('button', { name: 'Stop response', exact: true }).waitFor();
    await run(f);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
}
const steered = (f: Fixture) => f.posts.filter(post => post.path === '/api/threads/chat-a/steer').map(post => post.body.text);
const queueList = (page: Page) => page.getByRole('list', { name: 'Queued follow-ups', exact: true });
const sendButton = (page: Page) => page.getByRole('button', { name: 'Send follow-up', exact: true });
/** Types like a person, then presses the key. */
async function type(f: Fixture, text: string, key: string) {
  await f.composer.click(); await f.composer.fill(text); await f.page.keyboard.press(key);
}
/** Chooses Queue or Steer in Settings → General, the way a person does, and returns to the chat. */
async function choose(f: Fixture, name: string) {
  await openSettings(f.page);
  await f.page.getByRole('radio', { name, exact: true }).click();
  await leaveSettings(f.page);
}
const queueMany = async (f: Fixture, ...texts: string[]) => { for (const text of texts) await type(f, text, 'Control+Enter'); };

test('Enter sends into the running turn, Ctrl+Enter queues that one message, and the send button names both keys', () => using({}, async f => {
  const { page, composer } = f;
  assert.equal(await composer.getAttribute('placeholder'), 'Enter to send, Ctrl+Enter or Alt+Enter to queue for later');
  await composer.fill('anything');
  assert.equal(await sendButton(page).getAttribute('title'), 'Send (Enter)\nQueue for later (Ctrl+Enter or Alt+Enter)', 'the tooltip lists both keys, as Claude\'s does');
  await composer.fill('');

  await type(f, 'steer this', 'Enter');
  await page.waitForFunction(() => { const box = document.querySelector('[aria-label="Message Elpis"]'); return box instanceof HTMLTextAreaElement && !box.value; });
  assert.deepEqual(steered(f), ['steer this']);
  await type(f, 'later please', 'Control+Enter');
  await queueList(page).getByText('later please', { exact: true }).waitFor();
  assert.deepEqual(steered(f), ['steer this'], 'Ctrl+Enter did not steer');
  assert.equal(await page.getByText('1 message queued', { exact: true }).count(), 1, 'the tray counts its messages');

  await choose(f, 'Queue');
  assert.equal(await composer.getAttribute('placeholder'), 'Enter or Alt+Enter to queue for later, Ctrl+Enter to send now');
  await composer.fill('anything');
  assert.equal(await sendButton(page).getAttribute('title'), 'Queue for later (Enter or Alt+Enter)\nSend now (Ctrl+Enter)');
}));

test('Ctrl+Enter queues each draft, then sends the whole queue once from the empty composer', () => using({}, async f => {
  await queueMany(f, 'first', 'second');
  const all = f.page.getByRole('button', { name: 'Send all', exact: true });
  assert.equal(await all.getAttribute('aria-keyshortcuts'), 'Control+Enter');
  await f.page.evaluate(() => document.activeElement?.dispatchEvent(
    new KeyboardEvent('keydown', { bubbles: true, ctrlKey: true, key: 'Enter', repeat: true }),
  ));
  await queueMany(f, 'third');
  assert.deepEqual(steered(f), []);
  await f.page.keyboard.press('Control+Enter');
  await queueList(f.page).waitFor({ state: 'detached' });
  assert.deepEqual(steered(f), ['first', 'second', 'third']);
  await f.page.keyboard.press('Control+Enter');
  assert.deepEqual(steered(f), ['first', 'second', 'third']);
}));

test('empty Ctrl+Enter sends a single queued message with Queue preferred', () => using({}, async f => {
  await choose(f, 'Queue');
  await type(f, 'only one', 'Enter');
  await queueList(f.page).getByText('only one').waitFor();
  await f.page.keyboard.press('Control+Enter');
  await queueList(f.page).waitFor({ state: 'detached' });
  assert.deepEqual(steered(f), ['only one']);
}));

test('Alt+Enter queues without steering under either follow-up preference', () => using({}, async f => {
  await type(f, 'later one', 'Alt+Enter');
  await queueList(f.page).getByText('later one', { exact: true }).waitFor();
  await choose(f, 'Queue');
  await type(f, 'later two', 'Alt+Enter');
  assert.deepEqual(steered(f), []);
  await f.page.getByText('2 messages queued', { exact: true }).waitFor();
  const tray = queueList(f.page);
  const working = await f.page.locator('.composer-working .turn-working').boundingBox();
  const queued = await f.page.locator('.follow-up-tray').boundingBox();
  assert.ok(working && queued && queued.y >= working.y + working.height);
  await tray.getByRole('button', { name: 'Send now', exact: true }).nth(1).click();
  await tray.getByText('later one', { exact: true }).waitFor();
  await f.page.getByText('1 message queued', { exact: true }).waitFor();
  assert.deepEqual(steered(f), ['later two']);
}));

test('one queued message: Send now, Edit in composer and Remove from queue', () => using({}, async f => {
  const { page, composer } = f;
  await queueMany(f, 'first draft of it');
  const tray = queueList(page);
  await tray.getByText('1 message queued', { exact: true }).waitFor();
  await tray.getByText('first draft of it', { exact: true }).waitFor();

  await tray.getByRole('button', { name: 'Edit in composer', exact: true }).click();
  await tray.waitFor({ state: 'detached' });
  assert.equal(await composer.inputValue(), 'first draft of it', 'the message is back in the box');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Message Elpis');

  // With a draft already typed, the queued text goes above it and nothing is lost.
  await composer.fill('draft'); await page.keyboard.press('Control+Enter');
  await composer.fill('typed meanwhile');
  await tray.getByRole('button', { name: 'Edit in composer', exact: true }).click();
  assert.equal(await composer.inputValue(), 'draft\n\ntyped meanwhile');
  await composer.fill('');

  await queueMany(f, 'send me now');
  await tray.getByRole('button', { name: 'Send now', exact: true }).click();
  await tray.waitFor({ state: 'detached' });
  assert.deepEqual(steered(f), ['send me now']);

  await queueMany(f, 'never mind');
  await tray.getByRole('button', { name: 'Remove from queue', exact: true }).click();
  await tray.waitFor({ state: 'detached' });
  assert.deepEqual(steered(f), ['send me now'], 'removing sends nothing');
}));

test('the queue follows the editor edges and stays usable by keyboard when narrow', () => using({
  width: 1440, storage: { 'elpis-preferences-v1': JSON.stringify({ cornerStyle: 'rounded' }) },
}, async f => {
  const { page } = f;
  const checkEdges = async () => {
    const error = await page.locator('.follow-up-tray').evaluate(tray => {
      const box = tray.getBoundingClientRect();
      const editor = document.querySelector('form.composer')!.getBoundingClientRect();
      return Math.max(Math.abs(editor.left - box.left), Math.abs(editor.right - box.right));
    });
    assert.ok(error < 1, `queued message extends beyond the editor by ${error}px`);
  };
  const message = 'بررسی فایل ' + 'long_filename_'.repeat(30) + '.txt';
  await queueMany(f, message);
  const list = queueList(page);
  const preview = list.getByText(message, { exact: true });
  await preview.waitFor();
  await checkEdges();
  await page.setViewportSize({ width: 390, height: 480 });
  await checkEdges();
  const bounds = await preview.evaluate(node => ({
    direction: getComputedStyle(node).direction,
    width: node.getBoundingClientRect().width,
    row: node.closest('li')!.getBoundingClientRect().width,
  }));
  assert.equal(bounds.direction, 'rtl');
  assert.ok(bounds.width > bounds.row / 2, 'the count and controls leave most of the row for the message');
  await queueMany(f, 'second', 'third', 'fourth', 'fifth', 'sixth');
  await page.getByText('6 messages queued').waitFor();
  await checkEdges();
  assert.ok(await list.evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight > node.clientHeight));
  const clear = page.getByRole('button', { name: 'Clear all', exact: true });
  const header = await clear.boundingBox(), rows = await list.boundingBox();
  assert.ok(header && rows && header.y + header.height <= rows.y, 'bulk actions share the header');
  const toggle = page.getByRole('button', { name: 'Collapse queued messages' });
  await toggle.focus();
  await page.keyboard.press('Enter');
  await list.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Expand queued messages');
  await checkEdges();
  await page.keyboard.press('Space');
  await list.waitFor();
  await list.getByRole('button', { name: 'Edit in composer' }).first().press('Enter');
  assert.equal(await f.composer.inputValue(), message);
  await clear.click();
  await list.waitFor({ state: 'detached' });
  assert.deepEqual(steered(f), []);
}));

test('a file-only follow-up shows its name and returns the file to the composer for editing', () => using({}, async f => {
  const name = 'گزارش-release.md';
  await f.page.getByLabel('Choose files', { exact: true }).setInputFiles({
    name, mimeType: 'text/markdown', buffer: Buffer.from('release notes'),
  });
  const attachments = f.page.getByRole('list', { name: 'Message attachments', exact: true });
  await attachments.getByText(name, { exact: true }).waitFor();
  await f.composer.press('Control+Enter');
  const list = queueList(f.page);
  await list.getByText(name, { exact: true }).waitFor();
  await list.getByRole('button', { name: 'Edit in composer' }).click();
  await attachments.getByText(name, { exact: true }).waitFor();
  assert.deepEqual(steered(f), []);
}));

test('a message sent while the chat compacts its history waits in the queue and goes when compaction ends', () => using({ routes: { '/api/threads/chat-a/steer': () => ({ compacting: true }) } }, async f => {
  const { page } = f;
  await type(f, 'after the compaction', 'Enter');
  await queueList(page).getByText('after the compaction', { exact: true }).waitFor();
  assert.deepEqual(steered(f), ['after the compaction'], 'it tried to steer first');
  assert.equal(await page.getByText(/cannot steer a compact turn/).count(), 0, 'no error is shown');
  const sent = () => f.posts.filter(post => post.path === '/api/threads/chat-a/turns').map(post => post.body.text);
  assert.deepEqual(sent(), []);
  f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-a', turn: { id: 't4', status: 'completed', items: [] } } });
  await queueList(page).waitFor({ state: 'detached' });
  assert.deepEqual(sent(), ['after the compaction'], 'the compaction\'s end sends it as a new turn');
}));

test('Send all keeps order, ignores a second press and leaves the draft and later additions alone', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await using({ routes: { '/api/threads/chat-a/steer': async () => { await gate; return {}; } } }, async f => {
    await queueMany(f, 'first', 'second', 'third');
    const all = f.page.getByRole('button', { name: 'Send all', exact: true });
    await all.click();
    try {
      await f.page.evaluate(() => document.querySelector<HTMLButtonElement>('[aria-label="Send all"]')?.click());
      await queueMany(f, 'added during send');
      await f.composer.fill('still writing');
    } finally { release(); }
    await f.page.getByText('1 message queued', { exact: true }).waitFor();
    await queueList(f.page).getByText('added during send', { exact: true }).waitFor();
    assert.deepEqual(steered(f), ['first', 'second', 'third']);
    assert.equal(await f.composer.inputValue(), 'still writing');
  });
});

test('Send all stops on refusal, keeping the failed message first and the rest untouched', () => using({
  routes: { '/api/threads/chat-a/steer': ({ text }: { text: string }) =>
    text === 'second' ? { __http: 409, error: 'Queue request refused' } : {} },
}, async f => {
  await queueMany(f, 'first', 'second', 'third');
  await f.composer.fill('save this draft');
  await f.page.getByRole('button', { name: 'Send all', exact: true }).click();
  await f.page.getByText(/Queue request refused/).waitFor();
  assert.deepEqual(steered(f), ['first', 'second']);
  assert.deepEqual(await f.page.evaluate(() => Array.from(document.querySelectorAll('.follow-up-tray li span[title]'), el => el.textContent)), ['second', 'third']);
  assert.equal(await f.composer.inputValue(), 'save this draft');
}));

test('Tab queues typed text under both preferences and still leaves an empty composer', () => using({}, async f => {
  await type(f, 'queue with steer selected', 'Tab');
  await queueList(f.page).getByText('queue with steer selected', { exact: true }).waitFor();
  await f.page.keyboard.press('Tab');
  assert.notEqual(await f.page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Message Elpis');
  await f.composer.fill('leave this intact');
  await f.page.keyboard.press('Home');
  await f.page.keyboard.press('Tab');
  assert.equal(await f.composer.inputValue(), 'leave this intact');
  assert.notEqual(await f.page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Message Elpis');
  await choose(f, 'Queue');
  await type(f, 'queue with queue selected', 'Tab');
  await queueList(f.page).getByText('queue with queue selected', { exact: true }).waitFor();
  assert.deepEqual(steered(f), []);
}));

test('switching chats during Send all keeps the batch with its owner and preserves both drafts', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await using({ routes: { '/api/threads/chat-a/steer': async () => { await gate; return {}; } } }, async f => {
    await queueMany(f, 'one', 'two');
    await f.composer.fill('first chat draft');
    await f.page.getByRole('button', { name: 'Send all', exact: true }).click();
    try {
      await f.open('chat-b');
      await f.composer.fill('other chat draft');
      assert.equal(await queueList(f.page).count(), 0);
    } finally { release(); }
    await f.open('chat-a');
    await queueList(f.page).waitFor({ state: 'detached' });
    assert.equal(await f.composer.inputValue(), 'first chat draft');
    assert.deepEqual(steered(f), ['one', 'two']);
    await f.open('chat-b');
    assert.equal(await f.composer.inputValue(), 'other chat draft');
  });
});

const finishTurn = (f: Fixture, id: string, status = 'completed') =>
  f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-a', turn: { id, status, items: [] } } });
const starts = (f: Fixture) => f.posts.filter(post => post.path === '/api/threads/chat-a/turns').map(post => post.body.text);

test('editing a queued message in empty Bash mode sends it as chat on Enter', () => using({}, async f => {
  const { page, composer } = f;
  await queueMany(f, 'pwd');
  const tray = queueList(page);
  await tray.getByText('pwd', { exact: true }).waitFor();
  finishTurn(f, 't4', 'interrupted');
  await page.getByRole('button', { name: 'Stop response', exact: true }).waitFor({ state: 'detached' });
  await composer.pressSequentially('!');
  await page.getByRole('button', { name: 'Run shell command', exact: true }).waitFor();
  assert.equal(await composer.inputValue(), '');
  await tray.getByRole('button', { name: 'Edit in composer' }).click();
  await tray.waitFor({ state: 'detached' });
  assert.equal(await composer.inputValue(), 'pwd');
  const sent = page.waitForResponse(/\/api\/threads\/chat-a\/(turns|steer|shell)$/);
  await composer.press('Enter');
  await sent;
  assert.deepEqual(f.posts.filter(post => post.path.endsWith('/shell')), []);
  assert.deepEqual(starts(f), ['pwd']);
  assert.deepEqual(steered(f), []);
}));

test('a Bash draft keeps queued text separate until returning to chat', () => using({}, async f => {
  const { page, composer } = f;
  await queueMany(f, 'queued text');
  const tray = queueList(page);
  const edit = tray.getByRole('button', { name: 'Edit in composer' });
  await edit.waitFor();
  await composer.pressSequentially('!pwd');
  await page.getByRole('button', { name: 'Run shell command', exact: true }).waitFor();
  assert.equal(await edit.count(), 0);
  await tray.getByText('queued text', { exact: true }).waitFor();
  assert.equal(await composer.inputValue(), 'pwd');
  await composer.press('Escape');
  await edit.click();
  assert.equal(await composer.inputValue(), 'queued text\n\npwd');
  assert.deepEqual(f.posts.filter(post => post.path.endsWith('/shell')), []);
}));

test('a late compacting reply catches up once, without consuming the next draft', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await using({ routes: { '/api/threads/chat-a/steer': async () => { await gate; return { compacting: true }; } } }, async f => {
    const posted = f.page.waitForRequest('**/api/threads/chat-a/steer');
    await type(f, 'after compact', 'Enter');
    await posted;
    const sent = f.page.waitForResponse('**/api/threads/chat-a/turns');
    try {
      finishTurn(f, 't4');
      await f.page.getByRole('button', { name: 'Stop response', exact: true }).waitFor({ state: 'detached' });
      await f.composer.fill('my next draft');
      assert.deepEqual(starts(f), []);
    } finally { release(); }
    await sent;
    await queueList(f.page).waitFor({ state: 'detached' });
    assert.deepEqual(steered(f), ['after compact']);
    assert.deepEqual(starts(f), ['after compact']);
    assert.equal(await f.composer.inputValue(), 'my next draft');
  });
});

test('a repeat completion cannot drain the next item while a queued turn is waiting for acknowledgement', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await using({ routes: { '/api/threads/chat-a/turns': async ({ text }: { text: string }) => {
    if (text === 'one') await gate;
    return { turn: { id: text } };
  } } }, async f => {
    await queueMany(f, 'one', 'two');
    finishTurn(f, 't4');
    const tray = f.page.locator('.follow-up-tray');
    try {
      await tray.getByText('Sending…', { exact: true }).waitFor();
      finishTurn(f, 't4');
      await tray.getByText('one', { exact: true }).waitFor();
      await tray.getByText('two', { exact: true }).waitFor();
      assert.equal(await tray.getByRole('button', { name: 'Send all' }).isDisabled(), true);
    } finally { release(); }
    await tray.getByText('1 message queued', { exact: true }).waitFor();
    assert.deepEqual(starts(f), ['one']);
    f.emit('message', { method: 'turn/started', params: { threadId: 'chat-a', turn: { id: 'one' } } });
    finishTurn(f, 'one');
    await tray.waitFor({ state: 'detached' });
    assert.deepEqual(starts(f), ['one', 'two']);
  });
});

test('Stop during a slow Send all keeps the untouched items queued until the next normal completion', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await using({ routes: { '/api/threads/chat-a/steer': async () => { await gate; return { turnId: 't4' }; } } }, async f => {
    await queueMany(f, 'first', 'later');
    const posted = f.page.waitForRequest('**/api/threads/chat-a/steer');
    await f.page.getByRole('button', { name: 'Send all', exact: true }).click();
    try {
      await posted;
      await f.page.getByRole('button', { name: 'Stop response', exact: true }).click();
      finishTurn(f, 't4', 'interrupted');
    } finally { release(); }
    await f.page.getByText('1 message queued', { exact: true }).waitFor();
    await queueList(f.page).getByText('later', { exact: true }).waitFor();
    assert.deepEqual(steered(f), ['first']);
    assert.deepEqual(starts(f), []);
    f.emit('message', { method: 'turn/started', params: { threadId: 'chat-a', turn: { id: 'later-turn' } } });
    finishTurn(f, 'later-turn');
    await queueList(f.page).waitFor({ state: 'detached' });
    assert.deepEqual(starts(f), ['later']);
  });
});

for (const early of [true, false]) test(`a queued image keeps its place when decoding finishes ${early ? 'before' : 'after'} completion`, () =>
  using({ width: 1130, colorScheme: early ? 'light' : 'dark' }, async f => {
    const { page, composer } = f;
    if (!early) await page.setViewportSize({ width: 680, height: 760 });
    await composer.fill('first picture');
    const finishReading = await pasteImage(composer, 'diagram.png', true);
    await composer.press('Alt+Enter');
    const tray = queueList(page);
    await tray.getByText(/Preparing.*diagram.png/).waitFor();
    await type(f, 'later text', 'Alt+Enter');
    await tray.getByText('later text', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Send all', exact: true }).isDisabled(), true);
    await composer.press('Control+Enter');
    assert.deepEqual(steered(f), []);
    if (process.env.ELPIS_REVIEW_SHOTS)
      await page.screenshot({ path: `${process.env.ELPIS_REVIEW_SHOTS}/queued-image-${early ? 'wide' : 'narrow'}.png` });
    if (!early) {
      finishTurn(f, 't4');
      await page.getByRole('button', { name: 'Stop response', exact: true }).waitFor({ state: 'detached' });
      assert.deepEqual(starts(f), []);
    }
    await finishReading();
    if (early) {
      await tray.getByText('first picture', { exact: true }).waitFor();
      assert.deepEqual(starts(f), []);
      finishTurn(f, 't4');
    }
    await tray.getByText('1 message queued', { exact: true }).waitFor();
    assert.deepEqual(starts(f), ['first picture']);
    assert.partialDeepStrictEqual(f.posts.find(post => post.path.endsWith('/turns'))?.body, { attachments: [{ type: 'image' }] });
    f.emit('message', { method: 'turn/started', params: { threadId: 'chat-a', turn: { id: 't-new' } } });
    finishTurn(f, 't-new');
    await tray.waitFor({ state: 'detached' });
    assert.deepEqual(starts(f), ['first picture', 'later text']);
  }));
