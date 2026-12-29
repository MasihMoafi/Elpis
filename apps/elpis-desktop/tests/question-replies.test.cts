import type { TestContext } from 'node:test';
const { test }: typeof import('node:test') = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
type Bounds = { x: number; width: number };
type Locator = {
  locator(selector: string): Locator;
  nth(index: number): Locator;
  last(): Locator;
  getByText(text: string, options: object): Locator;
  getByRole(role: string, options: object): Locator;
  count(): Promise<number>;
  innerText(): Promise<string>;
  inputValue(): Promise<string>;
  waitFor(options?: object): Promise<void>;
  click(): Promise<void>;
  fill(text: string): Promise<void>;
  press(key: string): Promise<void>;
  evaluate<T>(fn: (node: Element) => T): Promise<T>;
  boundingBox(): Promise<Bounds | null>
};
type Page = Locator & {
  reload(): Promise<unknown>;
  keyboard: { press(key: string): Promise<void> };
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  waitForResponse(predicate: (response: { url(): string }) => boolean): Promise<unknown>;
  screenshot(options: { path: string }): Promise<void>;
  waitForFunction(fn: () => boolean): Promise<void>
};
type Post = { path: string; body: { text: string; attachments?: { dataUrl: string }[]; beforeTurnId?: string } };
type Fixture = {
  emit(event: string, data: unknown): void;
  page: Page;
  composer: Locator;
  errors: string[];
  posts: Post[];
  open(id: string): Promise<void>;
  close(): Promise<void>;
  copied(): Promise<string>
};
type Options = { nativeClipboard?: boolean; height?: number; width?: number; colorScheme?: string; running?: boolean; chat?: [string, string, string, unknown[]?][]; routes?: Record<string, () => object> };
const { fixture, THREADS } = require('./parity-fixture.cts') as { THREADS: object[]; fixture(options: Options & { height: number }): Promise<Fixture> };

