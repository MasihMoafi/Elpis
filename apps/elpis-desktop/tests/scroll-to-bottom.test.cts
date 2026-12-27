// ChatGPT's round "scroll to bottom" button (Masih's chatgpt-superior-chat-design screenshots, 20 October): it appears only
// when the chat is scrolled away from its newest message, and one click returns there and keeps following.
import type { Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { captureReview } = require('./controls.cts');

test('the scroll-to-bottom button clears the composer controls and returns to the newest message', async t => {
  const chat = Array.from({ length: 10 }, (_, i) => [`t${i + 1}`, `Prompt ${i + 1}`, `Reply ${i + 1}.\n\nA second paragraph.\n\nA third paragraph.`]);
  const f = await fixture({ chat, width: 1376, height: 776, deviceScaleFactor: 1.8, storage: {
    'elpis-preferences-v1': JSON.stringify({
      transcriptWidth: 'compact', transcriptSize: 's', interfaceSize: 's', interfaceFont: 'serif',
      cornerStyle: 'rounded', selectedPalette: 'palette-teal',
    }),
  } });
  t.after(f.close);
  const page: Page = f.page;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await f.open('chat-a');
  const scroller = page.locator('.chat-scroll');
  const button = page.getByRole('button', { name: 'Scroll to bottom', exact: true });
  const toggle = page.getByRole('button', { name: 'Hide chat box', exact: true });
  const checkClearance = async () => {
    const layout = await button.evaluate(node => {
      const arrow = node.getBoundingClientRect();
      const composer = document.querySelector('form.composer')!.getBoundingClientRect();
      const center = (box: DOMRect) => box.x + box.width / 2;
      const below = [...document.querySelectorAll('.composer-toggle, .composer-working .turn-working, .composer-card')]
        .filter(el => el.getClientRects().length).map(el => el.getBoundingClientRect().top);
      return {
        size: [arrow.width, arrow.height], gap: Math.min(...below) - arrow.bottom,
        offset: center(arrow) - center(composer),
        toggleOffset: center(document.querySelector('.composer-toggle')!.getBoundingClientRect()) - center(composer),
      };
    });
    assert.deepEqual(layout.size, [32, 32]);
    assert.ok(Math.abs(layout.offset) <= 1 && Math.abs(layout.toggleOffset) <= 1, JSON.stringify(layout));
    assert.ok(layout.gap >= 8, `Scroll to bottom needs space above the controls: ${JSON.stringify(layout)}`);
  };
  await toggle.waitFor();
  assert.equal(await button.count(), 0, 'hidden at the newest message');
  await scroller.hover();
  await page.mouse.wheel(0, -1200);
  await button.waitFor();
  await checkClearance();
  f.emit('message', { method: 'turn/started', params: { threadId: 'chat-a', turn: { id: 't10' } } });
  await page.locator('.composer-working .turn-working').waitFor();
  await checkClearance();
  await captureReview(page, 'composer-scroll-working');
  await toggle.click();
  const restore = page.getByRole('button', { name: 'Show chat box', exact: true });
  await restore.waitFor();
  await checkClearance();
  await restore.click();
  await toggle.waitFor();
  f.emit('message', { method: 'turn/plan/updated', params: { threadId: 'chat-a', turnId: 't10',
    plan: [{ step: 'Review the changes', status: 'inProgress' }] } });
  await page.getByRole('button', { name: 'Hide tasks', exact: true }).waitFor();
  await checkClearance();
  await button.click();
  await button.waitFor({ state: 'detached' });
  assert.ok(await scroller.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight < 80), 'back at the newest message');
  assert.deepEqual(f.errors, []);
});
