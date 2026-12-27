import type { Locator, Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs/promises') = require('node:fs/promises');
type ContextFile = { name: string; path: string; group: string; estimatedTokens: number; included: boolean; reason: string; selectable: boolean };
type ContextUpdate = { path: string; included: boolean };
type ContextRoutes = Record<string, (body?: ContextUpdate) => unknown> & { '/api/threads/chat-a/context'(): unknown };
type Fixture = {
  page: Page; composer: Locator; errors: string[]; posts: { path: string; body: unknown }[];
  open(id: string): Promise<void>; close(): Promise<void>; emit(name: string, value: object): void;
};
const { fixture }: { fixture(options?: { staticDir?: string | undefined; width?: number; height?: number; colorScheme?: 'light' | 'dark'; storage?: Record<string, string>; routes?: ContextRoutes }): Promise<Fixture> } = require('./parity-fixture.cts');
const { files, contextRoutes }: { files(): [ContextFile, ContextFile, ContextFile, ...ContextFile[]]; contextRoutes(): ContextRoutes } = require('./context-files-fixture.cts');
const { assertUiFit }: { assertUiFit(container: Locator, label: string): Promise<void> } = require('./ui-fit.cts');
const { openSettings, leaveSettings, chooseOption, captureReview } = require('./controls.cts');
type Box = [number, number, number, number];
type Frame = { popup: Box | null; app: Box | null; composer: Box | null };
type TraceWindow = typeof window & { __contextOpeningFrames: Frame[]; __traceContextOpening: boolean };
const popupOf = (page: Page) => page.getByRole('dialog', { name: 'Context window usage', exact: true });

const focused = (target: Locator) => target.evaluate(element => document.activeElement === element);
for (const entry of ['hidden-ring-slow-files', 'hidden-ring-slow-usage', 'visible-ring-command', 'ring'] as const)
  test(`keyboard opens Context via ${entry} and Escape returns to the opener`, async t => {
    const hidden = entry.startsWith('hidden');
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const routes = contextRoutes();
    const f = await fixture({
      width: hidden ? 900 : 1130, height: hidden ? 520 : 700, colorScheme: hidden ? 'dark' : 'light',
      storage: { 'elpis-preferences-v1': JSON.stringify({ showContextUsage: !hidden }) },
      routes: {
        ...routes,
        '/api/threads/chat-a/context': async () => {
          if (entry === 'hidden-ring-slow-usage') await held;
          return routes['/api/threads/chat-a/context']();
        },
        '/api/threads/chat-a/session-context': async () => {
          if (entry === 'hidden-ring-slow-files') await held;
          return routes['/api/threads/chat-a/session-context']!();
        },
      },
    });
    t.after(async () => { release(); await f.close(); });
    const { page, composer } = f;
    await f.open('chat-a');
    const ring = page.locator('.composer .context-ring'), popup = popupOf(page);
    if (hidden) assert.equal(await ring.count(), 0);
    else await ring.waitFor();
    const origin = entry === 'ring' ? ring : composer;
    await origin.focus();
    if (entry !== 'ring') await page.keyboard.type('/context');
    await page.keyboard.press('Enter');
    await popup.waitFor();
    if (entry === 'hidden-ring-slow-files') {
      await popup.getByText(/Loading context files/).waitFor();
      assert.ok(await focused(popup.locator('.context-ledger-head').first()));
      await captureReview(page, 'context-keyboard-loading-files');
      release();
    }
    const memory = popup.getByRole('switch', { name: 'Include MEMORY.md', exact: true });
    await memory.waitFor();
    for (let tabs = 0; tabs < 10 && !await focused(memory); tabs++) {
      await page.keyboard.press('Tab');
      assert.ok(await popup.isVisible(), 'forward traversal stays in Context until the file switch');
    }
    assert.ok(await focused(memory));
    if (entry === 'hidden-ring-slow-usage') {
      await popup.getByText(/Loading context usage/).waitFor();
      release();
      await popup.getByText(/50k \/ 200k/).waitFor();
      assert.ok(await focused(memory), 'late usage cannot reset keyboard navigation');
    }
    await captureReview(page, `context-keyboard-${entry}`);
    await page.keyboard.press('Space');
    await popup.locator('[aria-label="Include MEMORY.md"][aria-checked="true"]').waitFor();
    assert.deepEqual(f.posts.filter(post => post.path.endsWith('/context-files')).map(post => post.body),
      [{ path: files()[1].path, included: true }]);
    await page.keyboard.press('Escape');
    await popup.waitFor({ state: 'hidden' });
    assert.ok(await focused(origin));
    if (hidden) assert.equal(await ring.count(), 0);
    assert.equal(await composer.inputValue(), '');
    assert.equal(f.posts.some(post => post.path.endsWith('/turns')), false);
    if (entry === 'ring') {
      await ring.click();
      await popup.waitFor();
      assert.ok(await focused(ring), 'pointer open keeps focus on the trigger');
      await composer.click();
      await popup.waitFor({ state: 'hidden' });
      assert.ok(await focused(composer), 'outside click keeps its own destination');
    }
    assert.deepEqual(f.errors, []);
  });

test('compact reports the request, updates the right ring immediately and ignores an older read', async t => {
  let release!: () => void, finish!: () => void, sawRead!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const oldRead = new Promise<void>(resolve => { finish = resolve; });
  const started = new Promise<void>(resolve => { sawRead = resolve; });
  let block = false;
  const f = await fixture({ routes: {
    ...contextRoutes(),
    '/api/threads/chat-a/context': async () => {
      if (block) { sawRead(); await oldRead; }
      return { threadId: 'chat-a', ledger: { used: 160000, window: 200000, categories: [] }, compact: { available: true } };
    },
    '/api/threads/chat-a/compact': async () => { await pending; return {}; },
  } });
  t.after(async () => { release(); finish(); await f.close(); });
  const ring = f.page.locator('.composer .context-ring');
  await open(f);
  await popupOf(f.page).getByRole('button', { name: 'Compact session' }).click();
  await popupOf(f.page).getByRole('button', { name: 'Starting compaction…', disabled: true }).waitFor();
  release();
  await popupOf(f.page).waitFor({ state: 'hidden' });
  block = true;
  f.emit('message', { method: 'item/completed', params: {
    threadId: 'chat-a', turnId: 'compact', item: { id: 'compact-1', type: 'contextCompaction' },
  } });
  await started;
  const report = (threadId: string, totalTokens: number) => f.emit('message', { method: 'thread/tokenUsage/updated',
    params: { threadId, tokenUsage: { last: { totalTokens }, modelContextWindow: 200000 } } });
  report('chat-a', 40000);
  await f.page.getByRole('button', { name: 'Context window: 20% used' }).waitFor({ timeout: 2000 });
  report('chat-b', 199000);
  finish();
  await animationFrames(f.page);
  assert.equal(await ring.getAttribute('aria-label'), 'Context window: 20% used');
});

test('a live update shows agent messages while a slower context refresh is pending', async t => {
  let block = false, finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const routes = contextRoutes();
  const f = await fixture({ routes: {
    ...routes,
    '/api/threads/chat-a/context': async () => {
      if (block) await pending;
      return routes['/api/threads/chat-a/context']();
    },
  } });
  t.after(async () => { finish(); await f.close(); });
  await open(f);
  block = true;
  const panel = popupOf(f.page);
  const head = panel.locator('.context-ledger-head:enabled').filter({ hasText: 'Context window' });
  if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
  const report = (threadId: string, agentMessages: number, modelContextWindow = 200000) => f.emit('message', {
    method: 'thread/tokenUsage/updated', params: { threadId, tokenUsage: {
      last: { totalTokens: 20000, inputTokens: 19000, cachedInputTokens: 15000 },
      modelContextWindow, contextAttribution: { agentMessages, userMessages: 20000 - agentMessages },
    } },
  });
  report('chat-a', 350);
  const row = panel.locator('li[data-category="agentMessages"]');
  await row.getByText('≈350', { exact: true }).waitFor({ timeout: 3000 });
  report('chat-b', 800);
  await animationFrames(f.page);
  assert.match(await row.innerText(), /≈350/);
  report('chat-a', 700, 0);
  await f.page.getByRole('button', { name: 'Context window: 20k used' }).waitFor({ timeout: 3000 });
  await row.getByText('≈700', { exact: true }).waitFor({ timeout: 3000 });
  assert.deepEqual(f.errors, []);
});

test('the compaction button shows a refusal and allows retry in place', async t => {
  const f = await fixture({ routes: {
    ...contextRoutes(),
    '/api/threads/chat-a/context': () => ({ threadId: 'chat-a', ledger: { used: 130000, window: 200000, categories: [] }, compact: { available: true } }),
    '/api/threads/chat-a/compact': () => ({ __http: 409, error: 'Finish the current turn first.' }),
  } });
  t.after(() => f.close());
  await open(f);
  const button = popupOf(f.page).getByRole('button', { name: 'Compact session' });
  await button.click();
  await popupOf(f.page).getByRole('alert').filter({ hasText: 'Finish the current turn first.' }).waitFor();
  assert.equal(await button.isEnabled(), true);
});
async function open(f: Fixture) {
  await f.open('chat-a');
  await f.page.locator('.composer .context-ring').click();
  await popupOf(f.page).getByRole('switch', { name: 'Include GOAL.md', exact: true }).waitFor();
}
for (const colorScheme of ['light', 'dark'] as const) test(`Context keeps distinct category colours when the palette changes (${colorScheme})`, async () => {
  const categories = ['userMessages', 'agentMessages', 'reasoning', 'toolCalls', 'toolResults',
    'systemInstructions', 'developerMessages', 'toolDefinitions', 'unrecognizedItems'].map(id => ({ id, label: id, tokens: 5000 }));
  const f = await fixture({ colorScheme, routes: { ...contextRoutes(),
    '/api/threads/chat-a/context': () => ({ threadId: 'chat-a', ledger: { used: 45000, window: 200000, categories } }),
  } });
  try {
    await open(f);
    if (process.env.ELPIS_REVIEW_SHOTS) {
      await f.page.screenshot({ path: `${process.env.ELPIS_REVIEW_SHOTS}/context-ledger-${colorScheme}.png` });
    }
    let previous: string[] | undefined;
    let previousAccent: string | undefined;
    for (const theme of ['palette-rose', 'palette-blue']) {
      await f.page.keyboard.press('Escape');
      await openSettings(f.page, 'Appearance');
      await chooseOption(f.page.getByLabel('Theme palette', { exact: true }), theme);
      await leaveSettings(f.page);
      await f.page.locator('.composer .context-ring').click();
      const active = popupOf(f.page).getByRole('switch', { name: 'Include GOAL.md', exact: true });
      const accent = await active.evaluate(node => getComputedStyle(node).backgroundColor);
      assert.notEqual(accent, previousAccent);
      previousAccent = accent;
      const colors = await popupOf(f.page).evaluate(element =>
        ['.context-files-heading', '[data-included="true"] .context-file-state'].map(selector =>
          getComputedStyle(element.querySelector(selector)!).color));
      assert.deepEqual(colors, [accent, accent], 'these two palettes use their accent for labels');
      const swatches = await popupOf(f.page).evaluate(element => [...element.querySelectorAll('.context-bar-segment[data-category]')].map(segment => {
        const row = element.querySelector(`.context-ledger-row[data-category="${segment.getAttribute('data-category')}"]`)!;
        return [getComputedStyle(segment).backgroundColor, getComputedStyle(row, '::before').backgroundColor];
      }));
      assert.equal(new Set(swatches.map(([bar]) => bar)).size, categories.length, 'every category is visually distinct');
      for (const [bar, swatch] of swatches) assert.equal(bar, swatch, 'legend and bar use the same category colour');
      const current = swatches.map(([bar]) => bar!);
      if (previous) assert.deepEqual(current, previous, 'chart categories retain their identity when the accent changes');
      const rgb = current.map(color => color.match(/[\d.]+/g)!.map(Number));
      for (const [index, channels] of rgb.entries()) {
        const linear = channels.map(value => { const s = value / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4; });
        const luminance = linear[0]! * .2126 + linear[1]! * .7152 + linear[2]! * .0722;
        assert.ok(luminance >= .18, `${categories[index]!.id}: the swatch must not collapse into a dark accent shade`);
        for (const other of rgb.slice(index + 1)) assert.ok(
          Math.hypot(...channels.map((value, channel) => value - other[channel]!)) >= 60,
          'categories need separated colours, not barely different shades');
      }
      previous = current;
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
const animationFrames = (page: Page, count = 12) => page.evaluate(count => new Promise<void>(resolve => {
  const tick = () => --count > 0 ? requestAnimationFrame(tick) : resolve(); requestAnimationFrame(tick);
}), count);
async function traceOpening(page: Page) {
  await page.evaluate(() => {
    const target = window as TraceWindow; target.__contextOpeningFrames = []; target.__traceContextOpening = true;
    const box = (selector: string): Box | null => { const el = document.querySelector(selector); if (!el) return null; const r = el.getBoundingClientRect(), s = getComputedStyle(el); return s.visibility === 'visible' && s.display !== 'none' && r.width > 0 && r.height > 0 ? [r.x, r.y, r.width, r.height] : null; };
    const tick = () => { target.__contextOpeningFrames.push({ popup: box('.context-ledger'), app: box('.app-shell'), composer: box('.composer') }); if (target.__traceContextOpening) requestAnimationFrame(tick); }; requestAnimationFrame(tick);
  });
}
async function assertStableOpening(page: Page, label: string) {
  const frames = await page.evaluate(() => { const target = window as TraceWindow; target.__traceContextOpening = false; return target.__contextOpeningFrames; });
  const ranges: Partial<Record<keyof Frame, number[][]>> = {};
  for (const selector of ['popup', 'app', 'composer'] as const) {
    const boxes = frames.map(frame => frame[selector]).filter(box => box !== null); assert.ok(boxes.length >= 5, `${label}: ${selector} painted frames`);
    ranges[selector] = ([0, 1, 2, 3] as const).map(axis => [Math.min(...boxes.map(box => box[axis])), Math.max(...boxes.map(box => box[axis]))]);
    for (const axis of [0, 1, 2, 3] as const) assert.ok(Math.max(...boxes.map(box => box[axis])) - Math.min(...boxes.map(box => box[axis])) <= 1, `${label}: ${selector} visible bounds jumped: ${JSON.stringify([...new Set(boxes.map(box => JSON.stringify(box)))])}`);
  }
  if (process.env.ELPIS_A20_SHOTS) { const viewport = page.viewportSize(); assert.ok(viewport); const { width, height } = viewport; await fs.mkdir(process.env.ELPIS_A20_SHOTS, { recursive: true }); await fs.writeFile(`${process.env.ELPIS_A20_SHOTS}/geometry-${width}x${height}-${label.replaceAll(' ', '-')}.json`, JSON.stringify({ label, ranges, frames }, null, 2)); }
}
for (const [colorScheme, width, height] of [['light', 900, 520]] as const) test(
  `Ledger stable opening: ${colorScheme} ${width}×${height}, delayed pointer and immediate keyboard`, async () => {
    const gate: { release?: () => void } = {}; let requested = () => {}, reads = 0; const held = new Promise<void>(resolve => { requested = resolve; });
    const f = await fixture({ staticDir: process.env.A20_STATIC_DIR || undefined, width, height, colorScheme, routes: { ...contextRoutes(), '/api/threads/chat-a/session-context': async () => { if (++reads === 1) { requested(); await new Promise<void>(resolve => { gate.release = resolve; }); } return { files: files() }; } } });
    try {
      await f.open('chat-a'); const ring = f.page.getByRole('button', { name: 'Context window: 25% used', exact: true, includeHidden: true }); await ring.waitFor({ state: 'attached' });
      assert.equal(await ring.isVisible(), true, 'the context icon stays available in narrow composers');
      const trigger = ring;
      await traceOpening(f.page); await trigger.click(); await held; await animationFrames(f.page);
      if (process.env.ELPIS_A20_SHOTS) { await fs.mkdir(process.env.ELPIS_A20_SHOTS, { recursive: true }); await f.page.screenshot({ path: `${process.env.ELPIS_A20_SHOTS}/${colorScheme}-${width}x${height}-pending.png` }); }
      assert.ok(gate.release); gate.release(); await popupOf(f.page).getByRole('switch', { name: 'Include GOAL.md', exact: true }).waitFor(); await animationFrames(f.page);
      await assertStableOpening(f.page, 'delayed response');
      if (process.env.ELPIS_A20_SHOTS) { await fs.mkdir(process.env.ELPIS_A20_SHOTS, { recursive: true }); await f.page.screenshot({ path: `${process.env.ELPIS_A20_SHOTS}/${colorScheme}-${width}x${height}.png` }); }
      await f.page.keyboard.press('Escape'); await popupOf(f.page).waitFor({ state: 'hidden' });
      await trigger.focus(); await traceOpening(f.page); await f.page.keyboard.press('Enter');
      await popupOf(f.page).getByRole('switch', { name: 'Include GOAL.md', exact: true }).waitFor(); await animationFrames(f.page);
      await assertStableOpening(f.page, 'immediate response'); assert.equal(reads, 2, 'every opening reads fresh sources'); assert.deepEqual(f.errors, []);
    } finally { gate.release?.(); await f.close(); }
  });
test('Ledger waits for initial usage, reveals at stable bounds, and stops file polling when closed', async () => {
  const gate: { release?: () => void } = {}; let asked = () => {}, reads = 0; const requested = new Promise<void>(resolve => { asked = resolve; }), routes = contextRoutes();
  const f = await fixture({ routes: { ...routes,
    '/api/threads/chat-a/context': async () => { asked(); await new Promise<void>(resolve => { gate.release = resolve; }); return routes['/api/threads/chat-a/context'](); },
    '/api/threads/chat-a/session-context': () => { reads++; return { files: files() }; },
  } });
  try {
    await f.open('chat-a'); await requested;
    await traceOpening(f.page); await f.page.locator('.composer .context-ring').click();
    await f.page.getByRole('button', { name: 'Loading context window…', exact: true }).waitFor(); await animationFrames(f.page);
    assert.equal(await popupOf(f.page).isVisible(), false, 'files do not reveal a card that still awaits usage');
    assert.ok(gate.release); gate.release(); await popupOf(f.page).getByRole('switch', { name: 'Include GOAL.md', exact: true }).waitFor(); await animationFrames(f.page); await assertStableOpening(f.page, 'cold usage');
    await f.page.keyboard.press('Escape'); await popupOf(f.page).waitFor({ state: 'hidden' });
    await f.page.waitForTimeout(3200); assert.equal(reads, 1, 'closing stops file polling'); assert.equal(await popupOf(f.page).isVisible(), false); assert.deepEqual(f.errors, []);
  } finally { gate.release?.(); await f.close(); }
});
test('Ledger cancels pending files across chats and ignores their late reply', async () => {
  const gate: { release?: () => void } = {}; let asked = () => {}, reads = 0; const requested = new Promise<void>(resolve => { asked = resolve; });
  const f = await fixture({ routes: { ...contextRoutes(),
    '/api/threads/chat-a/session-context': async () => { reads++; asked(); await new Promise<void>(resolve => { gate.release = resolve; }); return { files: files() }; },
    '/api/threads/chat-b/context': () => ({ threadId: 'chat-b' }),
    '/api/threads/chat-b/session-context': () => ({ files: [{ ...files()[1], name: 'Chat B memory.md', path: '/tmp/chat-b-memory.md' }] }),
  } });
  try {
    await f.open('chat-a'); await f.page.getByRole('button', { name: 'Context window: 25% used', exact: true }).click(); await requested;
    await f.page.getByRole('button', { name: 'Loading context window…', exact: true }).waitFor();
    const cancelled = f.page.waitForEvent('requestfailed', { predicate: request => new URL(request.url()).pathname === '/api/threads/chat-a/session-context' });
    await f.page.keyboard.press('Escape'); const failure = (await cancelled).failure(); assert.ok(failure); assert.match(failure.errorText, /aborted/i);
    await f.page.getByRole('button', { name: 'Loading context window…', exact: true }).waitFor({ state: 'hidden' }); assert.equal(await popupOf(f.page).isVisible(), false);
    await f.open('chat-b');
    await f.page.locator('.composer .context-ring').click();
    await popupOf(f.page).getByRole('button', { name: 'Open Chat B memory.md', exact: true }).waitFor();
    assert.ok(gate.release); gate.release(); await animationFrames(f.page);
    assert.equal(await popupOf(f.page).getByRole('button', { name: 'Open GOAL.md', exact: true }).count(), 0); assert.equal(reads, 1); assert.deepEqual(f.errors, []);
  } finally { gate.release?.(); await f.close(); }
});
test('Ledger times out a stalled initial read, exposes Retry and ignores the late timed-out reply', async () => {
  const gate: { release?: () => void } = {}; let asked = () => {}, reads = 0; const requested = new Promise<void>(resolve => { asked = resolve; }), rows = files();
  const f = await fixture({ routes: { ...contextRoutes(),
    '/api/threads/chat-a/context': () => ({ threadId: 'wrong-chat' }),
    '/api/threads/chat-a/session-context': async () => { if (++reads === 1) { const old = structuredClone(rows); asked(); await new Promise<void>(resolve => { gate.release = resolve; }); return { files: old }; } return { files: rows }; },
  } });
  try {
    await f.open('chat-a'); const timedOut = f.page.waitForEvent('requestfailed', { predicate: request => new URL(request.url()).pathname === '/api/threads/chat-a/session-context', timeout: 14000 });
    await f.page.locator('.composer .context-ring').click(); await requested;
    const busy = f.page.getByRole('button', { name: 'Loading context window…', exact: true }); assert.equal(await busy.getAttribute('aria-busy'), 'true'); assert.equal(await busy.innerText(), '…');
    await popupOf(f.page).getByRole('alert').waitFor({ timeout: 14000 }); const failure = (await timedOut).failure(); assert.ok(failure); assert.match(failure.errorText, /aborted/i); assert.match(await popupOf(f.page).innerText(), /Reading context took too long/); assert.match(await popupOf(f.page).innerText(), /Context usage unavailable/);
    if (process.env.ELPIS_A20_SHOTS) await f.page.screenshot({ path: `${process.env.ELPIS_A20_SHOTS}/timeout-error.png` });
    rows[0].included = false; await popupOf(f.page).getByRole('button', { name: 'Retry context files', exact: true }).click();
    const toggle = popupOf(f.page).getByRole('switch', { name: 'Include GOAL.md', exact: true }); await toggle.waitFor();
    assert.equal(reads, 2, 'Retry reaches the server before the timed-out response is released');
    if (process.env.ELPIS_A20_SHOTS) await f.page.screenshot({ path: `${process.env.ELPIS_A20_SHOTS}/timeout-retry.png` });
    assert.ok(gate.release); gate.release(); await animationFrames(f.page); assert.equal(await toggle.getAttribute('aria-checked'), 'false', 'timed-out result cannot replace retry'); assert.deepEqual(f.errors, []);
  } finally { gate.release?.(); await f.close(); }
});
const colorSchemes: ('light' | 'dark')[] = ['light'];
for (const colorScheme of colorSchemes) for (const [width, height] of [[900, 700]] as [number, number][]) test(
  `Ledger files: ${colorScheme} ${width}×${height}, mouse and keyboard, Files pane and fit`, async () => {
    const f = await fixture({ width, height, colorScheme, routes: { ...contextRoutes(), '/api/file': () => ({ content: '# Checkpoint\nLedger source contents.', size: 36, mtimeMs: 1 }), '/api/files/dir': () => ({ data: [] }) } });
    try {
      await open(f); const popup = popupOf(f.page);
      const notice = popup.getByText(/Excluding a file can reduce prompt cache reuse/);
      assert.ok(await notice.isVisible());
      const gap = await notice.evaluate(el => {
        const parent = el.closest('.context-files')!;
        return el.getBoundingClientRect().top + parseFloat(getComputedStyle(el).paddingTop) - parent.getBoundingClientRect().top;
      });
      assert.ok(gap >= 8, 'the note clears the Context divider');
      assert.deepEqual(await popup.locator('.context-files-heading').allTextContents(), ['SESSION CONTINUITY', 'DURABLE MEMORY', 'INSTRUCTIONS']);
      const colors = await popup.evaluate(el => {
        const probe = document.createElement('span'); probe.style.color = 'var(--accent-text)'; el.append(probe);
        const expected = getComputedStyle(probe).color; probe.remove();
        return { expected, heading: getComputedStyle(el.querySelector('.context-files-heading')!).color,
          included: getComputedStyle(el.querySelector('[data-included="true"] .context-file-state')!).color };
      });
      assert.equal(colors.heading, colors.expected, 'headings follow the selected theme');
      assert.equal(colors.included, colors.expected, 'included file states follow the same theme');
      assert.match(await popup.innerText(), /≈1.3k est. tokens/);
      const toggle = popup.getByRole('switch', { name: 'Include GOAL.md', exact: true });
      assert.equal(await toggle.getAttribute('aria-checked'), 'true');
      await toggle.click(); await f.page.waitForFunction(() => { const element = document.querySelector('[aria-label="Include GOAL.md"]'); if (!element) throw Error('Context switch missing'); return element.getAttribute('aria-checked') === 'false'; });
      assert.match(await popup.locator('[data-context-path="/tmp/parity-fixture/GOAL.md"]').innerText(), /EXCLUDED/);
      await toggle.focus(); await f.page.keyboard.press('Space'); await f.page.waitForFunction(() => { const element = document.querySelector('[aria-label="Include GOAL.md"]'); if (!element) throw Error('Context switch missing'); return element.getAttribute('aria-checked') === 'true'; });
      assert.deepEqual(f.posts.filter(p => p.path.endsWith('/context-files')).map(p => p.body), [{ path: files()[0].path, included: false }, { path: files()[0].path, included: true }]);
      assert.equal(await popup.getByRole('switch').last().isDisabled(), true);
      await assertUiFit(popup, 'Ledger file rows fit');
      await fs.mkdir('/tmp/ctxdesk-shots', { recursive: true }); await f.page.screenshot({ path: `/tmp/ctxdesk-shots/${colorScheme}-${width}.png` });
      await popup.getByRole('button', { name: 'Open GOAL.md', exact: true }).click();
      await f.page.getByRole('button', { name: 'Edit', exact: true }).click();
      await f.page.getByRole('textbox', { name: /Contents of/ }).waitFor();
      assert.equal(await popup.isVisible(), false);
      assert.match(await f.page.getByRole('textbox', { name: /Contents of/ }).inputValue(), /Ledger source contents/);
    } finally { await f.close(); }
  });
test('Ledger shows a refused save, keeps admission, and refreshes an external change while open', async () => {
  const rows = files(); let reads = 0;
  const f = await fixture({ routes: { ...contextRoutes(), '/api/threads/chat-a/context-files': () => ({ __http: 409, error: 'Source changed; reopen Ledger.' }),
    '/api/threads/chat-a/session-context': () => { reads++; return { files: rows }; } } });
  try {
    await open(f); const popup = popupOf(f.page), toggle = popup.getByRole('switch', { name: 'Include GOAL.md', exact: true });
    await toggle.click(); await popup.getByRole('alert').waitFor(); assert.match(await popup.getByRole('alert').innerText(), /Source changed/); assert.equal(await toggle.getAttribute('aria-checked'), 'true');
    rows[0].included = false;
    await f.page.waitForFunction(() => { const element = document.querySelector('[aria-label="Include GOAL.md"]'); if (!element) throw Error('Context switch missing'); return element.getAttribute('aria-checked') === 'false'; }, null, { timeout: 9000 }); assert.ok(reads >= 2);
    await f.page.keyboard.press('Escape'); await popup.waitFor({ state: 'hidden' });
  } finally { await f.close(); }
});
test('Ledger reports unavailable context files with retry, and a new chat never shows the previous files', async () => {
  let failed = true;
  const f = await fixture({ routes: { ...contextRoutes(), '/api/threads/chat-a/session-context': () => failed ? { __http: 502, error: 'Context files unavailable' } : { files: files() }, '/api/threads/chat-b/session-context': () => ({ files: [] }) } });
  try {
    await f.open('chat-a'); await f.page.locator('.composer .context-ring').click(); const popup = popupOf(f.page);
    await popup.getByRole('alert').waitFor(); failed = false; await popup.getByRole('button', { name: 'Retry context files' }).click(); await popup.getByRole('switch', { name: 'Include GOAL.md', exact: true }).waitFor();
    await f.page.keyboard.press('Escape'); await f.open('chat-b'); await f.page.locator('.composer .context-ring').click(); await popup.getByText('No portable context is available.', { exact: true }).waitFor(); assert.equal(await popup.getByRole('switch').count(), 0);
  } finally { await f.close(); }
});

test('Ledger rejects a malformed source response and recovers without losing the usage display', async () => {
  let malformed = true;
  const f = await fixture({ routes: { ...contextRoutes(), '/api/threads/chat-a/session-context': () => malformed ? { files: [{ name: 'GOAL.md' }] } : { files: files() } } });
  try {
    await f.open('chat-a'); await f.page.locator('.composer .context-ring').click(); const popup = popupOf(f.page);
    await popup.getByRole('alert').waitFor(); assert.match(await popup.getByRole('alert').innerText(), /Context files unavailable/);
    assert.match(await popup.innerText(), /50k \/ 200k/); assert.equal(f.errors.length, 0);
    malformed = false; await popup.getByRole('button', { name: 'Retry context files' }).click(); await popup.getByRole('switch', { name: 'Include GOAL.md', exact: true }).waitFor();
  } finally { await f.close(); }
});

test('Ledger applies every row returned by a switch and ignores a stale read racing its save', async () => {
  const rows = files(), gate: { release?: () => void } = {}; let reads = 0, loading = () => {};
  const requested = new Promise<void>(resolve => { loading = resolve; });
  const f = await fixture({ routes: { ...contextRoutes(), '/api/threads/chat-a/context-files': body => {
    if (body) { rows[0].included = body.included; rows[2].included = body.included; return { files: rows }; }
  }, '/api/threads/chat-a/session-context': async () => {
    if (++reads === 2) { const old = structuredClone(rows); loading(); return new Promise(resolve => { gate.release = () => resolve({ files: old }); }); }
    return { files: rows };
  } } });
  try {
    await open(f); await requested; const popup = popupOf(f.page);
    await popup.getByRole('switch', { name: 'Include GOAL.md', exact: true }).click();
    await f.page.waitForFunction(() => { const element = document.querySelector('[aria-label="Include AGENTS.md"]'); if (!element) throw Error('Context switch missing'); return element.getAttribute('aria-checked') === 'false'; });
    assert.ok(gate.release); gate.release(); await f.page.waitForTimeout(250);
    assert.equal(await popup.getByRole('switch', { name: 'Include GOAL.md', exact: true }).getAttribute('aria-checked'), 'false');
    assert.equal(await popup.getByRole('switch', { name: 'Include AGENTS.md', exact: true }).getAttribute('aria-checked'), 'false');
  } finally { gate.release?.(); await f.close(); }
});

for (const slow of ['files', 'usage'] as const) test(`Context opens before slow ${slow} arrive`, async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const routes = contextRoutes();
  const f = await fixture({ width: 900, height: 520, colorScheme: slow === 'files' ? 'light' : 'dark', routes: {
    ...routes,
    '/api/threads/chat-a/context': async () => {
      if (slow === 'usage') await held;
      return routes['/api/threads/chat-a/context']();
    },
    '/api/threads/chat-a/session-context': async () => {
      if (slow === 'files') await held;
      return { files: files() };
    },
  } });
  try {
    await f.open('chat-a');
    const ring = f.page.locator('.composer .context-ring');
    if (slow === 'files') await ring.click();
    else await ring.press('Enter');
    const popup = popupOf(f.page);
    await popup.waitFor({ timeout: 1500 });
    const ready = popup.getByRole('switch', { name: 'Include GOAL.md', exact: true });
    if (slow === 'files') await popup.getByText(/50k \/ 200k/).waitFor({ timeout: 1500 });
    else await ready.waitFor({ timeout: 1500 });
    assert.match(await popup.innerText(), slow === 'files' ? /Loading context files/ : /Loading context usage/);
    if (process.env.ELPIS_A20_SHOTS) await f.page.screenshot({ path: `${process.env.ELPIS_A20_SHOTS}/slow-${slow}.png` });
    release();
    await ready.waitFor();
    await popup.getByText(/50k \/ 200k/).waitFor();
    await f.page.keyboard.press('Escape');
    await popup.waitFor({ state: 'hidden' });
    assert.deepEqual(f.errors, []);
  } finally { release(); await f.close(); }
});

for (const hidden of [false, true]) test(`context reminder warns once, without sending or compacting (${hidden ? 'hidden ring' : 'visible ring'})`, async t => {
  let used = 249999;
  const f = await fixture({
    width: hidden ? 900 : 916, height: hidden ? 730 : 625, colorScheme: hidden ? 'dark' : 'light',
    storage: { 'elpis-preferences-v1': JSON.stringify({ showContextUsage: !hidden, accent: hidden ? 'teal' : 'violet',
      interfaceFont: 'serif', chatFont: 'serif', interfaceSize: 's' }) },
    routes: {
      ...contextRoutes(),
      '/api/threads/chat-a/context': () => ({
        threadId: 'chat-a', ledger: { used, window: 828400, categories: [{ id: 'agentMessages', label: 'Agent messages', tokens: used }] },
        compact: { available: true },
      }),
      '/api/threads/chat-a/compact': () => ({}),
    },
  });
  t.after(() => f.close());
  const { page, composer } = f;
  const popup = popupOf(page);
  const reminder = popup.getByRole('switch', { name: 'Notify at 250k tokens' });
  const dismiss = page.getByRole('button', { name: 'Dismiss context reminder' });
  const ring = page.locator('.composer .context-ring');
  const show = async () => {
    if (hidden) {
      await composer.fill('/context');
      await composer.press('Enter');
    } else await ring.click();
    await popup.waitFor();
    await reminder.waitFor({ timeout: 3000 });
  };
  const measure = (threadId: string, totalTokens: number) => {
    if (threadId === 'chat-a') used = totalTokens;
    f.emit('message', { method: 'thread/tokenUsage/updated', params: { threadId,
      tokenUsage: { last: { totalTokens }, total: { totalTokens: 7000000 }, modelContextWindow: 828400 } } });
  };
  await f.open('chat-a');
  if (hidden) await page.setViewportSize({ width: 600, height: 730 });
  await show();
  assert.equal(await reminder.isChecked(), false);
  await reminder.focus();
  await reminder.press('Space');
  await popup.getByRole('switch', { name: 'Notify at 250k tokens', checked: true }).waitFor();
  const file = popup.getByRole('switch', { name: 'Include GOAL.md', exact: true });
  const a = await reminder.boundingBox(), b = await file.boundingBox();
  assert(a && b);
  assert.deepEqual([a.x, a.width, a.height], [b.x, b.width, b.height]);
  console.log('Context switch geometry', hidden ? 'narrow' : 'laptop', [a.x, a.width, a.height], [b.x, b.width, b.height]);
  await captureReview(page, hidden ? 'context-reminder-narrow' : 'context-reminder');
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  await composer.fill('Draft متن');
  const send = page.locator('.composer .composer-controls button:visible').last();
  const edge = await send.boundingBox();
  assert(edge);
  measure('chat-b', 300000);
  measure('chat-a', 249999);
  await animationFrames(page);
  assert.equal(await dismiss.count(), 0, 'another chat, rounded 250k and lifetime usage do not trigger it');
  measure('chat-a', 250000);
  await dismiss.waitFor();
  assert(await focused(composer));
  assert.equal(await composer.inputValue(), 'Draft متن');
  assert.deepEqual(await send.boundingBox(), edge, 'the notice stays out of the composer');
  const gap = await dismiss.evaluate(button => {
    const row = button.closest('.error-banner')!, fold = document.querySelector('.composer-toggle')!;
    return fold.getBoundingClientRect().top - row.getBoundingClientRect().bottom;
  });
  assert.ok(gap >= 8, `Fold handle needs 8px clear of the reminder, got ${gap}`);
  console.log('Reminder clearance', hidden ? 'narrow' : 'laptop', gap);
  const aligned = async () => {
    const [notice, editor] = await Promise.all([
      dismiss.evaluate(button => button.closest('.error-banner')!.getBoundingClientRect().toJSON()),
      page.locator('.composer').boundingBox(),
    ]);
    assert.ok(editor);
    const delta = [notice.left - editor.x, notice.right - editor.x - editor.width];
    console.log('Reminder edges', page.viewportSize()?.width, delta);
    assert.ok(delta.every(px => Math.abs(px) <= 1), 'Both reminder edges must align with the message box');
  };
  await aligned();
  await captureReview(page, hidden ? 'context-alert-narrow' : 'context-alert');
  if (hidden) {
    for (const width of [520, 736, 600]) {
      await page.setViewportSize({ width, height: 730 });
      await animationFrames(page);
      await aligned();
    }
    assert.equal(await composer.inputValue(), 'Draft متن');
  }
  await dismiss.click();
  measure('chat-a', 260000);
  await animationFrames(page);
  assert.equal(await dismiss.count(), 0);
  if (hidden) await page.setViewportSize({ width: 900, height: 730 });
  await page.reload();
  await f.open('chat-a');
  if (hidden) await page.setViewportSize({ width: 600, height: 730 });
  await show();
  assert(await reminder.isChecked(), 'opt-in survived reopening');
  assert.equal(await dismiss.count(), 0, 'dismissal survives reopening');
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  measure('chat-a', 63000);
  await animationFrames(page);
  measure('chat-a', 252000);
  await dismiss.waitFor();
  assert.equal(f.posts.filter(post => /\/(compact|turns)$/.test(post.path)).length, 0);
  await show();
  const compact = popup.getByRole('button', { name: 'Compact session' });
  await compact.waitFor();
  await captureReview(page, hidden ? 'context-choice-narrow' : 'context-choice');
  await compact.click();
  await popup.waitFor({ state: 'hidden' });
  assert.equal(f.posts.filter(post => post.path.endsWith('/compact')).length, 1, 'only a deliberate click compacts');
  assert.equal(f.posts.filter(post => post.path.endsWith('/turns')).length, 0);
  await show();
  await reminder.click();
  await dismiss.waitFor({ state: 'hidden' });
  await popup.getByRole('switch', { name: 'Notify at 250k tokens', checked: false }).waitFor();
  assert.deepEqual(f.errors, []);
});

test('queued compaction stays visible while drafting, belongs to one chat and clears on handoff', async t => {
  const f = await fixture({ routes: {
    ...contextRoutes(),
    '/api/threads/chat-a/compact': () => ({}),
    '/api/threads/chat-b/context': () => ({ threadId: 'chat-b', ledger: { used: 10000, window: 200000, categories: [] } }),
    '/api/threads/chat-b/session-context': () => ({ files: [], goal: null }),
  } });
  t.after(() => f.close());
  const { page, composer } = f;
  const ring = page.locator('.composer .context-ring');
  const popup = popupOf(page);
  const queued = 'Compaction queued for the end of this reply.';
  await f.open('chat-a');
  f.emit('message', { method: 'turn/started', params: { threadId: 'chat-a', turn: { id: 'working' } } });
  await page.getByRole('button', { name: 'Stop response', exact: true }).waitFor();
  for (const command of ['/compact keep decisions', '/compact']) {
    await composer.fill(command);
    await composer.press('Enter');
  }
  await composer.fill('Draft متن');
  await ring.hover();
  await page.getByRole('tooltip').getByText(queued, { exact: true }).waitFor();
  assert.ok(await focused(composer));
  assert.equal(await composer.inputValue(), 'Draft متن');
  await captureReview(page, 'context-queued-tooltip');
  await ring.click();
  await popup.getByText(queued, { exact: true }).waitFor();
  await captureReview(page, 'context-queued');
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  assert.equal(await composer.inputValue(), 'Draft متن');
  await f.open('chat-b');
  await ring.click();
  await popup.getByText(/10k \/ 200k/).waitFor();
  assert.equal(await popup.getByText(queued).count(), 0);
  assert.equal(f.posts.filter(post => post.path.endsWith('/compact')).length, 0);
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  const handoff = page.waitForResponse('**/api/threads/chat-a/compact');
  f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-a', turn: { id: 'working', status: 'completed' } } });
  await handoff;
  await f.open('chat-a');
  await ring.click();
  await popup.getByText(/50k \/ 200k/).waitFor();
  assert.equal(await popup.getByText(queued).count(), 0);
  assert.deepEqual(f.posts.filter(post => /\/(compact|turns|steer)$/.test(post.path)),
    [{ path: '/api/threads/chat-a/compact', body: { instructions: 'keep decisions' } }]);
  assert.deepEqual(f.errors, []);
});

test('hidden ring exposes the armed threshold through /context until cancellation', async t => {
  const f = await fixture({ width: 900, height: 730, colorScheme: 'dark', routes: contextRoutes(),
    storage: { 'elpis-preferences-v1': JSON.stringify({ showContextUsage: false }) } });
  t.after(() => f.close());
  const { page, composer } = f;
  const popup = popupOf(page);
  const command = async (text: string) => { await composer.fill(text); await composer.press('Enter'); };
  await f.open('chat-a');
  await page.setViewportSize({ width: 600, height: 730 });
  await command('/compact 200k');
  await composer.fill('Draft متن');
  assert.equal(await page.locator('.composer .context-ring').count(), 0);
  await command('/context');
  await popup.getByText('Compacts once at 200,000 tokens.', { exact: true }).waitFor();
  await captureReview(page, 'context-armed-narrow');
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  assert.ok(await focused(composer));
  await command('/compact cancel');
  await command('/context');
  await popup.getByText(/50k \/ 200k/).waitFor();
  assert.equal(await popup.getByText(/Compacts once/).count(), 0);
  assert.equal(f.posts.filter(post => /\/(compact|turns|steer)$/.test(post.path)).length, 0);
  assert.deepEqual(f.errors, []);
});

test('the ring and slash command share one compaction even while its turn is starting', async t => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture({ routes: {
    ...contextRoutes(),
    '/api/threads/chat-a/context': () => ({ threadId: 'chat-a',
      ledger: { used: 140000, window: 200000, categories: [] }, compact: { available: true } }),
    '/api/threads/chat-a/compact': async () => { await held; return {}; },
  } });
  t.after(async () => { release(); await f.close(); });
  const { page, composer } = f;
  const popup = popupOf(page);
  const ring = page.locator('.composer .context-ring');
  const compact = popup.getByRole('button', { name: 'Compact session' });
  const command = async (text: string) => { await composer.fill(text); await composer.press('Enter'); };
  const writes = () => f.posts.filter(post => /\/(compact|turns|steer)$/.test(post.path));
  await f.open('chat-a');
  await command('/compact 180');
  await ring.click();
  await popup.getByText('Compacts once at 180,000 tokens.', { exact: true }).waitFor();
  await compact.click();
  await popup.getByRole('button', { name: 'Starting compaction…', disabled: true }).waitFor();
  f.emit('message', { method: 'thread/tokenUsage/updated', params: { threadId: 'chat-a',
    tokenUsage: { last: { totalTokens: 180000 }, modelContextWindow: 200000 } } });
  release();
  await popup.waitFor({ state: 'hidden' });
  await command('/compact');
  await page.getByText('Compaction already requested.', { exact: true }).waitFor();
  await ring.click();
  await popup.getByRole('button', { name: 'Starting compaction…', disabled: true }).waitFor();
  assert.equal(await popup.getByText(/Compacts once/).count(), 0);
  assert.deepEqual(writes(), [{ path: '/api/threads/chat-a/compact', body: {} }]);
  f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-a',
    turn: { id: 'compact-once', status: 'completed', items: [{ type: 'contextCompaction', id: 'compact-item' }] } } });
  await compact.waitFor();
  assert.ok(await compact.isEnabled());
  assert.equal(writes().length, 1);
  assert.deepEqual(f.errors, []);
});