const first = {
  answer: 'Reusable agent instructions (Recommended)',
  question: 'For plug-and-play reuse, should the deliverable be instructions that an agent follows, or a callable program that invokes the agent?',
  questionItemId: '["request_user_input_async","call_eb0cdac965de4c438faaa1b0964fb41d",0]',
};
const second = { answer: 'فارسی، با مثال‌های کوتاه', question: 'ترجمه‌ها به چه زبانی باشند؟', questionItemId: '["request_user_input_async","call-fixture",1]' };
type Reply = typeof first;
const envelope = (value: Reply | Reply[]) => `<send_user_message_question_reply>\n${JSON.stringify(value)}\n</send_user_message_question_reply>`;
const readable = (replies: Reply[]) => replies.map(({ question, answer }) => `${question}\n${answer}`).join('\n\n');
const noEnvelope = (value: string) => assert.doesNotMatch(value, /<send_user_message|\{|questionItemId|call_eb0cdac/);
async function using(t: TestContext, options: Options = {}) {
  const f = await fixture({ height: 960, ...options });
  t.after(() => f.close());
  await f.open('chat-a');
  return f;
}

for (const colorScheme of ['light']) test(`stored question replies show muted questions and answers without protocol text (${colorScheme})`, async t => {
  const f = await using(t, { colorScheme, chat: [
    ['single', envelope([first]), 'Instructions selected.'],
    ['batch', envelope([first, second]), 'Both answers received.'],
  ] });
  const bubbles = f.page.locator('.message.user');
  assert.equal(await bubbles.count(), 2);
  for (const [index, replies] of [[0, [first]], [1, [first, second]]] as [number, Reply[]][]) {
    const bubble = bubbles.nth(index);
    const shown = await bubble.innerText();
    noEnvelope(shown);
    for (const reply of replies) {
      await bubble.getByText(reply.question, { exact: true }).waitFor();
      await bubble.getByText(reply.answer, { exact: true }).waitFor();
      const question = bubble.getByText(reply.question, { exact: true });
      const answer = bubble.getByText(reply.answer, { exact: true });
      assert.notEqual(await question.evaluate(node => getComputedStyle(node).color), await answer.evaluate(node => getComputedStyle(node).color), 'the question is muted');
      const bounds = await bubble.boundingBox();
      const questionBounds = await question.boundingBox();
      if (!bounds || !questionBounds) throw new Error('Expected visible message and question');
      assert.ok(questionBounds.x >= bounds.x && questionBounds.x + questionBounds.width <= bounds.x + bounds.width + 1, 'question fits inside the message');
    }
  }
  await fs.mkdir('/tmp/a86-shots', { recursive: true });
  await f.page.screenshot({ path: `/tmp/a86-shots/question-replies-${colorScheme}.png` });
  assert.deepEqual(f.errors, []);
});

test('copy and edit use readable question replies; unchanged edits preserve the original payload', async t => {
  const raw = ` \n${envelope([first, second])}\n `;
  const f = await using(t, { chat: [['reply', raw, 'Both answers received.']], routes: {
    '/api/threads/chat-a/revert': () => ({ turn: { id: 'edited-turn' } }),
  } });
  const turn = f.page.locator('.user-turn');
  const expected = readable([first, second]);
  await turn.getByRole('button', { name: 'Copy message', exact: true }).click();
  assert.equal(await f.copied(), expected);
  for (const name of ['Copy text', 'Copy as Markdown']) {
    await turn.getByRole('button', { name: 'More message actions', exact: true }).click();
    await f.page.getByRole('menuitem', { name, exact: true }).click();
    assert.equal(await f.copied(), expected);
  }
  await turn.getByRole('button', { name: 'Edit message', exact: true }).click();
  const edit = f.page.getByRole('textbox', { name: 'Edited message', exact: true });
  assert.equal(await edit.inputValue(), expected);
  await edit.fill('Cancelled revision');
  await edit.press('Escape');
  noEnvelope(await turn.innerText());
  assert.equal(f.posts.filter(post => post.path.endsWith('/revert')).length, 0);
  await turn.getByRole('button', { name: 'Edit message', exact: true }).click();
  await f.page.getByRole('form', { name: 'Edit message', exact: true }).getByRole('button', { name: 'Send', exact: true }).click();
  await edit.waitFor({ state: 'hidden' });
  assert.deepEqual(f.posts.find(post => post.path.endsWith('/revert'))?.body, { beforeTurnId: 'reply', text: raw });
  assert.deepEqual(f.errors, []);
});

test('sending an envelope keeps the exact agent payload while the immediate message is readable', async t => {
  const f = await using(t, { chat: [['earlier', 'Earlier message', 'Earlier answer']] });
  const raw = envelope(first);
  await f.composer.fill(raw);
  await f.composer.press('Enter');
  await f.page.waitForFunction(() => { const composer = document.querySelector('textarea[aria-label="Message Elpis"]'); return composer instanceof HTMLTextAreaElement && !composer.value; });
  const sent = f.posts.find(post => post.path.endsWith('/turns'));
  assert.equal(sent?.body.text, raw);
  const bubble = f.page.locator('.message.user').last();
  noEnvelope(await bubble.innerText());
  await bubble.getByText(first.question, { exact: true }).waitFor();
  await bubble.getByText(first.answer, { exact: true }).waitFor();
  assert.deepEqual(f.errors, []);
});

test('an intentional edit sends the readable revised message', async t => {
  const f = await using(t, { chat: [['reply', envelope([first]), 'Instructions selected.']], routes: {
    '/api/threads/chat-a/revert': () => ({ turn: { id: 'edited-turn' } }),
  } });
  await f.page.locator('.user-turn').getByRole('button', { name: 'Edit message', exact: true }).click();
  const edit = f.page.getByRole('textbox', { name: 'Edited message', exact: true });
  assert.equal(await edit.inputValue(), readable([first]));
  const revised = `${first.question}\nA callable program instead.`;
  await edit.fill(revised);
  await f.page.getByRole('form', { name: 'Edit message', exact: true }).getByRole('button', { name: 'Send', exact: true }).click();
  await edit.waitFor({ state: 'hidden' });
  assert.deepEqual(f.posts.find(post => post.path.endsWith('/revert'))?.body, { beforeTurnId: 'reply', text: revised });
  assert.deepEqual(f.errors, []);
});

const ask = {
  id: 'ask', type: 'agentMessage', delivery: 'async', phase: 'final_answer',
  text: 'Which audience?\n- Team\n- Customers',
  questions: [{ title: 'Which audience?', options: ['Team', 'Customers'] }],
};
const audience = { questionItemId: '["request_user_input_async","ask",0]', question: 'Which audience?', answer: 'Customers' };
const cardOf = (f: Fixture) => f.page.locator('.async-questions [data-decision-card]');
async function submitAnswer(f: Fixture, route: 'turns' | 'steer') {
  await Promise.all([
    f.page.waitForResponse(response => response.url().endsWith(`/api/threads/chat-a/${route}`)),
    cardOf(f).getByRole('button', { name: 'Submit' }).click(),
  ]);
}
const emitItem = (f: Fixture, item: object) =>
  f.emit('message', { method: 'item/completed', params: { threadId: 'chat-a', turnId: 't4', item } });

for (const key of ['Shift+Tab', 'Tab']) test(`pending question navigation with ${key} keeps the draft and permissions intact`, async t => {
  const f = await using(t, { running: true });
  const { page, composer } = f;
  const stop = page.getByRole('button', { name: 'Stop response', exact: true });
  await stop.waitFor();
  const mode = page.getByRole('button', { name: 'Change permissions', exact: true });
  assert.match(await mode.evaluate(node => node.getAttribute('title') ?? ''), /^Ask for approval\./);
  const draft = 'Keep this unrelated draft';
  await composer.fill(draft);
  emitItem(f, ask);
  const card = cardOf(f);
  await card.waitFor();
  const checkDraft = async () => {
    assert.equal(await composer.inputValue(), draft);
    assert.equal(await page.getByRole('list', { name: 'Queued follow-ups' }).count(), 0);
    assert.deepEqual(f.posts.filter(post => /\/(permissions|steer|turns)$/.test(post.path)), []);
  };
  const focused = (target: Locator) => target.evaluate(node => node === document.activeElement);
  const traverse = async (target: Locator) => {
    assert.equal(await focused(composer), true);
    await page.keyboard.press(key);
    assert.equal(await focused(composer), false);
    await checkDraft();
    if (key === 'Shift+Tab') {
      // The composer toggle can precede the editor in the native tab order.
      for (let i = 0; i < 4 && !await focused(target); i++) await page.keyboard.press(key);
      assert.equal(await focused(target), true);
    } else {
      await page.keyboard.press('Shift+Tab');
      assert.equal(await focused(composer), true);
    }
  };
  const later = card.getByRole('button', { name: 'Later', exact: true });
  await traverse(card.getByRole('textbox', { name: 'Other answer: Which audience?' }));
  const shots = process.env.ELPIS_REVIEW_SHOTS;
  if (shots && key === 'Shift+Tab') {
    await fs.mkdir(shots, { recursive: true });
    await page.screenshot({ path: `${shots}/pending-question-navigation.png` });
  }
  if (key === 'Shift+Tab') {
    await page.keyboard.press('Tab');
    assert.equal(await focused(later), true);
    await page.keyboard.press('Enter');
  } else await later.click();
  const reopen = page.getByRole('button', { name: 'Answer question', exact: true });
  await reopen.waitFor();
  await composer.fill(draft + '!');
  await page.keyboard.press('Backspace');
  await traverse(reopen);
  f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-a', turn: { id: 't4', status: 'completed', items: [] } } });
  await stop.waitFor({ state: 'hidden' });
  await checkDraft();
  assert.match(await mode.evaluate(node => node.getAttribute('title') ?? ''), /^Ask for approval\./);
  assert.deepEqual(f.errors, []);
});

async function reopenQuestions(f: Fixture) {
  await f.page.reload();
  await f.page.locator('.startup-splash').waitFor({ state: 'detached' });
  await f.open('chat-a');
}

test('question draft recovery keeps Later, a pasted image and a refused reply until explicit retry', async t => {
  const question = { ...ask, text: 'What did you see?', questions: [{ title: 'What did you see?' }] };
  let refuse = true;
  const f = await using(t, {
    nativeClipboard: true, chat: [['t4', 'Check this', 'Waiting for details.', [question]]],
    routes: { '/api/threads/chat-a/turns': () => refuse
      ? { __http: 400, error: 'Could not accept this image' } : { turn: { id: 't5' } } },
  });
  const card = cardOf(f);
  const input = card.getByRole('textbox', { name: 'Answer: What did you see?' });
  const preview = card.locator('[data-slot="attachment-thumb"] img');
  const sent = () => f.posts.filter(post => /\/(steer|turns)$/.test(post.path));
  await f.composer.fill('Unrelated draft');
  await input.fill('تصویر');
  await input.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    canvas.getContext('2d')!.fillRect(0, 0, 8, 8);
    const blob = await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!)));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  });
  await input.press('Control+v');
  const image = await preview.evaluate(node => node.getAttribute('src'));
  assert.ok(image);
  await card.getByRole('button', { name: 'Later' }).click();
  await reopenQuestions(f);
  await f.page.getByRole('button', { name: 'Answer question', exact: true }).click();
  const restored = async () => {
    assert.equal(await input.inputValue(), 'تصویر');
    assert.equal(await preview.evaluate(node => node.getAttribute('src')), image);
    assert.equal(await f.composer.inputValue(), 'Unrelated draft');
  };
  await restored();
  assert.equal(sent().length, 0);
  await submitAnswer(f, 'turns');
  await card.getByText('Could not accept this image', { exact: false }).waitFor();
  refuse = false;
  await reopenQuestions(f);
  await restored();
  assert.equal(sent().length, 1);
  await input.fill('Edited reply');
  await submitAnswer(f, 'turns');
  await f.page.locator('.message.user').last().getByText('Edited reply', { exact: true }).waitFor();
  assert.equal(sent().length, 2);
  assert.equal(sent()[1]?.body.attachments?.[0]?.dataUrl, image);
  // History deliberately still presents the same question. Its accepted draft must now be gone.
  await reopenQuestions(f);
  assert.equal(await input.inputValue(), '');
  assert.equal(await preview.count(), 0);
  assert.equal(await f.composer.inputValue(), 'Unrelated draft');
  assert.equal(sent().length, 2);
  assert.deepEqual(f.errors, []);
});

