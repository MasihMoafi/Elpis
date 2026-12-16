// Exercise the renderer with delayed bridge acknowledgements; no model calls.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { pasteImage } = require('./paste-image.cts');
const gate = () => { let release = () => {}; const wait = new Promise<void>(resolve => { release = resolve; }); return { wait, release }; };
const bubble = (page: { locator(selector: string): { filter(options: { hasText: string }): { waitFor(options?: { timeout: number }): Promise<void>; elementHandle(): Promise<{ evaluate(fn: (element: Element) => boolean): Promise<boolean> }>; count(): Promise<number> } } }, text: string) => page.locator('.message.user').filter({ hasText: text });
const echo = (f: { emit(event: string, data: object): void }, text: string) => f.emit('message', { method: 'item/completed', params: { threadId: 'chat-a', turnId: 't-new', item: { id: 'u-new', type: 'userMessage', content: [{ type: 'text', text }] } } });

for (const earlyEcho of [false, true]) test(`Enter shows the prompt while its request is held; one copy after acknowledgement (echo first: ${earlyEcho})`, async () => {
  const held = gate();
  const f = await fixture({ routes: { '/api/threads/chat-a/turns': async () => { await held.wait; return { turn: { id: 't-new' } }; } } });
  try {
    await f.open('chat-a'); await f.composer.fill('Immediate visible prompt'); await f.composer.press('Enter');
    await bubble(f.page, 'Immediate visible prompt').waitFor({ timeout: 1500 });
    assert.equal(await f.composer.inputValue(), '');
    assert.equal(f.posts.filter((post: { path: string; body: { attachments: { name: string }[] } }) => post.path.endsWith('/turns')).length, 1);
    const original = await bubble(f.page, 'Immediate visible prompt').elementHandle();
    if (earlyEcho) echo(f, 'Immediate visible prompt');
    held.release();
    await f.page.getByRole('button', { name: 'Stop response', exact: true }).waitFor();
    if (!earlyEcho) echo(f, 'Immediate visible prompt');
    await f.page.waitForTimeout(200);
    assert.equal(await bubble(f.page, 'Immediate visible prompt').count(), 1);
    assert.equal(await original.evaluate((element: Element) => element.isConnected), true, 'the visible bubble survives the recorded echo');
    assert.deepEqual(f.errors, []);
  } finally { held.release(); await f.close(); }
});

