const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
type Locator = {
  locator(selector: string): Locator;
  getByRole(role: string, options?: object): Locator;
  getByText(text: string | RegExp, options?: object): Locator;
  filter(options: object): Locator;
  waitFor(options?: object): Promise<void>;
  click(): Promise<void>;
  dblclick(): Promise<void>;
  fill(value: string): Promise<void>;
  count(): Promise<number>;
  innerText(): Promise<string>;
  inputValue(): Promise<string>;
  getAttribute(name: string): Promise<string | null>;
  isEnabled(): Promise<boolean>;
};
type Page = {
  locator(selector: string): Locator;
  getByRole(role: string, options?: object): Locator;
  addInitScript(fn: () => void): Promise<void>;
  route(pattern: string, handler: (route: { fulfill(options: object): Promise<void> }) => Promise<void>): Promise<void>;
  waitForFunction(fn: () => unknown): Promise<void>;
  evaluate<T>(fn: () => T): Promise<Awaited<T>>;
  evaluate<T, A>(fn: (arg: A) => T, arg: A): Promise<Awaited<T>>;
  reload(): Promise<void>;
};
type Fixture = { page: Page; composer: Locator; posts: { path: string; body: unknown }[]; errors: unknown[]; open(id: string): Promise<void>; close(): Promise<void> };
type TurnError = { message: string; codexErrorInfo: string };
type Options = { colorScheme?: string; routes?: Record<string, () => object> };
type TestWindow = typeof window & { __streams: EventSource[] };
const { fixture }: { fixture(options: object): Promise<Fixture> } = require('./parity-fixture.cts');
const { captureReview }: { captureReview(page: Page, name: string): Promise<void> } = require('./controls.cts');

async function using(run: (fixture: Fixture & { fail(error: TurnError, turnId?: string): Promise<void> }) => Promise<void>, options: Options = {}) {
  const f = await fixture({ width: 1280, height: 800, ...options, routes: {
    '/api/threads/chat-a/revert': () => ({ turn: { id: 'retry-turn' }, rewound: true }),
    ...options.routes,
  } });
  try {
    await f.page.addInitScript(() => {
      const Original = window.EventSource;
      (window as TestWindow).__streams = [];
      window.EventSource = class extends Original { constructor(...args: ConstructorParameters<typeof EventSource>) { super(...args); (window as TestWindow).__streams.push(this); } };
    });
    await f.page.route('**/api/models*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [{ id: 'sol', model: 'sol', displayName: 'GPT-6.1-Sol' }, { id: 'gpt-6-luna', model: 'gpt-6-luna', displayName: 'GPT-6-Luna' }] }) }));
    await f.page.reload(); await f.open('chat-a');
    await f.page.waitForFunction(() => (window as TestWindow).__streams?.length);
    const fail = (error: TurnError, turnId = 't4') => f.page.evaluate(({ error, turnId }) => {
      for (const stream of (window as TestWindow).__streams) stream.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ method: 'turn/completed', params: { threadId: 'chat-a', turn: { id: turnId, status: 'failed', error } } }) }));
    }, { error, turnId });
    await run({ ...f, fail }); assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
}
const card = (page: Page) => page.getByRole('alert').filter({ has: page.getByRole('heading', { name: /Turn failed|Model overloaded|Rate limited/ }) });
const eventually = async (check: () => void | Promise<void>) => { for (let i = 0; ; i++) { try { return await check(); } catch (e) { if (i >= 50) throw e; await new Promise(resolve => setTimeout(resolve, 60)); } } };

test('failed turns show inline and Try again resends once, preserving the draft', () => using(async ({ page, composer, posts, fail }) => {
  await composer.fill('Keep this draft');
  await fail({ message: 'The connection ended.', codexErrorInfo: 'other' });
  const notice = card(page); await notice.waitFor();
  assert.equal(await page.locator('.chat-content').getByRole('heading', { name: 'Turn failed', exact: true }).count(), 1);
  assert.match(await notice.innerText(), /The connection ended/);
  assert.equal(await notice.getByRole('button', { name: 'Dismiss' }).count(), 1);
  assert.equal(await notice.getByRole('button', { name: /Switch model/ }).count(), 0);
  await notice.getByRole('button', { name: 'Try again', exact: true }).dblclick();
  await eventually(() => assert.equal(posts.filter(p => p.path.endsWith('/revert')).length, 1));
  const posted = posts.find(p => p.path.endsWith('/revert')); assert.ok(posted);
  assert.deepEqual(posted.body, { beforeTurnId: 't4', text: 'Run them.' });
  // The start acknowledgement may be the only event before the next reply.
  await eventually(async () => assert.equal(await card(page).count(), 0));
  assert.equal(await composer.inputValue(), 'Keep this draft');
}));

