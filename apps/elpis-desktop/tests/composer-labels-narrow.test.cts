import type { Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { controls }: { controls: readonly (readonly [string, string])[] } = require('../lib/composer-display.ts');
const { fixture } = require('./parity-fixture.cts');
const { untilTrue } = require('./controls.cts');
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
    const items = [...document.querySelectorAll<HTMLElement>('.composer-controls :is(button,[role=combobox]), .composer-meta button')]
      .filter(node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden')
      .map(node => ({
        name: node.getAttribute('aria-label') || node.innerText || node.title,
        frame: node.closest('.composer, .composer-meta')!.getBoundingClientRect(),
        box: node.getBoundingClientRect(),
      }));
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
  for (const width of [520, 390, 1500, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await checkFit(page);
    await stop.click({ trial: true });
    await send.click({ trial: true });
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
