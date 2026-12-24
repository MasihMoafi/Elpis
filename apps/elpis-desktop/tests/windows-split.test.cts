const { checkZenLeaf, threadMenuItem } = require('./controls.cts');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { fixture, THREADS } = require('./parity-fixture.cts');
const secondary = (page: { frameLocator(selector: string): { getByRole(role: string, options: object): { waitFor(): Promise<void>; fill(value: string): Promise<void>; click(): Promise<void>; evaluate(fn: (el: Element) => boolean): Promise<boolean> }; getByText(text: string, options: object): { waitFor(): Promise<void> } } }) => page.frameLocator('iframe[title="Split session"]');
async function split(page: Parameters<typeof secondary>[0] & { locator(selector: string): { getByRole(role: string, options: object): { click(): Promise<void> } } }, id = 'chat-b') {
  await page.locator(`.thread-row[data-thread-id="${id}"]`).getByRole('button', { name: /^Actions for/ }).click();
  await (await threadMenuItem(page, 'Open session in split view')).click();
  await secondary(page).getByRole('textbox', { name: 'Message Elpis', exact: true }).waitFor();
}
test('split chats keep separate composers, send to their own chat, focus with brackets, and close either pane', async () => {
  const f = await fixture({ width: 1400, height: 850, desktop: false }); const { page, composer } = f;
  try {
    await f.open('chat-a'); await composer.fill('left draft'); await split(page);
    const right = secondary(page).getByRole('textbox', { name: 'Message Elpis', exact: true });
    await right.fill('right draft'); assert.equal(await composer.inputValue(), 'left draft');
    // The bracket keys reach the other pane by postMessage (components/session-split.tsx), so its focus lands a task later.
    const focusedIn = (pane: 'split' | 'main') => page.waitForFunction((inSplit: boolean) => {
      const frame = document.querySelector<HTMLIFrameElement>('iframe[title="Split session"]');
      // The frame keeps its own focused element while the main page has the focus: the frame itself must be focused too.
      const doc = inSplit ? (document.activeElement === frame ? frame?.contentDocument : null) : document;
      return doc?.activeElement?.getAttribute('aria-label') === 'Message Elpis';
    }, pane === 'split', { timeout: 5_000 }).catch(() => assert.fail(`the ${pane} composer did not take the focus`));
    await composer.click(); await page.keyboard.press('Control+Alt+]'); await focusedIn('split');
    await page.keyboard.press('Control+Alt+['); await focusedIn('main');
    // A split can be typed in before its connection is ready; Enter only sends once the send button is enabled.
    await page.waitForFunction(() => {
      const frame = document.querySelector<HTMLIFrameElement>('iframe[title="Split session"]');
      const button = frame?.contentDocument?.querySelector<HTMLButtonElement>('button[aria-label="Send message"]');
      return !!button && !button.disabled;
    });
    await right.click(); const sent = page.waitForResponse((res: { url(): string }) => res.url().endsWith('/threads/chat-b/turns')); await page.keyboard.press('Enter'); await sent;
    assert.ok(f.posts.some((p: { path: string; body: unknown }) => p.path === '/api/threads/chat-b/turns' && JSON.stringify(p.body).includes('right draft')));
    assert.equal(await composer.inputValue(), 'left draft');
    await secondary(page).getByRole('button', { name: 'Close split view', exact: true }).click();
    await page.locator('iframe[title="Split session"]').waitFor({ state: 'detached' });
    assert.equal(await composer.inputValue(), 'left draft');
    await split(page); await secondary(page).getByRole('textbox', { name: 'Message Elpis', exact: true }).fill('Keep the right draft'); await page.getByRole('button', { name: 'Close split view', exact: true }).click();
    await page.locator('iframe[title="Split session"]').waitFor({ state: 'detached' });
    await page.locator('.thread-row.active[data-thread-id="chat-b"]').waitFor();
    assert.equal(await composer.inputValue(), 'Keep the right draft');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
test('a split pane keeps what is typed while it starts', async () => {
  const f = await fixture({ width: 1400, height: 850, desktop: false }); const { page } = f;
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  try {
    await f.open('chat-a');
    // The split's scripts are held: its page shows the message box from its HTML before the app has started.
    type Route = { request(): { frame(): { parentFrame(): unknown } }; continue(): Promise<void> };
    await page.route('**/_next/static/chunks/**', async (route: Route) => {
      if (route.request().frame().parentFrame()) await held;
      await route.continue();
    });
    await split(page);
    type Box = { isEditable(): Promise<boolean>; fill(value: string): Promise<void>; inputValue(): Promise<string> };
    const right = secondary(page).getByRole('textbox', { name: 'Message Elpis', exact: true }) as unknown as Box;
    assert.equal(await right.isEditable(), false, 'the box took typing before the pane had started, and starting replaces it');
    const typed = right.fill('typed while starting');
    release(); await typed;
    await page.waitForFunction(() => {
      const frame = document.querySelector<HTMLIFrameElement>('iframe[title="Split session"]');
      const button = frame?.contentDocument?.querySelector<HTMLButtonElement>('button[aria-label="Send message"]');
      return !!button && !button.disabled;
    });
    assert.equal(await right.inputValue(), 'typed while starting');
    assert.deepEqual(f.errors, []);
  } finally { release(); await f.close(); }
});
test('Alt+click opens a split; one chat receives the same live reply in both panes', async () => {
  let releaseResume = () => {};
  const resumed = new Promise<void>(resolve => { releaseResume = resolve; });
  const f = await fixture({ width: 1400, height: 850, desktop: false, routes: {
    '/api/threads/chat-a/resume': async () => { await resumed; return { thread: THREADS[0], activeTurnId: null }; },
  } }); const { page } = f;
  try {
    await f.open('chat-a');
    await Promise.all([
      page.waitForResponse((response: { url(): string; request(): { frame(): { parentFrame(): unknown } } }) => new URL(response.url()).pathname === '/api/events'
        && response.request().frame().parentFrame() === page.mainFrame()),
      page.locator('.thread-row[data-thread-id="chat-a"] .thread-link').click({ modifiers: ['Alt'] }),
    ]);
    await secondary(page).getByRole('textbox', { name: 'Message Elpis', exact: true }).waitFor();
    await secondary(page).getByText('All green.', { exact: true }).waitFor();
    assert.ok(f.listening() >= 2, 'the split pane never subscribed to live events');
    // Completed items are already recorded by the bridge. Keep resume held until both panes show this event,
    // so a recovery history read cannot stand in for live delivery (or later discard a fixture-only item).
    f.turns.push(['shared', 'Reply in both panes.', 'Both panes receive this reply.']);
    f.emit('message', { method: 'item/completed', params: { threadId: 'chat-a', turnId: 'shared', item: { id: 'a-shared', type: 'agentMessage', text: 'Both panes receive this reply.' } } });
    await page.getByText('Both panes receive this reply.', { exact: true }).waitFor();
    await secondary(page).getByText('Both panes receive this reply.', { exact: true }).waitFor();
    assert.deepEqual(f.errors, []);
  } finally { releaseResume(); await f.close(); }
});

test('Zen is one click and an optional expand shortcut keeps both chat drafts', async () => {
  const shortcutBindings = JSON.stringify({ 'expand-chat': 'Ctrl+Alt+Y' });
  const storage = { 'elpis-preferences-v1': JSON.stringify({ shortcutBindings }) };
  const f = await fixture({ width: 1400, height: 850, desktop: false, storage });
  const { page, composer } = f;
  try {
    await f.open('chat-a');
    const zen = page.getByRole('button', { name: 'Zen', exact: true });
    assert.equal(await zen.innerText(), '');
    await composer.fill('Draft in the main chat');
    await split(page);
    const right = secondary(page).getByRole('textbox', { name: 'Message Elpis', exact: true });
    await right.fill('Draft in the split chat');
    await composer.press('Control+Alt+y');
    const frame = page.locator('iframe.split-session');
    await frame.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('aside.sidebar').isVisible(), false);
    assert.equal(await page.locator('.workspace-header').isVisible(), false);
    assert.ok(await page.evaluate(() => !document.fullscreenElement));
    await composer.press('Escape');
    await frame.waitFor({ state: 'visible' });
    assert.equal(await composer.inputValue(), 'Draft in the main chat');
    assert.ok(await right.evaluate(el => (el as HTMLTextAreaElement).value === 'Draft in the split chat'));
    await zen.click();
    assert.equal(await zen.getAttribute('aria-pressed'), 'true');
    await frame.waitFor({ state: 'hidden' });
    assert.equal(await composer.inputValue(), 'Draft in the main chat');
    await zen.click();
    assert.equal(await zen.getAttribute('aria-pressed'), 'false');
    await frame.waitFor({ state: 'visible' });
    assert.ok(await right.evaluate(el => (el as HTMLTextAreaElement).value === 'Draft in the split chat'));
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Zen keeps the open chat even when Math exists, and the menu focuses the chosen chat', async () => {
  const threads = [THREADS[0], { ...THREADS[1], name: 'Math' }, { ...THREADS[2], name: 'Mathematics' }];
  const f = await fixture({ width: 1400, height: 850, threads });
  const { page, composer } = f;
  try {
    await f.open('chat-a');
    await composer.fill('Keep this draft');
    const leaf = page.getByRole('button', { name: 'Zen', exact: true });
    const isolated = async (id: string) => {
      await page.locator(`.chat-scroll[data-thread="${id}"]`).waitFor();
      assert.equal(await page.locator('.title-bar button:visible').count(), 1);
      const extras = ['aside.sidebar', '.app-menu-trigger', '.workspace-header', '.team-panel', '.prompt-rail',
        '.side-panel', '.matilda-float', '.message-actions', '.composer-meta', '.composer-controls', '.composer-tray',
        '.composer-working', '.composer button', '.scroll-to-bottom', '.turn-time', '.worked-for', '.turn .context-event'];
      for (const selector of extras) assert.equal(await page.locator(selector + ':visible').count(), 0, selector);
      assert.deepEqual(await page.locator('main.workspace').evaluate((main: HTMLElement) => {
        const { top, left, right, bottom } = main.getBoundingClientRect();
        return [top, left, innerWidth - right, innerHeight - bottom, getComputedStyle(main).borderRadius];
      }), [0, 0, 0, 0, '0px']);
      assert.equal(await leaf.getAttribute('aria-pressed'), 'true');
      assert.ok(await composer.isVisible());
    };
    await page.getByRole('button', { name: 'Hide chat box' }).click();
    await leaf.click();
    await isolated('chat-a');
    assert.equal(await composer.inputValue(), 'Keep this draft');
    await leaf.click();
    await page.getByRole('button', { name: 'Show chat box' }).click();
    assert.equal(await composer.inputValue(), 'Keep this draft');
    const openMath = async () => {
      await page.locator('.thread-row[data-thread-id="chat-b"]').click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Open in', exact: true }).hover();
      await page.getByRole('menuitem', { name: 'Zen', exact: true }).click();
      await isolated('chat-b');
    };
    await openMath();
    await composer.fill('sqrt2 ** sqrt2');
    await composer.press('Control+t');
    await isolated('chat-b');
    await leaf.click();
    await page.locator('.chat-scroll[data-thread="chat-a"]').waitFor();
    assert.equal(await composer.inputValue(), 'Keep this draft');
    assert.ok(await page.locator('aside.sidebar').isVisible());
    await openMath();
    assert.equal(await composer.inputValue(), 'sqrt2 ** sqrt2');
    const sent = page.waitForResponse((response: { url(): string }) => response.url().endsWith('/threads/chat-b/turns'));
    await composer.press('Enter');
    await sent;
    // The native window reports that F11 already left full screen.
    await page.evaluate(() => window.dispatchEvent(new Event('elpis:zen-exit')));
    await page.locator('.composer-controls').waitFor();
    await page.locator('.chat-scroll[data-thread="chat-a"]').waitFor();
    assert.equal(await page.locator('.thread-row[data-thread-id="chat-b"] .thread-title').innerText(), 'Math');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('the desktop Zen leaf stays centered and keyboard accessible as the title bar narrows', async () => {
  const chat = [['t1', 'Find the answer.', 'The answer is 42.', [
    { id: 'tool', type: 'webSearch', query: 'answer' },
    { id: 'compact', type: 'contextCompaction', status: 'completed' },
  ]]];
  const f = await fixture({ width: 1400, height: 850, chat });
  const { page } = f;
  try {
    await f.open('chat-a');
    const work = page.locator('.worked-for > summary');
    const compact = page.locator('.turn .context-event');
    await work.waitFor();
    await compact.waitFor();
    const zen = page.getByRole('button', { name: 'Zen', exact: true });
    const check = async (pressed: boolean) => {
      assert.equal(await zen.getAttribute('aria-pressed'), String(pressed));
      assert.equal(await zen.getAttribute('title'), null, 'the native tooltip must not cover the app tooltip');
      await checkZenLeaf(zen, pressed);
      const geometry = await zen.evaluate((button: HTMLElement) => {
        const glyph = button.querySelector('svg')!.getBoundingClientRect();
        const box = button.getBoundingClientRect();
        return {
          size: [glyph.width, glyph.height],
          dx: glyph.left + glyph.right - box.left - box.right,
          dy: glyph.top + glyph.bottom - box.top - box.bottom,
          visible: box.left >= 0 && box.right <= innerWidth,
        };
      });
      assert.deepEqual(geometry.size, [16, 16]);
      assert.ok(geometry.visible && Math.abs(geometry.dx) <= 1 && Math.abs(geometry.dy) <= 1, JSON.stringify(geometry));
      assert.doesNotMatch(await page.locator('.title-bar, .workspace-header').evaluateAll(
        (nodes: HTMLElement[]) => nodes.map(node => node.innerText).join(' ')), /\bZen\b/);
    };
    await check(false);
    await zen.hover();
    await page.getByRole('tooltip').filter({ hasText: 'Turn on Zen' }).waitFor();
    await zen.click();
    await check(true);
    assert.ok(!await work.isVisible() && !await compact.isVisible());
    assert.ok(await page.getByText('The answer is 42.', { exact: true }).isVisible());
    await page.setViewportSize({ width: 545, height: 436 });
    await check(true);
    await zen.hover();
    const tip = page.getByRole('tooltip').filter({ hasText: 'Turn off Zen' });
    await tip.waitFor();
    assert.match(await tip.innerText(), /Return to the previous view/);
    await page.keyboard.press('Escape');
    await tip.waitFor({ state: 'hidden' });
    await zen.press('Space');
    await check(false);
    assert.ok(await work.isVisible() && await compact.isVisible());
    assert.ok(await zen.evaluate((button: HTMLElement) => button === document.activeElement));
    await page.setViewportSize({ width: 1200, height: 800 });
    await check(false);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
