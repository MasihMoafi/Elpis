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

test('two refusals survive reload independently and restoring one leaves the other intact', async () => {
  const first = gate(), second = gate();
  let attempts = 0;
  const f = await fixture({ routes: { '/api/threads/chat-a/turns': async () => {
    const attempt = ++attempts;
    if (attempt > 2) return { turn: { id: 'resent' } };
    await (attempt === 1 ? first : second).wait;
    return { __http: 400, error: `Refusal ${attempt}` };
  } } });
  try {
    const page: import('playwright-core').Page = f.page;
    await f.open('chat-a');
    await f.composer.fill('first caption');
    for (const [name, next, hold, index] of [
      ['one.txt', 'second caption', first, 1], ['two.txt', 'a newer draft', second, 2],
    ] as const) {
      await page.locator('input[aria-label="Choose files"]').setInputFiles({
        name, mimeType: 'text/plain', buffer: Buffer.from('contents of ' + name),
      });
      await page.locator('.composer').getByText(name, { exact: true }).waitFor();
      await Promise.all([page.waitForRequest('**/api/threads/chat-a/turns'), f.composer.press('Enter')]);
      await f.composer.fill(next);
      hold.release();
      await page.getByText(`Refusal ${index}`, { exact: true }).waitFor();
    }
    await f.open('chat-b');
    await f.open('chat-a');
    await page.reload();
    await page.locator('.startup-splash').waitFor({ state: 'detached' });
    await f.open('chat-a');
    assert.equal(await f.composer.inputValue(), 'a newer draft');
    const summaries = page.getByText(/^Recover unsent message/);
    await summaries.nth(1).waitFor();
    await summaries.first().click();
    await summaries.nth(1).click();
    const firstRow = page.locator('details').filter({ hasText: 'first caption' });
    const secondRow = page.locator('details').filter({ hasText: 'second caption' });
    await firstRow.getByText('Files: one.txt').waitFor();
    await secondRow.getByText('Files: two.txt').waitFor();
    const restore = firstRow.getByRole('button', { name: 'Use in composer' });
    assert.equal(await restore.isDisabled(), true);
    await page.waitForFunction(() => {
      const details = document.querySelectorAll('.draft-recovery details[open]');
      const fold = document.querySelector('.composer-toggle');
      return details.length === 2 && fold && fold.getBoundingClientRect().top - details[1]!.getBoundingClientRect().bottom >= 8;
    });
    if (process.env.ELPIS_REVIEW_SHOTS) await page.screenshot({ path: `${process.env.ELPIS_REVIEW_SHOTS}/two-recoveries.png` });
    await f.composer.fill('');
    await f.composer.pressSequentially('!draft');
    assert.equal(await restore.isDisabled(), true);
    await f.composer.fill('');
    await page.getByRole('button', { name: 'Run shell command', exact: true }).waitFor();
    await restore.click();
    await firstRow.waitFor({ state: 'detached' });
    await secondRow.getByText('Files: two.txt').waitFor();
    assert.equal(await f.composer.inputValue(), 'first caption');
    await page.locator('.composer').getByText('one.txt', { exact: true }).waitFor();
    assert.equal(attempts, 2);
    await Promise.all([page.waitForRequest('**/api/threads/chat-a/turns'), f.composer.press('Enter')]);
    assert.equal(f.posts.some((post: { path: string }) => post.path.endsWith('/shell')), false);
    assert.deepEqual(f.errors, []);
  } finally { first.release(); second.release(); await f.close(); }
});

for (const uncertain of [false, true]) test(`a decoded image survives reload without automatic retry (uncertain: ${uncertain})`, async () => {
  const held = gate();
  const path = '/api/threads/chat-a/turns';
  const f = await fixture({ routes: { [path]: async () => {
    await held.wait;
    return uncertain ? {} : { __http: 400, error: 'Image refused.' };
  } } });
  try {
    const page: import('playwright-core').Page = f.page;
    const sends = () => f.posts.filter((post: { path: string }) => post.path === path);
    await f.open('chat-a');
    await f.composer.fill('Describe this image');
    await pasteImage(f.composer, 'diagram.png');
    await page.getByRole('button', { name: 'Remove diagram.png', exact: true }).waitFor();
    await Promise.all([page.waitForRequest('**/api/threads/chat-a/turns'), f.composer.press('Enter')]);
    await f.composer.fill('Keep this draft');
    held.release();
    await page.locator('.message.user').getByRole('button', { name: 'Retry' }).waitFor();
    await page.reload();
    await page.locator('.startup-splash').waitFor({ state: 'detached' });
    await f.open('chat-a');
    await page.getByText('Recover unsent message', { exact: true }).click();
    const recovery = page.locator('details').filter({ hasText: 'Describe this image' });
    await recovery.getByText('Files: diagram.png').waitFor();
    assert.equal(await recovery.getByText(/Delivery unconfirmed/).count(), uncertain ? 1 : 0);
    assert.equal(await f.composer.inputValue(), 'Keep this draft');
    const restore = recovery.getByRole('button', { name: 'Use in composer' });
    assert.equal(await restore.isDisabled(), true);
    await f.composer.fill('');
    await restore.click();
    await recovery.waitFor({ state: 'detached' });
    assert.equal(await f.composer.inputValue(), 'Describe this image');
    assert.equal(await page.locator('.composer [data-slot="attachment-chip"] img').getAttribute('src'), sends()[0].body.attachments[0].dataUrl);
    assert.equal(sends().length, 1);
    await Promise.all([page.waitForRequest('**/api/threads/chat-a/turns'), f.composer.press('Enter')]);
    assert.deepEqual(sends()[1].body.attachments, sends()[0].body.attachments);
    assert.equal(sends()[1].body.text, 'Describe this image');
    assert.deepEqual(f.errors, []);
  } finally { held.release(); await f.close(); }
});

test('a provisional inline edit remains recoverable after reload without changing recorded messages', async () => {
  const f = await fixture({ routes: { '/api/threads/chat-a/turns': () => ({ turn: { id: 't-new' } }) } });
  try {
    const page: import('playwright-core').Page = f.page;
    await f.open('chat-a');
    const text = 'Keep the earlier prompt intact';
    await f.composer.fill(text);
    await f.composer.press('Enter');
    const message = page.locator('.user-turn').filter({ hasText: text });
    await message.getByRole('button', { name: 'Edit message', exact: true }).click();
    const edit = page.getByRole('textbox', { name: 'Edited message', exact: true });
    const revision = 'Unsent revision for later';
    await edit.fill(revision);
    await page.reload();
    await page.locator('.startup-splash').waitFor({ state: 'detached' });
    await f.open('chat-a');
    const recover = page.getByText('Recover unsent edit', { exact: true });
    await recover.click();
    const card = page.locator('details').filter({ hasText: revision });
    assert.equal(await edit.count(), 0);
    await card.getByRole('button', { name: 'Use in composer' }).click();
    await recover.waitFor({ state: 'detached' });
    assert.equal(await f.composer.inputValue(), revision);
    const sent = f.posts.filter((post: { path: string }) => /\/(turns|steer|revert|shell)$/.test(post.path));
    assert.equal(sent.length, 1);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
