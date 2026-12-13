const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, THREADS, PNG } = require('./parity-fixture.cts');

for (const colorScheme of ['light']) test(`Enter immediately shows the message and preserves an identical next draft (${colorScheme})`, async () => {
  const { promise: waiting, resolve: acknowledge } = Promise.withResolvers<void>();
  const f = await fixture({ colorScheme, routes: { '/api/threads/chat-a/turns': async () => {
    await waiting;
    return { turn: { id: 't-new' } };
  } } });
  try {
    await f.open('chat-a');
    const text = 'Show that Enter sent this.';
    await f.page.locator('.chat-scroll').evaluate((node: HTMLElement) => { node.scrollTop = 0; node.dispatchEvent(new Event('scroll')); });
    await f.composer.fill(text);
    await f.composer.press('Enter');
    await f.page.waitForTimeout(200);
    assert.equal(await f.composer.inputValue(), '', 'composer clears before acknowledgement');
    const sent = f.page.locator('.message.user').filter({ hasText: text });
    assert.equal(await sent.count(), 1, 'the submitted bubble appears before acknowledgement');
    assert.ok(await sent.isVisible());
    const box = await sent.boundingBox(), viewport = await f.page.locator('.chat-scroll').boundingBox();
    assert.ok(box.y >= viewport.y && box.y + box.height <= viewport.y + viewport.height, 'sending brings the bubble into view');
    await f.composer.fill(text);
    acknowledge();
    await f.page.waitForTimeout(300);
    assert.equal(await f.composer.inputValue(), text, 'acknowledgement keeps the next draft');
    assert.deepEqual(f.errors, []);
  } finally { acknowledge(); await f.close(); }
});

test('a refused send restores the draft and removes the unacknowledged bubble', async () => {
  const { promise: waiting, resolve: acknowledge } = Promise.withResolvers<void>();
  const f = await fixture({ routes: { '/api/threads/chat-a/turns': async () => { await waiting; return {}; } } });
  try {
    await f.open('chat-a');
    const text = 'Keep this if sending fails.';
    await f.composer.fill(text);
    await f.composer.press('Enter');
    await f.page.waitForTimeout(200);
    assert.equal(await f.page.locator('.message.user').filter({ hasText: text }).count(), 1);
    acknowledge();
    await f.page.getByRole('alert').filter({ hasText: 'did not acknowledge' }).waitFor();
    assert.equal(await f.composer.inputValue(), text);
    assert.equal(await f.page.locator('.message.user').filter({ hasText: text }).count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { acknowledge(); await f.close(); }
});

const { captureReview } = require('./controls.cts');

for (const scenario of ['creating', 'existing', 'refused', 'newer draft']) {
  test(`reopening after switching during send preserves only unsent work (${scenario})`, async () => {
    const fresh = scenario === 'creating' || scenario === 'refused';
    const refused = scenario === 'refused' || scenario === 'newer draft';
    const prompt = 'Sent exactly once', next = 'Only my new edits';
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const { promise: started, resolve: sending } = Promise.withResolvers<void>();
    let created = !fresh;
    const f = await fixture({ readyThreadId: 'chat-b', routes: {
      '/api/threads': async (body: unknown) => {
        if (!body) return { data: created ? THREADS : THREADS.slice(1), nextCursor: null };
        sending(); await held; created = true;
        return { thread: THREADS[0] };
      },
      '/api/threads/chat-a/turns': async () => {
        sending(); await held;
        return refused ? { __http: 503, error: 'Test refusal' } : { turn: { id: 'sent-once' } };
      },
    } });
    try {
      if (!fresh) await f.open('chat-a');
      const image = f.page.getByRole('button', { name: 'Remove draft.png', exact: true });
      if (fresh) {
        await f.page.locator('input[aria-label="Choose files"]').setInputFiles({
          name: 'draft.png', mimeType: 'image/png', buffer: PNG,
        });
        await image.waitFor();
      }
      await f.composer.fill(prompt);
      const acknowledged = f.page.waitForResponse('**/api/threads/chat-a/turns');
      await f.composer.press('Enter');
      await started;
      if (scenario === 'newer draft') await f.composer.fill(next);
      await f.open('chat-b');
      await f.composer.fill('Other chat draft');
      if (!refused) {
        const imageUrl = fresh ? 'data:image/png;base64,' + PNG.toString('base64') : undefined;
        f.turns.push(['sent-once', prompt, 'Acknowledged.', [], null, imageUrl]);
      }
      release();
      await acknowledged;
      assert.equal(await f.composer.inputValue(), 'Other chat draft');
      for (let visit = 0; visit < 2; visit++) {
        await f.open('chat-a');
        if (refused) await f.page.getByText('Test refusal', { exact: true }).waitFor();
        const bubbles = f.page.locator('.message.user').filter({ hasText: prompt });
        if (!visit) await captureReview(f.page, 'reopen-' + scenario.replace(' ', '-'));
        assert.equal(await image.count(), fresh && refused ? 1 : 0);
        assert.equal(await bubbles.count(), refused ? 0 : 1);
        assert.equal(await f.composer.inputValue(), !refused ? '' : fresh ? prompt : next);
        const recover = f.page.getByText('Recover unsent message', { exact: true });
        assert.equal(await recover.count(), scenario === 'newer draft' ? 1 : 0);
        if (!visit && scenario === 'newer draft') {
          await recover.click();
          await f.page.locator('pre').filter({ hasText: prompt }).waitFor();
        }
        await f.open('chat-b');
        assert.equal(await f.composer.inputValue(), 'Other chat draft');
      }
      const sends = f.posts.filter((post: { path: string }) => /\/(turns|steer)$/.test(post.path));
      assert.equal(sends.length, 1);
      if (fresh) assert.equal(sends[0].body.attachments[0].name, 'draft.png');
      assert.deepEqual(f.errors, []);
    } finally { release(); await f.close(); }
  });
}
