// Elpis's own features in view on the main chat (no hover needed), as the TUI's ledger sits beside its composer, and
// a light theme with the approved logo accent. Local fixture of the bridge; no runtime or model calls.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http: typeof import('node:http') = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(process.env.ELPIS_PLAYWRIGHT_PACKAGE || 'playwright');
const { LOGO_ACCENT, unapprovedOranges } = require('./controls.cts');
const { fixture } = require('./parity-fixture.cts');

const switchPath = '/api/context/switches';
const defaults = { version: 'v1', write: { available: true }, smartPrune: false, subagents: true, rag: true };

const recoveryPaths = ['reconnect', 'retry', 'bridge recovery'];
for (const way of recoveryPaths) test(`offline start restores chat settings by ${way} without resending`, async (t: import('node:test').TestContext) => {
  const { promise: ready, resolve: start } = Promise.withResolvers<void>();
  const { promise: response, resolve: answer } = Promise.withResolvers<void>();
  let offline = true, reads = 0, writes = 0;
  const f = await fixture({ routes: {
    [switchPath]: async (body: unknown) => {
      if (body) writes++;
      else reads++;
      if (offline || (way === 'bridge recovery' && reads <= 2)) {
        await ready;
        return { __http: 503, error: 'Temporarily offline' };
      }
      // The service stays unavailable until the action, even if an automatic read overlaps the click.
      await response;
      return { ...defaults, smartPrune: true };
    },
  } });
  t.after(async () => { start(); answer(); await f.close(); });
  const page: import('playwright-core').Page = f.page;
  await f.open('chat-a');
  await f.composer.fill('My draft');
  start();
  const retry = page.getByRole('button', { name: 'Retry chat settings', exact: true });
  await retry.waitFor({ timeout: 3500 });
  offline = false;
  if (way !== 'bridge recovery') {
    const reading = page.waitForRequest(r => r.url().endsWith(switchPath) && r.method() === 'GET');
    if (way === 'retry') await retry.click();
    else await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await reading;
  }
  answer();
  const prune = page.getByRole('group', { name: 'Elpis features' }).getByRole('button', { name: 'Smart Prune' });
  await prune.waitFor();
  assert.equal(await prune.getAttribute('aria-pressed'), 'true');
  assert.equal(await retry.count(), 0);
  assert.equal(writes, 0);
  assert.equal(await f.composer.inputValue(), 'My draft');
  assert.deepEqual(f.errors, []);
});

test('a permission refusal ends automatic attempts to read chat settings', async (t: import('node:test').TestContext) => {
  let requests = 0;
  const f = await fixture({ clockTime: Date.now(), routes: {
    [switchPath]: () => { requests++; return { __http: 403, error: 'Permission denied' }; },
  } });
  t.after(() => f.close());
  const page: import('playwright-core').Page = f.page;
  await f.open('chat-a');
  assert.equal(requests, 1);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('focus'));
  });
  await page.clock.fastForward(31000);
  await f.composer.fill('Still here');
  assert.equal(requests, 1, 'Reconnecting does not repeat the refused request');
  assert.equal(await page.getByRole('button', { name: 'Retry chat settings' }).count(), 0);
  assert.deepEqual(f.errors, []);
});

test('returning to chat cannot roll back a newer feature choice or the version sent on the next click', async (t: import('node:test').TestContext) => {
  let state = defaults;
  const { promise: waiting, resolve: release } = Promise.withResolvers<void>();
  const { promise: started, resolve: reading } = Promise.withResolvers<void>();
  let hold = false;
  const f = await fixture({ routes: {
    [switchPath]: async (change: Partial<typeof state> | null) => {
      if (change) {
        state = { ...state, ...change, version: state.version === 'v1' ? 'v2' : 'v3' };
        return state;
      }
      const snapshot = state;
      if (hold) { reading(); await waiting; }
      return snapshot;
    },
  } });
  t.after(async () => { release(); await f.close(); });
  const page: import('playwright-core').Page = f.page;
  await f.open('chat-a');
  await f.composer.fill('Unsent words');
  const features = page.getByRole('group', { name: 'Elpis features' });
  const prune = features.getByRole('button', { name: 'Smart Prune' });
  await prune.waitFor();
  await page.locator('aside.sidebar').getByRole('button', { name: 'Observability' }).click();
  await prune.waitFor({ state: 'detached' });
  hold = true;
  await page.getByRole('button', { name: 'Back to chat' }).click();
  await started;
  await prune.click();
  await prune.and(page.locator('[aria-pressed=true]:enabled')).waitFor();
  const finished = page.waitForResponse(r => r.url().endsWith(switchPath) && r.request().method() === 'GET');
  hold = false;
  release();
  await (await finished).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await prune.getAttribute('aria-pressed'), 'true');
  await features.getByRole('button', { name: 'Subagents' }).click();
  await features.getByRole('button', { name: 'Subagents', pressed: false, disabled: false }).waitFor();
  assert.deepEqual(f.posts.filter((post: { path: string }) => post.path === switchPath).map((post: { body: unknown }) => post.body),
    [{ version: 'v1', smartPrune: true }, { version: 'v2', subagents: false }]);
  assert.equal(await f.composer.inputValue(), 'Unsent words');
  assert.deepEqual(f.errors, []);
});

