// The message box's keyboard basics as Claude's desktop app has them (read from its source): Esc stops the reply,
// Esc Esc in an empty box edits your last message, ↑/↓ step through the messages you sent, and Ctrl+R searches them.
// Real key presses. Local bridge fixture; no engine or model.
import type { test as nodeTest } from 'node:test';

type StayWindow = typeof window & { __stay: boolean };

const { test }: { test: typeof nodeTest } = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture }: { fixture(options: Options): Promise<Fixture> } = require('./parity-fixture.cts');

type Locator = {
  getByRole(role: string, options?: object): Locator;
  filter(options: object): Locator;
  first(): Locator;
  click(): Promise<void>;
  fill(value: string): Promise<void>;
  inputValue(): Promise<string>;
  innerText(): Promise<string>;
  count(): Promise<number>;
  waitFor(options?: object): Promise<void>;
  evaluate<T>(fn: (element: HTMLTextAreaElement) => T): Promise<T>;
};
type Page = {
  locator(selector: string): Locator;
  getByRole(role: string, options?: object): Locator;
  getByText(text: string, options?: object): Locator;
  getByLabel(text: string, options?: object): Locator;
  keyboard: { press(key: string): Promise<void>; type(text: string): Promise<void> };
  evaluate<T>(fn: () => T): Promise<T>;
};
type Fixture = {
  page: Page;
  composer: Locator;
  posts: { path: string; body: unknown }[];
  errors: unknown[];
  open(id: string): Promise<void>;
  close(): Promise<void>;
  listening(): number;
  emit(event: string, data: object): void;
};
type Options = { running?: boolean; chat?: [string, string, string][]; routes?: Record<string, (body: unknown) => unknown> };