test('question draft recovery isolates the same question in two chats and a new question in one chat', async t => {
  const f = await using(t, {
    chat: [['t4', 'Check this', 'Waiting for details.', [ask]]],
    routes: { '/api/threads/chat-b': () => ({ thread: THREADS[1], data: [{ turnId: 'other', item: ask }], nextCursor: null }) },
  });
  const card = cardOf(f);
  const choice = (name: string) => card.getByRole('radio', { name, exact: true });
  const checked = (name: string) => choice(name).evaluate(node => node.getAttribute('aria-checked'));
  await choice('Customers').click();
  await f.open('chat-b');
  assert.equal(await checked('Customers'), 'false');
  await choice('Team').click();
  await reopenQuestions(f);
  assert.equal(await checked('Customers'), 'true');
  emitItem(f, { ...ask, id: 'another', text: 'New audience?', questions: [{ title: 'New audience?', options: ['A', 'B'] }] });
  assert.equal(await checked('A'), 'false');
  assert.equal(await checked('Customers'), 'true');
  await f.open('chat-b');
  assert.equal(await checked('Team'), 'true');
  assert.deepEqual(f.posts.filter(post => /\/(steer|turns)$/.test(post.path)), []);
  assert.deepEqual(f.errors, []);
});

test('a second question preserves the first answer’s focus and caret until both are submitted together', async t => {
  const f = await using(t, { running: true, routes: { '/api/threads/chat-a/steer': () => ({ turnId: 't4' }) } });
  await f.composer.fill('Unsent');
  const card = cardOf(f);
  emitItem(f, { ...ask, text: 'Which code?', questions: [{ title: 'Which code?' }] });
  const code = card.getByRole('textbox', { name: 'Answer: Which code?' });
  await code.fill('ac');
  await code.press('ArrowLeft');
  emitItem(f, { ...ask, id: 'language', text: 'Which language?', questions: [{ title: 'Which language?' }] });
  const language = card.getByRole('textbox', { name: 'Answer: Which language?' });
  await language.waitFor();
  await f.page.keyboard.press('b');
  assert.equal(await code.evaluate(node => node === document.activeElement), true);
  assert.equal(await code.inputValue(), 'abc');
  assert.equal(await language.inputValue(), '');
  assert.equal(await f.composer.inputValue(), 'Unsent');
  const submissions = () => f.posts.filter(post => /\/(steer|turns)$/.test(post.path)).map(post => post.body.text);
  assert.deepEqual(submissions(), []);

  await language.fill('English');
  await submitAnswer(f, 'steer');
  await card.waitFor({ state: 'hidden' });
  assert.deepEqual(submissions(), [envelope([
    { questionItemId: '["request_user_input_async","ask",0]', question: 'Which code?', answer: 'abc' },
    { questionItemId: '["request_user_input_async","language",0]', question: 'Which language?', answer: 'English' },
  ])]);
  assert.equal(await f.composer.inputValue(), 'Unsent');
  assert.deepEqual(f.errors, []);
});

