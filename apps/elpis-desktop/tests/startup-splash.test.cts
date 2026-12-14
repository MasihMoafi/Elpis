// The third E gyroscope animates at startup without surrounding rings.
// Runs the exported renderer against the mock bridge; no engine or real desktop profile.
const { test } = require('node:test');
const assert = require('node:assert/strict');


const { fixture } = require('./parity-fixture.cts');

/** Observe the brief introduction with the browser clock paused; bridge data has its own tests. */
async function starting(t: import('node:test').TestContext, { colorScheme = 'light', reducedMotion = 'no-preference', failModels = false } = {}) {
  const f = await fixture({ width: 1280, height: 900, colorScheme });
  t.after(async () => { await f.close(); assert.deepEqual(f.errors, []); });
  await f.page.locator('.startup-splash').waitFor({ state: 'detached' });
  await f.page.emulateMedia({ reducedMotion });
  const time = new Date();
  await f.page.clock.install({ time });
  await f.page.clock.pauseAt(time);
  // A failed model catalogue must not prevent the readiness signal from dismissing the splash.
  if (failModels) await f.page.route((url: URL) => url.pathname === '/api/models', (route: { fulfill(response: { status: number; json: { error: string } }): Promise<void> }) => route.fulfill({ status: 503, json: { error: 'Fixture catalogue unavailable' } }));
  await f.page.reload({ waitUntil: 'domcontentloaded' });
  await f.page.locator('.startup-splash').waitFor();
  await f.page.clock.runFor(250);
  return f;
}

/** Seek the actual CSS motion rather than waiting for approximate wall-clock frames. */

test('typing during the introduction reveals the draft without consuming the first key', async (t: import('node:test').TestContext) => {
  const { page, composer } = await starting(t);
  await composer.focus();
  await page.keyboard.type('/resume');
  assert.equal(await composer.inputValue(), '/resume');
  assert.equal(await page.locator('.startup-splash').count(), 0);
});

test('a pointer dismisses the introduction without pressing an unseen control', async (t: import('node:test').TestContext) => {
  const { page, composer } = await starting(t, { failModels: true });
  await composer.evaluate((el: HTMLElement) => el.blur());
  const box = await composer.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.click(x, y);
  assert.equal(await composer.evaluate((el: Element) => el === document.activeElement), false);
  assert.equal(await page.locator('.startup-splash').count(), 0);
});

test('the idle introduction fades and real mouse clicks pass through it', async (t: import('node:test').TestContext) => {
  const { page, composer } = await starting(t, { failModels: true });
  const box = await composer.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.clock.runFor(450);
  const leaving = page.locator('.startup-splash.leaving');
  await leaving.waitFor({ state: 'attached' });
  const fade = await leaving.evaluate((el: Element) => ({ pointerEvents: getComputedStyle(el).pointerEvents, seconds: parseFloat(getComputedStyle(el).transitionDuration) }));
  assert.equal(fade.pointerEvents, 'none'); assert.ok(fade.seconds <= .3);
  await page.mouse.click(x, y); await page.keyboard.type('Draft during startup fade');
  assert.equal(await composer.inputValue(), 'Draft during startup fade');
  assert.equal(await leaving.count(), 1, 'The real click arrived while the fading splash was still mounted');
  assert.equal(await composer.evaluate((el: Element) => el === document.activeElement), true);
  await page.clock.runFor(300);
  assert.equal(await page.locator('.startup-splash').count(), 0, 'The brief splash is removed after its fade');
});

test('the E is on screen from the first frame and makes one whole turn before the splash fades', async (t: import('node:test').TestContext) => {
  // 10 Nov: the old 5 s loop was cut halfway by the 700 ms introduction, and the logo arrived late.
  for (const reducedMotion of ['no-preference', 'reduce']) {
    const { page } = await starting(t, { reducedMotion });
    const logo = page.locator('.splash-logo');
    assert.equal(await logo.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), true, 'The E is loaded');
    const turn = await logo.evaluate((el: Element) => {
      const timing = el.getAnimations()[0]!.effect!.getComputedTiming();
      return { iterations: timing.iterations, end: Number(timing.endTime) };
    });
    assert.equal(turn.iterations, 1, reducedMotion);
    assert.ok(turn.end <= 940, `${reducedMotion}: the turn ends within the introduction and its fade (${turn.end} ms)`);
  }
});
