import type { TestContext } from 'node:test';
const { test }: typeof import('node:test') = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');

async function question(t: TestContext, running = false, reject: boolean | "compact" = false) {
  const title = 'What did you see?';
  const ask = { id: 'ask', type: 'agentMessage', delivery: 'async', text: title, questions: [{ title, options: null }] };
  const path = '/api/threads/chat-a/' + (running ? 'steer' : 'turns');
  const f = await fixture({
    nativeClipboard: true, running, height: 800, chat: [['t4', 'Check this', 'Waiting for details.', [ask]]],
    routes: { [path]: () => {
      if (reject === "compact") { reject = false; return { compacting: true }; }
      if (reject) { reject = false; return { __http: 400, error: 'Could not accept this image' }; }
      return running ? { turnId: 't4' } : { turn: { id: 't5' } };
    } },
  });
  t.after(() => f.close());
  await f.open('chat-a');
  const card = f.page.locator('.async-questions [data-decision-card]');
  const input = card.getByPlaceholder('Your answer');
  const preview = card.locator('[data-slot="attachment-thumb"] img');
  const submit = card.getByRole('button', { name: 'Submit' });
  const posts = () => f.posts.filter((post: { path: string }) => /\/(steer|turns)$/.test(post.path));
  async function paste() {
    await f.page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 8;
      canvas.getContext('2d')!.fillRect(0, 0, 8, 8);
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!)));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    });
    await input.press('Control+v');
    await preview.waitFor();
    return preview.getAttribute('src');
  }
  const send = async (enter = false) => Promise.all([
    f.page.waitForResponse((response: { url(): string }) => response.url().endsWith(path)),
    enter ? input.press('Enter') : submit.click(),
  ]);
  return { ...f, card, input, preview, submit, posts, paste, path, send };
}

test('a pasted screenshot stays with the answer across Later and navigation and steers only on Submit', async t => {
  const f = await question(t, true);
  await f.composer.fill('Unrelated draft');
  await f.input.fill('تصویر');
  const image = await f.paste();
  await f.card.getByRole('button', { name: 'Later' }).click();
  await f.open('chat-b');
  await f.open('chat-a');
  await f.page.getByRole('button', { name: 'Answer question', exact: true }).click();
  assert.equal(await f.preview.getAttribute('src'), image);
  assert.equal(await f.input.inputValue(), 'تصویر');
  assert.deepEqual(f.posts(), []);
  await f.send();
  await f.card.waitFor({ state: 'hidden' });
  await f.page.locator('.message.user').last().getByText('تصویر', { exact: true }).waitFor();
  assert.equal(f.posts().length, 1);
  const [post] = f.posts();
  assert.equal(post.path, f.path);
  assert.equal(post.body.attachments.length, 1);
  assert.equal(post.body.attachments[0].dataUrl, image);
  assert.match(post.body.text, /"answer":"تصویر"/);
  assert.equal(await f.composer.inputValue(), 'Unrelated draft');
  assert.equal(await f.page.locator('.composer-frame [data-slot="attachment-chip"]').count(), 0);
  assert.deepEqual(f.errors, []);
});

test('removing the screenshot disables an empty answer and leaves a text reply image-free', async t => {
  const f = await question(t);
  await f.paste();
  assert.equal(await f.submit.isEnabled(), true);
  await f.card.getByRole('button', { name: /^Remove / }).click();
  assert.equal(await f.submit.isEnabled(), false);
  await f.input.fill('All clear');
  await f.send(true);
  await f.page.locator('.message.user').last().getByText('All clear', { exact: true }).waitFor();
  assert.equal(f.posts()[0].body.attachments, undefined);
  assert.deepEqual(f.errors, []);
});

test('a refused image-only answer stays editable in the card and retries once', async t => {
  const f = await question(t, false, true);
  const image = await f.paste();
  await f.send();
  await f.card.getByText(/Could not accept this image/).waitFor();
  assert.equal(await f.preview.getAttribute('src'), image);
  assert.equal(await f.composer.inputValue(), '');
  await f.send();
  await f.page.locator('.message.user').last().getByText('See attached image.', { exact: true }).waitFor();
  assert.deepEqual(f.posts().map((post: { body: unknown }) => post.body), [f.posts()[0].body, f.posts()[0].body]);
  assert.deepEqual(f.errors, []);
});

test('history compaction keeps the answer in its card for a single retry', async t => {
  const f = await question(t, true, 'compact');
  await f.composer.fill('Other draft');
  await f.input.fill('Here it is');
  const image = await f.paste();
  await f.send(true);
  await f.card.getByText(/history is being shortened/).waitFor();
  await f.card.locator('input:focus').waitFor();
  assert.equal(await f.preview.getAttribute('src'), image);
  assert.equal(await f.input.inputValue(), 'Here it is');
  assert.equal(await f.composer.inputValue(), 'Other draft');
  assert.equal(f.posts().length, 1);
  await f.send(true);
  await f.card.waitFor({ state: 'hidden' });
  assert.equal(f.posts().length, 2);
  assert.deepEqual(f.posts()[0].body, f.posts()[1].body);
  assert.deepEqual(f.errors, []);
});
