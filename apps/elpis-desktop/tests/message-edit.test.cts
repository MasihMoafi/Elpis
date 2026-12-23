const { reopenChat } = require('./controls.cts');
// Sent-message pencil against the exported UI. Only the earlier page is missing;
// a visible previous-turn boundary proves that the selected later turn is complete.
import type { TestContext } from 'node:test';
const { test }: typeof import('node:test') = require('node:test');
const assert = require('node:assert/strict');
const { fixture, CWD, PNG } = require('./parity-fixture.cts');

const PROMPT = 'Private pencil verdict 714\n\nمتن فارسی';
const user = (turnId: string, id: string, text: string, picture = false) => ({ turnId, item: { id, type: 'userMessage', content: [
  { type: 'text', text },
  ...(picture ? [{ type: 'image', name: 'sample.png', url: `data:image/png;base64,${PNG.toString('base64')}` }] : []),
] } });
const reply = (turnId: string, text: string) => ({ turnId, item: { id: `reply-${turnId}`, type: 'agentMessage', text } });
type Locator = { evaluate<T>(fn: (element: Element) => T): Promise<T>; locator(selector: string): Locator; last(): Locator; filter(options: object): Locator; getByRole(role: string, options?: object): Locator; click(): Promise<void>; dblclick(): Promise<void>; fill(value: string): Promise<void>; press(value: string): Promise<void>; inputValue(): Promise<string>; innerText(): Promise<string>; count(): Promise<number>; waitFor(): Promise<void> };
type Page = {
  locator(selector: string): Locator;
  getByRole(role: string, options: object): Locator;
  getByText(text: string, options: object): Locator;
  keyboard: { press(key: string): Promise<void> };
  evaluate<T>(fn: () => Promise<T>): Promise<T>;
};
type Fixture = {
  emit(event: string, data: object): void;
  page: Page;
  composer: Locator;
  posts: { path: string; body: unknown }[];
  errors: unknown[];
  open(id: string): Promise<void>;
  close(): Promise<void>;
};
type History = (ReturnType<typeof user> | ReturnType<typeof reply>)[];
type Control = { history: History; allow(): void };
const thread = { id: 'chat-a', name: 'Fix the parser', cwd: CWD, model: 'claude-opus-5-5', modelProvider: 'anthropic-credits', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } };
const eventually = async (check: () => Promise<void>) => {
  const deadline = Date.now() + 4000;
  for (;;) { try { return await check(); } catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 40)); } }
};
async function using(
  t: TestContext,
  extra: Record<string, unknown>,
  run: (f: Fixture, control: Control) => Promise<void>,
  { prompt = PROMPT, colorScheme = 'light', nativeClipboard = false, picture = false } = {},
) {
  const history: History = [user('earlier', 'earlier-user', 'Earlier input'), reply('earlier', 'Earlier reply'), user('latest', 'latest-user', prompt, picture)];
  let fail = true;
  const f = await fixture({
    ...(process.env.ELPIS_MESSAGE_EDIT_STATIC_DIR ? { staticDir: process.env.ELPIS_MESSAGE_EDIT_STATIC_DIR } : {}),
    chat: [['earlier', 'Earlier input', 'Earlier reply']], height: 900, colorScheme, nativeClipboard,
    routes: {
      '/api/threads/chat-a/resume': () => ({ thread, activeTurnId: null }),
      '/api/threads/chat-a': () => ({ thread, data: [...history].reverse(), nextCursor: 'older-page' }),
      '/api/threads/chat-a/revert': () => fail ? { __http: 503, error: 'Private replacement refused' } : { turn: { id: 'edited-turn' } },
      ...extra,
    },
  });
  t.after(() => f.close());
  await f.open('chat-a');
  await run(f, { history, allow: () => { fail = false; } });
  assert.deepEqual(f.errors, []);
}

