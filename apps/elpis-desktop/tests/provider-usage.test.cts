const { leaveSettings, openSettings } = require('./controls.cts');
// Account usage and Models & accounts against a local adapter: one shared usage store, reported usage that stays,
// no internal gateway listed as a server, and the settings search spacing. No runtime or model calls.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http: typeof import('node:http') = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(process.env.ELPIS_PLAYWRIGHT_PACKAGE || 'playwright');
const { MOTHER_SETTINGS } = require('./parity-fixture.cts');

const limit = (limitId: string, limitName: string, usedPercent: number) => ({ limitId, limitName, planType: null, primary: { usedPercent, windowDurationMins: 300, resetsAt: null }, secondary: null, reached: null });

test('usage stays available in the sidebar without a duplicate in the chat box', async () => {
  const { fixture } = require('./parity-fixture.cts');
  const threads = [
    { id: 'chat-a', name: 'ChatGPT work', model: 'sol', modelProvider: 'openai' },
    { id: 'chat-b', name: 'Claude work', model: 'claude/opus', modelProvider: 'openai' },
    { id: 'chat-c', name: 'API work', model: 'claude-sonnet', modelProvider: 'anthropic' },
  ].map(thread => ({ ...thread, cwd: '/tmp/parity-fixture', preview: thread.name, status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } }));
  const f = await fixture({ threads, routes: {
    '/api/providers': () => ({
      openai: { auth: { state: 'signedIn', method: 'ChatGPT' }, usage: [limit('codex', 'Codex', 42)], usageError: null },
      claude: { state: 'connected', models: ['Opus'], usage: [limit('claude', 'Claude', 97)] },
      gemini: { state: 'notConnected', models: [], usage: [] }, openrouter: [],
    }),
  } });
  try {
    for (const id of ['chat-a', 'chat-b', 'chat-c']) {
      await f.open(id);
      assert.equal(await f.page.locator('.composer-account-usage').count(), 0);
    }
    const usage = f.page.getByRole('button', { name: 'Usage and limits', exact: true });
    await usage.getByText('58% left', { exact: true }).waitFor();
    const logo = usage.getByRole('img', { name: 'ChatGPT', exact: true });
    await logo.waitFor();
    const [icon, value, bar] = await Promise.all([
      logo.boundingBox(), usage.getByText('58% left').boundingBox(), logo.locator('..').locator('i').boundingBox(),
    ]);
    assert.ok(icon && value && bar);
    assert.ok(Math.abs(icon.y + icon.height / 2 - value.y - value.height / 2) <= 1);
    assert.ok(Math.abs(icon.y + icon.height / 2 - bar.y - bar.height / 2) <= 1);
    assert.ok(bar.x - icon.x - icon.width <= 8 && bar.x >= icon.x + icon.width);
    assert.ok(value.x - bar.x - bar.width <= 8 && value.x >= bar.x + bar.width);
    assert.equal(await usage.getByText('ChatGPT', { exact: true }).count(), 0);
    await usage.click();
    await f.page.getByRole('tabpanel', { name: 'Usage & limits', exact: true }).waitFor();
    const meters = f.page.locator('.usage-window [role="meter"]');
    await meters.first().waitFor();
    for (const width of [1475, 600]) {
      await f.page.setViewportSize({ width, height: 758 });
      if (process.env.SHOTS) await f.page.screenshot({ path: path.join(process.env.SHOTS, `usage-${width}.png`) });
      const gaps = await meters.evaluateAll((items: Element[]) => items.map(item => {
        const box = item.getBoundingClientRect();
        return [box.top - item.previousElementSibling!.getBoundingClientRect().bottom,
          item.nextElementSibling!.getBoundingClientRect().top - box.bottom];
      }));
      assert.deepEqual(gaps, [[8, 8], [8, 8]]);
    }
    await f.page.setViewportSize({ width: 1130, height: 660 });
    await leaveSettings(f.page);
    if (process.env.ELPIS_REVIEW_SHOTS)
      await f.page.screenshot({ path: path.join(process.env.ELPIS_REVIEW_SHOTS, 'usage-sidebar-only.png') });
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('startup shares an outstanding model request but a reconnect and an account switch still refresh', async () => {
  const { fixture } = require('./parity-fixture.cts');
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  const f = await fixture({ routes: {
    '/api/models': async (_: unknown, url: URL) => {
      if (!url.searchParams.get('provider')) {
        reads++;
        await held;
      }
      return { data: [{ id: 'sol', model: 'sol', displayName: 'Sol' }], nextCursor: null };
    },
  } });
  try {
    await f.open('chat-a');
    await f.composer.fill('Keep this draft');
    // Reading the selected chat confirms the initial connection has reached the page.
    assert.ok(f.listening());
    assert.equal(reads, 1, 'one outstanding model request at first connection');
    await openSettings(f.page, 'Configuration');
    await leaveSettings(f.page);
    await f.page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    await f.page.locator('[data-nav-page="canvas"]').waitFor();
    await f.open('chat-a');
    assert.equal(await f.composer.inputValue(), 'Keep this draft');
    assert.equal(reads, 1, 'opening other pages shares the pending catalogue');
    const waitForRead = async (count: number) => {
      for (let i = 0; i < 100 && reads < count; i++) await f.page.waitForTimeout(20);
      assert.equal(reads, count);
    };
    f.emit('connection', { connected: false });
    f.emit('connection', { connected: true });
    await waitForRead(2);
    f.emit('account', { method: 'account/updated' });
    await waitForRead(3);
    release();
    assert.equal(await f.composer.inputValue(), 'Keep this draft');
  } finally { release(); await f.close(); }
});

test('a burst of quota changes updates the sidebar while account switches still refresh immediately', async () => {
  const { fixture } = require('./parity-fixture.cts');
  let used = 10, reads = 0;
  const f = await fixture({ routes: {
    '/api/providers': () => {
      reads++;
      return {
        openai: { auth: { state: 'signedIn', method: 'ChatGPT' }, usage: [limit('codex', 'Codex', used)] },
        claude: { state: 'notConnected', models: [], usage: [] },
        gemini: { state: 'notConnected', models: [], usage: [] }, openrouter: [],
      };
    },
  } });
  try {
    const panel = f.page.getByRole('button', { name: 'Usage and limits', exact: true });
    const shown = (left: number) => panel.getByText(left + '% left', { exact: true }).waitFor();
    const changed = (percent: number, method = 'account/rateLimits/updated') => {
      used = percent;
      f.emit('account', { method });
    };
    await shown(90);
    await f.page.clock.install();
    changed(20);
    await shown(80);
    const afterFirst = reads;
    changed(30);
    await f.page.waitForTimeout(100);
    changed(40);
    await f.page.waitForTimeout(100);
    assert.equal(reads, afterFirst);
    await f.page.clock.fastForward(15_000);
    await shown(60);
    assert.equal(reads, afterFirst + 1);
    changed(50);
    changed(70, 'account/updated');
    await shown(30);
    await f.page.clock.fastForward(16_000);
    await f.page.waitForTimeout(100);
    assert.equal(reads, afterFirst + 2);
  } finally { await f.close(); }
});

test('a usage refresh cannot show the previous ChatGPT account’s quota after a failed account switch', async () => {
  const { fixture } = require('./parity-fixture.cts');
  let account = 'first', available = true;
  const f = await fixture({ routes: {
    '/api/providers': () => ({
      openai: { auth: { state: 'signedIn', method: 'ChatGPT', email: account + '@example.org' },
        usage: available ? [limit('codex', 'Codex', account === 'first' ? 42 : 13)] : [],
        usageError: available ? null : 'GET https://chatgpt.com/backend-api/wham/usage failed: 404 Not Found' },
      claude: { state: 'notConnected', models: [], usage: [] }, gemini: { state: 'notConnected', models: [], usage: [] }, openrouter: [],
    }),
  } });
  try {
    await f.page.getByRole('button', { name: 'Usage and limits' }).click();
    const panel = f.page.getByRole('tabpanel', { name: 'Usage & limits' });
    const card = panel.locator('[data-provider="openai"]');
    await card.getByText('42% used').waitFor();
    account = 'second'; available = false;
    await panel.getByRole('button', { name: 'Refresh' }).click();
    await card.getByRole('alert').waitFor();
    assert.doesNotMatch(await card.innerText(), /42%|wham|https:/);
    await leaveSettings(f.page);
    const summary = f.page.getByRole('button', { name: 'Usage and limits', exact: true });
    const row = summary.getByRole('img', { name: 'ChatGPT', exact: true }).locator('..');
    await row.getByText('Usage not reported', { exact: true }).waitFor();
    assert.equal(await summary.getByText('58% left').count(), 0);
    await summary.click();
    available = true;
    await panel.getByRole('button', { name: 'Refresh' }).click();
    await card.getByText('13% used').waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('usage is one shared store whose reported values stay until sign-out; gateways are not listed as servers', async () => {
  const clients = new Set<import('node:http').ServerResponse>(); let requests = 0, active = 0, busiest = 0, claudeSignedOut = false, modelListUnread = false;
  // The first answer reports Antigravity's usage; later ones omit it, as the subscription bridge does while it rereads.
  const providers = () => ({
    openai: { auth: { state: 'signedOut' }, usage: [], usageError: null },
    claude: claudeSignedOut ? { state: 'notConnected', models: [], usage: [] } : { state: 'connected', models: ['Opus'], usage: [limit('claude', 'Claude', 97)] },
    gemini: requests === 1 ? { state: 'connected', models: ['Gemini 3 Pro'], usage: [limit('antigravity-pro', 'Gemini Pro', 30)] }
      // The bridge's answer when it could not read the model list: unknown, which is not a sign-out.
      : modelListUnread ? { state: 'unknown', models: [], usage: [] } : { state: 'available', models: ['Gemini 3 Pro'], usage: [] },
    openrouter: [],
  });
  const providerSettings = { version: 'p', configPath: '/tmp/config.toml', write: { available: true }, managed: { modelProvider: null }, providers: [
    { id: 'anthropic-credits', name: 'Anthropic promotional credits', baseUrl: 'http://127.0.0.1:44103/v1', gateway: true, wireApi: 'responses', editable: false, auth: { source: 'none', keySet: false, envKey: null } },
    { id: 'api-lm-studio', name: 'My LM Studio', baseUrl: 'http://127.0.0.1:1234/v1', gateway: false, wireApi: 'responses', editable: true, auth: { source: 'none', keySet: false, envKey: null } }] };
  const settings = { version: 'v1', main: { model: 'luna', provider: 'openai' }, background: { model: null, provider: null }, providers: [{ id: 'openai', displayName: 'OpenAI' }],
    smartPrune: { enabled: null, explicitOverride: { available: false, reason: 'Not available' } }, memory: { generate: null, use: null, extractionModel: null, consolidationModel: null },
    options: { defaultPermissions: 'full' }, managed: {}, write: { available: true } };
  const server = http.createServer((req, res) => { void (async () => {
    const url = new URL(req.url ?? '/', 'http://local'); for await (const chunk of req) void chunk;
    const json = (value: object) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
    if (url.pathname === '/api/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('event: connection\ndata: {"connected":true}\n\n'); clients.add(res); req.on('close', () => clients.delete(res)); return; }
    if (url.pathname === '/api/health') return json({ connected: true });
    if (url.pathname === '/api/settings') return json(settings);
    if (url.pathname === '/api/mother-agent') return json(MOTHER_SETTINGS);
    if (url.pathname === '/api/models') return json({ data: [{ id: 'luna', model: 'luna', displayName: 'Luna' }], nextCursor: null });
    if (url.pathname === '/api/threads') return json({ data: [], nextCursor: null });
    if (url.pathname === '/api/providers/settings') return json(providerSettings);
    if (url.pathname === '/api/providers/claude-accounts') return json({ activeId: '', accounts: [] });
    if (url.pathname === '/api/providers') {
      requests++; active++; busiest = Math.max(busiest, active);
      const body = providers();
      await new Promise(resolve => setTimeout(resolve, 300));
      active--; return json(body);
    }
    if (url.pathname.startsWith('/api/')) return json({});
    try { const file = path.join(__dirname, '../out', url.pathname === '/' ? 'index.html' : url.pathname); res.setHeader('content-type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.svg') ? 'image/svg+xml' : 'text/html'); res.end(await fs.readFile(file)); }
    catch { res.statusCode = 404; res.end(); }
  })().catch(error => { res.destroy(error); }); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const accountChanged = () => { for (const client of clients) client.write('event: account\ndata: {}\n\n'); };
  const browser = await chromium.launch({ executablePath: process.env.ELPIS_CHROMIUM || undefined, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); page.setDefaultTimeout(7000);
  const errors: string[] = []; page.on('pageerror', (error: Error) => errors.push(error.message));
  const settled = async (count: number) => { for (let i = 0; i < 50 && (requests < count || active); i++) await page.waitForTimeout(100); await page.waitForTimeout(400); assert.equal(requests, count); };
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP server address');
    await page.goto(`http://127.0.0.1:${address.port}`);
    const panel = page.getByRole('button', { name: 'Usage and limits', exact: true });
    await panel.getByRole('img', { name: 'Antigravity', exact: true }).waitFor();
    await panel.getByRole('img', { name: 'Antigravity', exact: true }).evaluate((image: HTMLImageElement) => image.decode());
    assert.equal(await panel.locator('.usage-row img').evaluateAll((images: HTMLImageElement[]) => images.every(image => image.complete && image.naturalWidth > 0)), true);
    assert.equal((await panel.innerText()).replace(/\s+/g, ' ').trim(), '3% left 70% left');
    const criticalRed = await panel.locator('.usage-row.critical i').evaluate((element: Element) => getComputedStyle(element).backgroundImage);
    assert.match(criticalRed, /rgb\(181, 16, 46\)/, 'critical usage uses the blood-red theme token');
    // A chat configured for "Never ask" and "Full access" starts in Full access.
    assert.equal(await page.locator('.composer-pill.permissions-full').count(), 1);

    // A125: subscribing reconciles any account changes after the initial read.
    // Opening Settings then shares that fresh answer.
    await settled(2);
    const startupRequests = requests;
    await openSettings(page);
    await page.getByRole('tab', { name: 'Usage & limits', exact: true }).click();
    const usage = page.getByRole('tabpanel', { name: 'Usage & limits', exact: true });
    const card = (id: string) => usage.locator(`.usage-card[data-provider="${id}"]`);
    await card('gemini').getByText('30% used').waitFor();
    await settled(startupRequests); // the page reads the same store: opening it asks nothing
    assert.equal(await usage.getByText('Selected conversation · context').count(), 0);
    assert.equal(await usage.locator('dt').count(), 0, 'no chat context table');

    // An account event refreshes every view with one request; the omitted usage keeps its last value.
    accountChanged(); await settled(startupRequests + 1);
    assert.match(await card('gemini').innerText(), /Gemini Pro · 5-hour limit[\s\S]*30% used/);
    assert.doesNotMatch(await card('gemini').innerText(), /Usage not reported/);
    // A refresh asked for while one is running waits for it, then runs once.
    await usage.getByRole('button', { name: 'Refresh', exact: true }).click(); accountChanged(); accountChanged();
    await settled(startupRequests + 3);
    assert.equal(busiest, 1, 'one usage request at a time');
    assert.match(await card('gemini').innerText(), /30% used/);
    await leaveSettings(page);
    assert.equal((await panel.innerText()).replace(/\s+/g, ' ').trim(), '3% left 70% left');

    // Signing out clears that account's usage.
    claudeSignedOut = true; accountChanged(); await settled(startupRequests + 4);
    await panel.getByRole('img', { name: 'Anthropic', exact: true }).waitFor({ state: 'hidden' });
    await openSettings(page);
    await page.getByRole('tab', { name: 'Usage & limits', exact: true }).click();
    await card('claude').getByText('Sign in with Claude Code to see Claude usage.').waitFor();
    assert.match(await card('gemini').innerText(), /30% used/);
    // A refresh that could not read the model list leaves Antigravity's usage in place.
    modelListUnread = true; accountChanged(); await settled(startupRequests + 5);
    assert.match(await card('gemini').innerText(), /30% used/);
    assert.doesNotMatch(await card('gemini').innerText(), /Usage not reported|Sign in/);

    // Models & accounts: no "Local servers"; the internal credits gateway is not a custom provider either.
    await page.getByRole('tab', { name: 'Models & accounts', exact: true }).click();
    const accounts = page.getByRole('tabpanel', { name: 'Models & accounts', exact: true });
    await accounts.getByText('My LM Studio', { exact: true }).waitFor();
    assert.equal(await accounts.locator('[data-provider="local"]').count(), 0);
    assert.equal(await accounts.getByText('Local servers').count(), 0);
    assert.doesNotMatch(await accounts.innerText(), /Anthropic promotional credits|44103/);
    assert.match(await accounts.locator('[data-provider="gemini"]').innerText(), /Connected/, 'the account card reads the same store');

    // Configuration shows the full-access default as saved.
    await page.getByRole('tab', { name: 'Configuration', exact: true }).click();
    assert.match(await page.getByRole('tabpanel', { name: 'Configuration', exact: true }).getByLabel('Default permissions', { exact: true }).innerText(), /Full access/);

    // The search text keeps clear space from its magnifier, and focus outlines the whole field, not the text alone,
    // as in the ChatGPT app's settings.
    await page.getByLabel('Search settings', { exact: true }).focus(); await page.keyboard.type('usage');
    const search = await page.evaluate(() => { const box = document.querySelector('.settings-nav .search-field');
      if (!box) throw new Error('Settings search field missing');
      const icon = box.querySelector('svg'), input = box.querySelector('input');
      if (!icon || !input) throw new Error('Settings search icon or input missing');
      return { space: input.getBoundingClientRect().left + parseFloat(getComputedStyle(input).paddingLeft) - icon.getBoundingClientRect().right,
        input: getComputedStyle(input).outlineStyle, field: getComputedStyle(box).outlineStyle }; });
    assert.ok(search.space >= 8, `search text starts ${search.space}px after its icon`);
    assert.deepEqual([search.input, search.field], ['none', 'solid']);
    await page.locator('.settings-nav .search-field').screenshot({ path: '/tmp/elpis-settings-search.png' });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); for (const client of clients) client.end(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('an unavailable account lookup can recover the existing ChatGPT login', async () => {
  const { fixture } = require('./parity-fixture.cts');
  let available = false;
  const f = await fixture({ routes: {
    '/api/providers': () => ({
      openai: { auth: available ? { state: 'signedIn', method: 'ChatGPT' } : { state: 'unknown' }, usage: [], usageError: null },
      claude: { state: 'notConnected', models: [], usage: [] },
      gemini: { state: 'notConnected', models: [], usage: [] }, openrouter: [],
    }),
  } });
  try {
    await f.page.getByRole('group', { name: /Account: sign-in state unavailable/ }).waitFor();
    await openSettings(f.page);
    await f.page.getByRole('tab', { name: 'Models & accounts', exact: true }).click();
    const card = f.page.getByRole('tabpanel', { name: 'Models & accounts' }).locator('[data-provider="openai"]');
    await card.getByText('Sign-in state unavailable').waitFor();
    assert.equal(await card.getByRole('button', { name: 'Sign in with ChatGPT' }).count(), 0);
    available = true;
    await card.getByRole('button', { name: 'Retry account lookup' }).click();
    await card.getByText('Signed in with ChatGPT', { exact: true }).waitFor();
  } finally { await f.close(); }
});
