const { reopenChat } = require('./controls.cts');
const test: typeof import('node:test').test = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs/promises') = require('node:fs/promises');
const path: typeof import('node:path') = require('node:path');
type Item = { id: string; type: string; [key: string]: unknown };
type Bounds = { x: number; y: number; width: number; height: number };
type Locator = {
  locator(selector: string): Locator;
  getByText(text: string, options?: object): Locator;
  allTextContents(): Promise<string[]>;
  waitFor(options?: object): Promise<void>;
  click(): Promise<void>;
  fill(value: string): Promise<void>;
  press(key: string): Promise<void>;
  inputValue(): Promise<string>;
  count(): Promise<number>;
  boundingBox(): Promise<Bounds | null>;
};
type Page = {
  locator(selector: string): Locator;
  getByText(text: string, options?: object): Locator;
  getByRole(role: string, options?: object): Locator;
  waitForResponse(fn: (response: { url(): string; request(): { method(): string } }) => boolean): Promise<unknown>;
  evaluate<T>(fn: () => T): Promise<Awaited<T>>;
  reload(): Promise<void>;
  screenshot(options: object): Promise<void>;
};
type Fixture = {
  page: Page; composer: Locator; posts: { path: string }[]; errors: unknown[];
  turns: [string, string, string, Item[]?][];
  open(id: string): Promise<void>; close(): Promise<void>;
  emit(event: string, data: object): void; disconnectEvents(): void;
};
type Thread = { id: string; name: string; preview: string; cwd: string; model: string; modelProvider: string; status: { type: string }; desktopAccess: { writable: boolean; mode: string } };
const { fixture, THREADS }: { fixture(options: object): Promise<Fixture>; THREADS: Thread[] } = require('./parity-fixture.cts');
const { scrollToLoadEarlier }: { scrollToLoadEarlier(page: Page): Promise<void> } = require('./controls.cts');

for (const mode of ['live', 'reopened', 'interrupted']) test(`compaction completion is reported only after its completion event (${mode})`, async t => {
  const original = THREADS[0]; assert.ok(original);
  const thread = { ...original, status: { type: 'active' } };
  const item = { id: 'pending-compact', type: 'contextCompaction' };
  const entries = [{ turnId: 't4', item, startedAtMs: Date.now() }];
  const f = await fixture({ running: true, routes: mode === 'reopened' ? {
    '/api/threads/chat-a': () => ({ thread, data: entries, nextCursor: null }),
  } : {} });
  t.after(() => f.close());
  if (mode === 'reopened') await f.page.locator('.thread-row[data-thread-id="chat-a"] .thread-link').click();
  else await f.open('chat-a');
  if (mode !== 'reopened') f.emit('message', { method: 'item/started', params: { threadId: 'chat-a', turnId: 't4', item } });
  const line = f.page.locator('.context-event');
  await line.getByText('Compacting the context', { exact: true }).waitFor();
  assert.equal(await line.getByText('Compacted the context', { exact: true }).count(), 0);
  const shots = path.join(process.env.HOME ?? '.', '.cache/elpis-shots');
  await fs.mkdir(shots, { recursive: true });
  await f.page.screenshot({ path: path.join(shots, `compaction-${mode}-running.png`) });
  if (mode === 'interrupted') {
    f.emit('message', { method: 'thread/status/changed', params: { threadId: 'chat-a', status: { type: 'idle' } } });
    await line.getByText('Compaction did not complete', { exact: true }).waitFor();
    assert.equal(await line.getByText('Compacted the context', { exact: true }).count(), 0);
  } else {
    f.emit('message', { method: 'item/completed', params: { threadId: 'chat-a', turnId: 't4', item } });
    await line.getByText('Compacted the context', { exact: true }).waitFor();
    assert.equal(await line.getByText('Compacting the context', { exact: true }).count(), 0);
  }
  await f.page.screenshot({ path: path.join(shots, `compaction-${mode}-settled.png`) });
  assert.deepEqual(f.errors, []);
});

