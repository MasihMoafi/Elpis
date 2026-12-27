import type { Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { controls }: { controls: readonly (readonly [string, string])[] } = require('../lib/composer-display.ts');
const { fixture, THREADS } = require('./parity-fixture.cts');
const { captureReview, untilTrue } = require('./controls.cts');
const fastModels = () => ({ data: [{ id: 'sol', model: 'sol', displayName: 'Sol',
  supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
  serviceTiers: [{ id: 'priority', name: 'Fast' }] }] });

function preferences(labeled: boolean) {
  const labels = Object.fromEntries(controls.map(([key]) => [key, labeled]));
  if (!labeled) labels.send = true;
  return { 'elpis-preferences-v1': JSON.stringify({
    transcriptWidth: 'l', composerControlLabels: JSON.stringify(labels), hiddenComposerControls: labeled ? '' : 'send',
  }) };
}

async function checkFit(page: Page) {
  const issues = await page.evaluate(() => {
    const problems: string[] = [];
    const toolbar = document.querySelector<HTMLElement>('.composer .composer-controls')!;
    const row = toolbar.getBoundingClientRect();
    if (toolbar.scrollWidth > toolbar.clientWidth) problems.push('toolbar overflows');
    const items = [...document.querySelectorAll<HTMLElement>('.composer-controls :is(button,[role=combobox]), .composer-meta button')]
      .filter(node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden')
      .map(node => ({
        name: node.getAttribute('aria-label') || node.innerText || node.title,
        action: !!node.closest('.composer-actions'),
        inRow: toolbar.contains(node),
        send: node.matches('.send-button'),
        frame: node.closest('.composer, .composer-meta')!.getBoundingClientRect(),
        box: node.getBoundingClientRect(),
      }));
    const controls = items.filter(item => item.inRow);
    for (const { name, box } of controls) {
      if (Math.abs(box.top + box.height / 2 - row.top - row.height / 2) > 0.5) problems.push(`${name} left the single row`);
    }
    const send = controls.find(item => item.send);
    if (send && controls.some(item => item.box.right > send.box.right + 0.5)) problems.push('Send is not last');
    const actions = controls.filter(item => item.action);
    for (const [index, { name, frame, box }] of actions.entries()) {
      const next = actions[index + 1]?.box;
      if (next) {
        if (next.left < box.right - 0.5 || next.left - box.right > 14.5) problems.push(`${name} separated from its group`);
      } else {
        const inset = frame.right - box.right;
        if (inset < 8 || inset > 10) problems.push(`${name} ends ${inset}px from the right edge`);
      }
    }
    for (const [index, { name, frame, box }] of items.entries()) {
      if (box.left < Math.max(0, frame.left) - 0.5 || box.right > Math.min(innerWidth, frame.right) + 0.5 ||
          box.top < frame.top - 0.5 || box.bottom > Math.min(innerHeight, frame.bottom) + 0.5) problems.push(`${name} clipped`);
      for (const other of items.slice(index + 1)) {
        const overlap = Math.min(box.right, other.box.right) - Math.max(box.left, other.box.left);
        if (overlap > 0.5 && Math.min(box.bottom, other.box.bottom) - Math.max(box.top, other.box.top) > 0.5)
          problems.push(`${name} overlaps ${other.name}`);
      }
    }
    return problems;
  });
  assert.deepEqual(issues, [], `Controls at ${page.viewportSize()?.width}px`);
}

async function checkIconCenters(page: Page) {
  const buttons = page.locator(':is(.composer-controls, .composer-meta, .composer-tray) [data-composer-control]:is(button, [role=combobox]):visible');
  const measured = new Set<string>();
  for (const button of await buttons.all()) {
    // Disabled controls can ignore pointer events. Move the real pointer over their target too.
    await button.hover({ force: true });
    const result = await button.evaluate(node => {
      const key = node.getAttribute('data-composer-control')!;
      const box = node.getBoundingClientRect();
      const icons = [...node.querySelectorAll<SVGSVGElement | HTMLImageElement>('svg, img')].filter(icon =>
        icon.getClientRects().length && getComputedStyle(icon).visibility !== 'hidden');
      if (icons.length !== 1) throw Error(`${key}: expected one visible icon, found ${icons.length}`);
      const icon = icons[0]!;
      // Measure the artwork inside the viewBox. A model's own image keeps its intrinsic framing.
      const ink = icon instanceof SVGSVGElement ? icon.getBBox() : icon.getBoundingClientRect();
      const center = new DOMPoint(ink.x + ink.width / 2, ink.y + ink.height / 2);
      const point = icon instanceof SVGSVGElement ? center.matrixTransform(icon.getScreenCTM()!) : center;
      return {
        key, hovered: node.matches(':hover') || getComputedStyle(node).pointerEvents === 'none',
        dx: point.x - box.left - box.width / 2, dy: point.y - box.top - box.height / 2,
        width: box.width, height: box.height,
      };
    });
    assert.ok(result.hovered && Math.abs(result.dx) <= 1 && Math.abs(result.dy) <= 1, JSON.stringify(result));
    assert.deepEqual([result.width, result.height], [28, 28], result.key);
    measured.add(result.key);
  }
  for (const key of ['add', 'permissions', 'context', 'model', 'effort', 'fast', 'voice', 'dictation', 'stop', 'send'])
    assert.ok(measured.has(key), `missing icon measurement for ${key}`);
}

test('right-click customization keeps the visible chat actions together at the right edge', async t => {
  const root = { ...THREADS[0], model: 'gpt-6.3-astra', reasoningEffort: 'ultra', status: { type: 'active' } };
  const helper = { ...root, id: 'review', name: 'Check the parser', parentThreadId: root.id, source: 'subAgentThreadSpawn' };
  const f = await fixture({
    width: 1376, height: 776, deviceScaleFactor: 1.8, running: true, threads: [root, helper],
    storage: {
      'elpis-sidebar-width': '261',
      'elpis-preferences-v1': JSON.stringify({
        transcriptWidth: 'compact', transcriptSize: 's', interfaceSize: 's', interfaceFont: 'serif',
        cornerStyle: 'rounded', selectedPalette: 'palette-teal',
      }),
    },
    routes: {
      '/api/voice': () => ({ available: true }),
      '/api/models': () => ({ data: [{
        ...fastModels().data[0], id: root.model, model: root.model, displayName: 'GPT-6.3-Astra',
        supportedReasoningEfforts: [{ reasoningEffort: 'high' }, { reasoningEffort: 'ultra' }],
      }] }),
      '/api/threads/chat-a/resume': () => ({ thread: root, activeTurnId: 't4', permissions: 'full' }),
      '/api/threads': (_body: unknown, url: URL) => {
        const ancestor = url.searchParams.get('ancestorThreadId');
        const data = ancestor ? [helper].filter(item => item.parentThreadId === ancestor) : [root];
        return { data: url.searchParams.get('archived') === 'true' ? [] : data, nextCursor: null };
      },
    },
  });
  t.after(f.close);
  const page: Page = f.page;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await f.open('chat-a');
  await page.locator('.team-panel').waitFor();
  assert.equal((await page.locator('.composer').boundingBox())?.width, 588);
  const bar = page.getByRole('group', { name: 'Chat controls', exact: true });
  const menu = page.getByRole('menu', { name: 'Chat controls', exact: true });
  const draft = 'Keep the changes — ادامه بده';
  await f.composer.fill(draft);
  await bar.getByRole('button', { name: 'Start voice chat' }).waitFor();
  await bar.getByRole('button', { name: 'Stop response' }).waitFor();
  await bar.getByRole('button', { name: 'Send follow-up' }).waitFor();
  await checkFit(page);
  await bar.getByRole('button', { name: 'Fast mode', exact: true }).click({ button: 'right' });
  const fast = menu.getByRole('menuitemcheckbox', { name: 'Fast mode', exact: true });
  await fast.click();
  await checkFit(page);
  await fast.click();
  await menu.getByRole('menuitem', { name: 'Show labels', exact: true }).click();
  const labels = page.getByRole('menu', { name: 'Show labels', exact: true });
  await labels.getByRole('menuitemcheckbox', { name: 'Fast mode', exact: true }).click();
  await page.keyboard.press('Escape');
  await labels.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await checkFit(page);
  await captureReview(page, 'composer-fast-label-compact');

  await bar.press('Shift+F10');
  await menu.getByRole('menuitem', { name: 'All icons', exact: true }).click();
  await menu.waitFor({ state: 'hidden' });
  await checkFit(page);
  await captureReview(page, 'composer-actions-icons');
  // A style inserted into a running window disappears on reload. Reopen using the saved settings.
  await page.reload();
  await f.open('chat-a');
  await bar.getByRole('button', { name: 'Send follow-up' }).waitFor();
  await bar.getByRole('button', { name: 'Start voice chat' }).waitFor();
  await bar.getByRole('button', { name: 'Fast mode', pressed: false }).waitFor();
  await page.evaluate(async () => { await document.fonts.ready; });
  await checkFit(page);
  await captureReview(page, 'composer-restored-icons');
  await checkIconCenters(page);
  await bar.getByRole('combobox', { name: 'Reasoning effort', exact: true }).hover();
  await captureReview(page, 'composer-effort-icon-hover');
  await bar.press('Shift+F10');
  await menu.getByRole('menuitemcheckbox', { name: 'Add files and more', exact: true }).click();
  await menu.getByRole('menuitem', { name: 'Icons and text', exact: true }).click();
  await menu.waitFor({ state: 'hidden' });
  await bar.getByRole('button', { name: 'Send follow-up' }).click({ trial: true });
  await checkFit(page);
  assert.equal(await bar.locator('.composer-plus').count(), 0);
  assert.equal((await bar.locator('.send-button').innerText()).trim(), '', 'Send yields its label to keep a single row');
  await captureReview(page, 'composer-all-labels-compact');
  await bar.press('Shift+F10');
  await menu.getByRole('menuitemcheckbox', { name: 'Add files and more', exact: true }).click();
  await menu.getByRole('menuitem', { name: 'All icons', exact: true }).click();
  await menu.waitFor({ state: 'hidden' });
  await bar.press('Shift+F10');
  for (const [, name] of controls) {
    const item = menu.getByRole('menuitemcheckbox', { name, exact: true });
    for (const checked of [false, true]) {
      await item.click();
      assert.equal(await item.getAttribute('aria-checked'), String(checked), name);
      await checkFit(page);
    }
  }
  for (const name of ['Add files and more', 'Model', 'Send', 'Stop response']) {
    await menu.getByRole('menuitemcheckbox', { name, exact: true }).click();
    await checkFit(page);
  }
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 776 });
  await checkFit(page);
  await bar.press('Shift+F10');
  await menu.getByRole('menuitem', { name: 'Show all controls', exact: true }).click();
  await menu.waitFor({ state: 'hidden' });
  await bar.getByRole('button', { name: 'Send follow-up' }).click({ trial: true });
  await checkFit(page);
  await captureReview(page, 'composer-actions-icons-narrow');
  await checkIconCenters(page);
  assert.equal(await f.composer.inputValue(), draft);
  assert.deepEqual(f.errors, []);
});

