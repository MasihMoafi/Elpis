const { test } = require('node:test');
const assert = require('node:assert/strict');
const { captureReview } = require('./controls.cts');
const { fixture } = require('./parity-fixture.cts');
const { files, contextRoutes } = require('./context-files-fixture.cts');
const { assertUiFit } = require('./ui-fit.cts');

test('a disconnected goal save keeps both drafts and recognizes a late confirmation without resending', async (t: import('node:test').TestContext) => {
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  const goal = { objective: 'Review the controls', status: 'active' };
  let writes = 0;
  const f = await fixture({ routes: {
    ...contextRoutes(),
    '/api/threads/chat-a/goal': async (body: unknown) => {
      if (body) { writes++; await held; }
      return { goal };
    },
    '/api/threads/chat-a/session-context': () => ({ files: files(), goal }),
  } });
  t.after(async () => { release(); await f.close(); });
  const page: import('playwright-core').Page = f.page;
  await f.open('chat-a');
  await page.clock.install();
  await f.composer.fill('Unsent message');
  await page.getByRole('button', { name: 'Show side panel' }).click();
  await page.getByRole('button', { name: 'Context', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Side panel' });
  const draft = panel.getByRole('textbox', { name: 'Goal objective' });
  await panel.getByRole('button', { name: 'Edit goal' }).click();
  await draft.fill('Review the keyboard controls');
  const saving = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/chat-a/goal'));
  await draft.press('Control+s');
  await saving;
  assert.equal(await draft.isEditable(), false);
  await page.clock.fastForward(11000);
  await panel.getByRole('alert').waitFor({ timeout: 3500 });
  assert.equal(await draft.isEditable(), true);
  assert.equal(await draft.inputValue(), 'Review the keyboard controls');
  goal.objective = 'Review the keyboard controls';
  await page.clock.fastForward(3500);
  await panel.getByRole('button', { name: 'Done', exact: true }).click({ timeout: 5000 });
  await panel.getByText(goal.objective, { exact: true }).waitFor();
  assert.equal(writes, 1);
  assert.equal(await f.composer.inputValue(), 'Unsent message');
  assert.deepEqual(f.errors, []);
});

for (const colorScheme of ['light', 'dark']) test(`Context goals: set, edit, clear, errors, files and missing intent (${colorScheme})`, async () => {
  let goal: { objective: string; status: string } | null = null;
  let reject = false, content = '# Session intent\n\nKeep this project focused.', mtimeMs = 1;
  const rows = files();
  rows[0] = {
    ...rows[0], name: 'ES.md', path: '/tmp/parity-fixture/ES.md',
    exists: false, included: false, selectable: false, reason: 'Project session intent',
  };
  rows.push({ name: 'Selected skill', path: '/tmp/parity-fixture/skills/selected/SKILL.md', group: 'skills', estimatedTokens: 120, included: true, selectable: false, reason: 'Loaded in this chat' });
  const f = await fixture({ desktop: true, width: 1440, height: 900, colorScheme, routes: { ...contextRoutes(),
    '/api/threads/chat-a/goal': (body: { clear?: boolean; objective: string; status?: string; edit?: { objective: string; expectedObjective: string } } | null) => {
      if (body && reject) return { __http: 409, error: 'Goal changed elsewhere. Retry.' };
      if (body?.clear) { const cleared = !!goal; goal = null; return { cleared }; }
      if (body?.edit && goal) {
        assert.equal(body.edit.expectedObjective, goal.objective);
        goal = { ...goal, objective: body.edit.objective };
      } else if (body?.status && goal) goal = { ...goal, status: body.status };
      else if (body) goal = { objective: body.objective, status: 'active' };
      return { goal };
    },
    '/api/threads/chat-a/session-context': () => ({ goal, files: rows }),
    '/api/threads/chat-b/session-context': () => ({ goal: null, files: [] }),
    '/api/threads/chat-b/goal': () => ({ goal: null }),
    '/api/file': (body: { content: string } | null) => { if (body) { content = body.content; return { mtimeMs: ++mtimeMs }; } return { content, size: content.length, mtimeMs }; },
    '/api/files/dir': () => ({ data: [] }),
  } });
  const panel = f.page.getByRole('region', { name: 'Side panel', exact: true });
  const command = async (value: string) => { await f.composer.fill(value); await f.composer.press('Enter'); };
  try {
    await f.open('chat-a');
    goal = { objective: 'Continue the original work', status: 'blocked' };
    const ledger = f.page.getByRole('dialog', { name: 'Context window usage' });
    await f.page.locator('.composer .context-ring').click();
    await ledger.getByRole('button', { name: 'Resume goal' }).click();
    await ledger.getByRole('button', { name: 'Pause goal' }).waitFor();
    assert.deepEqual(goal, { objective: 'Continue the original work', status: 'active' });
    await f.page.keyboard.press('Escape');
    await command('/context');
    await ledger.getByRole('button', { name: 'Pause goal' }).click();
    await ledger.getByRole('button', { name: 'Resume goal' }).waitFor();
    await f.page.keyboard.press('Escape');
    await f.composer.fill('/go');
    await f.page.getByRole('option', { name: /\/goal/ }).waitFor();
    await command('/goal Finish the parser and verify Persian متن wrapping.');
    await panel.getByText('Finish the parser and verify Persian متن wrapping.', { exact: true }).waitFor();
    assert.equal(f.posts.some((p: { path: string }) => p.path.endsWith('/turns')), false, 'slash goal is not sent as a normal turn');
    await panel.getByText('DURABLE MEMORY', { exact: true }).waitFor();
    assert.equal(await panel.getByText('ES.md', { exact: true }).count(), 0);
    assert.equal(await panel.getByRole('button', { name: 'Create ES.md', exact: true }).count(), 0, 'Elpis owns ES.md creation');
    await panel.getByRole('button', { name: 'Pause goal' }).click();
    await panel.getByRole('button', { name: 'Resume goal' }).waitFor();
    await command('/goal resume');
    await panel.getByRole('button', { name: 'Pause goal' }).waitFor();
    await command('/goal pause');
    await panel.getByRole('button', { name: 'Resume goal' }).click();
    await panel.getByRole('button', { name: 'Pause goal' }).waitFor();
    await panel.getByText('Finish the parser and verify Persian متن wrapping.', { exact: true }).waitFor();
    reject = true; await command('/goal A rejected replacement'); await f.page.getByText('Goal changed elsewhere. Retry.', { exact: true }).waitFor();
    assert.equal(await f.composer.inputValue(), '/goal A rejected replacement', 'a rejected goal keeps the typed condition for retry');
    assert.equal((goal as { objective: string } | null)?.objective, 'Finish the parser and verify Persian متن wrapping.'); reject = false;
    await command('/goal'); await panel.getByRole('button', { name: 'Clear goal', exact: true }).waitFor();
    reject = true; await panel.getByRole('button', { name: 'Clear goal', exact: true }).click(); await panel.getByRole('alert').waitFor();
    assert.ok(goal, 'a rejected Clear keeps the existing goal'); reject = false;
    await panel.getByRole('button', { name: 'Retry context files', exact: true }).click(); await panel.getByRole('alert').waitFor({ state: 'hidden' });
    await assertUiFit(panel, `Context ${colorScheme}`);
    await captureReview(f.page, `goal-${colorScheme}`);
    const edit = panel.getByRole('button', { name: 'Edit goal', exact: true });
    const draft = panel.getByRole('textbox', { name: 'Goal objective' });
    const save = panel.getByRole('button', { name: 'Save', exact: true });
    await f.composer.fill('Unsent message');
    await edit.click();
    assert.equal(await draft.inputValue(), 'Finish the parser and verify Persian متن wrapping.');
    await draft.fill('Discard me');
    await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
    await edit.click();
    assert.equal(await draft.inputValue(), 'Finish the parser and verify Persian متن wrapping.');
    for (const blank of ['   ', '\u200b', ' \u200c\u2066\u2069 ']) {
      await draft.fill(blank);
      assert.equal(await save.isDisabled(), true);
    }
    await draft.fill('Revised متن');
    await draft.press('Enter');
    await draft.pressSequentially('second line');
    const revised = 'Revised متن\nsecond line';
    assert.equal(await draft.inputValue(), revised);
    await assertUiFit(panel, `Edit goal ${colorScheme}`);
    await captureReview(f.page, `edit-goal-${colorScheme}`);
    reject = true;
    await save.click();
    await panel.getByRole('alert').waitFor();
    assert.equal(await draft.inputValue(), revised);
    reject = false;
    await save.click();
    await panel.getByText('Revised متن second line', { exact: true }).waitFor();
    assert.equal(await f.composer.inputValue(), 'Unsent message');
    await edit.click();
    await draft.fill('My local draft');
    goal = { objective: '  Changed outside the panel  ', status: 'paused' };
    await f.page.evaluate(() => window.dispatchEvent(new CustomEvent('elpis:goal-updated', { detail: { threadId: 'chat-a' } })));
    await panel.getByText('Changed outside the panel', { exact: true }).waitFor();
    assert.equal(await draft.inputValue(), 'My local draft');
    assert.equal(await save.isDisabled(), true);
    await panel.getByRole('button', { name: 'Keep my draft' }).click();
    assert.equal(goal.objective, '  Changed outside the panel  ');
    await save.click();
    await panel.getByText('My local draft', { exact: true }).waitFor();
    assert.deepEqual(goal, { objective: 'My local draft', status: 'paused' });
    await f.composer.fill('');
    for (const file of rows.slice(1)) {
      const displayedPath = file.path.replace(/^\/tmp\/parity-fixture\//, '');
      await panel.getByRole('tab', { name: 'Context', exact: true }).click();
      await panel.getByRole('button', { name: `Open ${file.name}`, exact: true }).click();
      await panel.getByRole('article', { name: `Preview of ${displayedPath}`, exact: true }).waitFor();
      await panel.getByRole('button', { name: 'Edit', exact: true }).click();
      await panel.getByRole('textbox', { name: `Contents of ${displayedPath}`, exact: true }).waitFor();
    }
    await panel.getByRole('tab', { name: 'Context', exact: true }).click();
    await panel.getByRole('button', { name: 'Clear goal', exact: true }).click(); await panel.getByText('No goal set.', { exact: true }).waitFor();
    await command('/goal A second goal'); await panel.getByText('A second goal', { exact: true }).waitFor();
    await command('/goal clear'); await panel.getByText('No goal set.', { exact: true }).waitFor();
    await command('/goal Original thread only');
    await edit.click();
    await draft.fill('Private draft for the first thread');
    await f.open('chat-b');
    await command('/goal');
    await panel.getByText('No goal set.', { exact: true }).waitFor();
    assert.equal(await draft.count(), 0);
    assert.equal(await panel.getByText('Original thread only', { exact: true }).count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
