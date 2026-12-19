const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { chooseOption, controlValue, widenSidePanel } = require('./controls.cts');

const model = { id: 'sol', model: 'sol', displayName: 'Sol', defaultReasoningEffort: 'medium', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'].map(reasoningEffort => ({ reasoningEffort })) };
const routes = { '/api/models': () => ({ data: [model], nextCursor: null }), '/api/settings': () => ({ background: {}, memory: {}, smartPrune: { explicitOverride: {} }, write: { available: false }, main: { model: 'sol', provider: 'openai' }, providers: [{ id: 'openai', displayName: 'OpenAI' }] }) };

test('Shift+Up/Down steps effort in an empty composer and selects text in a draft', async () => {
  const f = await fixture({ routes }), { page } = f;
  try {
    const input = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
    const effort = page.getByLabel('Reasoning effort', { exact: true });
    await effort.waitFor();
    await input.focus();
    const step = async (key: string, expected: string) => { await input.press(key); assert.equal(await controlValue(effort), expected); assert.equal(await input.evaluate((node: Element) => node === document.activeElement), true); };
    await step('Shift+ArrowUp', 'high');
    await step('Shift+ArrowUp', 'xhigh'); await step('Shift+ArrowUp', 'xhigh');
    await step('Shift+ArrowDown', 'high'); await step('Shift+ArrowDown', 'medium');
    await step('Shift+ArrowDown', 'low'); await step('Shift+ArrowDown', 'low');
    await input.fill('Keep this draft\nمتن فارسی');
    await step('Shift+ArrowUp', 'low');
    assert.ok(await input.evaluate((box: HTMLTextAreaElement) => box.selectionEnd > box.selectionStart));
    assert.equal(await input.inputValue(), 'Keep this draft\nمتن فارسی');
    await step('Control+Shift+ArrowUp', 'low'); await step('Alt+Shift+ArrowUp', 'low');
    const search = page.getByRole('textbox', { name: 'Search conversations', exact: true });
    await search.fill('search text'); await search.press('Shift+ArrowUp');
    assert.equal(await controlValue(effort), 'low', 'selection outside the composer does not change effort');
    assert.equal(f.posts.filter((post: { path: string; body: { effort: string } }) => post.path.endsWith('/turns')).length, 0, 'shortcuts do not send a message');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a pinned chat keeps the saved effort through a late resume and draft selection', async () => {
  const thread = { id: 'chat-a', name: 'Report', cwd: '/tmp/parity-fixture', model: 'sol', modelProvider: 'openai',
    reasoningEffort: 'medium', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } };
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture({ threads: [thread], storage: { 'elpis-pinned-chats-v1': '["chat-a"]' }, routes: { ...routes,
    '/api/threads/chat-a/resume': async () => {
      const old = { ...thread, name: 'Reconnected report' };
      await waiting;
      return { thread: old, activeTurnId: null };
    },
    '/api/threads/chat-a/effort': (body: { effort: string }) => {
      thread.reasoningEffort = body.effort;
      return { reasoningEffort: body.effort };
    },
  } });
  try {
    const started = f.page.waitForRequest('**/api/threads/chat-a/resume');
    await f.open(thread.id);
    await started;
    const effort = f.page.getByLabel('Reasoning effort', { exact: true });
    const saved = f.page.waitForResponse('**/api/threads/chat-a/effort');
    await chooseOption(effort, 'high');
    await (await saved).finished();
    const draft = 'First line\nSecond line';
    await f.composer.fill(draft);
    release();
    await f.page.locator('.thread-row.active').getByText('Reconnected report', { exact: true }).waitFor();
    assert.equal(await controlValue(effort), 'high');
    // Ctrl+Home scrolls the transcript. Collapse the draft selection at its start instead.
    await f.composer.press('Control+a');
    await f.composer.press('ArrowLeft');
    assert.equal(await f.composer.evaluate((box: HTMLTextAreaElement) => box.selectionEnd), 0);
    await f.composer.press('Shift+ArrowDown');
    assert.ok(await f.composer.evaluate((box: HTMLTextAreaElement) => box.selectionEnd > box.selectionStart));
    assert.equal(await f.composer.inputValue(), draft);
    assert.equal(await controlValue(effort), 'high');
    const changes = f.posts.filter((post: { path: string }) => post.path.endsWith('/effort'));
    assert.deepEqual(changes.map((post: { body: unknown }) => post.body), [{ effort: 'high' }]);
    assert.deepEqual(f.errors, []);
  } finally { release(); await f.close(); }
});

test('switching to credits keeps Send beside the model and carries the chosen effort into the request', async () => {
  const id = 'openai-credits/gpt-6.3-astra';
  const credits = { ...model, id, model: id, displayName: 'gpt-6.3-astra (OpenAI API credits)' };
  const thread = { id: 'chat-a', name: 'Report', cwd: '/tmp/parity-fixture', model: 'sol', modelProvider: 'openai',
    reasoningEffort: 'xhigh', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } };
  const native = { ...model, displayName: 'GPT-6.3-Astra' };
  const f = await fixture({ width: 1480, threads: [thread],
    storage: { 'elpis-preferences-v1': JSON.stringify({ interfaceFont: 'serif' }) },
    routes: { ...routes, '/api/models': () => ({ data: [native, credits] }), '/api/voice': () => ({ available: true }) },
  });
  try {
    await f.open('chat-a');
    await f.composer.fill('Keep this draft');
    const picker = f.page.getByRole('combobox', { name: 'Model', exact: true });
    const send = f.page.getByRole('button', { name: 'Send message', exact: true });
    const row = f.page.getByRole('group', { name: 'Chat controls', exact: true });
    await row.getByRole('button', { name: 'Start voice chat' }).waitFor();
    await f.page.getByRole('button', { name: 'Show side panel' }).click();
    await f.page.getByRole('button', { name: 'New side panel tab', exact: true }).click();
    await f.page.getByRole('menuitem', { name: 'Files', exact: true }).click();
    await widenSidePanel(f.page, 787);
    const checkRow = async () => {
      await row.getByRole('button', { name: 'Dictate message', exact: true }).waitFor();
      const bounds = await row.boundingBox();
      const controls = await row.locator('button:visible').evaluateAll((buttons: HTMLElement[]) =>
        buttons.map(button => button.getBoundingClientRect().toJSON()));
      assert.ok(bounds && controls.every((box: DOMRect) => box.x >= bounds.x - 1 &&
        box.right <= bounds.x + bounds.width + 1 && Math.abs(box.y - bounds.y) < 2), 'one row entirely inside the composer');
      assert.match(await picker.innerText(), /astra/i);
    };
    assert.ok((await row.boundingBox()).width < 380, 'Files leaves a narrow chat');
    await checkRow();
    await picker.click();
    await f.page.getByRole('option', { name: /gpt-6\.3-astra/ }).filter({ hasText: /credits/i }).click();
    await picker.getByText('Credits', { exact: true }).waitFor();
    await checkRow();
    await f.page.getByRole('button', { name: 'Close side panel', exact: true }).click();
    await picker.getByText('gpt-6.3-astra', { exact: true }).waitFor();
    const [left, right] = await Promise.all([picker.boundingBox(), send.boundingBox()]);
    assert.ok(left && right && Math.abs(left.y - right.y) < 2, 'the model and Send share a row');
    assert.equal(await controlValue(f.page.getByLabel('Reasoning effort', { exact: true })), 'xhigh');
    assert.equal(await f.composer.inputValue(), 'Keep this draft');
    const post = f.page.waitForRequest('**/threads/chat-a/turns');
    await send.click();
    const request = (await post).postDataJSON();
    assert.deepEqual([request.model, request.effort], [id, 'xhigh']);
  } finally { await f.close(); }
});