test('with labels requested for every control, a narrow running chat keeps Stop and Send follow-up usable', async t => {
  const f = await fixture({ width: 1500, height: 800, running: true, storage: preferences(true), routes: {
    '/api/voice': () => ({ available: true }),
    '/api/models': fastModels,
  } });
  t.after(f.close);
  const page: Page = f.page;
  await f.open('chat-a');
  const stop = page.getByRole('button', { name: 'Stop response', exact: true });
  const send = page.getByRole('button', { name: 'Send follow-up', exact: true });
  await page.getByRole('button', { name: 'Add files and more', exact: true }).click();
  await page.getByRole('menuitem', { name: /Plan mode/ }).click();
  await page.getByRole('button', { name: 'Start voice chat', exact: true }).waitFor();
  const fast = page.getByRole('button', { name: 'Fast mode', exact: true });
  assert.equal((await fast.innerText()).trim(), 'Fast');
  await page.getByRole('button', { name: 'Subagents', exact: true }).waitFor();
  const draft = 'Keep this draft — ادامه بده';
  await f.composer.fill(draft);
  const form = page.locator('.composer');
  await form.evaluate(node => { node.style.width = '230px'; });
  await page.waitForFunction(() => {
    const strip = document.querySelector<HTMLElement>('.composer-right')!;
    return strip.scrollWidth > strip.clientWidth;
  });
  await fast.focus();
  await page.waitForFunction(() => document.querySelector('.composer-right')!.scrollLeft > 0);
  const fastBox = await fast.boundingBox(), sendBox = await send.boundingBox(), formBox = await form.boundingBox();
  assert.ok(fastBox && sendBox && formBox);
  assert.ok(fastBox.x + fastBox.width <= sendBox.x && Math.abs(fastBox.y - sendBox.y) < 1);
  assert.ok(Math.abs(formBox.x + formBox.width - sendBox.x - sendBox.width - 9) <= 1);
  await form.evaluate(node => { node.style.removeProperty('width'); });
  for (const width of [520, 390, 1500, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await send.click({ trial: true });
    await checkFit(page);
    await stop.click({ trial: true });
    assert.equal(await f.composer.inputValue(), draft);
    if (width === 1500) assert.equal((await fast.innerText()).trim(), 'Fast', 'requested labels return with more room');
  }
  await send.click();
  const steered = () => f.posts.filter((post: { path: string }) => post.path === '/api/threads/chat-a/steer');
  await untilTrue(() => steered().length > 0, 'Follow-up reaches the running turn');
  assert.deepEqual(steered().map((post: { body: { text: string } }) => post.body.text), [draft]);
  assert.deepEqual(f.errors, []);
});

test('hiding Add in a narrow chat brings Fast back onto the toolbar', async t => {
  const f = await fixture({ routes: {
    '/api/models': fastModels,
    '/api/threads/chat-a/service-tier': () => ({ serviceTier: 'priority' }),
  } });
  t.after(f.close);
  const page: Page = f.page;
  await f.open('chat-a');
  const fast = page.getByRole('button', { name: 'Fast mode', exact: true });
  const add = page.getByRole('button', { name: 'Add files and more', exact: true });
  await fast.click({ trial: true });
  await page.setViewportSize({ width: 390, height: 800 });
  await fast.waitFor({ state: 'hidden' });
  await add.click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Add files and more', exact: true }).click();
  await page.keyboard.press('Escape');
  await add.waitFor({ state: 'hidden' });
  await fast.click();
  await page.getByRole('button', { name: 'Fast mode', exact: true, pressed: true }).waitFor();
  assert.deepEqual(f.posts.filter((post: { path: string }) => post.path.endsWith('/service-tier')),
    [{ path: '/api/threads/chat-a/service-tier', body: { enabled: true } }]);
  await checkFit(page);
  assert.deepEqual(f.errors, []);
});

test('a hidden Send can return as an icon on a narrow toolbar without losing the draft', async t => {
  const f = await fixture({ colorScheme: 'dark', storage: preferences(false) });
  t.after(f.close);
  const page: Page = f.page;
  await f.open('chat-a');
  await page.setViewportSize({ width: 600, height: 800 });
  const draft = 'Recover the send button';
  await f.composer.fill(draft);
  const send = page.getByRole('button', { name: 'Send message', exact: true });
  assert.equal(await send.count(), 0);
  await page.getByRole('group', { name: 'Chat controls', exact: true }).press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Show labels', exact: true }).click();
  const labels = page.getByRole('menu', { name: 'Show labels', exact: true });
  await labels.getByRole('menuitemcheckbox', { name: 'Send', checked: true, exact: true }).click();
  await page.keyboard.press('Escape');
  await labels.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 800 });
  await send.locator('svg').waitFor();
  assert.equal((await send.innerText()).trim(), '');
  assert.equal(await f.composer.inputValue(), draft);
  await checkFit(page);
  await send.click();
  await untilTrue(() => f.posts.some((post: { path: string; body: { text?: string } }) =>
    post.path === '/api/threads/chat-a/turns' && post.body.text === draft), 'Recovered Send submits the original draft');
  assert.deepEqual(f.errors, []);
});