test('a number key answers the appended question and preserves both replies on submit', async t => {
  const f = await using(t, { running: true, routes: { '/api/threads/chat-a/steer': () => ({ turnId: 't4' }) } });
  const card = cardOf(f);
  emitItem(f, ask);
  const team = card.getByRole('radio', { name: 'Team', exact: true });
  await team.click();
  emitItem(f, { ...ask, id: 'size', text: 'Size?', questions: [{ title: 'Size?', options: ['Small', 'Large'] }] });
  const large = card.getByRole('radio', { name: 'Large', exact: true });
  await large.waitFor();
  assert.equal(await large.evaluate(node => node.getAttribute('aria-keyshortcuts')), '2');
  await card.getByRole('button', { name: 'Later' }).press('2');
  assert.equal(await team.evaluate(node => node.getAttribute('aria-checked')), 'true');
  assert.equal(await large.evaluate(node => node.getAttribute('aria-checked')), 'true');
  const sent = () => f.posts.filter(post => /\/(steer|turns)$/.test(post.path)).map(post => post.body.text);
  assert.deepEqual(sent(), []);
  await submitAnswer(f, 'steer');
  assert.deepEqual(sent(), [envelope([
    { ...audience, answer: 'Team' },
    { questionItemId: '["request_user_input_async","size",0]', question: 'Size?', answer: 'Large' },
  ])]);
  assert.deepEqual(f.errors, []);
});