test('a disconnected retry stays readable and Dismiss sends nothing', () => using(async ({ page, composer, posts, fail }) => {
  const failure = { message: 'OpenAI (ACP) error: Reading saved sessions timed out. Retry /resume.', codexErrorInfo: 'other' };
  await composer.fill('Draft for later');
  await fail(failure);
  const notice = card(page);
  await notice.getByText('Elpis took too long to open this chat’s history.', { exact: true }).waitFor();
  await notice.getByRole('button', { name: 'Try again', exact: true }).click();
  await notice.getByText('Elpis is disconnected', { exact: true }).waitFor();
  assert.doesNotMatch(await notice.innerText(), /ELPIS_|request |\/resume|ACP/);
  await captureReview(page, 'chat-retry-disconnected');
  await notice.getByRole('button', { name: 'Dismiss' }).click();
  await eventually(async () => assert.equal(await card(page).count(), 0));
  await fail(failure);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  assert.equal(await card(page).count(), 0);
  assert.equal(posts.filter(p => p.path.endsWith('/revert')).length, 1);
  assert.equal(await composer.inputValue(), 'Draft for later');
}, { routes: { '/api/threads/chat-a/revert': () => ({ __http: 503, error: {
  message: 'Elpis is disconnected (ELPIS_RUNTIME_UNAVAILABLE; request 00000000-0000-0000-0000-000000000000)',
} }) } }));

test('rejoining a working chat clears its previous failure without a start event', async () => {
  let running = false;
  await using(async ({ page, open, composer, posts, fail }) => {
    await composer.fill('Keep through reconnect');
    await fail({ message: 'Previous failure', codexErrorInfo: 'other' });
    await card(page).waitFor();
    await open('chat-b');
    running = true;
    await open('chat-a');
    await page.locator('[data-working]').waitFor();
    await eventually(async () => assert.equal(await card(page).count(), 0));
    await captureReview(page, 'chat-rejoined');
    await page.evaluate(() => {
      for (const stream of (window as TestWindow).__streams) stream.dispatchEvent(new MessageEvent('message', {
        data: JSON.stringify({ method: 'turn/completed', params: { threadId: 'chat-a', turn: { id: 'later', status: 'completed' } } }),
      }));
    });
    await eventually(async () => assert.equal(await page.locator('[data-working]').count(), 0));
    assert.equal(await card(page).count(), 0);
    assert.equal(await composer.inputValue(), 'Keep through reconnect');
    assert.equal(posts.filter(p => p.path.endsWith('/revert')).length, 0);
  }, { routes: { '/api/threads/chat-a/resume': () => ({
    thread: { id: 'chat-a', name: 'Fix the parser', cwd: '/tmp', model: 'sol', modelProvider: 'openai',
      status: { type: running ? 'active' : 'idle' }, desktopAccess: { writable: true, mode: 'direct' } },
    activeTurnId: running ? 'later' : null,
  }) } });
});

for (const colorScheme of ['light']) test(`${colorScheme} quota reset time is readable and changing the composer model clears the stale card`, () => using(async ({ page, fail }) => {
  await fail({ message: 'Gemini (ACP) error: Individual quota reached. Resets in 17h3m6s.', codexErrorInfo: 'usageLimitExceeded' });
  const notice = card(page);
  await notice.getByText('Gemini (ACP) error: Individual quota reached. Resets in 17 hours, 3 minutes, and 6 seconds.', { exact: true }).waitFor();

  await page.getByRole('combobox', { name: 'Model' }).click();
  await page.getByRole('option', { name: /GPT-6-Luna/ }).click();
  await eventually(async () => assert.equal(await card(page).count(), 0));
  assert.equal(await page.getByRole('combobox', { name: 'Model' }).getAttribute('data-value'), 'gpt-6-luna');

}, { colorScheme }));

test('a refused retry shows the refusal and allows another deliberate attempt', () => using(async ({ page, fail }) => {
  await fail({ message: 'Disconnected.', codexErrorInfo: 'other' });
  const notice = card(page); await notice.getByRole('button', { name: 'Try again', exact: true }).click();
  await notice.getByText('Cannot replace this turn.', { exact: true }).waitFor();
  assert.equal(await notice.getByRole('button', { name: 'Try again', exact: true }).isEnabled(), true);
}, { routes: { '/api/threads/chat-a/revert': () => ({ __http: 409, error: { message: 'Cannot replace this turn.' } }) } }));

test('successful completion clears both a failed card and a temporary runtime notice', () => using(async ({ page, fail }) => {
  await fail({ message: 'The connection ended.', codexErrorInfo: 'other' });
  await card(page).waitFor();
  await page.evaluate(() => {
    for (const stream of (window as TestWindow).__streams) stream.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ method: 'error', params: { threadId: 'chat-a', error: { message: 'Temporary transport failure' }, willRetry: true } }) }));
  });
  await page.locator('.workspace-notices').getByText(/Temporary transport failure/).waitFor();
  await page.evaluate(() => {
    for (const stream of (window as TestWindow).__streams) stream.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ method: 'turn/completed', params: { threadId: 'chat-a', turn: { id: 't4', status: 'completed' } } }) }));
  });
  await eventually(async () => {
    assert.equal(await card(page).count(), 0);
    assert.equal(await page.locator('.workspace-notices').getByText(/Temporary transport failure/).count(), 0);
  });
}));
