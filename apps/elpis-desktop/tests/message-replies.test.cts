import type { Locator, Page } from 'playwright-core';
import type { Attachment } from '../lib/attachments.ts';

type Fixture = { page: Page; composer: Locator; posts: { path: string; body: { text: string; attachments: Attachment[] } }[]; errors: string[]; open(id: string): Promise<void>; close(): Promise<void> };
type Options = { staticDir?: string | undefined; colorScheme?: string; chat?: string[][]; routes?: Record<string, () => object> };
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture, CWD }: { fixture(options: Options): Promise<Fixture>; CWD: string } = require('./parity-fixture.cts');
const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');
const preview = (page: Page) => page.locator('.composer [data-slot="reply-preview"]');
const reply = async (page: Page) => page.locator('.message.agent').first().getByRole('button', { name: 'Reply', exact: true }).click();
async function using(options: Options, run: (fixture: Fixture) => Promise<void>) { const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, ...options }); try { await f.open('chat-a'); await run(f); assert.deepEqual(f.errors, []); } finally { await f.close(); } }
const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGM4o6SEFTEMLQkAvM5EAT6yk8sAAAAASUVORK5CYII=', 'base64');
const firstPicture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVR4nGMQiT2DFTEMLQkAyYpPQS+5mBEAAAAASUVORK5CYII=', 'base64');
for (const colorScheme of ['light']) test(`reply hover shows only its recorded model (${colorScheme})`, () => using({ colorScheme, routes: {
  '/api/threads/chat-a': () => ({ thread: { id: 'chat-a', name: 'Model labels', cwd: CWD, model: 'current-model', status: { type: 'idle' } }, nextCursor: null, data: [
    { turnId: 'fixture-tail', item: { id: 'fixture-tail-reply', type: 'agentMessage', text: 'All green.' } },
    { turnId: 'new', item: { id: 'reply-new', type: 'agentMessage', text: 'No model was recorded here.' } },
    { turnId: 'blank', model: 'recorded-model', item: { id: 'reply-blank', type: 'agentMessage', text: '' } },
    { turnId: 'blank', startedAtMs: 1000, completedAtMs: 3000, item: { id: 'work', type: 'agentMessage', text: 'Checking files.' } },
    { turnId: 'saved', completedAtMs: 1800000000000, model: 'gpt-6.1-sol', item: { id: 'reply-saved', type: 'agentMessage', text: 'This reply has its model.' } },
  ] }),
} }, async f => {
  const { page } = f, saved = page.locator('.message.agent', { hasText: 'This reply has its model.' }), missing = page.locator('.message.agent', { hasText: 'No model was recorded here.' });
  await saved.hover();
  await saved.locator('.message-model').getByText('gpt-6.1-sol', { exact: true }).waitFor();
  const finish = saved.locator('.message-model + time');
  assert.equal(await finish.getAttribute('datetime'), new Date(1800000000000).toISOString());
  assert.equal(await finish.innerText(), await page.evaluate(() =>
    new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(1800000000000)));
  assert.equal(await missing.locator('time').count(), 0, 'old replies never borrow the current time');
  const more = { name: 'More message actions', exact: true };
  await saved.getByRole('button', more).waitFor();
  const blank = page.locator('.message.agent', { hasText: 'recorded-model' });
  await blank.hover();
  assert.equal(await blank.getByRole('button', more).count(), 0, 'a model label alone cannot open an empty menu');
  assert.equal(await missing.locator('.message-model').count(), 0, 'the current chat model is not guessed for an old reply');
  if (process.env.ELPIS_POLISH_SHOTS) {
    await fs.promises.mkdir(process.env.ELPIS_POLISH_SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(process.env.ELPIS_POLISH_SHOTS, `04-reply-model-${colorScheme}.png`) });
  }
}));
test('uploaded pictures and viewed-image thumbnails reply to their own source and bytes', () => using({ chat: [['image-turn', 'My picture', 'Pictures ready']], routes: {
  '/api/threads/chat-a': () => ({ thread: { id: 'chat-a', name: 'Fix the parser', cwd: CWD, model: 'sol', modelProvider: 'openai', status: { type: 'idle' } }, nextCursor: null, data: [
    { turnId: 'image-turn', item: { id: 'answer', type: 'agentMessage', text: 'Pictures ready' } },
    { turnId: 'image-turn', item: { id: 'viewed', type: 'imageView', path: '/tmp/viewed.png' } },
    { turnId: 'image-turn', item: { id: 'uploaded', type: 'userMessage', content: [
      { type: 'text', text: 'Compare the two pictures and explain what changed between them.' },
      { type: 'image', url: `data:image/png;base64,${firstPicture.toString('base64')}`, name: 'uploaded.png' },
      { type: 'image', url: `data:image/png;base64,${picture.toString('base64')}`, name: 'second.png' },
    ] } },
  ] }),
} }, async f => {
  const { page, composer } = f;
  await page.route('**/items/viewed/media/0', route => route.fulfill({ contentType: 'image/png', body: picture }));
  const bubble = page.locator('.message.user').filter({ hasText: 'Compare the two pictures' });
  for (const width of [1280, 780]) {
    await page.setViewportSize({ width, height: 860 });
    for (const name of ['uploaded.png', 'second.png']) {
      const frame = bubble.getByRole('button', { name: `Open image: ${name}`, exact: true });
      await frame.scrollIntoViewIfNeeded();
      await frame.locator('img').evaluate((image: HTMLImageElement) => image.decode());
      const box = await bubble.boundingBox(), photo = await frame.boundingBox();
      assert.ok(box && photo && box.width > photo.width, 'the message leaves room around the image');
      const left = photo.x - box.x, right = box.x + box.width - photo.x - photo.width;
      assert.ok(Math.abs(left - right) <= 1, `${name} at ${width}px has equal margins, got ${left} and ${right}`);
    }
  }
  await page.getByRole('button', { name: 'Reply to image: uploaded.png', exact: true }).click();
  await preview(page).getByText('Replying to You', { exact: true }).waitFor();
  assert.equal(await preview(page).getByRole('img', { name: 'uploaded.png' }).getAttribute('src'), `data:image/png;base64,${firstPicture.toString('base64')}`);
  await preview(page).getByRole('button', { name: 'Cancel reply', exact: true }).click();
  await page.locator('.worked-for > summary').click();
  await page.getByRole('button', { name: 'Reply to image: viewed.png', exact: true }).click();
  await preview(page).getByText('Replying to Elpis', { exact: true }).waitFor();
  await preview(page).getByRole('button', { name: 'Jump to original message' }).click();
  const reference = await page.evaluate(() => (document.activeElement as HTMLElement).dataset.imageReference); assert.ok(reference); assert.match(reference, /viewed/);
  await composer.fill('This picture'); await composer.press('Enter');
  await page.waitForFunction(() => !document.querySelector('.composer [data-slot="reply-preview"]'));
  const sent = f.posts.find(p => p.path === '/api/threads/chat-a/turns');
  assert.ok(sent); const image = sent.body.attachments.find(part => part.type === 'image'); assert.ok(image && image.type === 'image'); assert.equal(image.dataUrl, `data:image/png;base64,${picture.toString('base64')}`);
  assert.ok(sent.body.attachments.some(part => part.type === 'text' && part.text.includes('viewed')));
}));
test('an image that stops being readable adds no incomplete reply or image', () => using({ chat: [['picture', 'Make a logo', '![Logo](https://images.example/unavailable.png)'], ['tail', 'Ready?', 'Picture ready']] }, async f => {
  const { page, composer } = f;
  await page.route('https://images.example/**', route => route.request().resourceType() === 'image'
    ? route.fulfill({ contentType: 'image/png', body: picture })
    : route.fulfill({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.reload(); await f.open('chat-a'); await composer.fill('Keep this draft');
  await page.getByRole('button', { name: 'Reply to image: Logo', exact: true }).click();
  await page.getByText('This image could not be attached. Try again after it loads.', { exact: true }).waitFor();
  assert.equal(await preview(page).count(), 0); assert.equal(await page.locator('.composer img:not(.model-logo)').count(), 0);
  assert.equal(await composer.inputValue(), 'Keep this draft');
}));
for (const colorScheme of ['light']) test(`reply to one picture sends that image, preserves the draft and cancels cleanly (${colorScheme})`, () => using({ colorScheme, chat: [['pictures', 'Make two logos', '![First logo](https://images.example/first.png)\n\n![Second logo](https://images.example/second.png)'], ['tail', 'Ready?', 'Pictures ready']] }, async f => {
  const { page, composer } = f;
  await page.route('https://images.example/**', route => route.fulfill({ contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*' }, body: route.request().url().endsWith('/first.png') ? firstPicture : picture }));
  await page.reload(); await f.open('chat-a');
  await page.getByRole('img', { name: 'Second logo', exact: true }).waitFor();
  await page.locator('input[aria-label="Choose files"]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Keep this file') });
  await composer.fill('Keep my words');
  await page.getByRole('button', { name: 'Reply to image: First logo', exact: true }).click();
  await preview(page).getByRole('img', { name: 'First logo', exact: true }).waitFor();
  await page.keyboard.type('!'); assert.equal(await composer.inputValue(), 'Keep my words!');
  await page.getByRole('button', { name: 'Reply to image: Second logo', exact: true }).click();
  await preview(page).getByRole('img', { name: 'Second logo', exact: true }).waitFor();
  assert.equal(await preview(page).getByRole('img', { name: 'First logo', exact: true }).count(), 0);
  await preview(page).getByRole('button', { name: 'Cancel reply', exact: true }).click();
  assert.equal(await page.locator('.composer img:not(.model-logo)').count(), 0, 'cancel removes the reply image');
  assert.equal(await composer.inputValue(), 'Keep my words!');
  assert.equal(await page.locator('.composer').getByText('notes.txt', { exact: true }).count(), 1);
  await page.getByRole('button', { name: 'Reply to image: Second logo', exact: true }).click();
  await preview(page).getByRole('img', { name: 'Second logo', exact: true }).waitFor();
  await f.open('chat-b'); await f.open('chat-a'); await page.reload(); await f.open('chat-a');
  await preview(page).getByRole('img', { name: 'Second logo', exact: true }).waitFor();
  if (process.env.ELPIS_REPLY_SHOTS) { fs.mkdirSync(process.env.ELPIS_REPLY_SHOTS, { recursive: true }); await page.screenshot({ path: path.join(process.env.ELPIS_REPLY_SHOTS, `image-reply-${colorScheme}.png`) }); }
  await composer.press('Enter'); await page.waitForFunction(() => !document.querySelector('.composer [data-slot="reply-preview"]'));
  const sent = f.posts.find(p => p.path === '/api/threads/chat-a/turns');
  assert.ok(sent);
  const images = sent.body.attachments.filter(part => part.type === 'image');
  const first = images[0]; assert.equal(images.length, 1); assert.ok(first && first.type === 'image'); assert.equal(first.dataUrl, `data:image/png;base64,${picture.toString('base64')}`);
  assert.equal(first.name, 'Second logo');
  assert.ok(sent.body.attachments.some(part => part.name === 'notes.txt'));
  assert.ok(sent.body.attachments.some(part => part.type === 'text' && part.text.includes('Second logo') && part.text.includes('pictures')));
}));
for (const colorScheme of ['light']) test(`reply quotes either author, preserves files and text, and can be cancelled (${colorScheme})`, () => using({ colorScheme }, async f => {
  const { page, composer } = f;
  await composer.fill('Keep this draft');
  await page.locator('input[aria-label="Choose files"]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Keep this file') });
  await reply(page); await preview(page).getByText('Replying to Elpis', { exact: true }).waitFor();
  await page.keyboard.type(' and more');
  assert.equal(await composer.inputValue(), 'Keep this draft and more', 'after Reply the cursor is in the message box, ready to type');
  await composer.fill('Keep this draft');
  assert.match(await preview(page).innerText(), /parser/);
  await page.locator('.user-turn').first().getByRole('button', { name: 'Reply', exact: true }).click();
  await preview(page).getByText('Replying to You', { exact: true }).waitFor();
  assert.equal(await preview(page).count(), 1);
  assert.equal(await page.locator('.composer').getByText('notes.txt', { exact: true }).count(), 1);
  if (process.env.ELPIS_REPLY_SHOTS) { fs.mkdirSync(process.env.ELPIS_REPLY_SHOTS, { recursive: true }); await page.screenshot({ path: path.join(process.env.ELPIS_REPLY_SHOTS, `reply-${colorScheme}.png`) }); }
  await preview(page).getByRole('button', { name: 'Cancel reply', exact: true }).click();
  assert.equal(await preview(page).count(), 0); assert.equal(await composer.inputValue(), 'Keep this draft');
}));
test('quoted context survives switching chats and reload, reaches the send, and links to the original', () => using({}, async f => {
  const { page, composer } = f; await reply(page); await composer.fill('Can you explain this part?');
  await f.open('chat-b'); assert.equal(await preview(page).count(), 0);
  await f.open('chat-a'); await preview(page).waitFor();
  await page.reload(); await f.open('chat-a'); await preview(page).waitFor();
  assert.equal(await composer.inputValue(), 'Can you explain this part?');
  await preview(page).getByRole('button', { name: 'Jump to original message' }).click();
  assert.equal(await page.locator('.message.agent').first().evaluate(e => e === document.activeElement), true);
  await composer.press('Enter');
  await page.waitForFunction(() => !document.querySelector('.composer [data-slot="reply-preview"]'));
  const sent = f.posts.find(p => p.path === '/api/threads/chat-a/turns');
  assert.ok(sent);
  assert.equal(sent.body.text, 'Can you explain this part?');
  const context = sent.body.attachments[0]; assert.ok(context && context.type === 'text'); assert.match(context.text, /Replying to Elpis/); assert.match(context.text, /parser/);
  assert.ok(await page.locator('.message.user [data-slot="reply-preview"]').count());
}));
test('a rejected send restores its reply; cancelling removes that context from the next send', () => using({ routes: { '/api/threads/chat-a/turns': () => ({ __http: 503, error: 'Fixture send unavailable' }) } }, async f => {
  const { page, composer } = f; await reply(page); await composer.fill('Explain this'); await composer.press('Enter');
  await preview(page).waitFor(); await page.getByText('Fixture send unavailable', { exact: false }).first().waitFor();
  assert.equal(await composer.inputValue(), 'Explain this');
  await preview(page).getByRole('button', { name: 'Cancel reply', exact: true }).click();
  await page.route('**/api/threads/chat-a/turns', route => route.fulfill({ json: { turn: { id: 'retry' } } }));
  let sent: { attachments?: Attachment[] } | undefined; page.on('request', r => { if (r.url().endsWith('/turns') && r.method() === 'POST') sent = r.postDataJSON(); });
  const retry = page.waitForRequest(r => r.url().endsWith('/turns') && r.method() === 'POST');
  await composer.press('Enter'); await retry; const request = sent as { attachments?: Attachment[] } | undefined; assert.ok(request); assert.equal(request.attachments, undefined);
}));

test('dragging a passage offers Quote selection and quotes only those words; selecting the composer offers none', () => using({}, async f => {
  const { page, composer } = f;
  const words = page.locator('.message.agent').first().locator('strong').first(); await words.scrollIntoViewIfNeeded();
  const box = await words.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + 1, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 10 }); await page.mouse.up();
  const selected = await page.evaluate(() => (getSelection() as Selection).toString().trim()); assert.ok(selected.length > 2);
  await page.getByRole('button', { name: 'Quote selection', exact: true }).click();
  assert.equal(await preview(page).locator('.line-clamp-2').innerText(), selected);
  await page.keyboard.type('Why?'); assert.equal(await composer.inputValue(), 'Why?', 'after Quote selection the cursor is in the message box'); await composer.fill('');
  await preview(page).getByRole('button', { name: 'Cancel reply' }).click();
  await composer.fill('Select this draft'); await composer.press('Control+a');
  assert.equal(await page.getByRole('button', { name: 'Quote selection', exact: true }).count(), 0);
}));