test('refused feature changes keep the confirmed state and an explanation until a retry succeeds', async (t: import('node:test').TestContext) => {
  let writes = 0;
  const f = await fixture({ routes: {
    [switchPath]: (change: unknown) => {
      if (!change) return defaults;
      if (++writes === 1) return { __http: 409, error: 'Changed in another window.' };
      return { ...defaults, version: 'v2', rag: false };
    },
  } });
  t.after(() => f.close());
  const page: import('playwright-core').Page = f.page;
  await f.open('chat-a');
  const group = page.getByRole('group', { name: 'Elpis features' });
  const rag = group.getByRole('button', { name: 'RAG', exact: true });
  await rag.waitFor();
  const reloaded = page.waitForResponse(r => r.url().endsWith(switchPath) && r.request().method() === 'GET');
  await rag.click();
  await (await reloaded).finished();
  const warning = group.getByRole('alert');
  await warning.waitFor({ timeout: 3500 });
  assert.match(await warning.innerText(), /Changed in another window/);
  assert.equal(await rag.getAttribute('aria-pressed'), 'true');
  await rag.press('Space');
  await rag.and(page.locator('[aria-pressed=false]:enabled')).waitFor();
  await warning.waitFor({ state: 'hidden' });
  assert.equal(writes, 2);
  assert.deepEqual(f.errors, []);
});