test('a follow-up stays after earlier work when the loaded history starts mid-turn', async t => {
  const turnId = 't4';
  const original = THREADS[0]; assert.ok(original);
  const thread = { ...original, status: { type: 'active' } };
  const entry = (item: Item) => ({ turnId, item });
  const entries = [
    entry({ id: 'command-before', type: 'commandExecution', command: 'echo first', status: 'completed' }),
    entry({ id: 'reply-before', type: 'agentMessage', text: 'Earlier reply.' }),
    entry({ id: 'command-next', type: 'commandExecution', command: 'echo second', status: 'completed' }),
    entry({ id: 'compaction', type: 'contextCompaction', status: 'completed' }),
    entry({ id: 'reply-latest', type: 'agentMessage', text: 'All green.' }),
  ];
  const f = await fixture({ running: true, routes: {
    '/api/threads/chat-a': (_body: unknown, url: URL) => url.searchParams.has('cursor')
      ? { thread, data: [entry({ id: 'first-prompt', type: 'userMessage', content: [{ type: 'text', text: 'First prompt.' }] })], nextCursor: null }
      : { thread, data: [...entries].reverse(), nextCursor: 'earlier' },
    '/api/threads/chat-a/steer': () => ({ turnId }),
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  // The earlier page may load at once when the history is short; either way the loaded turn is shown.
  await f.page.getByText('All green.', { exact: true }).waitFor();
  const order = () => f.page.locator('.activity-group, .message.user, .message.agent, .context-event').allTextContents();
  const checkOrder = async (expected: string[]) => {
    const rows = await order();
    let previous = -1;
    for (const text of expected) {
      const next = rows.findIndex((row, index) => index > previous && row.includes(text));
      assert.ok(next > previous, `Missing or reordered ${text}: ${rows.join(' | ')}`);
      previous = next;
    }
  };
  const earlier = ['Ran', 'Earlier reply.', 'Ran', 'Compacted the context', 'All green.'];
  await checkOrder(earlier);
  await f.composer.fill('Follow up now.');
  await f.composer.press('Enter');
  await f.page.locator('.message.user').getByText('Follow up now.', { exact: true }).waitFor();
  await checkOrder([...earlier, 'Follow up now.']);

  const echo = { id: 'follow-up-echo', type: 'userMessage', content: [{ type: 'text', text: 'Follow up now.' }] };
  const later = { id: 'reply-after', type: 'agentMessage', text: 'Later reply.' };
  for (const item of [echo, later]) {
    entries.push(entry(item));
    f.emit('message', { method: 'item/completed', params: { threadId: 'chat-a', turnId, item } });
  }
  await f.page.getByText('Later reply.', { exact: true }).waitFor();
  await checkOrder([...earlier, 'Follow up now.', 'Later reply.']);
  const refreshed = f.page.waitForResponse(response => new URL(response.url()).pathname === '/api/threads/chat-a' && response.request().method() === 'GET');
  await reopenChat(f.page);
  await refreshed;
  await checkOrder([...earlier, 'Follow up now.', 'Later reply.']);
  assert.equal(await f.page.getByText('Follow up now.', { exact: true }).count(), 1);
  assert.equal(f.posts.filter(post => post.path === '/api/threads/chat-a/steer').length, 1);
  await scrollToLoadEarlier(f.page);
  await f.page.getByText('First prompt.', { exact: true }).waitFor();
  await checkOrder(['First prompt.', ...earlier, 'Follow up now.', 'Later reply.']);
  await f.page.reload();
  await f.open('chat-a');
  await f.page.getByText('Later reply.', { exact: true }).waitFor();
  await checkOrder([...earlier, 'Follow up now.', 'Later reply.']);
  assert.equal(await f.page.getByText('Follow up now.', { exact: true }).count(), 1);
  assert.equal(f.posts.filter(post => post.path === '/api/threads/chat-a/steer').length, 1);
  assert.deepEqual(f.errors, []);
});

for (const colorScheme of ['light']) test(`three messages appear immediately during a turn and keep their position after acknowledgement (${colorScheme})`, { timeout: 30000 }, async t => {
  let release: (() => void) | undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  assert.ok(release); const releaseGate = release;
  const delivered: string[] = [];
  const f = await fixture({ running: true, colorScheme, routes: { '/api/threads/chat-a/steer': async (body: { text: string }) => { delivered.push(body.text); await gate; return { turnId: 't4' }; } } });
  t.after(async () => { releaseGate(); await f.close(); });
  await f.open('chat-a');
  for (const text of ['First live message', 'Second live message', 'Third live message']) {
    await f.composer.fill(text); await f.composer.press('Enter');
    const bubble = f.page.locator('.message.user').getByText(text, { exact: true });
    await bubble.waitFor({ timeout: 500 });
    const bounds = await bubble.boundingBox(), viewport = await f.page.locator('.chat-scroll').boundingBox();
    assert.ok(bounds && viewport);
    assert.ok(bounds.y >= viewport.y - 1 && bounds.y + bounds.height <= viewport.y + viewport.height + 1, 'The sent message is visible in the chat viewport');
    assert.equal(await f.composer.inputValue(), '', 'Enter clears only the submitted text');
  }
  assert.deepEqual(delivered, ['First live message', 'Second live message', 'Third live message']);
  const items = delivered.map((text, index) => ({ id: `echo-${index}`, type: 'userMessage', content: [{ type: 'text', text }] }));
  for (const item of items) f.emit('message', { method: 'item/completed', params: { threadId: 'chat-a', turnId: 't4', item } });
  releaseGate();
  const lastTurn = f.turns.at(-1); assert.ok(lastTurn); lastTurn[3] = items;
  const refreshed = f.page.waitForResponse(response => new URL(response.url()).pathname === '/api/threads/chat-a' && response.request().method() === 'GET');
  await reopenChat(f.page);
  await refreshed;
  await f.page.evaluate(() => new Promise<number>(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await f.page.getByText('Third live message', { exact: true }).waitFor();
  const order = await f.page.locator('.message.user, .message.agent').allTextContents();
  assert.ok(order.findIndex(s => s.includes('All green.')) < order.findIndex(s => s.includes('First live message')), order.join('\n'));
  assert.ok(order.findIndex(s => s.includes('First live message')) < order.findIndex(s => s.includes('Second live message')));
  assert.ok(order.findIndex(s => s.includes('Second live message')) < order.findIndex(s => s.includes('Third live message')));
  for (const text of delivered) assert.equal(await f.page.getByText(text, { exact: true }).count(), 1);
  if (process.env.ELPIS_LIVE_EVIDENCE) {
    await fs.mkdir(process.env.ELPIS_LIVE_EVIDENCE, { recursive: true });
    await f.page.screenshot({ path: path.join(process.env.ELPIS_LIVE_EVIDENCE, `chat-${colorScheme}.png`) });
  }
});

test('hook prompts stay out of saved and live turns while matching chat messages and Working remain visible', async t => {
  const original = THREADS[0]; assert.ok(original);
  const thread = { ...original, status: { type: 'active' } };
  const text = 'Retry with tests.';
  const hook = (id: string) => ({ id, type: 'hookPrompt', fragments: [{ hookRunId: 'run-' + id, text }] });
  const now = Date.now();
  const earlier = now - 7_200_000;
  const entries = [
    { turnId: 't1', item: { id: 'ask', type: 'userMessage', content: [{ type: 'text', text }] }, startedAtMs: earlier },
    { turnId: 't1', item: hook('mixed'), startedAtMs: earlier },
    { turnId: 't1', item: { id: 'reply', type: 'agentMessage', text: 'Saved reply.' }, startedAtMs: earlier },
    { turnId: 't2', item: hook('finished'), startedAtMs: now - 1000, completedAtMs: now - 1000 },
    { turnId: 't4', item: hook('running'), startedAtMs: now },
  ];
  const f = await fixture({ running: true, chat: [['t1', text, 'Saved reply.']], routes: {
    '/api/threads/chat-a': () => ({ thread, data: [...entries].reverse(), nextCursor: null }),
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  const { page } = f;
  await page.locator('.turn-working').waitFor();
  await page.locator('.message.user').getByText(text, { exact: true }).waitFor();
  assert.equal(await page.locator('section.turn').count(), 1, 'neither hook-only turn creates a row');
  assert.equal(await page.locator('.turn-time, .worked-for').count(), 0, 'no time separator or work disclosure for hooks');

  const emit = (method: string, item: Item) => f.emit('message', { method, params: { threadId: 'chat-a', turnId: 't4', item } });
  for (const item of [hook('live'), hook('next')]) {
    emit('item/started', item);
    emit('item/completed', item);
  }
  emit('item/completed', { id: 'answer', type: 'agentMessage', text });
  await page.locator('.message.agent').getByText(text, { exact: true }).waitFor();
  assert.equal(await page.locator('section.turn').count(), 2);
  assert.equal(await page.locator('section.turn').getByText(text, { exact: true }).count(), 2);
  assert.equal(await page.locator('.worked-for, .activity-group').count(), 0);
  assert.equal(await page.locator('.turn-working').count(), 1, 'repeated hook events keep one Working indicator');
  f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-a', turn: { id: 't4', status: 'completed' } } });
  await page.locator('.turn-working').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.worked-for').count(), 0, 'completed hooks do not become folded work');
  assert.deepEqual(f.errors, []);
});

test('a busy chat recovers a missed command result and reply once after losing the send acknowledgement',
  { timeout: 30000 }, async t => {
  const chat = Array.from({ length: 96 }, (_, i) => ['old-' + i, 'Question ' + i, 'Reply ' + i]);
  const prompt = 'Check the parser again.', draft = 'Keep these notes for later.';
  const reply = 'All parser checks passed.';
  const command = {
    id: 'check-parser', type: 'commandExecution', command: 'check parser', status: 'inProgress',
    commandActions: [{ type: 'unknown', command: 'check parser' }], aggregatedOutput: '',
  };
  let acknowledgement: import('node:http').ServerResponse | undefined;
  const f = await fixture({ chat, routes: {
    '/api/threads/chat-a/turns': (_body: unknown, _url: URL, response: import('node:http').ServerResponse) => {
      acknowledgement = response;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"turn":');
    },
  } });
  t.after(async () => { acknowledgement?.destroy(); await f.close(); });
  await f.open('chat-a');
  const { page, composer } = f;
  const sent = page.waitForResponse(response => new URL(response.url()).pathname === '/api/threads/chat-a/turns');
  await composer.fill(prompt);
  await composer.press('Enter');
  await sent;
  assert.ok(acknowledgement);
  const turnId = 't-new';
  const event = (method: string, params: object) => f.emit('message', {
    method, params: { threadId: 'chat-a', turnId, ...params },
  });
  event('turn/started', { turn: { id: turnId } });
  event('item/completed', { item: { id: 'u-' + turnId, type: 'userMessage', content: [{ type: 'text', text: prompt }] } });
  event('item/started', { item: command });
  event('item/commandExecution/outputDelta', { itemId: command.id, delta: 'Checking parser' });
  await page.locator('section.turn .activity-group > summary').click();
  await page.locator('section.turn .step-output').getByText('Checking parser', { exact: true }).waitFor();
  await composer.fill(draft);
  acknowledgement.destroy();
  f.disconnectEvents();
  await page.getByText('Reconnecting to Elpis').waitFor();

  // The tool and the turn finish while the stream is down. Only the recovery read can reveal them.
  const result = 'Checking parser\n12 checks passed';
  f.turns.push([turnId, prompt, reply, [{ ...command, status: 'completed', exitCode: 0, aggregatedOutput: result }]]);
  const answer = page.locator('.message.agent').getByText(reply, { exact: true });
  await answer.waitFor({ timeout: 12000 });
  await page.locator('.turn-working').waitFor({ state: 'detached' });
  assert.equal(await page.locator('section.turn').count(), chat.length + 1);
  assert.equal(await page.locator('.message.user').getByText(prompt, { exact: true }).count(), 1);
  assert.equal(await answer.count(), 1);
  await page.locator('.worked-for > summary').click();
  await page.locator('section.turn .activity-group > summary').click();
  await page.locator('section.turn .step-output').waitFor();
  assert.deepEqual(await page.locator('section.turn .step-output').allTextContents(), [result]);
  assert.equal(await composer.inputValue(), draft);
  assert.equal(f.posts.filter(post => /\/(turns|steer)$/.test(post.path)).length, 1, 'recovery never replays the send');
  assert.deepEqual(f.errors, []);
});
