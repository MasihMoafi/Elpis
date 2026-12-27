import type { Page } from "playwright-core";
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture }: typeof import('./parity-fixture.cts') = require('./parity-fixture.cts');

test('later replies leave questions visible in history without expanding the work log', async () => {
  const title = 'Which experiment should we keep?';
  const f = await fixture({ chat: [
    ['t1', 'Prepare a comparison.', 'The comparison is ready.', [
      { type: 'agentMessage', id: 'progress', phase: 'commentary', text: 'Checking the archive.' },
      { type: 'agentMessage', id: 'ask', delivery: 'async', phase: 'final_answer',
        text: title, questions: [{ title, options: null }] },
    ]],
    ['t2', 'Keep the first one.', 'I kept the first experiment.'],
  ] });
  try {
    await f.open('chat-a');
    const history = (f.page as unknown as Page).locator('.chat-content');
    await history.getByText('I kept the first experiment.', { exact: true }).waitFor();
    await history.getByText(title, { exact: true }).waitFor();
    const card = (f.page as unknown as Page).locator('.async-questions');
    await card.getByRole('textbox', { name: `Answer: ${title}` }).fill('Both');
    assert.equal(await history.getByText(title, { exact: true }).count(), 1);
    assert.equal(await card.getByRole('textbox', { name: `Answer: ${title}` }).inputValue(), 'Both');
    assert.equal(await history.getByText('Checking the archive.', { exact: true }).isVisible(), false);
    assert.equal(await history.locator('.worked-for[open]').count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