test('reply tasks expose their completion state without making ordinary bullets interactive', t => using(t, {
  '/api/threads/chat-a': () => ({ thread, nextCursor: null, data: [
    reply('latest', '- [x] Reviewed\n- [ ] Pending\n- Ordinary note'), user('latest', 'latest-user', 'List progress'),
    reply('earlier', 'Earlier reply'), user('earlier', 'earlier-user', 'Earlier input'),
  ] }),
}, async ({ page }) => {
  const row = (text: string) => page.locator('.message.agent .markdown li').filter({ hasText: text });
  await row('Ordinary note').waitFor();
  assert.equal(await row('Reviewed').getByRole('checkbox', { checked: true, disabled: true }).count(), 1);
  assert.equal(await row('Pending').getByRole('checkbox', { checked: false, disabled: true }).count(), 1);
  assert.equal(await row('Ordinary note').getByRole('checkbox').count(), 0);
}));

test('invalid inline math stays literal beside a valid display equation', t => {
  const invalid = String.raw`\(\frac{1}\)`;
  const equation = String.raw`\frac{1}{2}`;
  const prompt = String.raw`Compare ${invalid} with \[${equation}\]`;
  return using(t, {}, async ({ page }) => {
    const body = page.locator('.message.user .message-body').filter({ hasText: 'Compare' });
    assert.ok((await body.innerText()).includes(invalid));
    assert.equal(await body.locator('math').count(), 1);
    assert.equal(await body.locator('.katex-display math annotation').evaluate(node => node.textContent), equation);
  }, { prompt });
});

for (const colorScheme of ['light', 'dark']) {
  const literals = [
    '**bold** x<3 <30 foo:cry :crying',
    'count>=2 max*(n+1) x>=2kg $5/month',
    'https://example.org/m**2/:cry https://example.org/?q=x>=2&sort=n*(n+1)',
    '`m**2 :cry x>=2 n*(n+1)` and ``a ` b <3 m**2``',
    '```txt\n$x^2$ :D =)))\n```',
  ];
  const prompt = ['Area m**2 costs $5 and $x^2$ follows.', 'برای x>=2، حاصل n*(n+1) چیست؟', 'سلام :cry، <3 :D =))) :butt:', ...literals].join('\n');
  test(`sent formulas and emoji preserve literal text and the source for Copy and Edit · ${colorScheme}`, t => using(t, {}, async ({ page }) => {
    const turn = page.locator('.user-turn').filter({ hasText: 'Area' });
    const body = turn.locator('.message-body');
    assert.deepEqual(await body.evaluate(element =>
      Array.from(element.querySelectorAll('math annotation'), node => node.textContent)), ['m^{2}', 'x^2', 'x\\ge 2', 'n\\cdot (n+1)']);
    const visible = await body.innerText();
    assert.ok(visible.includes('costs $5 and'));
    assert.ok(visible.includes('سلام 😢، ❤️ 😃 🤣'));
    assert.equal(await body.getByRole('img', { name: 'Cheeky heart' }).count(), 1);
    for (const literal of literals) assert.ok(visible.includes(literal), literal);
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
    await turn.getByRole('button', { name: 'Copy message', exact: true }).click();
    await turn.getByRole('status').filter({ hasText: /^Copied$/ }).waitFor();
    assert.equal(await clipboard(), prompt);
    await body.evaluate(element => window.getSelection()!.selectAllChildren(element.querySelector('.katex-html .msupsub')!));
    await page.keyboard.press('ControlOrMeta+c');
    assert.equal(await clipboard(), 'm**2');
    await body.evaluate(element => window.getSelection()!.selectAllChildren(element));
    await page.keyboard.press('ControlOrMeta+c');
    assert.equal(await clipboard(), prompt);
    await turn.getByRole('button', { name: 'Edit message', exact: true }).click();
    const edit = page.getByRole('textbox', { name: 'Edited message', exact: true });
    assert.equal(await edit.inputValue(), prompt);
    await edit.press('Escape');
    assert.equal(await body.innerText(), visible);
  }, { prompt, colorScheme, nativeClipboard: true }));
}