test('removing a sibling keeps an out-of-order shortcut target even with an earlier open question', async t => {
  const f = await using(t, { running: true });
  const card = cardOf(f);
  const radio = (name: string) => card.getByRole('radio', { name, exact: true });
  emitItem(f, { ...ask, questions: [...ask.questions,
    { title: 'Size?', options: ['Small', 'Large'] },
    { title: 'Finish?', options: ['Matte', 'Gloss'] },
    { title: 'Style?', options: ['Plain', 'Striped'] },
  ] });
  await radio('Matte').click();
  const shortcut = () => radio('Striped').evaluate(node => node.getAttribute('aria-keyshortcuts'));
  assert.equal(await shortcut(), '2');
  emitItem(f, { type: 'userMessage', id: 'reply', content: [{ type: 'text', text: envelope([audience]) }] });
  await radio('Team').waitFor({ state: 'detached' });
  assert.equal(await shortcut(), '2');
  await card.getByRole('button', { name: 'Later' }).press('2');
  assert.equal(await radio('Striped').evaluate(node => node.getAttribute('aria-checked')), 'true');
  assert.equal(await radio('Large').evaluate(node => node.getAttribute('aria-keyshortcuts')), '2');
  assert.deepEqual(f.errors, []);
});

test('a pending question appears once, with its history available on Later and after answering', async t => {
  const prompt = 'What language should we use?';
  const question = { ...ask, text: prompt, questions: [{ title: prompt }] };
  const f = await using(t, { width: 920, height: 760, chat: [
    ['previous', 'Earlier request', 'Earlier answer', [{ ...question, id: 'previous-question' }]],
    ['answered', envelope({ question: prompt, answer: 'English', questionItemId: 'previous-question' }), 'OK.'],
    ['current', 'Write an announcement', 'Here is the draft.', [question]],
  ] });
  const card = cardOf(f);
  const answer = card.getByRole('textbox', { name: `Answer: ${prompt}` });
  const history = f.page.locator('.chat-scroll .message.agent:visible').getByText(prompt, { exact: true });
  await answer.fill('فارسی');
  assert.equal(await history.count(), 1, 'the earlier identical question stays visible');
  assert.equal(await answer.evaluate(node => {
    const body = node.closest('.decision-body')!.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    const ring = Math.max(0, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset));
    return node === document.activeElement && parseFloat(style.outlineWidth) > 0 &&
      box.top - ring >= body.top && box.bottom + ring <= body.bottom &&
      box.left - ring >= body.left && box.right + ring <= body.right;
  }), true, 'the complete focus outline fits inside the scrollable body');
  await fs.mkdir('/tmp/a86-shots', { recursive: true });
  await f.page.screenshot({ path: '/tmp/a86-shots/async-question-focus.png' });
  await card.getByRole('button', { name: 'Later' }).click();
  assert.equal(await history.count(), 2);
  await f.page.getByRole('button', { name: 'Answer question', exact: true }).click();
  assert.equal(await answer.inputValue(), 'فارسی');
  assert.equal(await history.count(), 1);
  await submitAnswer(f, 'turns');
  await card.waitFor({ state: 'hidden' });
  assert.equal(await history.count(), 2);
  assert.deepEqual(f.errors, []);
});

test('an async choice sends only on Submit, steering the running chat without clearing its draft', async t => {
  const f = await using(t, { running: true, routes: { '/api/threads/chat-a/steer': () => ({ turnId: 't4' }) } });
  await f.composer.fill('Unrelated draft');
  emitItem(f, ask);
  const card = cardOf(f);
  await card.getByRole('radio', { name: 'Customers' }).click();
  assert.equal(f.posts.some(post => /\/(steer|turns)$/.test(post.path)), false);
  await fs.mkdir('/tmp/a86-shots', { recursive: true });
  await f.page.screenshot({ path: '/tmp/a86-shots/async-question.png' });
  await submitAnswer(f, 'steer');
  await f.page.locator('.message.user').last().getByText('Customers', { exact: true }).waitFor();
  assert.deepEqual(f.posts.filter(post => post.path.endsWith('/steer')).map(post => post.body.text), [envelope([audience])]);
  assert.equal(await f.composer.inputValue(), 'Unrelated draft');
  await card.waitFor({ state: 'hidden' });
  assert.deepEqual(f.errors, []);
});

for (const width of [1280, 480]) test('answer rows keep whole words and pair Other with its field at ' + width, async t => {
  const f = await using(t, { height: 900 });
  await f.page.setViewportSize({ width, height: 900 });
  const options = width === 1280
    ? ['Include both sitemap.xml addresses', 'Update the two landing pages']
    : ['Near the park', 'Across the street from the station', 'A little further along the river'];
  emitItem(f, { ...ask, questions: [{ title: 'Which destinations should we include?', options }] });
  const card = cardOf(f);
  const other = card.getByRole('radio', { name: 'Other' });
  await other.waitFor();
  const geometry = () => card.evaluate(node => {
    const rows = [...node.querySelectorAll('[role="radio"]')];
    const field = node.querySelector('input')!.getBoundingClientRect();
    const last = rows.at(-1)!.getBoundingClientRect();
    const body = node.querySelector('.decision-body')!;
    return {
      keys: rows.map(row => Math.round(row.querySelector('.choice-key')!.getBoundingClientRect().left)),
      tops: rows.map(row => row.getBoundingClientRect().top),
      lines: rows.map(row => {
        const label = row.querySelector('.choice-label')!;
        return Math.round(label.getBoundingClientRect().height / parseFloat(getComputedStyle(label).lineHeight));
      }),
      paired: field.left >= last.right && Math.abs(field.top + field.height / 2 - last.top - last.height / 2) < 1,
      fits: body.scrollWidth <= body.clientWidth,
    };
  });
  const before = await geometry();
  assert.equal(new Set(before.keys).size, 1, 'all number keys share a left edge');
  assert.equal(new Set(before.tops).size, options.length + 1, 'each answer has its own row');
  if (width === 1280) assert.deepEqual(before.lines, [1, 1, 1], 'each label fits on one line');
  assert.ok(before.paired && before.fits);
  await other.click();
  await f.page.waitForFunction(() => document.activeElement?.matches('.decision-other input') === true);
  assert.deepEqual(await geometry(), before, 'selecting Other leaves the rows in place');
});

