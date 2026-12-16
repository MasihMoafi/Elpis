const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');

test('a long live reply advances in stages and stays pinned through rapid tool updates', async () => {
  const f = await fixture({ height: 680 });
  try {
    await f.open('chat-a');
    const send = (method: string, value: object) =>
      f.emit('message', { method, params: { threadId: 'chat-a', turnId: 'stream', ...value } });
    send('turn/started', { turn: { id: 'stream' } });
    const reply = { id: 'story', type: 'agentMessage', text: 'Start here.', status: 'inProgress' };
    send('item/started', { item: reply });
    const turn = f.page.locator('section.turn[data-working]');
    const body = turn.locator('.message.agent .message-body').first();
    await body.waitFor();
    await body.evaluate((node: HTMLElement) => {
      const lengths = new Set<number>();
      const observer = new MutationObserver(() => {
        const text = node.textContent ?? '';
        lengths.add(text.length);
        node.dataset.samples = String(lengths.size);
        if (text.endsWith('End here.')) observer.disconnect();
      });
      observer.observe(node, { childList: true, characterData: true, subtree: true });
    });
    const delta = ' The road curves along the river.'.repeat(180) + ' End here.';
    send('item/agentMessage/delta', { itemId: reply.id, delta });
    await body.getByText(/End here\./).waitFor();
    const samples = Number(await body.getAttribute('data-samples'));
    assert.ok(samples > 1 && samples <= 12, `expected a short sequence of visible updates, saw ${samples}`);
    const text = reply.text + delta;
    send('item/completed', { item: { ...reply, text, status: 'completed' } });
    const tool = { id: 'list', type: 'commandExecution', command: 'list files', status: 'inProgress' };
    send('item/started', { item: tool });
    const summary = turn.locator('.activity-group > summary');
    await summary.waitFor();
    for (let i = 0; i < 20; i++) send('item/commandExecution/outputDelta', { itemId: tool.id, delta: 'file ' + i + '\n' });
    send('item/completed', { item: { ...tool, status: 'completed', exitCode: 0 } });
    await summary.getByText(/ran a command/i).waitFor();
    assert.equal(await body.textContent(), text);
    assert.ok(await summary.evaluate((node: HTMLElement) => {
      const pane = node.closest('.chat-scroll')!;
      return pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 2;
    }), 'the finished tool stays in view at the end of the reply');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
