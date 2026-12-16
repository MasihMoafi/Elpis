import type { Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');

test('a sent prompt accepts the first key before reconnect history arrives and keeps both drafts', async t => {
  const prompt = 'Check x**2 :cry';
  const separate = 'Unsent follow-up';
  const f = await fixture({
    staticDir: process.env.ELPIS_MESSAGE_EDIT_STATIC_DIR,
    chat: [['first', 'Earlier prompt', 'Earlier answer'], ['latest', prompt, 'Original answer']],
  });
  const page: Page = f.page;
  let release!: () => void;
  const history = new Promise<void>(resolve => { release = resolve; });
  t.after(async () => { release(); await f.close(); });
  await f.open('chat-a');
  await f.composer.fill(separate);
  const offline = page.getByRole('status').filter({ hasText: 'Reconnecting to Elpis' });
  const edit = page.getByRole('textbox', { name: 'Edited message', exact: true });
  const send = page.getByRole('form', { name: 'Edit message' }).getByRole('button', { name: 'Send', exact: true });
  const pencil = page.getByRole('button', { name: 'Edit message', exact: true }).last();
  await pencil.waitFor();
  f.emit('connection', { connected: false });
  await offline.waitFor();

  // Hold just the history read. The new connection can serve the editor from the visible transcript.
  await page.route(/\/api\/threads\/chat-a(?:\?|$)/, async route => {
    await history;
    await route.continue();
  });
  f.turns.at(-1)[2] = 'Original answer with recovered details';
  const reading = page.waitForRequest(request => new URL(request.url()).pathname === '/api/threads/chat-a');
  f.emit('connection', { connected: true });
  await reading;
  await pencil.evaluate(button => {
    button.addEventListener('click', () => {
      performance.mark('edit-click');
      document.addEventListener('focusin', event => {
        if (event.target instanceof HTMLTextAreaElement) performance.mark('edit-focus');
      }, { once: true });
      document.addEventListener('input', () => performance.mark('edit-input'), { once: true });
    }, { capture: true, once: true });
  });
  await pencil.click();
  // A locator press would refocus the field and conceal a lost first key.
  await page.keyboard.press('z');
  const revised = await edit.inputValue();
  assert.equal(revised.replace('z', ''), prompt);
  assert.ok(revised.includes('z'));
  const times = await page.evaluate(() => ['edit-focus', 'edit-input'].map(name =>
    performance.measure(name + '-delay', 'edit-click', name).duration.toFixed(1)));
  t.diagnostic(`With history pending, click to focus took ${times[0]} ms and click to first input took ${times[1]} ms`);
  release();
  await page.getByText('Original answer with recovered details', { exact: true }).waitFor();
  assert.equal(await edit.inputValue(), revised);
  assert.ok(await edit.evaluate(field => field === document.activeElement));

  f.emit('connection', { connected: false });
  await offline.waitFor();
  await page.keyboard.press('End');
  await page.keyboard.press('q');
  await page.keyboard.press('Enter');
  assert.ok(await send.isDisabled());
  assert.equal(await edit.inputValue(), revised + 'q');
  f.emit('connection', { connected: true });
  await offline.waitFor({ state: 'hidden' });
  assert.equal(await edit.inputValue(), revised + 'q');
  assert.equal(await f.composer.inputValue(), separate);
  await page.keyboard.press('Escape');
  await edit.waitFor({ state: 'hidden' });
  assert.equal(await f.composer.inputValue(), separate);
  assert.equal(f.posts.filter(({ path }: { path: string }) => /\/(turns|revert|steer)$/.test(path)).length, 0);
  assert.deepEqual(f.errors, []);
});