test('short questions fit above the draft and pointer choices keep the reading position', async t => {
  const f = await using(t, { width: 1024, height: 660, colorScheme: 'dark' });
  await f.composer.fill('Unrelated draft');
  emitItem(f, { ...ask, questions: [...ask.questions, { title: 'What language?', options: ['English', 'فارسی'] }] });
  const card = cardOf(f);
  const choice = card.getByRole('radio', { name: 'Customers' });
  await choice.waitFor();
  const fits = () => card.evaluate(node => {
    const body = node.querySelector('.decision-body')!;
    const host = node.closest('.async-questions')!;
    return [body, host].every(element => element.scrollHeight <= element.clientHeight + 1 &&
      element.scrollWidth <= element.clientWidth + 1);
  });
  assert.equal(await fits(), true, 'both questions and actions fit without scrolling');
  const top = await choice.evaluate(node => node.getBoundingClientRect().top);
  await choice.click();
  await f.page.waitForFunction(() => document.activeElement?.getAttribute('aria-checked') === 'true');
  assert.equal(await choice.evaluate(node => node === document.activeElement), true);
  assert.equal(await choice.evaluate(node => node.getBoundingClientRect().top), top);
  assert.equal(await fits(), true);
  await choice.press('2');
  await f.page.waitForFunction(() => document.activeElement?.textContent === 'Submit');
  assert.equal(await card.getByRole('radio', { name: 'فارسی' }).evaluate(node => node.getAttribute('aria-checked')), 'true');
  assert.equal(await f.composer.inputValue(), 'Unrelated draft');
  assert.equal(f.posts.some(post => /\/(steer|turns)$/.test(post.path)), false);
  assert.deepEqual(f.errors, []);
});

test('long questions leave Later, Submit and the expanded draft reachable', async t => {
  const f = await using(t, { width: 920, height: 760 });
  const draft = Array.from({ length: 5 }, (_, index) => `Draft line ${index + 1}`).join('\n');
  const emptyHeight = await f.composer.evaluate(node => node.getBoundingClientRect().height);
  await f.composer.fill(draft);
  emitItem(f, { ...ask, questions: [
    { title: 'Which audience?', options: ['Team', 'A longer description of the intended audience. '.repeat(24)] },
    { title: 'What language?', options: null },
  ] });
  const card = cardOf(f);
  const later = card.getByRole('button', { name: 'Later' });
  const submit = card.getByRole('button', { name: 'Submit' });
  await later.waitFor();
  assert.ok(await f.composer.evaluate(node => node.getBoundingClientRect().height) > emptyHeight);
  const reachable = (control: Locator) => control.evaluate(node => {
    const box = node.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return box.top >= 0 && box.bottom <= innerHeight &&
      (node.contains(hit) || (node.matches(':disabled') && hit === node.parentElement));
  });
  assert.equal(await reachable(later), true);
  assert.equal(await reachable(submit), true);
  assert.equal(await reachable(f.composer), true);
  const team = card.getByRole('radio', { name: 'Team', exact: true });
  const position = () => card.evaluate(node => node.querySelector('.decision-body')!.scrollTop);
  const start = await position();
  assert.ok(await team.evaluate(node => node.clientHeight < node.closest('.decision-body')!.clientHeight));
  await team.click();
  assert.equal(await position(), start, 'a long alternative must not push the selected choice out of sight');
  const answer = card.getByRole('textbox', { name: 'Answer: What language?' });
  await answer.fill('فارسی');
  assert.ok(await answer.evaluate(node => {
    const field = node.getBoundingClientRect(), body = node.closest('.decision-body')!.getBoundingClientRect();
    return field.top >= body.top - 1 && field.bottom <= body.bottom + 1;
  }), 'the full focus ring stays above the actions');
  const reading = await position();
  emitItem(f, { id: 'later-answer', type: 'agentMessage', text: 'I can continue while you decide.' });
  await f.page.getByText('I can continue while you decide.', { exact: true }).waitFor({ state: 'attached' });
  assert.equal(await position(), reading);
  assert.equal(await answer.inputValue(), 'فارسی');
  assert.equal(await submit.evaluate(node => node.matches(':enabled')), true);
  assert.equal(await reachable(later), true);
  assert.equal(await reachable(submit), true);
  await later.click();
  assert.equal(await f.composer.inputValue(), draft);
  assert.deepEqual(f.errors, []);
});

