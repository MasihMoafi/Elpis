import type { Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');

async function openBoard(loadSettings: () => object, hold?: { endpoint: string; until: Promise<void> }) {
  const drawing = {
    scene: { elements: [], files: {}, appState: {}, page: { name: 'Current page', session: 'fixture-page' } },
    revision: '0'.repeat(64),
  };
  const writes: unknown[] = [];
  let onBoard = false;
  const f = await fixture({
    width: 1160, height: 840,
    storage: { 'elpis-preferences-v1': JSON.stringify({ cornerStyle: 'cut', interfaceFont: 'serif', interfaceSize: 'l' }) },
    routes: {
      '/api/settings': () => onBoard ? loadSettings() : settings,
      '/api/love-spot': (body: unknown) => {
        if (body) writes.push(body);
        return drawing;
      },
      '/api/love-spot/matilda': (body: unknown) => body
        ? { __http: 403, error: 'Replies cannot be changed here.' }
        : { replies: true, model: null, provider: null },
      '/api/love-spot/pages': () => ({ pages: [] }),
      '/api/love-spot/screenshots': () => ({ screenshots: [] }),
      '/api/models': () => ({ data: [{ id: 'demo', model: 'demo', displayName: 'Demo model', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }] }),
    },
  });
  const page: Page = f.page;
  await f.open('chat-a');
  await f.composer.fill('Unsent words');
  onBoard = true;
  if (hold) await page.route('**/api/' + hold.endpoint, async route => {
    await hold.until;
    await route.continue();
  }, { times: 1 });
  await page.locator('aside.sidebar').getByRole('button', { name: 'Love Spot', exact: true }).click();
  await page.setViewportSize({ width: 350, height: 550 });
  const board = page.locator('.love-spot');
  return { f, page, writes, alert: board.getByRole('alert'), editor: board.locator('.excalidraw').first() };
}

const settings = { main: { model: 'demo' }, providers: [] };
const failure = { __http: 503, error: 'Could not load settings. Check the connection and try again.' };

for (const timing of ['before', 'after']) {
  test(`retrying settings that failed ${timing} the drawing loaded never saves the drawing`, async t => {
    const gate = Promise.withResolvers<void>();
    let reads = 0;
    const endpoint = timing === 'before' ? 'love-spot' : 'settings';
    let online = false;
    const { f, page, writes, editor, alert } = await openBoard(() => {
      if (!online) return failure;
      reads++;
      return settings;
    }, { endpoint, until: gate.promise });
    t.after(async () => { gate.resolve(); await f.close(); });
    await (timing === 'before' ? alert : editor).waitFor();
    gate.resolve();
    await editor.waitFor();
    await alert.waitFor();
    const model = page.getByRole('group', { name: "Matilda's model" }).getByRole('combobox', { name: 'Model' });
    assert.ok(await model.isDisabled());
    online = true;
    await alert.getByRole('button', { name: /retry/i }).click();
    await alert.waitFor({ state: 'hidden' });
    assert.equal(writes.length, 0);
    assert.equal(reads, 1);
    assert.ok(await model.isEnabled());
    const title = page.getByRole('button', { name: 'Pages', exact: true }).getByText('Current page');
    assert.ok(await title.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await page.getByRole('button', { name: 'Back to chat' }).click();
    assert.equal(await f.composer.inputValue(), 'Unsent words');
    assert.deepEqual(f.errors, []);
  });
}

test('a refused change to Matilda replies leaves the board alone', async t => {
  const { f, page, editor, alert, writes } = await openBoard(() => settings);
  t.after(() => f.close());
  await editor.waitFor();
  const replies = page.locator('.love-spot-tools').getByRole('switch');
  await replies.click();
  await alert.getByText('Replies cannot be changed here.').waitFor();
  assert.equal(await replies.getAttribute('aria-checked'), 'true');
  await alert.getByRole('button', { name: 'Dismiss' }).click();
  await alert.waitFor({ state: 'hidden' });
  assert.equal(writes.length, 0);
  assert.deepEqual(f.errors, []);
});

test('a short model menu keeps the provider separate and lets me restore the app default', async t => {
  const saved: unknown[] = [];
  const current = { replies: true, model: 'choice-0', provider: 'openai' };
  const names = ['GPT-6.3-Astra', 'GPT-6.3-Sol', 'GPT-6.2-Medium', 'GPT-5.5-Pro', 'GPT-5.4-mini', 'GPT-4o'];
  const f = await fixture({
    width: 1160, height: 840,
    storage: { 'elpis-preferences-v1': JSON.stringify({ cornerStyle: 'cut', interfaceFont: 'serif', interfaceSize: 'l' }) },
    routes: {
      '/api/settings': () => ({ main: { model: 'choice-1' }, providers: [] }),
      '/api/love-spot/matilda': (change: unknown) => {
        if (!change) return current;
        saved.push(change);
        return { matilda: { ...current, model: null, provider: null } };
      },
      '/api/models': () => ({ data: names.map((displayName, index) => ({
        displayName, model: 'choice-' + index, id: 'choice-' + index, supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
      })) }),
    },
  });
  t.after(() => f.close());
  const page: Page = f.page;
  await f.open('chat-a');
  await f.composer.fill('Unsent words');
  await page.locator('aside.sidebar').getByRole('button', { name: 'Love Spot', exact: true }).click();
  await page.setViewportSize({ width: 320, height: 460 });
  const picker = page.getByRole('group', { name: "Matilda's model" }).getByRole('combobox');
  await picker.click();
  const choice = page.getByRole('option').getByText('GPT-6.3-Astra', { exact: true });
  await choice.waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  assert.ok(await choice.evaluate(el => {
    const text = document.createRange();
    text.selectNodeContents(el.firstChild!);
    return text.getClientRects().length === 1;
  }), 'The short model name must fit on one line');
  const reset = page.getByRole('button', { name: 'Use app default' });
  assert.ok(await reset.evaluate(el => {
    const b = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
  }), 'The option to restore the default must stay in reach when the list scrolls');
  await reset.click();
  await picker.getByText('GPT-6.3-Sol', { exact: true }).waitFor();
  assert.deepEqual(saved, [{ model: null, provider: null }]);
  await page.getByRole('button', { name: 'Back to chat' }).click();
  assert.equal(await f.composer.inputValue(), 'Unsent words');
  assert.deepEqual(f.errors, []);
});

test('the last drawing tool opens from inside a narrow board with large text', async t => {
  const { f, page, editor } = await openBoard(() => settings);
  t.after(() => f.close());
  await editor.waitFor();
  const heading = page.getByRole('heading', { name: 'Love Spot', exact: true });
  const titleOffset = () => heading.evaluate(title =>
    title.getBoundingClientRect().top - title.closest('main')!.getBoundingClientRect().top);
  const original = await titleOffset();
  for (const width of [1100, 320, 465]) {
    await page.setViewportSize({ width, height: 640 });
    assert.ok(Math.abs((await titleOffset()) - original) < 1, `The toolbar moved the title at ${width}px`);
    const more = editor.getByRole('button', { name: 'More tools', exact: true });
    await more.waitFor();
    const area = await editor.boundingBox(), hit = await more.boundingBox();
    assert.ok(area && hit && hit.width >= 23.5 && hit.x + hit.width <= area.x + area.width + 1,
      `More tools is inside the drawing at ${width}px`);
    await more.click();
    const frame = page.getByText('Frame tool', { exact: true });
    await frame.waitFor();
    await page.keyboard.press('Escape');
    await frame.waitFor({ state: 'hidden' });
  }
  assert.deepEqual(f.errors, []);
});

test('renaming a page has writing room and returns to the page selector on cancel', async t => {
  const { f, page, editor, writes } = await openBoard(() => settings);
  t.after(() => f.close());
  await editor.waitFor();
  const pages = page.getByRole('button', { name: 'Pages', exact: true });
  for (const exit of ['Escape', 'Cancel']) {
    await pages.click();
    await page.getByRole('menuitem', { name: 'Rename page' }).click();
    const name = page.getByRole('textbox', { name: 'Page name' });
    await name.fill('Design notes');
    assert.ok(await name.evaluate(input => input.clientWidth >= 120), 'The current name needs usable editing space');
    const form = page.getByRole('form', { name: 'Rename page' });
    await form.getByRole('button', { name: 'Save', exact: true }).click({ trial: true });
    if (exit === 'Escape') await name.press('Escape');
    else await form.getByRole('button', { name: 'Cancel', exact: true }).click();
    await pages.waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Pages');
    assert.equal(await pages.innerText(), 'Current page');
    assert.equal(writes.length, 0, 'cancelling must not save the board');
  }
  const leaving = page.waitForRequest(request =>
    request.method() === 'POST' && new URL(request.url()).pathname === '/api/love-spot');
  await page.getByRole('button', { name: 'Back to chat' }).click();
  const snapshot = (await leaving).postDataJSON();
  assert.equal(snapshot.page.name, 'Current page');
  assert.deepEqual(snapshot.elements, []);
  assert.equal(f.posts.some((post: { path: string }) => post.path === '/api/love-spot/pages'), false);
  assert.equal(await f.composer.inputValue(), 'Unsent words');
  assert.deepEqual(f.errors, []);
});
