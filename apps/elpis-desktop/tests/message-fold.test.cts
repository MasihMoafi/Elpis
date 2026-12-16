// A long message of his folds to its first lines with a chevron in the message; a short one has no chevron (27 Oct:
// "when a message is too long there should be an option to collapse it").
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openSettings } = require('./controls.cts');
const { fixture, CWD } = require('./parity-fixture.cts');

const LONG = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of a long pasted brief.`).join('\n');
const user = (turnId: string, id: string, text: string) => ({ turnId, item: { id, type: 'userMessage', content: [{ type: 'text', text }] } });
const reply = (turnId: string, text: string) => ({ turnId, item: { id: `reply-${turnId}`, type: 'agentMessage', text } });
const thread = { id: 'chat-a', name: 'Long brief', cwd: CWD, model: 'gpt-6-luna', modelProvider: 'openai', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } };

test('a long message folds and opens with its chevron; a short one does not fold', async (t: import('node:test').TestContext) => {
  const history = [user('short', 'short-user', 'A short question'), reply('short', 'A short answer'), user('long', 'long-user', LONG), reply('long', 'Read it.')];
  const f = await fixture({ chat: [['short', 'A short question', 'A short answer']], height: 900, routes: {
    '/api/threads/chat-a/resume': () => ({ thread, activeTurnId: null }),
    '/api/threads/chat-a': () => ({ thread, data: [...history].reverse(), nextCursor: null }),
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  const { page } = f;
  const long = page.locator('.message.user').filter({ hasText: 'Line 1 of a long' }), short = page.locator('.message.user').filter({ hasText: 'A short question' });
  const fold = long.getByRole('button', { name: 'Show the whole message', exact: true });
  const frame = await short.boundingBox(), text = await short.locator('.message-body').boundingBox();
  assert.ok(frame && text);
  const topInset = text.y - frame.y, leftInset = text.x - frame.x;
  assert.ok(Math.abs(frame.height - text.height - 2 * topInset) < 1, 'a one-line question is vertically centered');
  assert.ok(leftInset >= 10 && Math.abs(frame.width - text.width - 2 * leftInset) < 1,
    'both sides clear the cut corners equally');
  const edge = await long.boundingBox(), control = await fold.boundingBox();
  assert.ok(control.x + control.width <= edge.x + edge.width && control.y + control.height <= edge.y + edge.height,
    'the complete expand control fits inside the message');
  await fold.waitFor();
  assert.equal(await short.getByRole('button', { name: /whole message|Collapse message/ }).count(), 0, 'a short message has no chevron');
  const body = long.locator('.message-body');
  const folded = (await body.boundingBox()).height;
  assert.ok(folded <= 290, `folded to about twelve lines, was ${folded}px`);
  // A native scrollbar override can add arrows even when Chromium reports the same thumb styles.
  const scrollbar = (node: Element) => {
    const style = getComputedStyle(node);
    const thumb = getComputedStyle(node, '::-webkit-scrollbar-thumb');
    const bar = getComputedStyle(node, '::-webkit-scrollbar');
    return {
      nativeWidth: style.scrollbarWidth, nativeColor: style.scrollbarColor,
      width: bar.width, height: bar.height, inset: thumb.borderWidth, radius: thumb.borderRadius,
      color: thumb.backgroundColor, image: thumb.backgroundImage, clip: thumb.backgroundClip,
    };
  };
  const chatBar = await page.locator('.chat-scroll').evaluate(scrollbar);
  assert.equal(chatBar.nativeWidth, 'auto');
  assert.equal(chatBar.nativeColor, 'auto');
  assert.equal(chatBar.image, 'none', 'the thumb has a uniform fill');
  assert.ok(await page.evaluate((color: string) => {
    const context = document.createElement('canvas').getContext('2d')!;
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const alpha = context.getImageData(0, 0, 1, 1).data[3] ?? 0;
    return alpha >= 204 && alpha < 255;
  }, chatBar.color), 'the scrollbar thumb is visible and translucent');
  assert.deepEqual(await body.evaluate(scrollbar), chatBar, 'folded message matches chat');
  assert.deepEqual(await page.locator('.sidebar .thread-list').evaluate(scrollbar), chatBar, 'sidebar matches chat');
  const top = await page.locator('.chat-scroll').evaluate((node: HTMLElement) => node.scrollTop);
  await body.hover();
  await page.mouse.wheel(0, 130);
  await page.waitForFunction(() => document.querySelector('.message-body[data-clamped]')!.scrollTop > 0);
  assert.equal(await page.locator('.chat-scroll').evaluate((node: HTMLElement) => node.scrollTop), top);
  await body.focus();
  await page.keyboard.press('End');
  await page.waitForFunction(() => {
    const node = document.querySelector('.message-body[data-clamped]')!;
    return node.scrollHeight - node.clientHeight - node.scrollTop <= 1 && getComputedStyle(node).maskImage === 'none';
  });
  assert.equal(await fold.getAttribute('aria-expanded'), 'false');
  await fold.click();
  const opened = (await body.boundingBox()).height;
  assert.ok(opened > folded + 200, `opens to the whole message: ${folded} → ${opened}`);
  await long.getByRole('button', { name: 'Collapse message', exact: true }).click();
  assert.ok((await body.boundingBox()).height <= 290, 'folds again');
  await openSettings(page);
  assert.deepEqual(await page.locator('.settings-page').evaluate(scrollbar), chatBar, 'settings match chat');
  assert.deepEqual(f.errors, []);
});