test('a refused send restores its text and file, and Enter can retry it', async () => {
  let refuse = true;
  const f = await fixture({ routes: { '/api/threads/chat-a/turns': () => refuse ? { __http: 503, error: 'The model is unavailable.' } : { turn: { id: 't-new' } } } });
  try {
    await f.open('chat-a');
    await f.page.locator('input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('some notes') });
    await f.page.locator('.composer').getByText('notes.txt').waitFor();
    await f.composer.fill('Read these notes'); await f.composer.press('Enter');
    await f.page.getByText('The model is unavailable.', { exact: true }).waitFor();
    assert.equal(await f.composer.inputValue(), 'Read these notes');
    assert.equal(await f.page.locator('.composer').getByText('notes.txt').count(), 1);
    assert.equal(await bubble(f.page, 'Read these notes').count(), 0);
    refuse = false; await f.composer.press('Enter');
    await bubble(f.page, 'Read these notes').waitFor();
    const calls = f.posts.filter((post: { path: string; body: { attachments: { name: string }[] } }) => post.path.endsWith('/turns'));
    assert.equal(calls.length, 2); assert.equal(calls[1].body.attachments[0].name, 'notes.txt');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

async function recordImageReply(
  f: { page: import('playwright-core').Page; emit(event: string, data: object): void }, turnId: string, caption: string,
) {
  const recorded = (item: object) => f.emit('message', {
    method: 'item/completed', params: { threadId: 'chat-a', turnId, item },
  });
  recorded({ id: 'recorded-image', type: 'userMessage', content: [
    { type: 'text', text: caption }, { type: 'localImage', path: 'diagram.png' },
  ] });
  recorded({ id: 'reply', type: 'agentMessage', text: 'Here is the explanation.' });
  await f.page.getByText('Here is the explanation.', { exact: true }).waitFor();
}

test('a failed pasted image stays in one bubble and Retry leaves the next draft alone', { timeout: 30000 }, async () => {
  const first = gate(), retry = gate();
  let attempts = 0;
  const path = '/api/threads/chat-a/turns';
  const f = await fixture({ routes: { [path]: async () => {
    if (++attempts === 1) {
      await first.wait;
      return { __http: 503, error: 'Image upload interrupted.' };
    }
    await retry.wait;
    return { turn: { id: 'retry-image' } };
  } } });
  try {
    await f.open('chat-a');
    const page: import('playwright-core').Page = f.page;
    const caption = 'Explain this diagram.', draft = 'Keep this second question.';
    const sent = page.locator('.message.user').filter({ hasText: caption });
    const preview = sent.getByRole('img');
    const sending = sent.getByRole('status').filter({ hasText: 'Sending images' });
    const sends = () => f.posts.filter((post: { path: string }) => /\/(turns|steer)$/.test(post.path));
    const requested = () => page.waitForRequest(request => new URL(request.url()).pathname === path);
    await f.composer.fill(caption);
    await pasteImage(f.composer, 'diagram.png');
    await Promise.all([requested(), page.getByRole('button', { name: 'Send message', exact: true }).click()]);
    await preview.waitFor();
    await sending.waitFor();
    await sent.locator('img').evaluate((image: HTMLImageElement) => image.decode());
    assert.equal(await sent.count(), 1);
    assert.equal(await f.composer.inputValue(), '');
    await f.composer.fill(draft);
    first.release();

    await sent.getByRole('alert').filter({ hasText: 'Message not sent.' }).waitFor();
    await sent.getByText('Image upload interrupted.', { exact: false }).waitFor();
    await preview.waitFor();
    assert.equal(sends().length, 1, 'failure does not send again');
    assert.equal(await f.composer.inputValue(), draft);
    assert.equal(await page.locator('.composer [data-slot="attachment-chip"]').count(), 0);

    await Promise.all([requested(), sent.getByRole('button', { name: 'Retry', exact: true }).click()]);
    await sending.waitFor();
    await sent.locator('img').evaluate((image: HTMLImageElement) => image.decode());
    await preview.waitFor();
    assert.equal(await sent.count(), 1, 'Retry reuses the failed bubble');
    assert.equal(await sent.getByRole('alert').count(), 0);
    assert.equal(await f.composer.inputValue(), draft);
    retry.release();
    await sending.waitFor({ state: 'detached' });
    await recordImageReply(f, 'retry-image', caption);
    assert.equal(await sent.count(), 1, 'the recorded echo does not duplicate the retry');
    assert.equal(await sent.getByRole('img').count(), 1);
    await sent.locator('img').evaluate((image: HTMLImageElement) => image.decode());
    assert.equal(await sent.getByRole('button', { name: 'Retry', exact: true }).count(), 0);
    assert.equal(await f.composer.inputValue(), draft);
    const calls = sends();
    assert.equal(calls.length, 2, 'one submission and one deliberate retry');
    assert.equal(calls[0].body.attachments.length, 1);
    assert.ok(calls[0].body.attachments[0].dataUrl.startsWith('data:image/png;base64,'));
    assert.equal(calls[1].body.text, caption);
    assert.equal(calls[1].body.attachments.length, 1);
    assert.equal(calls[1].body.attachments[0].dataUrl, calls[0].body.attachments[0].dataUrl);
    assert.deepEqual(f.errors, []);
  } finally { first.release(); retry.release(); await f.close(); }
});

test('a late image echo clears unconfirmed delivery without resending or replacing the next draft', async () => {
  const held = gate();
  const f = await fixture({ routes: {
    '/api/threads/chat-a/turns': async () => { await held.wait; return {}; },
  } });
  try {
    await f.open('chat-a');
    const page: import('playwright-core').Page = f.page;
    const caption = 'Read this diagram.', draft = 'A separate question.';
    const sent = page.locator('.message.user').filter({ hasText: caption });
    await f.composer.fill(caption);
    await pasteImage(f.composer, 'diagram.png');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await sent.getByRole('status').filter({ hasText: 'Sending images' }).waitFor();
    await f.composer.fill(draft);
    held.release();
    await sent.getByRole('alert').filter({ hasText: 'Delivery unconfirmed' }).waitFor();
    await sent.getByRole('img').waitFor();
    await recordImageReply(f, 'late-image', caption);
    await sent.getByRole('alert').waitFor({ state: 'detached' });
    assert.equal(await sent.count(), 1);
    assert.equal(await sent.getByRole('img').count(), 1);
    assert.equal(await sent.getByRole('button', { name: 'Retry', exact: true }).count(), 0);
    assert.equal(f.posts.filter((post: { path: string }) => /\/(turns|steer)$/.test(post.path)).length, 1);
    assert.equal(await f.composer.inputValue(), draft);
    assert.deepEqual(f.errors, []);
  } finally { held.release(); await f.close(); }
});