async function using(options: Options, run: (fixture: Fixture) => Promise<void>) {
  const f: Fixture = await fixture(options);
  try {
    await f.open('chat-a');
    if (options.running) await f.page.getByRole('button', { name: 'Stop response', exact: true }).waitFor();
    await run(f);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
}
const interrupts = (f: Fixture) => f.posts.filter(post => post.path === '/api/threads/chat-a/interrupt');
const turnsSent = (f: Fixture) => f.posts.filter(post => post.path === '/api/threads/chat-a/turns');

test('typing after a transcript click resumes the draft once, with native caret and undo', () => using({}, async ({ page, composer }) => {
  const transcript = page.getByText('Detail 3 of the explanation, in a sentence of its own.').first();
  await composer.fill('one three');
  await composer.evaluate(box => box.setSelectionRange(4, 4));
  await transcript.click();
  assert.equal(await composer.evaluate(box => document.activeElement === box), false);
  await page.keyboard.type('Two ');
  assert.equal(await composer.inputValue(), 'one Two three');
  await page.keyboard.press('Control+z');
  assert.equal(await composer.inputValue(), 'one three');

  await composer.fill('');
  await transcript.click();
  await page.keyboard.press('Control+c');
  assert.equal(await composer.evaluate(box => document.activeElement === box), false);
  await page.keyboard.type('/resume');
  assert.equal(await composer.inputValue(), '/resume');
}));

test('typing in search or while editing a message leaves the main draft alone', () => using({}, async ({ page, composer }) => {
  await composer.click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const edit = page.getByLabel('Edited message', { exact: true });
  await edit.waitFor();
  await edit.fill('Edited');
  await page.keyboard.type(' here');
  assert.equal(await edit.inputValue(), 'Edited here');
  await page.getByText('Detail 3 of the explanation, in a sentence of its own.').first().click();
  await page.keyboard.type('x');
  assert.equal(await composer.inputValue(), '');
  await edit.click();
  await page.keyboard.press('Escape');
  const search = page.getByLabel('Search conversations', { exact: true });
  await search.click();
  await page.keyboard.type('find');
  assert.equal(await search.inputValue(), 'find');
  assert.equal(await composer.inputValue(), '');
}));

test('a power previews while typing, edits natively and sends the original expression', () => using({}, async f => {
  const { page, composer } = f;
  const preview = page.locator('.composer .katex-html .msupsub');
  const formula = () => page.locator('.composer math annotation').evaluate(node => node.textContent);
  for (const literal of ['`2**4`', '~~~js\n2**4', 'https://example.org/2**4', 'costs $5']) {
    await composer.fill(literal);
    assert.equal(await page.locator('.composer .katex').count(), 0, literal);
  }
  const prefix = 'and math doesn’t show here see: 2**';
  await composer.fill(prefix);
  assert.equal(await preview.count(), 0);
  await page.keyboard.type('4');
  await preview.waitFor();
  assert.equal(await formula(), '2^{4}');
  assert.equal(await composer.inputValue(), prefix + '4');
  assert.equal(await composer.evaluate(box => document.activeElement === box && box.selectionStart === box.value.length), true);
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.type('8');
  await eventually(async () => assert.equal(await formula(), '2^{8}'));
  await page.keyboard.press('Control+z');
  assert.equal(await composer.inputValue(), prefix + '4');
  // Undo restores the replaced selection. Native selection shows editable source until it collapses.
  await page.keyboard.press('ArrowRight');
  await eventually(async () => assert.equal(await formula(), '2^{4}'));
  assert.equal(turnsSent(f).length, 0);
  await page.keyboard.press('Enter');
  await eventually(() => assert.deepEqual(turnsSent(f).map(post => (post.body as { text: string }).text), [prefix + '4']));
  await page.locator('.message.user [data-sent-source="2**4"] .katex-html .msupsub').waitFor();
  assert.equal(await preview.count(), 0);
}));

test('typing around math keeps unchanged formulas painted and still edits a power', () => using({}, async ({ page, composer }) => {
  const initial = 'Try n**2 and sqrt2 with a**2 / b**2. Then ';
  await composer.fill(initial);
  const selector = '.draft-ink .katex';
  await eventually(async () => assert.equal(await page.locator(selector).count(), 3));
  type InkWindow = Window & { painted?: Element[] };
  await page.evaluate(() => { (window as InkWindow).painted = Array.from(document.querySelectorAll('.draft-ink .katex')); });
  const retained = () => page.evaluate(() => Array.from(document.querySelectorAll('.draft-ink .katex'),
    (node, i) => node === (window as InkWindow).painted?.[i]));
  await page.keyboard.type('x');
  assert.deepEqual(await retained(), [true, true, true]);
  await composer.evaluate(box => box.setSelectionRange(0, 0));
  await page.keyboard.type('A ');
  assert.deepEqual(await retained(), [true, true, true]);
  await page.keyboard.press('Home');
  assert.equal(await composer.evaluate(box => box.selectionStart), 0);
  for (let i = 0; i < 'A Try n**2'.length; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowLeft');
  assert.equal(await composer.evaluate(box => box.value.slice(box.selectionStart, box.selectionEnd)), '2');
  await eventually(async () => assert.equal(await composer.evaluate(box => getComputedStyle(box).opacity), '1', 'selection exposes editable source'));
  assert.equal(await page.locator(selector).count(), 0);
  await page.keyboard.type('3');
  await eventually(async () => assert.deepEqual(await retained(), [false, true, true]));
  assert.equal(await page.locator('.draft-ink math annotation').first().evaluate(node => node.textContent), 'n^{3}');
  assert.equal(await composer.inputValue(), 'A ' + initial.replace('n**2', 'n**3') + 'x');
  await page.keyboard.press('Control+z');
  await eventually(async () => assert.equal(await composer.inputValue(), 'A ' + initial + 'x'));
}));

test('plain roots, powers and fractions stay together in the draft and the sent bubble', () => using({}, async f => {
  const { page, composer } = f;
  const draft = page.locator('.composer .draft-ink');
  const read = (part: Locator) => part.evaluate(el =>
    Array.from(el.querySelectorAll('math annotation'), node => node.textContent));
  for (const raw of ['sqrt', 'sqrt(', 'sqrt()', 'sqrtLength', 'src/sqrt2.js', 'https://example.org/sqrt2', '~~~\nsqrt 2']) {
    await composer.fill(raw);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.equal(await draft.count(), 0, raw);
  }
  await composer.fill('Try to take sqrt2');
  await eventually(async () => assert.deepEqual(await read(draft), ['\\sqrt{2}']));
  const sentence = 'Try to take sqrt2 ** sqrt2 = m -> m is either rational or not. sqrt 2 ** swqrt 2 and sqrt(x+1) is a**2/ b**2';
  const expected = ['\\sqrt{2}^{\\sqrt{2}} = m \\to m', '\\sqrt{2}^{\\sqrt{2}}', '\\sqrt{x+1}', '\\frac{a^{2}}{b^{2}}'];
  await composer.fill(sentence);
  await eventually(async () => assert.deepEqual(await read(draft), expected));
  assert.equal(await composer.inputValue(), sentence);
  assert.ok(await composer.evaluate(input => {
    const field = input.getBoundingClientRect();
    const formulas = input.parentElement!.querySelectorAll(".draft-ink .katex-html");
    return formulas.length === 4 && Array.from(formulas).every(item => {
      const bounds = item.getBoundingClientRect();
      return bounds.top >= field.top - 1 && bounds.bottom <= field.bottom + 1;
    });
  }), "all four formulas appear within the draft itself");
  const fraction = 'I reached 6**a / b = 2 \nThen n**2';
  await composer.fill(fraction);
  await eventually(async () => assert.deepEqual(await read(draft), ['\\frac{6^{a}}{b} = 2', 'n^{2}']));
  const size = await draft.evaluate(field => {
    const digits = [...field.querySelectorAll('.katex-html .mord')].filter(n => n.childElementCount === 0);
    const pixelSize = (node: Element) => parseFloat(getComputedStyle(node).fontSize);
    const symbol = (text: string) => digits.find(n => n.textContent === text)!;
    return {
      prose: pixelSize(field), base: pixelSize(symbol('6')), denominator: pixelSize(symbol('b')),
      exponent: pixelSize(symbol('a')),
      gap: symbol('n').getBoundingClientRect().top - symbol('b').getBoundingClientRect().bottom,
      top: symbol('a').getBoundingClientRect().top - field.getBoundingClientRect().top,
    };
  });
  assert.ok(Math.min(size.base, size.denominator) >= size.prose - 0.1, JSON.stringify(size));
  assert.ok(size.exponent >= size.prose * 0.68 && size.top >= -1 && size.gap > 0, JSON.stringify(size));
  assert.equal(await composer.inputValue(), fraction);
  const repeated = 'I assumed n**2 is divisible, then wrote n**2 again';
  await composer.fill(repeated);
  await eventually(async () => assert.deepEqual(await read(draft), ['n^{2}', 'n^{2}']));
  assert.equal(await page.locator('[aria-label="Math preview"]').count(), 0);
  assert.match(await draft.innerText(), /I assumed/);
  assert.equal(await composer.inputValue(), repeated);
  await composer.fill(sentence);
  await page.keyboard.press('Enter');
  await eventually(() => assert.deepEqual(turnsSent(f).map(post => (post.body as { text: string }).text), [sentence]));
  await eventually(async () => assert.deepEqual(await read(page.locator('.message.user .message-body:has(math)')), expected));
}));

test('immediate Send includes the last keystroke with inline math', () => using({}, async f => {
  const { page, composer } = f;
  const draft = 'ریاضی sqrt2 ** sqrt';
  await composer.fill(draft);
  await page.keyboard.press('2');
  await page.keyboard.press('Enter');
  await eventually(() => assert.deepEqual(turnsSent(f).map(post => (post.body as { text: string }).text), [draft + '2']));
  await eventually(async () => assert.equal(await composer.inputValue(), ''));
  assert.equal(await page.locator('.composer .draft-ink').count(), 0);
}));

test('emoji suggestions respect the caret and preserve literal punctuation', () => using({
  chat: [['t1', 'Thanks <3', 'Welcome.']],
}, async f => {
  const { page, composer } = f;
  await page.getByText('Thanks ❤️', { exact: true }).waitFor();
  const menu = page.getByRole('listbox', { name: 'Emoji' });
  await composer.fill('Meet 12:30 https://example.org');
  assert.equal(await menu.count(), 0);
  await composer.fill('Hello :');
  await menu.getByRole('option', { name: 'Cheeky heart' }).waitFor();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  assert.equal(await composer.inputValue(), 'Hello 🤔');
  await page.keyboard.type(' :la');
  await menu.getByRole('option', { name: /Laughing/ }).click();
  assert.equal(await composer.inputValue(), 'Hello 🤔 😂');
  await page.keyboard.type(' :');
  await page.keyboard.press('Escape');
  assert.equal(await menu.count(), 0);
  assert.equal(await composer.inputValue(), 'Hello 🤔 😂 :');
  assert.equal(turnsSent(f).length, 0);
}));
test('emoji previews let Tab insert a glyph and Enter send a complete face unchanged', () => using({}, async f => {
  const { page, composer } = f;
  const menu = page.getByRole('listbox', { name: 'Emoji' });
  await composer.fill('x<3');
  assert.equal(await menu.count(), 0);
  await composer.fill('Hello :cry');
  await menu.getByRole('option', { name: /Crying/ }).waitFor();
  await page.keyboard.press('Tab');
  assert.equal(await composer.inputValue(), 'Hello 😢');
  await page.keyboard.type(' :D');
  await menu.getByRole('option', { name: /Grinning/ }).click();
  assert.equal(await composer.inputValue(), 'Hello 😢 😃');
  await page.keyboard.type(' <3 =)))');
  await menu.getByRole('option', { name: /Rolling with laughter/ }).waitFor();
  assert.equal(turnsSent(f).length, 0);
  await page.keyboard.press('Enter');
  await eventually(() => assert.deepEqual(turnsSent(f).map(post => (post.body as { text: string }).text), ['Hello 😢 😃 <3 =)))']));
  assert.equal(await menu.count(), 0);
}));
test('the cheeky heart keeps its text shortcut in drafts and stays literal in code', () => using({
  chat: [['t1', 'Hello :butt: <3 `:butt:`', 'Welcome.']],
}, async ({ page, composer }) => {
  const heart = page.getByRole('img', { name: 'Cheeky heart' });
  await heart.waitFor();
  assert.equal(await heart.count(), 1);
  await heart.evaluate(async node => { await (node as unknown as HTMLImageElement).decode(); });
  await composer.fill('Hey :cheek');
  await page.getByRole('option', { name: 'Cheeky heart' }).click();
  assert.equal(await composer.inputValue(), 'Hey :butt:');
  await page.keyboard.type(' :bu');
  await page.keyboard.press('Enter');
  assert.equal(await composer.inputValue(), 'Hey :butt: :butt:');
}));
test('heart colors survive selection and show in replies while code stays literal', () => using({
  chat: [['t1', ':butt_deep:', 'Nice :butt_tan: `:butt_light:`'], ['t2', 'Next', 'Ready.']],
}, async ({ page, composer }) => {
  for (const name of ['Deep heart', 'Tan heart']) {
    await page.getByRole('img', { name }).evaluate(node => (node as unknown as HTMLImageElement).decode());
  }
  await page.locator('code').filter({ hasText: ':butt_light:' }).waitFor();
  await composer.fill(':butt_bro');
  await page.keyboard.press('Enter');
  assert.equal(await composer.inputValue(), ':butt_brown:');
}));
const personalEmojiAsset = () => ({ __asset: {
  mimeType: 'image/svg+xml',
  bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><circle r="6" cx="6" cy="6"/></svg>'),
} });
test('a personal name wins on exact selection while prefixes and bare shortcuts keep the favorite', () => using({
  chat: [['t1', 'Art :cry: and text :cry', 'Ready.']],
  routes: {
    '/api/health': () => ({ connected: true, emoji: ['cry'] }),
    '/api/emoji/cry': personalEmojiAsset,
  },
}, async ({ page, composer }) => {
  await page.getByRole('img', { name: 'cry', exact: true }).evaluate(node => (node as unknown as HTMLImageElement).decode());
  await page.getByText('😢', { exact: true }).waitFor();
  await composer.fill(':cr');
  await page.keyboard.press('Tab');
  assert.equal(await composer.inputValue(), '😢');
  await composer.fill(':cry');
  await page.keyboard.press('Enter');
  assert.equal(await composer.inputValue(), ':cry:');
  await page.keyboard.type(' :cry');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await composer.inputValue(), ':cry: 😢');
}));
test('personal emoji are selectable and render in both directions', () => using({
  chat: [['t1', 'Hello :sun_rise:', 'Hi :sun_rise:'], ['t2', 'Next', 'Ready.']],
  routes: {
    '/api/health': () => ({ connected: true, emoji: ['sun_rise'] }),
    '/api/emoji/sun_rise': personalEmojiAsset,
  },
}, async ({ page, composer }) => {
  const icons = page.getByRole('img', { name: 'sun rise' });
  await eventually(async () => assert.equal(await icons.count(), 2));
  await icons.first().evaluate(node => (node as unknown as HTMLImageElement).decode());
  await composer.fill(':sun_r');
  await page.getByRole('option', { name: 'sun rise' }).click();
  assert.equal(await composer.inputValue(), ':sun_rise:');
}));
const editForm = (page: Page) => page.getByRole('form', { name: 'Edit message', exact: true });
const status = (page: Page, text: string) => page.getByRole('status').filter({ hasText: text });
const value = (f: Fixture) => f.composer.inputValue();
const press = (f: Fixture, ...keys: string[]) => keys.reduce((done, key) => done.then(() => f.page.keyboard.press(key)), Promise.resolve());
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('Esc stops the running reply from the message box and from the chat, and leaves menus and other fields their own Esc', () => using({ running: true }, async f => {
  const { page, composer } = f;
  await composer.click(); await page.keyboard.press('Escape');
  await eventually(() => assert.equal(interrupts(f).length, 1));
  assert.deepEqual(interrupts(f)[0]?.body, { turnId: 't4' });

  await page.getByText('Detail 3 of the explanation, in a sentence of its own.').first().click(); // focus in the chat, not the box
  await page.keyboard.press('Escape');
  await sleep(300);
  assert.equal(interrupts(f).length, 1, 'Esc in the chat is heard, but the in-flight stop is not duplicated');

  await page.getByRole('button', { name: 'Add files and more', exact: true }).click();
  await page.getByRole('menu').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'detached' });
  await sleep(300);
  assert.equal(interrupts(f).length, 1, 'Esc closed the menu and did not stop the reply');

  await page.getByLabel('Search conversations', { exact: true }).click(); await page.keyboard.press('Escape');
  await sleep(300);
  assert.equal(interrupts(f).length, 1, 'Esc in the sidebar search is the search\'s own');
}));