test('dragging sent text keeps the selection available for quoting instead of opening Edit', t => using(t, {}, async ({ page }) => {
  const { dragMessageText } = require('./message-copy.cts');
  const body = page.locator('.user-turn').filter({ hasText: PROMPT }).locator('.message-body');
  await dragMessageText(page, body, 'pencil verdict');
  await page.getByRole('button', { name: 'Quote selection', exact: true }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Edited message', exact: true }).count(), 0);
}));

test('one click edits the active prompt without stopping the reply or sending a draft', t => using(t, {}, async f => {
  const { page, composer } = f;
  f.emit('message', { method: 'turn/started', params: { threadId: 'chat-a', turn: { id: 'working' } } });
  f.emit('message', { method: 'item/started', params: { threadId: 'chat-a', ...user('working', 'working-user', 'Explain m**2') } });
  const body = page.locator('.user-turn').filter({ hasText: 'Explain' }).locator('.message-body');
  const stop = page.getByRole('button', { name: 'Stop response', exact: true });
  const edit = page.getByRole('textbox', { name: 'Edited message', exact: true });
  await stop.waitFor();
  await composer.fill('Separate composer draft');
  await body.click();
  assert.equal(await edit.inputValue(), 'Explain m**2');
  assert.equal(await edit.evaluate(element => element === document.activeElement), true);
  await edit.fill('Unsent revision');
  await edit.press('Escape');
  await body.waitFor();
  assert.equal(await stop.count(), 1);
  assert.equal(await composer.inputValue(), 'Separate composer draft');
  assert.deepEqual(f.posts.filter(post => /\/(turns|interrupt|revert)$/.test(post.path)), []);
}));

test('only the draft has extra room around its text', t => using(t, {}, async ({ page, composer }) => {
  const geometry = (field: Locator) => field.evaluate(element => {
    const frame = element.closest('.composer, .message.user')!.getBoundingClientRect();
    const box = element.getBoundingClientRect(), style = getComputedStyle(element);
    return {
      left: box.left - frame.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
      right: frame.right - box.right + parseFloat(style.borderRightWidth) + parseFloat(style.paddingRight),
      top: box.top - frame.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop),
      lineHeight: style.lineHeight, fontSize: style.fontSize,
    };
  });
  await composer.fill(PROMPT);
  const draft = await geometry(composer);
  const compact = { left: 14, right: 14, top: 12, lineHeight: '22px', fontSize: '14px' };
  assert.deepEqual(draft, { ...compact, left: 22, right: 22, top: 20 });
  const sent = page.locator('.user-turn').filter({ hasText: PROMPT }).locator('.message-body');
  assert.deepEqual(await geometry(sent), compact);
  await sent.dblclick();
  const edit = page.getByRole('textbox', { name: 'Edited message', exact: true });
  assert.equal(await edit.inputValue(), PROMPT);
  assert.deepEqual(await geometry(edit), compact);
  await edit.press('Escape');
  assert.deepEqual(await geometry(sent), compact);
}));

const layoutTolerance = 0.75;
async function messageLayout(field: Locator) {
  return field.evaluate(async element => {
    const bubble = element.closest('.message.user')!;
    const image = bubble.querySelector('img');
    if (image) await image.decode();
    await document.fonts.ready;
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const scroll = bubble.closest('.chat-scroll')!;
    const transcript = scroll.getBoundingClientRect();
    const previous = scroll.querySelector('.message.agent')!.getBoundingClientRect();
    const frame = bubble.getBoundingClientRect();
    const box = element.getBoundingClientRect(), style = getComputedStyle(element);
    const photo = image?.getBoundingClientRect();
    return {
      geometry: {
        x: frame.left - transcript.left, y: frame.top - transcript.top,
        width: frame.width, height: frame.height,
        previousReplyY: previous.top - transcript.top,
        left: box.left - frame.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
        right: frame.right - box.right + parseFloat(style.borderRightWidth) + parseFloat(style.paddingRight),
        top: box.top - frame.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop),
        textHeight: box.height - parseFloat(style.borderBlockStartWidth) - parseFloat(style.borderBlockEndWidth)
          - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom),
        ...(photo && { imageX: photo.x - frame.x, imageY: photo.y - frame.y, imageWidth: photo.width, imageHeight: photo.height }),
      },
      typography: {
        family: style.fontFamily, size: style.fontSize, weight: style.fontWeight, lineHeight: style.lineHeight,
        spacing: style.letterSpacing, direction: style.direction,
      },
      overflow: element.scrollHeight - element.clientHeight,
    };
  });
}

type MessageLayout = Awaited<ReturnType<typeof messageLayout>>;
function assertSameLayout(before: MessageLayout, after: MessageLayout) {
  for (const key of Object.keys(before.geometry) as (keyof MessageLayout['geometry'])[]) {
    const expected = before.geometry[key]!, actual = after.geometry[key];
    assert.ok(actual !== undefined && Math.abs(actual - expected) <= layoutTolerance, `${key}: expected ${expected}, got ${actual}`);
  }
  assert.deepEqual(after.typography, before.typography);
  assert.ok(after.overflow <= 1, 'all lines remain visible');
}