test('an effort picked in an existing chat is saved at once, survives a reload, and a refused save puts the old one back', async () => {
  const thread = { id: 'chat-a', name: 'Effort chat', cwd: '/tmp/parity-fixture', model: 'sol', modelProvider: 'openai', reasoningEffort: 'medium', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } };
  let refuse = false;
  const f = await fixture({ routes: { ...routes,
    '/api/threads': (_body: unknown, url: URL) => ({ data: url.searchParams.has('ancestorThreadId') ? [] : [thread], nextCursor: null }),
    '/api/threads/chat-a': () => ({ thread, data: [], nextCursor: null }),
    '/api/threads/chat-a/resume': () => ({ thread, activeTurnId: null }),
    // As the bridge: the engine keeps the chat's effort.
    '/api/threads/chat-a/effort': (body: { effort: string }) => refuse ? { __http: 409, error: 'Elpis refused that effort.' } : (thread.reasoningEffort = body.effort, { reasoningEffort: body.effort }),
  } }), { page } = f;
  const saved = () => f.posts.filter((post: { path: string; body: { effort: string } }) => post.path === '/api/threads/chat-a/effort').map((post: { body: { effort: string } }) => post.body.effort);
  const open = async () => { await page.locator('.thread-row[data-thread-id="chat-a"] .thread-link').first().click(); await page.getByLabel('Reasoning effort', { exact: true }).waitFor(); };
  try {
    await open();
    const effort = page.getByLabel('Reasoning effort', { exact: true });
    const input = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
    await chooseOption(effort, 'low');
    await input.press('Shift+ArrowUp');
    assert.equal(await controlValue(effort), 'medium');
    await input.press('Shift+ArrowUp'); assert.equal(await controlValue(effort), 'high');
    for (let tries = 0; saved().length < 3 && tries < 50; tries++) await page.waitForTimeout(20);
    assert.deepEqual(saved(), ['low', 'medium', 'high'], 'menu and shortcut each save the pick at once');
    await page.reload(); await open();
    assert.equal(await controlValue(page.getByLabel('Reasoning effort', { exact: true })), 'high', 'the pick survives a restart');
    await page.getByRole('textbox', { name: 'Message Elpis', exact: true }).fill('Go');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Elpis"]')?.value === '');
    assert.equal('effort' in f.posts.find((post: { path: string }) => post.path === '/api/threads/chat-a/turns').body, false, 'the chat already holds it');
    refuse = true;
    await chooseOption(page.getByLabel('Reasoning effort', { exact: true }), 'xhigh');
    await page.getByText('Elpis refused that effort.').waitFor();
    assert.equal(await controlValue(page.getByLabel('Reasoning effort', { exact: true })), 'high', 'a refused pick is not shown as saved');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Shift+Up/Down leaves models without reasoning levels alone', async () => {
  const f = await fixture({ routes: { ...routes, '/api/models': () => ({ data: [{ ...model, supportedReasoningEfforts: [] }], nextCursor: null }) } }), { page } = f;
  try {
    const input = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
    await input.fill('No reasoning levels'); await input.press('Shift+ArrowUp'); await input.press('Shift+ArrowDown');
    assert.equal(await input.inputValue(), 'No reasoning levels');
    assert.equal(await page.getByLabel('Reasoning effort', { exact: true }).count(), 0);
    assert.equal(f.posts.filter((post: { path: string; body: { effort: string } }) => /\/(turns|shell)$/.test(post.path)).length, 0); assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});


test('a live effort refusal stays visible alongside the saved choice', async () => {
  const warning = 'Saved persistent for future replies. Elpis could not confirm the change for this reply.';
  const f = await fixture({ running: true, routes: { ...routes,
    '/api/models': () => ({ data: [{ ...model, supportedReasoningEfforts: [
      ...model.supportedReasoningEfforts, { reasoningEffort: 'persistent', description: 'Persistent' },
    ] }], nextCursor: null }),
    '/api/threads/chat-a/effort': () => ({ reasoningEffort: 'persistent', warning }),
  } });
  try {
    await f.open('chat-a');
    const effort = f.page.getByLabel('Reasoning effort', { exact: true });
    await chooseOption(effort, 'persistent');
    await f.page.getByText(warning).first().waitFor();
    assert.equal(await controlValue(effort), 'persistent');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Shift+Up/Down in shell mode preserves the configured reasoning effort', async () => {
  const f = await fixture({ routes }), { page } = f;
  try {
    const effort = page.getByLabel('Reasoning effort', { exact: true });
    await chooseOption(effort, 'low');
    const input = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
    await input.focus(); await input.press('!'); await input.fill('printf hello');
    await input.press('Shift+ArrowUp'); await input.press('Shift+ArrowDown');
    assert.equal(await input.inputValue(), 'printf hello');
    await input.press('Escape'); assert.equal(await controlValue(effort), 'low');
    assert.equal(f.posts.filter((post: { path: string; body: { effort: string } }) => /\/(turns|shell)$/.test(post.path)).length, 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});


test('Ctrl+A copies the focused chat content without navigation and keeps composer selection native', async () => {
  const f = await fixture(), { page } = f;
  try {
    const content = page.locator('.chat-content');
    await content.click({ position: { x: 12, y: 12 } });
    await page.keyboard.press('Control+a');
    const chosen = await page.evaluate(() => window.getSelection()?.toString() ?? '');
    assert.ok(chosen.trim().length > 0);
    assert.ok(!(chosen.includes('New chat') || chosen.includes('Local workspace')), 'selecting the chat excludes app navigation');
    const input = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
    await input.fill('Only the unfinished message.'); await input.press('Control+a');
    assert.deepEqual(await input.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]), [0, 28]);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('reopening a chat keeps its pending effort and a late refusal stays out of the other chat', async () => {
  const base = { cwd: '/tmp/parity-fixture', model: 'sol', modelProvider: 'openai', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } };
  const a = { ...base, id: 'chat-a', name: 'Parser', reasoningEffort: 'medium' };
  const limited = { id: 'limited', model: 'claude/limited', displayName: 'Limited', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] };
  const b = { ...base, id: 'chat-b', name: 'Docs', model: limited.model, modelProvider: 'claude', reasoningEffort: 'low' };
  const resumes = new Map<string, number>();
  const resume = (thread: typeof a) => {
    const count = (resumes.get(thread.id) ?? 0) + 1;
    resumes.set(thread.id, count);
    return { thread: { ...thread, name: `${thread.name} ${count}` }, activeTurnId: null };
  };
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const refusal = 'Parser effort was refused.';
  const f = await fixture({ threads: [a, b], routes: { ...routes,
    '/api/models': () => ({ data: [model, limited], nextCursor: null }),
    '/api/threads/chat-a/resume': () => resume(a),
    '/api/threads/chat-b/resume': () => resume(b),
    '/api/threads/chat-a/effort': async () => { await pending; return { __http: 409, error: refusal }; },
  } });
  const { page } = f;
  const effort = page.getByLabel('Reasoning effort', { exact: true });
  const open = async (thread: typeof a, count: number) => {
    await f.open(thread.id);
    await page.locator('.thread-row.active').getByText(`${thread.name} ${count}`, { exact: true }).waitFor();
  };
  try {
    await open(a, 1);
    await chooseOption(effort, 'high');
    await open(b, 1);
    assert.equal(await controlValue(page.getByLabel('Model', { exact: true })), limited.model);
    await f.composer.press('Shift+ArrowUp');
    assert.equal(await controlValue(effort), 'low');
    await open(a, 2);
    assert.equal(await controlValue(page.getByLabel('Model', { exact: true })), model.model);
    assert.equal(await controlValue(effort), 'high', 'a stale resume must not undo the pending choice');
    await open(b, 2);
    const response = page.waitForResponse('**/api/threads/chat-a/effort');
    release();
    await (await response).finished();
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.equal(await page.getByText(refusal).count(), 0);
    assert.equal(await controlValue(effort), 'low');
    await open(a, 3);
    assert.equal(await controlValue(effort), 'medium');
    assert.deepEqual(f.errors, []);
  } finally { release(); await f.close(); }
});
