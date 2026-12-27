import type { fixture as Fixture } from './parity-fixture.cts';
import type { Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture }: { fixture: typeof Fixture } = require('./parity-fixture.cts');
const { captureReview } = require('./controls.cts');

const failure = 'Whisper could not transcribe this recording. The transcription service did not respond. ' +
  'Check your connection and try again. Request ' + 'abc123'.repeat(32);
const draft = 'Keep this draft — متن من';

test('an unavailable microphone explains setup on hover without adding a status line', async t => {
  const reason = 'Choose a transcriber in Settings → Voice.';
  const f = await fixture({ routes: { '/api/tools/transcription': () => ({ available: false, reason }) } });
  t.after(f.close);
  const page = f.page as unknown as Page;
  await f.open('chat-a');
  const mic = page.getByRole('button', { name: 'Dictate message', exact: true });
  await mic.and(page.locator(`[aria-description="${reason}"]`)).waitFor();
  assert.equal(await mic.getAttribute('aria-disabled'), 'true');
  await mic.hover();
  await page.getByRole('tooltip').filter({ hasText: reason }).waitFor();
  assert.equal(await page.locator('.composer .composer-audio-status').innerText(), '');
  assert.deepEqual(f.errors, []);
});

for (const [width, colorScheme] of [[1280, 'light'], [560, 'dark']] as const) {
  test(`dictation keeps progress, failure and retry on one microphone button at ${width}px`, async t => {
    const f = await fixture({ width: 1280, height: 760, colorScheme, storage: {
      'elpis-preferences-v1': JSON.stringify({ composerControlLabels: JSON.stringify({ dictation: width === 560 }) }),
    }, routes: {
      '/api/threads/chat-a/permissions': body => body,
      '/api/tools/transcription': () => ({ available: true, backend: 'local', label: 'Whisper' }),
    } });
    const fail = Promise.withResolvers<void>();
    t.after(async () => { fail.resolve(); await f.close(); });
    const page = f.page as unknown as Page;
    await f.open('chat-a');
    await page.setViewportSize({ width, height: 760 });
    await page.evaluate(() => {
      let first = true;
      Object.defineProperty(navigator, 'mediaDevices', { value: {
        getUserMedia: async () => {
          if (first) {
            first = false;
            await new Promise<void>(resolve => window.addEventListener('grant-mic', () => resolve(), { once: true }));
          }
          return { getTracks: () => [{ stop() {} }] };
        },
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
    let recordings = 0;
    await page.route('**/api/tools/transcription?*', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      if (++recordings > 1) return route.fulfill({ json: { text: 'Recovered speech' } });
      await fail.promise;
      await route.fulfill({ status: 503, json: { error: failure } });
    });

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
    const positions = () => composer.evaluate(form => {
      const frame = form.getBoundingClientRect();
      const buttons = [...form.querySelectorAll('.composer-controls button')].map(button => button.getBoundingClientRect())
        .filter(rect => rect.width);
      return {
        height: frame.height,
        controls: buttons.map(rect => [rect.left, rect.top, rect.right, rect.bottom].map(Math.round)),
        sendInset: frame.right - form.querySelector('.send-button')!.getBoundingClientRect().right,
      };
    });
    const before = await positions();
    assert.ok(before.sendInset >= 8 && before.sendInset <= 10);
    const stable = async (phase: string) => {
      assert.deepEqual(await positions(), before, phase);
      assert.equal(await composer.locator('.composer-audio-status').innerText(), '');
      assert.equal(await composer.getByRole('button', { name: /Dismiss dictation error|Cancel dictation/ }).count(), 0);
      assert.equal(await input.inputValue(), draft);
    };
    const stop = toolbar.getByRole('button', { name: 'Stop recording and transcribe' });
    await dictate.click();
    await toolbar.getByRole('button', { name: 'Opening microphone' }).waitFor();
    await stable('waiting for the microphone');
    await page.evaluate(() => window.dispatchEvent(new Event('grant-mic')));
    await stop.waitFor();
    assert.match(await stop.getAttribute('aria-description') ?? '', /Recording 0:\d\d.*Escape/);
    await stable('recording');
    await captureReview(page, `composer-recording-${width}`);
    await stop.click();
    const spinner = toolbar.getByRole('button', { name: 'Transcribing', exact: true }).locator('svg');
    await spinner.waitFor();
    assert.ok(await spinner.evaluate(icon =>
      icon.clientWidth > 0 && icon.clientWidth <= 20 && icon.clientHeight > 0 && icon.clientHeight <= 20 &&
      icon.getAnimations().some(animation => animation.playState === 'running')
    ), 'a small animated spinner should be visible while waiting for transcription');
    await stable('transcribing');
    await captureReview(page, `composer-transcribing-${width}`);
    fail.resolve();
    await dictate.waitFor();
    assert.equal(await spinner.isVisible(), false);
    const message = 'Couldn’t transcribe. Try again.';
    assert.equal(await dictate.getAttribute('aria-description'), message);
    const notice = toolbar.getByRole('status').filter({ hasText: message });
    const noticeBox = await notice.boundingBox();
    assert.ok(noticeBox && noticeBox.width <= 1 && noticeBox.height <= 1, 'only a screen reader announcement');
    assert.doesNotMatch(await composer.innerText(), /abc123|Whisper could not transcribe/);
    await stable('failure');
    await captureReview(page, `composer-failure-${width}`);
    await page.mouse.move(0, 0);
    await dictate.hover();
    await page.getByRole('tooltip').filter({ hasText: message }).waitFor();
    await captureReview(page, `composer-retry-hint-${width}`);
    assert.equal(await permissions.getAttribute('aria-description'), 'Full access');
    await toolbar.locator('.model-picker-trigger').click({ trial: true });
    await toolbar.locator('.context-ring').click({ trial: true });
    await permissions.click();
    await page.getByRole('menuitem').filter({ hasText: 'Full access' }).waitFor();
    await page.keyboard.press('Escape');
    await dictate.click();
    await stop.press('Escape');
    await dictate.waitFor();
    await stable('cancelled retry');
    assert.equal(recordings, 1);
    await input.press('Control+End');
    await dictate.click();
    await stop.click();
    await page.waitForFunction(expected => document.querySelector<HTMLTextAreaElement>('.composer textarea')?.value === expected,
      `${draft} Recovered speech`);
    assert.equal(recordings, 2);
    assert.equal(await notice.count(), 0);
    assert.equal(f.posts.some(post => post.path.endsWith('/turns')), false);
    assert.deepEqual(f.errors, []);
  });
}