test('Esc Esc in an empty message box opens your last message for editing; other keys, a pause or a draft stop it', () => using({}, async f => {
  const { page, composer } = f;
  await composer.click();
  await press(f, 'Escape');
  await sleep(900); await press(f, 'Escape'); await sleep(900);
  await press(f, 'Escape', 'ArrowLeft', 'Escape'); await sleep(900);
  assert.equal(await editForm(page).count(), 0, 'one Esc, a late Esc, or Esc with a key between is not Esc Esc');
  await composer.fill('draft'); await press(f, 'Escape', 'Escape');
  assert.equal(await editForm(page).count(), 0, 'a message box with a draft keeps its Esc');
  await composer.fill('');

  await press(f, 'Escape', 'Escape');
  const box = page.getByRole('textbox', { name: 'Edited message', exact: true });
  await box.waitFor();
  assert.equal(await box.inputValue(), 'Run them.', 'the newest message you sent');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Edited message');
  await page.keyboard.press('Escape');
  await editForm(page).waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Message Elpis', 'Esc leaves the edit and the box has the focus again');
  assert.equal(turnsSent(f).length, 0);
}));

test('↑ and ↓ step through the messages you sent; ↓ past the newest gives the empty box back', () => using({}, async f => {
  const { page, composer } = f;
  await composer.click();
  assert.equal(await status(page, 'History').count(), 0);
  await press(f, 'ArrowUp');
  assert.equal(await value(f), 'Run them.');
  await status(page, 'History 4/4').waitFor();
  await press(f, 'ArrowUp'); assert.equal(await value(f), 'Add tests.'); await status(page, 'History 3/4').waitFor();
  await press(f, 'ArrowUp', 'ArrowUp'); assert.equal(await value(f), 'Explain the parser.'); await status(page, 'History 1/4').waitFor();
  await press(f, 'ArrowUp'); assert.equal(await value(f), 'Explain the parser.', 'the oldest stays');
  await press(f, 'ArrowDown'); assert.equal(await value(f), 'Rename the lexer.'); await status(page, 'History 2/4').waitFor();
  await press(f, 'ArrowDown', 'ArrowDown'); assert.equal(await value(f), 'Run them.');
  await press(f, 'ArrowDown'); assert.equal(await value(f), '', 'past the newest: the empty box');
  assert.equal(await status(page, 'History').count(), 0);

  await press(f, 'ArrowUp'); assert.equal(await value(f), 'Run them.');
  await page.keyboard.type('!');
  assert.equal(await status(page, 'History').count(), 0, 'typing ends the stepping');
  await press(f, 'ArrowUp');
  assert.equal(await value(f), 'Run them.!', 'an edited message is not replaced');

  await composer.fill('a draft'); await press(f, 'ArrowUp');
  assert.equal(await value(f), 'a draft', 'a box with text keeps ↑ for the caret');
  assert.equal(turnsSent(f).length, 0, 'nothing was sent');
}));