test('a selection across messages offers no quote, and Escape dismisses the selection action', () => using({}, async f => {
  const { page } = f;
  await page.evaluate(() => {
    const first = document.querySelector('.message.agent p'), second = document.querySelectorAll('.user-turn .message.user')[1]; if (!first || !second) throw Error('Messages missing');
    const start = first.firstChild;
    const end = document.createTreeWalker(second, NodeFilter.SHOW_TEXT).nextNode(); // its text sits inside the fold wrapper (540411af9)
    if (!start || !end) throw Error('Message text missing');
    const range = document.createRange(); range.setStart(start, 0); range.setEnd(end, 3);
    const selection = getSelection(); if (!selection) throw Error('Selection unavailable'); selection.removeAllRanges(); selection.addRange(range);
  });
  await page.keyboard.press('Shift');
  assert.equal(await page.getByRole('button', { name: 'Quote selection', exact: true }).count(), 0);
  const words = page.locator('.message.agent').first().locator('strong').first();
  await words.scrollIntoViewIfNeeded(); const box = await words.boundingBox();
  assert.ok(box);
  await page.mouse.click(box.x + 1, box.y + box.height / 2); // Collapse the existing range before making a new selection.
  await page.mouse.move(box.x + 1, box.y + box.height / 2); await page.mouse.down();
  await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 10 }); await page.mouse.up();
  await page.getByRole('button', { name: 'Quote selection', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Quote selection', exact: true }).waitFor({ state: 'detached' });
  assert.equal(await preview(page).count(), 0);
}));

