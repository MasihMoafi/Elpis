import type { fixture as Fixture } from './parity-fixture.cts';
import type { Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture }: { fixture: typeof Fixture } = require('./parity-fixture.cts');

const failure = 'Whisper could not transcribe this recording. The transcription service did not respond. ' +
  'Check your connection and try again. Request ' + 'abc123'.repeat(32);
const draft = 'Keep this draft — متن من';

for (const [width, colorScheme] of [[1280, 'light'], [560, 'dark']] as const) {
  test(`a failed Whisper recording wraps below the composer controls at ${width}px and permits retry`, async t => {
    const f = await fixture({ width: 1280, height: 760, colorScheme, routes: {
      '/api/threads/chat-a/permissions': body => body,
      '/api/tools/transcription': () => ({ available: true, backend: 'local', label: 'Whisper' }),
    } });
    t.after(() => f.close());
    const page = f.page as unknown as Page;
    await f.open('chat-a');
    await page.setViewportSize({ width, height: 760 });
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'mediaDevices', { value: {
        getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
      } });
      Object.defineProperty(window, 'MediaRecorder', { value: class {
        static isTypeSupported() { return true; }
        state = 'inactive';
        ondataavailable?: (event: { data: Blob }) => void;
        onstop?: () => void;
        start() { this.state = 'recording'; }
        stop() {
          this.state = 'inactive';
          this.ondataavailable?.({ data: new Blob(['fixture audio']) });
          this.onstop?.();
        }
      } });
    });
    // The fixture server parses JSON. Intercept the binary recording before it reaches that handler.
    await page.route('**/api/tools/transcription?*', route => route.request().method() === 'POST'
      ? route.fulfill({ status: 503, json: { error: failure } }) : route.continue());

    const composer = page.locator('.composer');
    const toolbar = composer.locator('.composer-controls');
    const input = composer.getByRole('textbox', { name: 'Message Elpis', exact: true });
    const dictate = toolbar.getByRole('button', { name: 'Dictate message', exact: true });
    await input.fill(draft);
    await dictate.and(page.locator('[title^="Dictate with Whisper."]')).waitFor();
    await toolbar.locator('.model-picker-trigger').waitFor();
    await toolbar.locator('.context-ring').waitFor();
    if (width === 1280) await toolbar.locator('.fast-toggle').waitFor();
    const permissions = toolbar.getByRole('button', { name: 'Change permissions' });
    await permissions.click();
    await page.getByRole('menuitem').filter({ hasText: 'Full access' }).click();
    await permissions.and(page.locator('[aria-description="Full access"]')).waitFor();
    assert.equal(await permissions.getAttribute('aria-description'), 'Full access');
    await page.evaluate(async () => { await document.fonts.ready; });
    const buttons = toolbar.locator('button:visible');
    const positions = () => buttons.evaluateAll(elements => elements.map(element => {
      const rect = element.getBoundingClientRect();
      return [element.getAttribute('aria-label'), Math.round(rect.left), Math.round(rect.right)];
    }));
    const before = await positions();
    await dictate.click();
    await toolbar.getByRole('button', { name: 'Stop recording and transcribe' }).click();
    const error = composer.getByRole('status').filter({ hasText: failure });
    await error.waitFor();
    assert.equal(await permissions.getAttribute('aria-description'), 'Full access');
    assert.equal(await input.inputValue(), draft);
    assert.deepEqual(await positions(), before, 'the failure must not shift or hide any control');
    const layout = await error.evaluate(element => {
      const container = element.closest('.composer')!;
      const frame = container.getBoundingClientRect();
      const bar = container.querySelector('.composer-controls')!.getBoundingClientRect();
      const message = element.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(element);
      const lines = [...range.getClientRects()];
      return {
        separate: message.top >= bar.bottom && message.bottom <= frame.bottom,
        wrapped: lines.length > 1 && lines.every(line => line.left >= frame.left && line.right <= frame.right),
        contained: [...container.querySelectorAll('.composer-controls button')].every(button => {
          const box = button.getBoundingClientRect();
          return !box.width || (box.left >= frame.left && box.right <= frame.right && box.bottom <= message.top);
        }),
      };
    });
    assert.deepEqual(layout, { separate: true, wrapped: true, contained: true });
    await toolbar.locator('.model-picker-trigger').click({ trial: true });
    await toolbar.locator('.context-ring').click({ trial: true });
    await permissions.click();
    await page.getByRole('menuitem').filter({ hasText: 'Full access' }).waitFor();
    await page.keyboard.press('Escape');
    await dictate.click();
    await toolbar.getByRole('button', { name: 'Cancel dictation' }).click();
    await error.waitFor({ state: 'hidden' });
    assert.equal(await input.inputValue(), draft);
    assert.equal(f.posts.some(post => post.path.endsWith('/turns')), false);
    assert.deepEqual(f.errors, []);
  });
}