test('number keys reveal Other and the next answer inside a tall card without moving the chat', async t => {
  const f = await using(t, { width: 920, height: 660, colorScheme: 'dark' });
  emitItem(f, { ...ask, questions: [
    { title: 'Which audience?', options: ['Team', 'A longer description of the intended audience. '.repeat(24)] },
    { title: 'What language?', options: null },
  ] });
  const card = cardOf(f);
  const later = card.getByRole('button', { name: 'Later' });
  await later.waitFor();
  const position = () => card.evaluate(node => ({
    top: node.getBoundingClientRect().top, chat: document.querySelector('.chat-scroll')!.scrollTop, window: window.scrollY,
  }));
  const before = await position();
  const visible = (field: Locator) => field.evaluate(node => {
    const body = node.closest('.decision-body')!.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    return box.top >= body.top - 1 && box.bottom <= body.bottom + 1;
  });
  const next = card.getByRole('textbox', { name: 'Answer: What language?' });
  assert.equal(await visible(next), false);
  for (const [key, field] of [['3', card.getByRole('textbox', { name: /Other answer/ })], ['1', next]] as const) {
    await later.press(key);
    await f.page.waitForFunction(() => document.activeElement?.matches('.decision-body input') === true);
    assert.equal(await field.evaluate(node => node === document.activeElement), true);
    assert.equal(await visible(field), true);
    assert.deepEqual(await position(), before);
  }
  assert.deepEqual(f.errors, []);
});

test('a late question stays actionable after completion and accepts a custom answer', async t => {
  const f = await using(t);
  f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-a', turn: { id: 't4', status: 'completed', items: [] } } });
  emitItem(f, ask);
  emitItem(f, ask);
  const card = cardOf(f);
  const answer = card.getByRole('textbox', { name: 'Other answer: Which audience?' });
  await answer.waitFor({ state: 'visible' });
  assert.equal(await card.getByRole('button', { name: 'Submit' }).evaluate(node => node.matches(':disabled')), true);
  await answer.fill('همکاران');
  assert.equal(await card.getByRole('radio', { name: 'Other' }).evaluate(node => node.getAttribute('aria-checked')), 'true');
  await submitAnswer(f, 'turns');
  await f.page.locator('.message.user').last().getByText('همکاران', { exact: true }).waitFor();
  assert.deepEqual(f.posts.filter(post => post.path.endsWith('/turns')).map(post => post.body.text),
    [envelope([{ ...audience, answer: 'همکاران' }])]);
  assert.deepEqual(f.errors, []);
});

test('restored questions survive ordinary messages and navigation, excluding answered siblings', async t => {
  const batch = { ...ask, questions: [...ask.questions, { title: 'What language?', options: null }] };
  const f = await using(t, { chat: [
    ['old', 'Earlier request', 'Old result'],
    ['current', 'Write the announcement', 'Finished writing.', [batch]],
    ['partial', envelope([audience]), 'Thanks for the audience.'],
    ['later', 'Keep working on the draft', 'Working on it.'],
  ] });
  const card = cardOf(f);
  const answer = card.getByRole('textbox', { name: 'Answer: What language?' });
  await answer.fill('فارسی');
  await card.getByRole('button', { name: 'Later' }).click();
  await f.page.getByRole('button', { name: 'Answer question', exact: true }).click();
  assert.equal(await answer.inputValue(), 'فارسی');
  assert.equal(await card.getByRole('radio', { name: 'Team' }).count(), 0);
  await f.open('chat-b');
  await card.waitFor({ state: 'hidden' });
  await f.open('chat-a');
  await answer.waitFor();
  assert.equal(await answer.inputValue(), 'فارسی');
  await submitAnswer(f, 'turns');
  await f.page.locator('.message.user').last().getByText('فارسی', { exact: true }).waitFor();
  await card.waitFor({ state: 'hidden' });
  assert.deepEqual(f.posts.filter(post => post.path.endsWith('/turns')).map(post => post.body.text),
    [envelope([{ questionItemId: '["request_user_input_async","ask",1]', question: 'What language?', answer: 'فارسی' }])]);
  assert.deepEqual(f.errors, []);
});

