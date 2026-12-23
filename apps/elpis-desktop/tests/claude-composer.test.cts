// The message box as Claude's desktop app has it: an @ opens a picker of the project's files and the person's other
// chats (arrows, Enter or Tab, Escape); the "+" menu offers what Elpis can do and nothing that does nothing; and the
// send button is a cut-corner button inside the box, whatever the theme. Local bridge fixture; no engine or model.
const { test } = require('node:test');
const assert = require('node:assert/strict');
type Locator = { getByRole(role: string, options?: object): Locator; getByText(text: string): Locator; locator(selector: string): Locator; allInnerTexts(): Promise<string[]>; innerText(): Promise<string>; waitFor(options?: object): Promise<void>; click(): Promise<void>; fill(text: string): Promise<void>; inputValue(): Promise<string>; getAttribute(name: string): Promise<string | null>; first(): Locator; evaluate<T>(fn: (node: HTMLElement) => T): Promise<T> };
type Page = Locator & { reload(): Promise<unknown>; keyboard: { type(text: string): Promise<void>; press(key: string): Promise<void>; down(key: string): Promise<void>; up(key: string): Promise<void> }; waitForFunction(fn: () => boolean): Promise<void>; waitForEvent(name: 'filechooser'): Promise<{ element(): Locator; setFiles(file: { name: string; mimeType: string; buffer: Buffer }): Promise<void> }> };
type Post = { path: string; body: { text: string; mentions?: { name: string; path: string; kind?: string }[] } };
type Fixture = { page: Page; composer: Locator; errors: string[]; posts: Post[]; open(id: string): Promise<void>; close(): Promise<void> };
const { fixture, CWD } = require('./parity-fixture.cts') as {
  fixture(options: {
    running?: boolean; colorScheme?: string; routes?: Record<string, () => unknown>; threads?: object[]; readyThreadId?: string;
  }): Promise<Fixture>; CWD: string };

async function using(options: { running?: boolean; colorScheme?: string }, run: (f: Fixture) => Promise<void>) {
  const f = await fixture(options);
  try { await run(f); assert.deepEqual(f.errors, []); } finally { await f.close(); }
}
const picker = (page: Page) => page.getByRole('listbox', { name: 'Mentions' });
const listed = (list: Locator) => list.locator('.slash-name').allInnerTexts();
const chosen = (list: Locator) => list.getByRole('option', { selected: true }).locator('.slash-name').innerText();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const sent = (f: Fixture, suffix: string) => f.posts.filter(post => post.path === `/api/threads/chat-a/${suffix}`);
const eventually = async <T,>(check: () => Promise<T>): Promise<T> => { const end = Date.now() + 4000; for (;;) { try { return await check(); } catch (error) { if (Date.now() > end) throw error; await new Promise(resolve => setTimeout(resolve, 50)); } } };