// Masih, 24 Oct: "after I quote the cursor must be in the chatbox so I could type immediately after". Older messages
// keep Reply in their menus; a closing menu must not pull focus back to its button. Every menu path is checked.
test('Reply from the … menu or the right-click menu leaves the cursor in the message box', () => using({}, async f => {
  const { page, composer } = f;
  const message = page.locator('.message.agent').first();
  await message.hover(); await message.getByRole('button', { name: 'More message actions' }).click();
  await page.getByRole('menuitem', { name: 'Reply' }).click(); await preview(page).waitFor();
  await page.waitForFunction(element => document.activeElement === element, await composer.elementHandle(), { timeout: 6000 });
  assert.equal(await composer.evaluate(element => document.activeElement === element), true, 'closing the menu leaves focus in the composer');
  await page.keyboard.type('From the menu');
  assert.equal(await composer.inputValue(), 'From the menu');
  await preview(page).getByRole('button', { name: 'Cancel reply' }).click(); await composer.fill('');
  await page.locator('.user-turn').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Reply' }).click(); await preview(page).waitFor();
  await page.waitForFunction(element => document.activeElement === element, await composer.elementHandle(), { timeout: 6000 });
  assert.equal(await composer.evaluate(element => document.activeElement === element), true, 'closing the menu leaves focus in the composer');
  await page.keyboard.type('From right-click');
  assert.equal(await composer.inputValue(), 'From right-click');
}));