test('the main chat shows Elpis features under the message box, one click each, and light mode has only approved logo accent', async () => {
  const thread = { id: 'ledger', name: 'Ledger chat', cwd: '/tmp/demo', model: 'sol', modelProvider: 'openai', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } };
  const switches = { version: 'v1', write: { available: true }, smartPrune: true, subagents: true, rag: false }, saved: Record<string, unknown>[] = [];
  // As the bridge does: every /api request is refused until the page trades its #token for a session.
  let session = false; const refused: string[] = [];
  const ledger = { used: 50000, window: 200000, categories: [['userMessages', 980], ['toolCalls', 490], ['toolResults', 26471], ['systemInstructions', 7843]].map(([id, tokens]) => ({ id, label: id, tokens })) };
  const server = http.createServer((req, res) => { void (async () => {
    const url = new URL(req.url ?? '/', 'http://local'); let raw = ''; for await (const chunk of req) raw += chunk;
    const json = (value: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
    if (url.pathname === '/api/session' && req.method === 'POST') { session = JSON.parse(raw).token === 'fixture'; return json({ authenticated: session }); }
    if (url.pathname.startsWith('/api/') && !session) { refused.push(url.pathname); res.statusCode = 401; return json({ error: 'Not signed in' }); }
    if (url.pathname === '/api/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('event: connection\ndata: {"connected":true}\n\n'); return; }
    if (url.pathname === '/api/session') return json({ authenticated: true });
    if (url.pathname === '/api/health') return json({ connected: true });
    if (url.pathname === '/api/models') return json({ data: [{ id: 'sol', model: 'sol', displayName: 'Sol' }], nextCursor: null });
    if (url.pathname === '/api/threads') return json({ data: url.searchParams.has('ancestorThreadId') || url.searchParams.get('archived') === 'true' ? [] : [thread], nextCursor: null });
    if (url.pathname === '/api/context/switches') {
      if (req.method === 'POST') { const body = JSON.parse(raw); saved.push(body); const { version: _version, ...changes } = body; Object.assign(switches, changes, { version: `v${saved.length + 1}` }); }
      return json(switches);
    }
    if (url.pathname === '/api/threads/ledger/context') return json({ threadId: 'ledger', tokenUsage: null, smartPrune: null, ledger });
    if (url.pathname === '/api/threads/ledger') return json({ thread, data: [], nextCursor: null });
    if (url.pathname.startsWith('/api/')) return json({});
    const relative = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    try { const content = await fs.readFile(path.join(process.env.ELPIS_OUT_DIR || path.join(__dirname, '../out'), relative)); res.setHeader('content-type', relative.endsWith('.js') ? 'text/javascript' : relative.endsWith('.css') ? 'text/css' : relative.endsWith('.svg') ? 'image/svg+xml' : 'text/html'); res.end(content); }
    catch { res.statusCode = 404; res.end(); }
  })().catch(error => { res.destroy(error); }); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Server has no TCP address');
  const browser = await chromium.launch({ executablePath: process.env.ELPIS_CHROMIUM || undefined, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1320, height: 900 }, colorScheme: 'light' }); page.setDefaultTimeout(6000);
    const errors: string[] = []; page.on('pageerror', (error: Error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/#token=fixture`);
    const features = page.getByRole('group', { name: 'Elpis features', exact: true });
    const chip = (label: string) => features.getByRole('button', { name: label, exact: true });

    // A new chat: the switches are in view without hovering anything, and say whether each is on.
    await features.waitFor();
    assert.deepEqual(await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return ['--primary', '--primary-action'].map(key => style.getPropertyValue(key).trim());
    }), [LOGO_ACCENT, LOGO_ACCENT], 'A87: primary and Send use the exact main logo colour');
    assert.deepEqual(await Promise.all(['Smart Prune', 'Subagents', 'RAG'].map(label => chip(label).getAttribute('aria-pressed'))), ['true', 'true', 'false']);
    const [composer, strip] = [await page.locator('.composer').boundingBox(), await features.boundingBox()];
    assert.ok(strip.y >= composer.y + composer.height - 1 && strip.y - (composer.y + composer.height) < 40, `the features sit right under the message box (${JSON.stringify([composer, strip])})`);
    assert.deepEqual(await unapprovedOranges(page), [], 'light theme, new chat: only approved logo accent');

    // A new chat has its context ring too; clicking it (as in Claude) shows the context window alone: the switches are the chips above.
    const ring = page.getByRole('button', { name: 'Context window: not measured yet', exact: true });
    await ring.click();
    const ledgerPopup = page.getByRole('dialog', { name: 'Context window usage', exact: true }); await ledgerPopup.waitFor();
    assert.equal(await ledgerPopup.getByRole('switch').count(), 0);
    assert.equal((await ledgerPopup.innerText()).replace(/\s+/g, ' ').trim(), 'Context window Send a message to see context usage.');
    assert.deepEqual(await unapprovedOranges(page), [], 'light theme, new chat ledger: only approved logo accent');
    await page.keyboard.press('Escape'); await ledgerPopup.waitFor({ state: 'hidden' });

    // One click flips a switch, writes only its key, and the ledger shows the same state.
    await chip('Subagents').click();
    await page.waitForFunction(() => document.querySelector('[aria-label="Elpis features"] button[aria-pressed="false"]')?.textContent?.includes('Subagents'));
    assert.deepEqual(saved, [{ version: 'v1', subagents: false }]);
    await chip('RAG').click(); await page.waitForFunction(() => [...document.querySelectorAll('[aria-label="Elpis features"] button')].find(b => b.textContent.includes('RAG'))?.getAttribute('aria-pressed') === 'true');
    assert.deepEqual(saved.at(-1), { version: 'v2', rag: true });

    // One context-ring control opens the breakdown; the footer has no duplicate Ledger button.
    await page.getByRole('button', { name: 'Ledger chat', exact: true }).click();
    assert.equal(await chip('Ledger').count(), 0);
    await page.locator('.composer .context-ring').click();
    const popup = page.getByRole('dialog', { name: 'Context window usage', exact: true });
    await popup.waitFor();
    assert.equal(await popup.getByRole('switch').count(), 0);
    assert.deepEqual(await unapprovedOranges(page), [], 'light theme, open chat with its Context Ledger: only approved logo accent');
    await chip('Smart Prune').click();
    await page.waitForFunction(() => [...document.querySelectorAll('[aria-label="Elpis features"] button')].find(b => b.textContent.includes('Smart Prune'))?.getAttribute('aria-pressed') === 'false');

    // Context keeps the active theme colour in both modes.
    const ringColour = () => page.evaluate(() => {
      const ring = document.querySelector('.context-ring-fill'), probe = document.createElement('span');
      if (!ring) throw new Error('Context ring missing');
      const composer = ring.closest('.composer');
      if (!composer) throw new Error('Composer missing');
      composer.append(probe); probe.style.color = 'var(--accent-text)';
      const expected = getComputedStyle(probe).color; probe.remove();
      return { actual: getComputedStyle(ring).stroke, expected };
    });
    for (const colorScheme of ['light']) {
      await page.emulateMedia({ colorScheme });
      await page.waitForFunction((dark: boolean) => document.documentElement.classList.contains('dark') === dark, colorScheme === 'dark');
      const colours = await ringColour();
      assert.equal(colours.actual, colours.expected, `${colorScheme}: the context ring follows the theme`);
    }
    assert.deepEqual(refused, [], 'nothing asks the bridge before the session exists');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); server.close(); }
});
