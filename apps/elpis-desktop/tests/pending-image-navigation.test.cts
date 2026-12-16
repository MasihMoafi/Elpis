import type { Locator, Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { pasteImage }: { pasteImage(composer: Locator, name: string, hold?: boolean): Promise<() => Promise<void>> } = require('./paste-image.cts');
type View = {
  page: Page;
  composer: Locator;
  posts: { path: string; body: { text: string; attachments?: { name: string }[] } }[];
  errors: string[];
  open(id: string): Promise<void>;
  close(): Promise<void>;
};
const { fixture }: { fixture(options: object): Promise<View> } = require('./parity-fixture.cts');

test('returning before a pasted image finishes reading restores the draft without sending', async t => {
  const f = await fixture({});
  t.after(() => f.close());
  const { page, composer } = f;
  const caption = 'Review the diagram';
  const bubble = page.locator('.message.user').filter({ hasText: caption });
  await f.open('chat-a');
  await composer.fill(caption);
  const finishReading = await pasteImage(composer, 'diagram.png', true);
  await page.keyboard.press('Enter');
  await bubble.getByRole('img', { name: 'Image · diagram.png', exact: true }).waitFor();
  await bubble.getByRole('status').filter({ hasText: 'Preparing images…' }).waitFor();
  assert.equal(await composer.inputValue(), '');
  await f.open('chat-b');
  await bubble.waitFor({ state: 'hidden' });
  await composer.fill('Separate draft');
  await f.open('chat-a');
  await finishReading();
  await bubble.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Remove diagram.png', exact: true }).waitFor();
  await page.getByRole('img', { name: 'diagram.png', exact: true }).evaluate((img: HTMLImageElement) => img.decode());
  assert.equal(await composer.inputValue(), caption);
  assert.deepEqual(f.posts.filter(post => /\/(turns|steer)$/.test(post.path)), []);
  assert.deepEqual(f.errors, []);
});

for (const action of ['switch chats', '/clear']) test(`a pasted image stays with its original chat across ${action} during upload`, async () => {
  const route = '/api/threads/chat-a/turns';
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture({ routes: { [route]: async () => { await held; return { turn: { id: 'image-turn' } }; } } });
  const { page, composer } = f;
  const caption = 'Check this screenshot';
  const bubble = page.locator('.message.user').filter({ hasText: caption });
  const image = bubble.getByRole('img');
  try {
    await f.open('chat-b');
    await composer.fill('Draft in another chat');
    await f.open('chat-a');
    await composer.fill(caption);
    await pasteImage(composer, 'capture.png');
    await page.getByRole('button', { name: 'Remove capture.png', exact: true }).waitFor();
    const request = page.waitForRequest(request => request.url().endsWith(route));
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await request;
    await image.waitFor();
    assert.ok(await image.evaluate(async node => {
      if (!(node instanceof HTMLImageElement)) return false;
      await node.decode();
      return node.naturalWidth > 0 && node.naturalHeight > 0;
    }), 'the sent bubble displays the decoded paste before the upload completes');
    await bubble.getByRole('status').filter({ hasText: 'Sending images…' }).waitFor();
    assert.equal(await composer.inputValue(), '');
    if (action === '/clear') {
      await composer.fill('/clear');
      await page.getByRole('listbox', { name: 'Slash commands' }).waitFor();
      await composer.press('Enter');
      await bubble.waitFor({ state: 'hidden' });
      assert.equal(await composer.inputValue(), '');
      await composer.fill('Fresh draft');
    } else {
      await f.open('chat-b');
      await bubble.waitFor({ state: 'hidden' });
      assert.equal(await composer.inputValue(), 'Draft in another chat');
      await composer.fill('Updated draft in another chat');
    }
    const acknowledged = page.waitForResponse(response => response.url().endsWith(route));
    release();
    await (await acknowledged).finished();
    assert.equal(await composer.inputValue(), action === '/clear' ? 'Fresh draft' : 'Updated draft in another chat');
    assert.equal(await bubble.count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Remove capture.png', exact: true }).count(), 0);
    await f.open('chat-a');
    await bubble.waitFor();
    await bubble.getByText('Sending images…', { exact: true }).waitFor({ state: 'hidden' });
    assert.equal(await bubble.count(), 1);
    assert.equal(await image.count(), 1);
    assert.equal(await composer.inputValue(), '');
    const sends = f.posts.filter(post => /\/(turns|steer)$/.test(post.path));
    assert.deepEqual(sends.map(({ path, body }) => [path, body.text, body.attachments?.map(file => file.name)]), [[route, caption, ['capture.png']]]);
    assert.deepEqual(f.errors, []);
  } finally {
    release();
    await f.close();
  }
});