test('↑ moves through the lines of a recalled message before it reaches the one before', () => using({ chat: [['t1', 'first', 'ok one'], ['t2', 'line one\nline two', 'ok two']] }, async f => {
  const { page, composer } = f;
  await composer.click(); await press(f, 'ArrowUp');
  assert.equal(await value(f), 'line one\nline two');
  assert.equal(await composer.evaluate(box => box.selectionStart), 'line one\nline two'.length, 'the caret is at the end');
  await press(f, 'ArrowUp');
  assert.equal(await value(f), 'line one\nline two', 'the caret moved up a line');
  assert.equal(await composer.evaluate(box => box.selectionStart <= 8), true);
  await status(page, 'History 2/2').waitFor();
  await press(f, 'ArrowUp'); assert.equal(await value(f), 'first');
  await press(f, 'ArrowDown'); assert.equal(await value(f), 'line one\nline two', 'back down to the multi-line message');
}));

test('Ctrl+R searches the messages you sent: type to narrow, Ctrl+R or ↑ for the next, Esc brings the draft back, Enter keeps the match', () => using({}, async f => {
  const { page, composer } = f;
  await page.evaluate(() => { (window as StayWindow).__stay = true; });
  await composer.fill('my draft'); await composer.click();
  await press(f, 'Control+r');
  await status(page, 'Search history:').first().waitFor();
  assert.equal(await page.evaluate(() => (window as StayWindow).__stay), true, 'Ctrl+R did not reload the page');
  await page.keyboard.type('rename');
  assert.equal(await value(f), 'Rename the lexer.');
  await status(page, 'Search history: rename — match 3 of 4').waitFor();
  await press(f, 'Control+r');
  await status(page, 'Search history: rename — no match').waitFor();
  assert.equal(await value(f), 'Rename the lexer.', 'a failed search leaves the last match');
  await press(f, 'Backspace');
  await status(page, 'Search history: renam — match 3 of 4').waitFor();
  await press(f, 'Escape');
  assert.equal(await value(f), 'my draft', 'Esc brings the draft back');
  assert.equal(await status(page, 'Search history').count(), 0);

  await press(f, 'Control+r'); await page.keyboard.type('e');
  assert.equal(await value(f), 'Run them.', 'the newest message with an e');
  await press(f, 'ArrowUp'); assert.equal(await value(f), 'Add tests.');
  await press(f, 'ArrowDown'); assert.equal(await value(f), 'Run them.');
  await press(f, 'Enter');
  assert.equal(await status(page, 'Search history').count(), 0);
  assert.equal(await value(f), 'Run them.', 'Enter keeps the match and does not send it');
  assert.equal(turnsSent(f).length, 0);
  await page.keyboard.type('!');
  assert.equal(await value(f), 'Run them.!', 'then it is an ordinary draft');

  await composer.fill(''); await press(f, 'Control+r'); await page.keyboard.type('zzz');
  await status(page, 'Search history: zzz — no match').waitFor();
  await press(f, 'Backspace', 'Backspace', 'Backspace', 'Backspace');
  assert.equal(await status(page, 'Search history').count(), 0, 'Backspace on an empty search ends it');
}));