test('a callable ChatGPT app is selected and sent as a native app mention', async () => {
  const id = 'e4f07a20-21fa-4f13-a041-693c3fbfd287';
  const f = await fixture({
    readyThreadId: id,
    threads: [{ id, name: 'Chat', cwd: CWD, model: 'gpt-test', modelProvider: 'openai', status: { type: 'idle' } }],
    routes: {
      '/api/customize': () => ({ skills: { data: [] }, plugins: { data: [] }, connectors: { data: [] } }),
      '/api/customize/apps/mentions': () => ({ apps: [{ id: 'slack', name: 'Slack' }] }),
    },
  });
  try {
    await f.open(id);
    await f.composer.click(); await f.page.keyboard.type('use @Slack');
    await picker(f.page).getByRole('option', { name: /Slack/ }).waitFor(); await f.page.keyboard.press('Enter');
    await f.page.keyboard.press('Enter');
    await eventually(async () => {
      const sent = f.posts.filter(post => post.path === `/api/threads/${id}/turns`);
      assert.equal(sent.length, 1);
      assert.deepEqual(sent[0]?.body.mentions, [{ name: 'Slack', path: 'app://slack' }]);
    });
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('slash and dollar reuse the same skills without waiting for integration discovery', async () => {
  let reads = 0, full = 0;
  const f = await fixture({ routes: {
    '/api/customize/skills/mentions': () => {
      reads++;
      return { data: [{ id: 'writer', name: 'Writer', path: '/skills/writer/SKILL.md', enabled: true }] };
    },
    '/api/customize': () => { full++; return { __http: 503, error: 'Offline' }; },
  } });
  try {
    await f.open('chat-a');
    await f.composer.fill('/writer');
    await f.page.getByRole('option', { name: /writer/ }).waitFor();
    const before = reads;
    for (const prefix of ['use ', 'again ']) {
      await f.composer.fill(prefix);
      await f.page.keyboard.type('$');
      assert.ok((await listed(picker(f.page))).includes('writer'));
      await f.page.keyboard.press('Escape');
    }
    assert.equal(reads, before);
    assert.equal(full, 0);
    await f.composer.fill('use $wr');
    await f.page.keyboard.press('Tab');
    assert.equal(await f.composer.inputValue(), 'use $writer ');
  } finally { await f.close(); }
});

test('a selected skill survives switching chats, reload, and a refused send', async () => {
  let attempts = 0;
  const skill = { name: 'writer', path: '/skills/writer/SKILL.md', kind: 'skill' };
  const f = await fixture({ routes: {
    '/api/customize': () => ({ skills: { data: [{ id: 'writer', name: 'Writer', path: skill.path, enabled: true }] }, plugins: { data: [] }, connectors: { data: [] } }),
    '/api/threads/chat-a/turns': () => ++attempts === 1 ? { __http: 503, error: 'Try again' } : { turn: { id: 'retry-turn' } },
  } });
  try {
    await f.open('chat-a'); await f.composer.click(); await f.page.keyboard.type('use @writer');
    await picker(f.page).getByRole('option', { name: /writer/ }).waitFor(); await f.page.keyboard.press('Enter');
    await f.open('chat-b'); await f.open('chat-a');
    assert.equal(await f.composer.inputValue(), 'use @writer ');
    await f.page.reload(); await f.open('chat-a');
    assert.equal(await f.composer.inputValue(), 'use @writer ');
    await f.composer.click();
    await f.page.keyboard.press('Enter');
    await eventually(async () => { assert.equal(await f.composer.inputValue(), 'use @writer '); assert.equal(sent(f, 'turns').length, 1); });
    assert.deepEqual(sent(f, 'turns')[0]?.body.mentions, [skill]);
    await f.composer.click(); await f.page.keyboard.press('Enter');
    await eventually(async () => { assert.equal(sent(f, 'turns').length, 2); });
    assert.deepEqual(sent(f, 'turns')[1]?.body.mentions, [skill]);
  } finally { await f.close(); }
});

test('typing @ lists the project files and the other chats; arrows move, Enter inserts, Escape closes', () => using({}, async f => {
  const { page, composer } = f;
  await f.open('chat-a'); await composer.click();
  await page.keyboard.type('@');
  const list = picker(page); await list.waitFor();
  const all = await listed(list);
  for (const name of ['README.md', 'src/app.ts', 'src/lib/parser.ts', 'Write the docs', 'Plan the release']) assert.ok(all.includes(name), `${name} is offered: ${all}`);
  assert.ok(!all.includes('Fix the parser'), 'the chat on screen is not offered');
  await page.keyboard.press('ArrowDown'); assert.equal(await chosen(list), 'package.json');
  await page.keyboard.press('ArrowUp'); assert.equal(await chosen(list), 'README.md');
  await page.keyboard.press('ArrowUp'); assert.equal(await chosen(list), 'Plan the release', 'the list wraps');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.type('app');
  assert.equal((await listed(list))[0], 'src/app.ts', 'typing narrows the list');
  await page.keyboard.press('Enter');
  await list.waitFor({ state: 'hidden' });
  assert.equal(await composer.inputValue(), '@src/app.ts ', 'Enter inserts the choice and does not send');
  assert.equal(sent(f, 'turns').length, 0);
  await page.keyboard.type('@lex'); await list.waitFor();
  await page.keyboard.press('Tab');
  assert.equal(await composer.inputValue(), '@src/app.ts @src/lib/lexer.ts ', 'Tab inserts too');
  await page.keyboard.type('@par'); await list.waitFor();
  await page.keyboard.press('Escape'); await list.waitFor({ state: 'hidden' });
  assert.equal(await composer.inputValue(), '@src/app.ts @src/lib/lexer.ts @par', 'Escape closes the list and leaves the text');
}));

test('a chosen file travels as a native mention beside the @name in the text', () => using({}, async f => {
  const { page, composer } = f;
  await f.open('chat-a'); await composer.click();
  await page.keyboard.type('look at @app'); await picker(page).waitFor(); await page.keyboard.press('Enter');
  await page.keyboard.type('now'); await page.keyboard.press('Enter');
  const [turn] = await eventually(async () => { const posts = sent(f, 'turns'); assert.equal(posts.length, 1); return posts; });
  if (!turn) throw new Error('Expected a turn');
  assert.equal(turn.body.text, 'look at @src/app.ts now');
  assert.deepEqual(turn.body.mentions, [{ name: 'src/app.ts', path: `${CWD}/src/app.ts` }]);
}));

test('a chosen chat travels as a mention too, and a mention whose @name was deleted is not sent', () => using({}, async f => {
  const { page, composer } = f;
  await f.open('chat-a'); await composer.click();
  await page.keyboard.type('compare with @Write'); await picker(page).waitFor(); await page.keyboard.press('Enter');
  assert.equal(await composer.inputValue(), 'compare with @Write the docs ');
  await page.keyboard.press('Enter');
  const [turn] = await eventually(async () => { const posts = sent(f, 'turns'); assert.equal(posts.length, 1); return posts; });
  if (!turn) throw new Error('Expected a turn');
  assert.deepEqual(turn.body.mentions, [{ name: 'Write the docs', path: 'thread://chat-b' }]);
}));

test('deleting the @name from the text drops its mention', () => using({}, async f => {
  const { page, composer } = f;
  await f.open('chat-a'); await composer.click();
  await page.keyboard.type('@readme'); await picker(page).waitFor(); await page.keyboard.press('Enter');
  await composer.fill('plain words');
  await page.keyboard.press('Enter');
  const [turn] = await eventually(async () => { const posts = sent(f, 'turns'); assert.equal(posts.length, 1); return posts; });
  if (!turn) throw new Error('Expected a turn');
  assert.equal(turn.body.text, 'plain words'); assert.equal('mentions' in turn.body, false);
}));

test('while a turn runs the mention rides the steer, and a queued follow-up keeps it until it is sent', () => using({ running: true }, async f => {
  const { page, composer } = f;
  await f.open('chat-a'); await composer.click();
  await page.keyboard.type('@app'); await picker(page).waitFor(); await page.keyboard.press('Enter'); await page.keyboard.type('first'); await page.keyboard.press('Enter');
  const [steer] = await eventually(async () => { const posts = sent(f, 'steer'); assert.equal(posts.length, 1); return posts; });
  if (!steer) throw new Error('Expected a steer');
  assert.deepEqual(steer.body.mentions, [{ name: 'src/app.ts', path: `${CWD}/src/app.ts` }]);
  await eventually(async () => assert.equal(await composer.inputValue(), '')); await composer.click();
  await page.keyboard.type('@lex'); await picker(page).waitFor(); await page.keyboard.press('Tab'); await page.keyboard.type('second');
  await page.keyboard.down('Control'); await page.keyboard.press('Enter'); await page.keyboard.up('Control');
  await page.getByRole('list', { name: 'Queued follow-ups' }).waitFor();
  assert.equal(sent(f, 'steer').length, 1, 'queued, not sent');
  await page.getByRole('button', { name: 'Send now', exact: true }).click();
  const posts = await eventually(async () => { const all = sent(f, 'steer'); assert.equal(all.length, 2); return all; });
  if (!posts[1]) throw new Error('Expected a second steer');
  assert.deepEqual(posts[1].body.mentions, [{ name: 'src/lib/lexer.ts', path: `${CWD}/src/lib/lexer.ts` }]);
}));

test('the + menu offers Add files or photos, Mention, Slash commands and Plan mode, each doing its thing, and no folder item', () => using({}, async f => {
  const { page, composer } = f;
  await f.open('chat-a');
  const plus = page.getByRole('button', { name: 'Add files and more', exact: true });
  const items = async () => (await page.getByRole('menu').getByRole('menuitem').allInnerTexts()).map(text => (text.split('\n')[0] ?? '').trim());
  await plus.click(); await page.getByRole('menu').getByRole('menuitem').first().waitFor();
  assert.deepEqual(await items(), ['Add files or photos', 'Mention', 'Slash commands', 'Plan mode', 'Run as a shell command']);
  await page.keyboard.press('Escape');
  await plus.click(); await page.getByRole('menuitem', { name: /^Mention/ }).click();
  await picker(page).waitFor();
  assert.equal(await composer.inputValue(), '@');
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Message Elpis'); // the menu hands the focus back to the box
  await composer.fill('');
  await plus.click(); await page.getByRole('menuitem', { name: /^Slash commands/ }).click();
  await page.getByRole('listbox', { name: 'Slash commands' }).waitFor();
  assert.equal(await composer.inputValue(), '/');
  await composer.fill('some words');
  await plus.click();
  assert.equal(await page.getByRole('menuitem', { name: /^Slash commands/ }).getAttribute('aria-disabled'), 'true', 'a command starts a message, so it waits for an empty box');
  await page.keyboard.press('Escape');
}));

test('Add files or photos opens one chooser for pictures and documents alike; a picture lands in the message', () => using({}, async f => {
  const { page } = f;
  await f.open('chat-a');
  const plus = page.getByRole('button', { name: 'Add files and more', exact: true });
  await plus.click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: /^Add files or photos/ }).click()]);
  const accept = await chooser.element().getAttribute('accept');
  assert.match(accept, /application\/pdf/); assert.match(accept, /image\/png,image\/jpeg,image\/webp,image\/gif/);
  await chooser.setFiles({ name: 'pic.png', mimeType: 'image/png', buffer: PNG });
  await page.getByRole('list', { name: 'Message attachments' }).getByText('pic.png').waitFor();
}));