test('sending a separate message preserves an unanswered question and its draft', async t => {
  const f = await using(t, { chat: [['ask-turn', 'Write the announcement', 'Here is a draft.', [ask]]] });
  const card = cardOf(f);
  const answer = card.getByRole('textbox', { name: 'Other answer: Which audience?' });
  await answer.fill('Local readers');
  await f.composer.fill('Keep the headline short');
  await Promise.all([
    f.page.waitForResponse(response => response.url().endsWith('/api/threads/chat-a/turns')),
    f.composer.press('Enter'),
  ]);
  await f.page.locator('.message.user').last().getByText('Keep the headline short', { exact: true }).waitFor();
  assert.equal(await answer.inputValue(), 'Local readers');
  assert.equal(f.posts.find(post => post.path.endsWith('/turns'))?.body.text, 'Keep the headline short');
  assert.deepEqual(f.errors, []);
});

test('pinned Love Spot Other answer with portrait context stays answered through live replay and reload', async t => {
  const { attachmentInput } = await import('../bridge/attachments.mts');
  const { prepareLoveSpotTurn } = await import('../bridge/server-love-spot.mts');
  const { FACE_DATA_URL } = require('../bridge/matilda-face.cts');
  const history: object[] = [];
  const f = await using(t, {
    running: true,
    chat: [['initial', 'Prepare a note', 'Ready.', [ask]], ['t4', 'Continue', 'Reviewing.', history]],
    routes: {
      '/api/love-spot/companion': () => ({ pinned: true, threadId: 'chat-a', face: FACE_DATA_URL, reason: '' }),
      '/api/threads/chat-a/steer': () => ({ turnId: 't4' }),
    },
  });
  const other = 'Independent readers';
  const card = cardOf(f);
  await f.composer.fill('Keep my draft');
  await card.getByRole('textbox', { name: 'Other answer: Which audience?' }).fill(other);
  await submitAnswer(f, 'steer');
  const sends = () => f.posts.filter(post => /\/(turns|steer)$/.test(post.path));
  const body = sends()[0]!.body;
  assert.equal(body.text, envelope([{ ...audience, answer: other }]));
  const input: Record<string, unknown> = { ...body };
  const store = { chat: async () => 'chat-a', linkedEffort: async () => null, matildaSettings: async () => ({ replies: true }) };
  await prepareLoveSpotTurn(store as unknown as Parameters<typeof prepareLoveSpotTurn>[0], 'chat-a', 'steer', input);
  const content = attachmentInput(input.text, input.attachments);
  assert.equal(content.length, 2);
  assert.match((content[1] as { text: string }).text, /^File: Reply portrait\.txt\n/);
  const record = { id: 'received', type: 'userMessage', content };
  emitItem(f, record);
  emitItem(f, record);
  emitItem(f, { type: 'agentMessage', id: 'ack', text: 'Receipt confirmed.' });
  await f.page.getByText('Receipt confirmed.', { exact: true }).waitFor();
  await f.page.locator('.message.user').getByText(other, { exact: true }).waitFor();
  await f.page.locator('.async-questions').waitFor({ state: 'detached' });
  assert.equal(await f.composer.inputValue(), 'Keep my draft');
  const { captureReview } = require('./controls.cts');
  await captureReview(f.page, 'answer-live');
  history.push(record, { ...record, id: 'second' }, { ...record, id: 'third' });
  await f.page.reload();
  await f.open('chat-a');
  const answers = f.page.locator('.message.user').getByText(other, { exact: true });
  await answers.nth(2).waitFor();
  assert.equal(await answers.count(), 3);
  assert.equal(await f.page.locator('.async-questions').count(), 0);
  assert.equal(sends().length, 1);
  await captureReview(f.page, 'answer-reloaded');
  assert.deepEqual(f.errors, []);
});

test('an attached answer closes only its own question and a quoted answer stays plain text', async t => {
  const { attachmentInput } = await import('../bridge/attachments.mts');
  const question = { ...ask, questions: [...ask.questions, { title: 'What language?', options: null }] };
  const file = { id: 'note', name: 'Notes.txt', type: 'text', mimeType: 'text/plain', text: 'Keep this document' };
  const partial = { type: 'userMessage', id: 'partial', content: attachmentInput(envelope([audience]), [file]) };
  const second = { questionItemId: '["request_user_input_async","ask",1]', question: 'What language?', answer: 'French' };
  const quote = 'Example: ' + envelope([second]);
  const f = await using(t, { chat: [['initial', 'Prepare a note', 'Ready.', [question, partial]], ['quote', quote, 'Reviewing.']] });
  const card = cardOf(f);
  await card.getByRole('textbox', { name: 'Answer: What language?' }).waitFor();
  assert.equal(await card.getByRole('radio', { name: 'Customers' }).count(), 0);
  const messages = f.page.locator('.message.user');
  await messages.getByText('Customers', { exact: true }).waitFor();
  assert.match(await messages.last().innerText(), /<send_user_message_question_reply>/);
  assert.equal(f.posts.some(post => /\/(turns|steer)$/.test(post.path)), false);
  await require('./controls.cts').captureReview(f.page, 'answer-partial');
});