async function eventually(check: () => void | Promise<void>) {
  const end = Date.now() + 4000;
  for (;;) { try { return await check(); } catch (error) { if (Date.now() > end) throw error; await sleep(50); } }
}


test('Stop response acknowledges the request immediately and waits honestly for the engine', () => {
  let release: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  return using({ running: true, routes: { '/api/threads/chat-a/interrupt': async () => { await held; return {}; } } }, async f => {
    const { page } = f;
    await page.getByRole('button', { name: 'Stop response', exact: true }).click();
    const stopping = page.locator('.stop-button[data-stopping]');
    await stopping.waitFor({ timeout: 800 });
    assert.equal(await page.evaluate(() => (document.querySelector('.stop-button') as HTMLButtonElement | null)?.disabled), true);
    await page.keyboard.press('Escape');
    await sleep(200);
    assert.equal(interrupts(f).length, 1, 'a repeat while the stop is in flight does not send another interrupt');

    release();
    for (let tries = 0; f.listening() < 1 && tries < 100; tries++) await sleep(50);
    f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-a', turn: { id: 't4', status: 'interrupted' } } });
    await stopping.waitFor({ state: 'detached' });
    await status(page, 'Stopped').waitFor();
  });
});

test('a refused stop request brings back Stop response, reports the failure, and can be retried', () => {
  let release: () => void = () => {}, calls = 0;
  const held = new Promise<void>(resolve => { release = resolve; });
  const route = async () => {
    calls++;
    if (calls === 1) await held;
    return { __http: 503, error: 'Stop refused for test.' };
  };
  return using({ running: true, routes: { '/api/threads/chat-a/interrupt': route } }, async f => {
    const { page } = f;
    const stop = page.getByRole('button', { name: 'Stop response', exact: true });
    await stop.click();
    const stopping = page.locator('.stop-button[data-stopping]');
    await stopping.waitFor({ timeout: 800 });
    release();
    await stopping.waitFor({ state: 'detached' });
    await page.getByRole('alert').filter({ hasText: 'Stop refused for test.' }).waitFor();

    await stop.click();
    await eventually(() => assert.equal(interrupts(f).length, 2));
    await stopping.waitFor({ state: 'detached' });
  });
});