for (const { label, prompt, picture = false } of [
  { label: 'single glyph', prompt: 'i' },
  { label: 'short', prompt: 'OK' },
  { label: 'wrapped', prompt: 'Keep the original line breaks while reviewing this paragraph together. '.repeat(4).trim() },
  { label: 'mixed Persian and English', prompt: 'لطفاً نسخه English را بررسی کن' },
  { label: 'attached image', prompt: 'Describe the picture', picture: true },
]) {
  test(`sent message Edit keeps the layout in place · ${label}`, t => using(t, {}, async ({ page, composer, posts }) => {
    const turn = page.locator('.user-turn').last();
    const body = turn.locator('.message-body');
    const edit = page.getByRole('textbox', { name: 'Edited message', exact: true });
    const draft = 'Keep this separate draft';
    await composer.fill(draft);
    assert.equal(await body.innerText(), prompt);
    const before = await messageLayout(body);
    const line = parseFloat(before.typography.lineHeight);
    if (label === 'wrapped') assert.ok(before.geometry.textHeight >= 2 * line - layoutTolerance, 'fixture actually wraps');
    if (picture) assert.ok((before.geometry.imageWidth ?? 0) > 0, 'attachment is visible');

    await turn.getByRole('button', { name: 'Edit message', exact: true }).click();
    assert.equal(await edit.inputValue(), prompt);
    const active = await messageLayout(edit);
    assertSameLayout(before, active);
    if (label === 'short') {
      for (const text of ['Clarify the introduction', 'Shorten the introduction']) {
        await edit.fill(text);
        assert.ok((await messageLayout(edit)).overflow <= 1, 'a replacement stays visible in full');
      }
    }

    await edit.fill(prompt + '\nA\nB');
    const expanded = await messageLayout(edit);
    assert.ok(expanded.geometry.textHeight >= active.geometry.textHeight + 2 * line - layoutTolerance, 'input grows by two lines');
    assert.ok(expanded.geometry.height > active.geometry.height, 'bubble grows with its input');
    assert.ok(expanded.overflow <= 1, 'new lines fit without scrolling');

    await page.getByRole('form', { name: 'Edit message', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click();
    assert.equal(await body.innerText(), prompt);
    assert.equal(await edit.count(), 0);
    assertSameLayout(before, await messageLayout(body));
    assert.equal(await composer.inputValue(), draft);
    assert.deepEqual(posts.filter(post => /\/(turns|interrupt|revert)$/.test(post.path)), []);
  }, { prompt, picture }));
}

test('a complete recent Claude turn edits with an older cursor; Cancel/Escape and failed Send preserve input', t => using(t, {}, async (f, control) => {
  const { page, composer } = f;
  const turn = page.locator('.user-turn').filter({ hasText: PROMPT });
  const edit = page.getByRole('textbox', { name: 'Edited message', exact: true });
  const form = page.getByRole('form', { name: 'Edit message', exact: true });
  const replacements = () => f.posts.filter(post => post.path.endsWith('/revert'));
  await composer.fill('Unrelated composer draft');
  await turn.locator('.message-body').dblclick();
  assert.equal(await edit.inputValue(), PROMPT);
  await edit.press('Escape');
  assert.equal(await composer.inputValue(), 'Unrelated composer draft');
  assert.equal(replacements().length, 0);
  await turn.getByRole('button', { name: 'Edit message', exact: true }).click();
  assert.equal(await edit.inputValue(), PROMPT);
  await edit.fill('Cancelled revision');
  await form.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(await composer.inputValue(), 'Unrelated composer draft');
  assert.equal(replacements().length, 0);
  assert.equal(await turn.locator('.message.user').innerText(), PROMPT);

  await turn.getByRole('button', { name: 'More message actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Edit and retry', exact: true }).click();
  assert.equal(await edit.inputValue(), PROMPT);
  await edit.press('Escape');
  assert.equal(await edit.count(), 0);
  assert.equal(replacements().length, 0);

  await turn.getByRole('button', { name: 'Edit message', exact: true }).click();
  await edit.fill('Deliberate revised verdict 715');
  await edit.press('End');
  await edit.press('Shift+Enter');
  assert.equal(await edit.inputValue(), 'Deliberate revised verdict 715\n');
  assert.equal(replacements().length, 0);
  await edit.press('Backspace');
  await edit.press('Enter');
  await form.getByRole('alert').filter({ hasText: 'Private replacement refused' }).waitFor();
  assert.equal(await edit.inputValue(), 'Deliberate revised verdict 715');
  assert.equal(await composer.inputValue(), 'Unrelated composer draft');
  assert.equal(await page.getByText('Earlier reply', { exact: true }).count(), 1);
  control.allow();
  await form.getByRole('button', { name: 'Send', exact: true }).click();
  await eventually(async () => assert.equal(await edit.count(), 0));
  assert.deepEqual(replacements().map(post => post.body), [
    { beforeTurnId: 'latest', text: 'Deliberate revised verdict 715' },
    { beforeTurnId: 'latest', text: 'Deliberate revised verdict 715' },
  ]);
  assert.equal(await page.getByText('Earlier reply', { exact: true }).count(), 1, 'older visible history survives the replacement');
  assert.equal(await composer.inputValue(), 'Unrelated composer draft');
}));

test('a page beginning inside a turn edits by saved message identity without loading earlier pages', t => using(t, {}, async f => {
  const { page } = f;
  const first = page.locator('.user-turn').filter({ hasText: 'Earlier input' });
  await first.getByRole('button', { name: 'Edit message', exact: true }).click();
  const edit = page.getByRole('textbox', { name: 'Edited message', exact: true });
  assert.equal(await edit.inputValue(), 'Earlier input');
  await edit.fill('Edited visible message');
  await edit.press('Enter');
  await eventually(async () => assert.deepEqual(f.posts.filter(post => post.path.endsWith('/revert')).map(p => p.body), [
    { beforeTurnId: 'earlier', beforeUserMessageId: 'earlier-user', text: 'Edited visible message' },
  ]));
  await page.getByRole('alert', {}).filter({ hasText: 'Private replacement refused' }).waitFor();
  assert.equal(await edit.inputValue(), 'Edited visible message');
}));

test('a complete follow-up edits only the chosen message', t => using(t, {}, async (f, { history }) => {
  const { page } = f;
  history.push(user('latest', 'delivered-user', 'Delivered instruction must stay'));
  await reopenChat(page);
  const delivered = page.locator('.user-turn').filter({ hasText: 'Delivered instruction must stay' });
  await delivered.getByRole('button', { name: 'Edit message', exact: true }).click();
  const edit = page.getByRole('textbox', { name: 'Edited message', exact: true });
  assert.equal(await edit.inputValue(), 'Delivered instruction must stay');
  await edit.fill('Edited follow-up');
  await edit.press('Enter');
  await eventually(async () => assert.deepEqual(f.posts.filter(post => post.path.endsWith('/revert')).map(p => p.body), [
    { beforeTurnId: 'latest', beforeUserMessageId: 'delivered-user', text: 'Edited follow-up' },
  ]));
  await page.getByRole('alert', {}).filter({ hasText: 'Private replacement refused' }).waitFor();
  assert.equal(await edit.inputValue(), 'Edited follow-up');
  assert.equal(await page.locator('.user-turn').count(), 3, 'a refusal leaves the entire turn intact');
}));

test('editing a follow-up stays on the revision when the source archives before the response', async t => {
  const next = { ...thread, id: 'chat-b', name: 'Follow-up version' };
  let archive!: () => void;
  let resumed = false;
  await using(t, {
    '/api/threads/chat-a/revert': async () => {
      archive();
      await new Promise(resolve => setTimeout(resolve, 100));
      return { thread: next, turn: { id: 'revised' } };
    },
    '/api/threads/chat-b/resume': () => {
      resumed = true;
      return { thread: next, activeTurnId: null };
    },
    '/api/threads/chat-b': () => ({
      thread: resumed ? next : { ...next, status: { type: 'active' } },
      nextCursor: null,
      data: [
        ...(resumed ? [reply('revised', 'Revision received'), user('revised', 'new-item', 'Shorten the labels')] : []),
        user('latest', 'latest-user', PROMPT),
      ],
    }),
  }, async (f, { history }) => {
    archive = () => f.emit('message', { method: 'thread/archived', params: { threadId: 'chat-a' } });
    history.push(user('latest', 'delivered-user', 'Fix the labels'));
    await reopenChat(f.page);
    const followUp = f.page.locator('.user-turn').filter({ hasText: 'Fix the labels' });
    await followUp.getByRole('button', { name: 'Edit message', exact: true }).click();
    const edit = f.page.getByRole('textbox', { name: 'Edited message', exact: true });
    await edit.fill('Shorten the labels');
    await edit.press('Enter');
    await f.page.getByText('Revision received', { exact: true }).waitFor();
    assert.equal(await followUp.count(), 0);
    assert.equal(await f.page.locator('.user-turn').filter({ hasText: 'Shorten the labels' }).count(), 1);
  });
});

test('Send shows the edit once through a held replacement, acknowledgement and delayed recording', async t => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  t.after(() => release());
  await using(t, { '/api/threads/chat-a/revert': async () => { await held; return { turn: { id: 'edited-turn' } }; } }, async f => {
    const { page } = f;
    const revised = 'Revised prompt • فارسی';
    const bubble = page.locator('.user-turn').filter({ hasText: revised });
    const edit = page.getByRole('textbox', { name: 'Edited message', exact: true });
    const pencil = bubble.getByRole('button', { name: 'Edit message', exact: true });
    await page.locator('.user-turn').filter({ hasText: PROMPT }).locator('.message-body').dblclick();
    await edit.fill(revised);
    await edit.press('Enter');
    await bubble.waitFor();
    assert.equal(await edit.count(), 0);
    assert.equal(await pencil.count(), 0);
    assert.equal(await page.locator('.user-turn').count(), 2);
    const versions = () => f.posts.filter(post => post.path.endsWith('/versions')).length;
    const before = versions();
    release();
    await eventually(async () => assert.ok(versions() > before, 'the edit has been acknowledged'));
    assert.equal(await bubble.count(), 1);
    assert.equal(await pencil.count(), 0);
    f.emit('message', { method: 'item/started', params: { threadId: 'chat-a', ...user('edited-turn', 'recorded', revised) } });
    await pencil.waitFor();
    assert.equal(await bubble.count(), 1);
    assert.equal(await page.locator('.user-turn').count(), 2);
    assert.equal(f.posts.filter(post => post.path.endsWith('/revert')).length, 1);
  });
});

test('editing an earlier version while working hides the old branch immediately and recovers a refused draft', async t => {
  const file = 'File: notes.txt\nKeep this attachment';
  const attached = (turnId: string, text: string) => {
    const entry = user(turnId, turnId + '-user', text);
    const attachment = { type: 'text', text: file, text_elements: [
      { byteRange: { start: 0, end: Buffer.byteLength(file) }, placeholder: 'Attachment: notes.txt' },
    ] };
    entry.item.content.push(attachment);
    return entry;
  };
  const history = [
    user('earlier', 'earlier-user', 'Earlier input'), reply('earlier', 'Earlier reply'),
    attached('middle', PROMPT), reply('middle', 'Old answer'),
  ];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  t.after(() => release());
  let attempts = 0;
  await using(t, {
    '/api/threads/chat-a': () => ({ thread, data: [...history].reverse(), nextCursor: 'older-page' }),
    '/api/threads/chat-a/versions': () => ({ versions: [
      { turnId: 'middle', index: 2, count: 2, previous: 'older-version' },
    ] }),
    '/api/threads/chat-a/revert': async () => {
      if (++attempts > 1) return { turn: { id: 'retry' } };
      await held;
      return { __http: 503, error: 'Replacement refused' };
    },
  }, async f => {
    const { page, composer } = f;
    const turn = (text: string) => page.locator('.user-turn').filter({ hasText: text });
    const edit = page.getByRole('textbox', { name: 'Edited message', exact: true });
    const revised = 'Revised earlier prompt';
    const retry = 'Corrected after refusal';
    await turn(PROMPT).getByRole('group', { name: 'Message versions' }).waitFor();
    f.emit('message', { method: 'turn/started', params: { threadId: 'chat-a', turn: { id: 'later' } } });
    f.emit('message', { method: 'item/started', params: { threadId: 'chat-a', ...user('later', 'later-user', 'Later request') } });
    await turn('Later request').waitFor();
    await page.getByRole('button', { name: 'Stop response', exact: true }).waitFor();
    await composer.fill('Separate composer draft');
    await turn(PROMPT).locator('summary').filter({ hasText: 'notes.txt' }).click();
    assert.equal(await edit.count(), 0);
    await turn(PROMPT).locator('.message-body').dblclick();
    assert.equal(await edit.inputValue(), PROMPT);
    await edit.fill(revised);
    await edit.press('Enter');
    assert.equal(await edit.count(), 0, 'Enter closes the editor before the engine responds');
    assert.equal(await turn(revised).count(), 1);
    await eventually(async () => assert.equal(attempts, 1));
    await turn(revised).getByRole('list', { name: 'Message attachments' }).filter({ hasText: 'notes.txt' }).waitFor();
    assert.equal(await turn('Later request').count(), 0);
    assert.equal(await page.getByText('Old answer', { exact: true }).count(), 0);
    assert.equal(await page.getByText('Earlier reply', { exact: true }).count(), 1);
    await turn(revised).locator('.message-body').dblclick();
    assert.equal(await edit.count(), 0, 'a pending bubble cannot submit another edit');
    assert.equal(attempts, 1);

    release();
    await page.getByRole('alert', {}).filter({ hasText: 'Replacement refused' }).waitFor();
    assert.equal(await edit.inputValue(), revised);
    assert.equal(await turn('Later request').count(), 1);
    assert.equal(await page.getByText('Old answer', { exact: true }).count(), 1);
    await edit.fill(retry);
    await edit.press('Enter');
    await eventually(async () => assert.equal(attempts, 2));
    f.emit('message', { method: 'item/started', params: { threadId: 'chat-a', ...attached('retry', retry) } });
    await turn(retry).getByRole('button', { name: 'Edit message', exact: true }).waitFor();
    assert.equal(await turn(retry).count(), 1);
    assert.equal(await page.locator('.user-turn').count(), 2);
    assert.equal(await composer.inputValue(), 'Separate composer draft');
    assert.deepEqual(f.posts.filter(post => post.path.endsWith('/revert')).map(post => post.body), [
      { beforeTurnId: 'middle', text: revised }, { beforeTurnId: 'middle', text: retry },
    ]);
  });
});

test('after a confirmed rewind and refused send the edited message stays separate from the composer draft', async t => {
  const history: History = [
    user('earlier', 'earlier-user', 'Earlier input'), reply('earlier', 'Earlier reply'),
    user('latest', 'latest-user', PROMPT), reply('latest', 'Original answer'),
  ];
  await using(t, {
    '/api/threads/chat-a': () => ({ thread, data: [...history].reverse(), nextCursor: null }),
    '/api/threads/chat-a/revert': () => {
      history.length = 2;
      return { rewound: true, sendError: 'Replacement refused', undo: 'undo' };
    },
  }, async ({ page, composer, posts }) => {
    await composer.fill('Separate composer draft');
    await page.locator('.user-turn').filter({ hasText: PROMPT }).getByRole('button', { name: 'Edit message' }).click();
    const edit = page.getByRole('textbox', { name: 'Edited message', exact: true });
    await edit.fill('Revised but unsent');
    await edit.press('Enter');
    await page.getByRole('button', { name: 'Undo rewind', exact: true }).waitFor();
    await page.getByText('Recover unsent message', { exact: true }).click();
    await page.getByText('Revised but unsent', { exact: true }).waitFor();
    assert.equal(await page.getByText('Original answer', { exact: true }).count(), 0);
    assert.equal(await composer.inputValue(), 'Separate composer draft');
    assert.equal(await page.getByRole('button', { name: 'Use in composer', disabled: true }).count(), 1);
    await composer.fill('');
    await page.getByRole('button', { name: 'Use in composer', exact: true }).click();
    assert.equal(await composer.inputValue(), 'Revised but unsent');
    assert.equal(await page.getByText('Recover unsent message', { exact: true }).count(), 0);
    assert.equal(posts.filter(post => post.path.endsWith('/revert')).length, 1);
  });
});