for (const colorScheme of ['light']) for (const running of [false, true]) {
  test(`the send button is a cut-corner button inside the box (${colorScheme}, ${running ? 'a turn running' : 'idle'})`, () => using({ colorScheme, running }, async f => {
    const { page, composer } = f;
    await f.open('chat-a'); await composer.fill('a message');
    const button = page.getByRole('button', { name: running ? 'Send follow-up' : 'Send message', exact: true });
    await button.waitFor();
    const look = await button.evaluate(node => { const style = getComputedStyle(node), box = node.getBoundingClientRect(), composer = node.closest('.composer');
      if (!composer) throw new Error('Send button has no composer');
      const outer = composer.getBoundingClientRect();
      return { clip: style.clipPath, radii: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius], shape: style.getPropertyValue('corner-top-left-shape'), right: outer.right - box.right, bottom: outer.bottom - box.bottom, left: box.left - outer.left, top: box.top - outer.top }; });
    assert.equal(look.clip, 'none', 'focus rings follow the native bevel without clipping');
    assert.deepEqual(look.radii, ['7px', '0px', '7px', '0px']);
    assert.match(look.shape, /bevel|superellipse\(0\)/);
    for (const side of ['right', 'bottom', 'left', 'top'] as const) assert.ok(look[side] >= 6, `${side} edge sits inside the box with room: ${look[side]}px`);
  }));
}

test('a multiword @ plugin sends its enabled entry skill and native plugin together', async () => {
  const id = 'design-kit@catalog', name = 'Design Kit', path = '/skills/design-kit/index/SKILL.md';
  const skills = { data: [{ id: 'design-kit:index', name, path, plugin: id, enabled: true }] };
  const f = await fixture({ routes: {
    '/api/customize/skills/mentions': () => skills,
    '/api/customize': () => ({ skills, plugins: { data: [{ id, name, enabled: true }] }, connectors: { data: [] } }),
  } });
  try {
    await f.open('chat-a');
    await f.composer.fill('use @Design Kit');
    const list = picker(f.page);
    await list.getByRole('option', { name: /Design Kit/ }).waitFor();
    assert.deepEqual(await listed(list), [name]);
    await f.page.keyboard.press('Tab');
    assert.equal(await f.composer.inputValue(), 'use @Design Kit ');
    await f.page.keyboard.press('Enter');
    await eventually(async () => assert.deepEqual(sent(f, 'turns')[0]?.body.mentions, [
      { name, path: 'plugin://' + id }, { name, path, kind: 'skill' },
    ]));
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
