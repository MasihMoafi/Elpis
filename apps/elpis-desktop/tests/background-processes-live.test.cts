const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture }: typeof import('./parity-fixture.cts') = require('./parity-fixture.cts');

test('an open process list drops each finished job before the next poll and keeps the other command visible', async () => {
  const commands = ['build', 'watch'].map(id => ({
    id, command: `run ${id}`, type: 'commandExecution', status: 'inProgress', cwd: '/work',
  }));
  let jobs = commands.map(({ id, command, cwd }) => ({ itemId: id, processId: id, command, cwd }));
  const f = await fixture({
    running: true, chat: [['t4', 'Build and watch', 'Running both.', commands]],
    routes: { '/api/threads/chat-a/background-processes': () => ({ data: jobs, nextCursor: null }) },
  });
  try {
    await f.open('chat-a');
    const panel = '.background-processes';
    await f.page.locator(`${panel} > summary`).click();
    const rows = () => f.page.evaluate(() => Array.from(document.querySelectorAll('.background-processes code'), row => row.textContent));
    await f.page.locator(`${panel} code`).first().waitFor();
    assert.deepEqual(await rows(), ['run build', 'run watch']);
    const finish = (id: string, exitCode: number) => {
      jobs = jobs.filter(job => job.itemId !== id);
      f.emit('message', { method: 'item/completed', params: {
        threadId: 'chat-a', turnId: 't4',
        item: { ...commands.find(command => command.id === id), status: exitCode ? 'failed' : 'completed', exitCode },
      } });
    };
    finish('build', 0);
    await f.page.locator(`${panel} > summary[aria-label="1 background process running"]`).waitFor({ timeout: 3000 });
    assert.deepEqual(await rows(), ['run watch']);
    finish('watch', 1);
    await f.page.locator(panel).waitFor({ state: 'detached', timeout: 3000 });
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
