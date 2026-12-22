import type { Locator, Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { contextRoutes } = require('./context-files-fixture.cts');
const { openSettings, leaveSettings } = require('./controls.cts');
const { assertReachable, assertUiFit } = require('./ui-fit.cts');

test('narrow Settings keeps both search prompts readable and accepts a keyboard shortcut', async t => {
  const f = await fixture({ storage: { 'elpis-preferences-v1': JSON.stringify({ interfaceFont: 'mono', interfaceSize: 'l' }) } });
  t.after(() => f.close());
  const page: Page = f.page;
  await f.open('chat-a');
  await openSettings(page, 'Keyboard shortcuts');
  await page.setViewportSize({ width: 320, height: 610 });
  await page.evaluate(async () => { await document.fonts.ready; });
  for (const label of ['Search settings', 'Search keyboard shortcuts']) {
    const field = page.getByLabel(label, { exact: true });
    const gap = await field.evaluate((input: HTMLInputElement) => {
      const style = getComputedStyle(input, '::placeholder'), context = document.createElement('canvas').getContext('2d');
      if (!context || !input.placeholder) throw Error('Missing search hint');
      context.font = style.font || [style.fontWeight, style.fontSize, style.fontFamily].join(' ');
      const box = getComputedStyle(input);
      return input.clientWidth - parseFloat(box.paddingLeft) - parseFloat(box.paddingRight) - context.measureText(input.placeholder).width;
    });
    assert.ok(gap >= 0, label + ' needs ' + Math.ceil(-gap) + ' more pixels');
  }
  const field = page.getByLabel('Search keyboard shortcuts', { exact: true });
  await field.press('Control+Shift+k');
  assert.equal(await field.inputValue(), 'Ctrl+Shift+K');
  assert.deepEqual(f.errors, []);
});

test('About distinguishes missing version information from loading and retries in place', async t => {
  let reads = 0;
  const version = { version: '0.4.1', commit: null, releaseNotes: 'https://github.com/MasihMoafi/Elpis/releases' };
  const f = await fixture({
    storage: { 'elpis-preferences-v1': JSON.stringify({ interfaceFont: 'serif', interfaceSize: 'l' }) },
    routes: { '/api/about': () => ++reads === 1 ? {} : version },
  });
  t.after(() => f.close());
  const page: Page = f.page;
  await f.open('chat-a');
  await openSettings(page, 'About');
  await page.setViewportSize({ width: 320, height: 610 });
  const panel = page.getByRole('tabpanel', { name: 'About' });
  await panel.getByRole('alert').waitFor();
  assert.equal(await panel.getByText('Loading…', { exact: true }).count(), 0);
  assert.equal(await panel.getByRole('link', { name: 'Release notes' }).count(), 0);
  await panel.getByRole('button', { name: 'Retry' }).click();
  await panel.getByText(version.version, { exact: true }).waitFor();
  const missing = panel.getByText('Unavailable in this installation', { exact: true });
  assert.ok(await missing.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  assert.equal(await panel.getByRole('link', { name: 'Release notes' }).getAttribute('href'), version.releaseNotes);
  assert.equal(reads, 2);
  assert.deepEqual(f.errors, []);
});

for (const saved of [false, true]) test(
  `lost save replies keep both sets of switches usable without resubmitting (changes saved: ${saved})`, async t => {
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  const file = '/api/threads/chat-a/context-files', features = '/api/context/switches';
  const routes = contextRoutes();
  const current = { version: 'v1', write: { available: true }, smartPrune: false, subagents: true, rag: true };
  const f = await fixture({ routes: {
    ...routes,
    [file]: async (body?: { path: string; included: boolean }) => {
      if (body && saved) routes[file](body);
      if (body) await held;
      return routes[file]();
    },
    [features]: async (body?: { smartPrune: boolean }) => {
      if (body && saved) current.smartPrune = body.smartPrune;
      if (body) await held;
      return current;
    },
  } });
  t.after(async () => { release(); await f.close(); });
  const page: Page = f.page;
  await f.open('chat-a');
  await page.clock.install();
  const draft = 'Never send automatically';
  await f.composer.fill(draft);
  const bar = page.getByRole('group', { name: 'Elpis features' });
  const smart = bar.getByRole('button', { name: 'Smart Prune' });
  await smart.click();
  const popup = await openContext(page);
  const memory = popup.getByRole('switch', { name: 'Include MEMORY.md' });
  await memory.click();
  await popup.getByText('Saving…', { exact: true }).waitFor();
  assert.equal(await smart.isDisabled(), true);
  assert.equal(await memory.isDisabled(), true);
  await page.clock.fastForward(11000);
  await popup.getByRole('alert').waitFor({ timeout: 3500 });
  await page.clock.fastForward(3500);
  const confirmed = popup.getByRole('switch', { name: 'Include MEMORY.md', checked: saved, disabled: false });
  await confirmed.waitFor({ timeout: 3500 });
  if (!saved) assert.match(await popup.getByRole('alert').innerText(), /could not confirm/i);
  const fileWarning = await popup.getByRole('alert').isVisible();
  await page.keyboard.press('Escape');
  await bar.getByRole('button', { name: 'Smart Prune', pressed: saved, disabled: false }).waitFor({ timeout: 3500 });
  if (!saved) await bar.getByRole('alert').waitFor({ timeout: 3500 });
  assert.deepEqual({ file: fileWarning, chat: await bar.getByRole('alert').isVisible() },
    { file: !saved, chat: !saved });
  assert.deepEqual(f.posts.filter((post: { path: string }) => [file, features].includes(post.path))
    .map((post: { path: string }) => post.path), [features, file]);
  assert.equal(await f.composer.inputValue(), draft);
  assert.deepEqual(f.errors, []);
});

test('only a matching read clears a warning after a successful file change', async t => {
  const routes = contextRoutes();
  const endpoint = '/api/threads/chat-a/session-context';
  const old = structuredClone(routes[endpoint]());
  let reply: 'current' | 'interrupted' | 'stale' = 'current';
  const file = '/api/threads/chat-a/context-files';
  const f = await fixture({ routes: {
    ...routes,
    [file]: (change: { path: string; included: boolean }) => {
      reply = 'interrupted';
      return routes[file](change);
    },
    [endpoint]: () => {
      if (reply === 'interrupted') return { __http: 503, error: 'Read interrupted' };
      return reply === 'stale' ? old : routes[endpoint]();
    },
  } });
  t.after(() => f.close());
  const page: Page = f.page;
  await f.open('chat-a');
  await page.clock.install();
  const popup = await openContext(page);
  const alert = popup.getByRole('alert');
  const memory = popup.getByRole('switch', { name: 'Include MEMORY.md' });
  await memory.click();
  await alert.waitFor();
  assert.match(await alert.innerText(), /Read interrupted/);
  reply = 'stale';
  const stale = page.waitForResponse(response => new URL(response.url()).pathname === endpoint);
  await page.clock.fastForward(3500);
  await (await stale).finished();
  await page.clock.runFor(100);
  assert.equal(await memory.getAttribute('aria-checked'), 'false');
  assert.equal(await alert.count(), 1);
  reply = 'current';
  await page.clock.fastForward(3500);
  await popup.getByRole('switch', { name: 'Include MEMORY.md', checked: true }).waitFor();
  assert.equal(await alert.count(), 0);
  assert.equal(f.posts.filter((post: { path: string }) => post.path === file).length, 1);
  assert.deepEqual(f.errors, []);
});

async function checkThumb(toggle: Locator, checked: boolean) {
  await toggle.and(toggle.page().locator(`[aria-checked="${checked}"]`)).waitFor();
  const { inset, round } = await toggle.evaluate(async track => {
    const thumb = track.querySelector('[data-slot="switch-thumb"]');
    if (!thumb) throw Error('Missing switch thumb');
    await Promise.allSettled(thumb.getAnimations().map(animation => animation.finished));
    const box = track.getBoundingClientRect(), dot = thumb.getBoundingClientRect();
    const end = track.getAttribute('aria-checked') === 'true';
    const right = getComputedStyle(track).direction === 'rtl' ? !end : end;
    return {
      inset: [dot.top - box.top, box.bottom - dot.bottom, right ? box.right - dot.right : dot.left - box.left],
      round: Math.abs(dot.width - dot.height) < 0.1,
    };
  });
  assert.ok(round && Math.min(...inset) >= 1 && Math.max(...inset) - Math.min(...inset) < 0.5,
    `The thumb must stay centered inside the ${checked ? 'on' : 'off'} end of the track. Insets: ${inset}`);
}

async function openContext(page: Page) {
  await page.locator('.composer .context-ring').click();
  const popup = page.getByRole('dialog', { name: 'Context window usage' });
  await popup.getByRole('switch', { name: 'Include MEMORY.md' }).waitFor();
  return popup;
}

for (const [interfaceSize, cornerStyle, colorScheme] of [
  ['s', 'cut', 'light'], ['m', 'sharp', 'light'], ['l', 'rounded', 'dark'],
] as const) {
  test(`Switches line up at both ends in Settings and Context (${interfaceSize}, ${cornerStyle})`, async t => {
    const f = await fixture({ colorScheme, routes: contextRoutes(), storage: {
      'elpis-preferences-v1': JSON.stringify({ interfaceSize, cornerStyle, interfaceFont: 'serif' }),
    } });
    t.after(() => f.close());
    const page: Page = f.page;
    await f.open('chat-a');
    await openSettings(page, 'Appearance');
    const colors = page.getByRole('switch', { name: 'Colorful', exact: true });
    const wasOn = await colors.getAttribute('aria-checked') === 'true';
    await checkThumb(colors, wasOn);
    await colors.click();
    await checkThumb(colors, !wasOn);
    await leaveSettings(page);
    const popup = await openContext(page);
    const memory = popup.getByRole('switch', { name: 'Include MEMORY.md' });
    await checkThumb(memory, false);
    await memory.press('Space');
    await checkThumb(memory, true);
    await page.keyboard.press('Escape');
    await openContext(page);
    await checkThumb(memory, true);
    assert.deepEqual(f.errors, []);
  });
}

test('Context paints both ends of a serif filename and wraps a long mixed-language name', async t => {
  const f = await fixture({ routes: contextRoutes(), deviceScaleFactor: 1.65, storage: {
    'elpis-preferences-v1': JSON.stringify({ interfaceSize: 's', cornerStyle: 'cut', interfaceFont: 'serif' }),
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  const popup = await openContext(f.page);
  const name = popup.getByRole('button', { name: 'Open MEMORY.md' });
  // Compare the same live text with clipping removed, so a change of machine or font needs no golden image.
  const actual = await name.screenshot({ animations: 'disabled' });
  const full = await name.screenshot({ animations: 'disabled',
    style: '.context-file-name { border-radius: 0 !important; overflow: visible !important; }' });
  assert.ok(actual.equals(full), 'Corners cut into the first letter or the end of the underline');
  const long = popup.getByRole('button', { name: /configured instruction file/ });
  const fits = await long.evaluate(el => {
    const box = el.getBoundingClientRect(), row = el.closest('li')!.getBoundingClientRect();
    return el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1 &&
      box.left >= row.left && box.right <= row.right + 0.5;
  });
  assert.ok(fits, 'The entire name must fit without hiding its extension');
  assert.deepEqual(f.errors, []);
});

const largeSerif = { 'elpis-preferences-v1': JSON.stringify({ interfaceSize: 'l', interfaceFont: 'serif', cornerStyle: 'cut' }) };

test('A reply leaves the current model, effort, permissions and Context readable and usable', async t => {
  const f = await fixture({ width: 1340, height: 740, running: true, storage: largeSerif, routes: {
    ...contextRoutes(),
    '/api/voice': () => ({ available: true }),
    '/api/models': () => ({ data: [{
      id: 'sol', model: 'sol', displayName: 'GPT-6.3-Astra',
      supportedReasoningEfforts: [{ reasoningEffort: 'high' }, { reasoningEffort: 'persistent' }],
      serviceTiers: [{ id: 'priority', name: 'Fast' }],
    }] }),
  } });
  t.after(() => f.close());
  const page: Page = f.page;
  await f.open('chat-a');
  const draft = 'Keep this draft when I check my settings.';
  await f.composer.fill(draft);
  const row = page.getByRole('group', { name: 'Chat controls', exact: true });
  const permissions = row.getByRole('button', { name: 'Change permissions' });
  const context = row.getByRole('button', { name: /Context window/ });
  await row.getByRole('button', { name: 'Stop response', exact: true }).waitFor();
  await row.getByText('GPT-6.3-Astra', { exact: true }).waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  for (const width of [1340, 470, 455, 350]) {
    await page.setViewportSize({ width, height: 740 });
    await assertUiFit(row, `Chat controls at ${width}px`);
    const buttons = await row.locator('button:visible').evaluateAll(nodes =>
      nodes.map(node => node.getBoundingClientRect().top));
    assert.ok(Math.max(...buttons) - Math.min(...buttons) < 2, `Stop and Send stay on the same row at ${width}px`);
    await assertReachable(permissions.or(context), `Context and permissions at ${width}px`);
    for (const label of ['.model-trigger-label', '[data-composer-control="effort"] [data-slot="select-value"]']) {
      assert.ok(await row.locator(label).evaluate(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1),
        `${label} is readable without a tooltip at ${width}px`);
    }
  }
  await page.setViewportSize({ width: 470, height: 740 });
  await permissions.click();
  const approval = page.getByRole('menuitem', { name: /Ask for approval/ });
  await approval.waitFor();
  await page.keyboard.press('Escape');
  await approval.waitFor({ state: 'hidden' });
  const popup = await openContext(page);
  await popup.getByRole('switch', { name: 'Include MEMORY.md' }).press('Tab');
  await popup.getByRole('button', { name: 'Open MEMORY.md' }).and(page.locator(':focus-visible')).waitFor();
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  assert.ok(await context.evaluate(node => node.matches(':focus-visible')), 'Escape returns focus to Context');
  await page.keyboard.press('Enter');
  await popup.getByRole('switch', { name: 'Include MEMORY.md' }).waitFor();
  await f.composer.click();
  await popup.waitFor({ state: 'hidden' });
  assert.ok(await f.composer.evaluate((node: Element) => node === document.activeElement), 'A click keeps its own target');
  assert.equal(await f.composer.inputValue(), draft);
  assert.deepEqual(f.errors, []);
});

test('narrow sidebar keeps navigation and Search chats whole, including after a resize', async t => {
  const f = await fixture({ width: 1340, height: 840, storage: largeSerif });
  t.after(() => f.close());
  const page: Page = f.page;
  await f.open('chat-a');
  await f.composer.fill('Unsent words');
  const sidebar = page.getByRole('complementary', { name: 'Workspace navigation' });
  const search = sidebar.getByRole('textbox', { name: 'Search conversations' });
  const edge = sidebar.getByRole('separator', { name: 'Resize sidebar' });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  for (const width of [256, 200, 376]) {
    const box = (await edge.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + width - (await sidebar.boundingBox())!.width, y, { steps: 3 });
    await page.mouse.up();
    await page.waitForFunction(w => Math.abs(document.querySelector('aside.sidebar')!.getBoundingClientRect().width - w) < 1, width);
    const fits = await search.evaluate((input: HTMLInputElement) => {
      const measure = document.createElement('canvas').getContext('2d')!;
      const style = getComputedStyle(input, '::placeholder');
      measure.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      return input.clientWidth >= measure.measureText(input.placeholder).width;
    });
    assert.ok(fits, `The whole placeholder must fit at ${width}px`);
    const clipped = await sidebar.locator('.nav-list button').evaluateAll(nodes =>
      nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.textContent));
    assert.deepEqual(clipped, [], `Navigation clipped at ${width}px`);
    if (width === 376) await sidebar.getByText('Ctrl+Shift+K', { exact: true }).waitFor();
    await page.keyboard.press('Control+Shift+K');
    await search.and(page.locator(':focus')).waitFor({ timeout: 3500 });
    await search.press('Escape');
    assert.equal(await f.composer.inputValue(), 'Unsent words');
  }
  assert.deepEqual(f.errors, []);
});

test('Narrow page headers fit the title, workflow tabs and route back to the draft', async t => {
  const f = await fixture({ width: 1100, height: 720, storage: largeSerif });
  t.after(() => f.close());
  const page: Page = f.page;
  await f.open('chat-a');
  await f.composer.fill('Return to this draft');
  const chat = page.getByRole('tab', { name: 'Fix the parser', exact: true });
  for (const width of [1340, 320]) {
    await page.setViewportSize({ width, height: 720 });
    const label = chat.getByText('Fix the parser', { exact: true });
    assert.ok(await label.evaluate(el => el.scrollWidth <= el.clientWidth + 1), `A short chat title fits at ${width}px`);
  }
  for (const name of ['Observability', 'Workflows']) {
    await page.setViewportSize({ width: 1100, height: 720 });
    await page.locator('aside.sidebar').getByRole('button', { name, exact: true }).click();
    const header = page.locator('.workspace-header');
    const title = header.getByRole('heading', { name, exact: true });
    await title.waitFor();
    await page.setViewportSize({ width: 320, height: 720 });
    assert.ok(await title.evaluate(el => el.scrollWidth <= el.clientWidth + 1), `${name} must be readable in full`);
    if (name === 'Workflows') {
      const tabs = header.locator('.workflow-view-switch');
      assert.ok(await tabs.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'All three views fit');
      await tabs.getByText('Map', { exact: true }).click();
      await tabs.getByText('Board', { exact: true }).click();
    }
    await header.getByRole('button', { name: 'Back to chat' }).click();
    await f.composer.waitFor();
    assert.equal(await f.composer.inputValue(), 'Return to this draft');
  }
  assert.deepEqual(f.errors, []);
});