test('a stopped turn says so in the chat, whoever stopped it, so a stop is never silent', () => using({ running: true }, async f => {
  const { page } = f;
  for (let tries = 0; f.listening() < 1 && tries < 100; tries++) await sleep(50);
  f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-a', turn: { id: 't4', status: 'interrupted' } } });
  await page.getByRole('button', { name: 'Stop response', exact: true }).waitFor({ state: 'detached' });
  const note = page.getByRole('status').filter({ hasText: 'Stopped' });
  await note.waitFor();
  assert.match(await note.innerText(), /Stopped/);
  f.emit('message', { method: 'turn/started', params: { threadId: 'chat-a', turn: { id: 't5' } } });
  await note.waitFor({ state: 'detached' });
}));

test('a finished chat never keeps offering "Send follow-up": idle status or reopening clears a turn whose end was missed', () => using({ running: true }, async f => {
  const { page } = f;
  const followUp = page.getByRole('button', { name: 'Send follow-up', exact: true });
  await f.composer.fill('next');
  await followUp.waitFor();
  for (let tries = 0; f.listening() < 1 && tries < 100; tries++) await sleep(50);
  // The turn's own end never arrives (another window, a reconnect, a dropped stream); the engine says the chat is idle.
  f.emit('message', { method: 'thread/status/changed', params: { threadId: 'chat-a', status: { type: 'idle' } } });
  await followUp.waitFor({ state: 'detached' });
  assert.equal(await page.getByRole('button', { name: 'Send message', exact: true }).count(), 1);
}));
