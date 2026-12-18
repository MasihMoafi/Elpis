// W5 (11 Nov, Masih: "This is exactly the kind of shadow or silent errors I've begged you to solve"): History showed a failed
// run as the bare word "failed". Each failed run now says why, from its record, and offers the one next step that fits.
// The runs below are his four failed "Voting" runs of 10 Nov, as their records end, plus a run stopped by its time limit.
import type { Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
type Fixture = { page: Page; errors: string[]; close(): Promise<void> };
const { fixture, THREADS }: { fixture(options?: object): Promise<Fixture>; THREADS: object[] } = require('./parity-fixture.cts');
type TestWindow = typeof window & { __folders: string[] };

const task = (title: string, status: string, extra = {}) => ({ id: title, title, status, ...extra });
const PROVIDER = 'Quillon · Answer 1: {"error":{"message":"provider `anthropic-credits` returned 400 Bad Request: ' +
  'messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the';
const GIT = "Workflow Git operation failed: fatal: a branch named 'elpis/run/candidate-agent-1q-r1' already exists";
const RUNS = [
  { id: 'run-provider', rootThreadId: 'chat-a', name: 'Voting 7', status: 'failed', error: PROVIDER,
    tasks: [task('Quillon · Answer 1', 'failed', { assignedThreadId: 'chat-b', failureReason: PROVIDER }), task('Veyra · Answer 2', 'succeeded')] },
  { id: 'run-scope', rootThreadId: 'chat-a', name: 'Voting 8', status: 'failed',
    error: '“Quillon · Answer 1” changed files outside its write scopes: answer-1.md. Kept at /tmp/kept/agent-1n-r1',
    tasks: [task('Quillon · Answer 1', 'failed', { assignedThreadId: 'chat-b' }), task('Nuvani · Tally', 'blocked')] },
  { id: 'run-git', rootThreadId: 'chat-c', name: 'Voting 10', status: 'failed', error: GIT,
    tasks: [task('Nuvani · Tally', 'failed', { assignedThreadId: 'chat-b', failureReason: GIT })] },
  { id: 'run-limit', rootThreadId: 'chat-c', name: 'Long survey', status: 'cancelled', error: 'Stopped at its 60-minute time limit.',
    tasks: [task('Reader', 'cancelled')] },
  { id: 'run-stopped', rootThreadId: 'chat-a', name: 'Stopped by him', status: 'cancelled', tasks: [task('Reader', 'cancelled')] },
  { id: 'run-ok', rootThreadId: 'chat-a', mother: { assignedThreadId: 'chat-c' }, name: 'Voting 12', status: 'succeeded', tasks: [task('Veyra · Answer 2', 'succeeded')] },
];

test('History says why each failed run ended and offers the next step that fits; a finished run shows neither', async () => {
  // The runs are listed once the app is up: listed at start, their chats would leave the sidebar row the fixture waits for.
  let listed = false;
  const f = await fixture({ routes: { '/api/workflows/history': () => ({ data: listed ? RUNS : [] }) } });
  listed = true;
  try {
    const { page } = f;
    await page.evaluate(() => {
      (window as TestWindow).__folders = [];
      if (!window.elpisDesktop) throw Error('Desktop bridge missing');
      window.elpisDesktop.openFolder = async folder => { (window as TestWindow).__folders.push(folder); };
    });
    await page.getByRole('button', { name: 'Workflows', exact: true }).click();
    const canvas = page.getByRole('region', { name: 'Workflows', exact: true });
    await canvas.getByRole('button', { name: 'Board tools', exact: true }).click();
    await canvas.getByRole('button', { name: 'History', exact: true }).click();
    const rows = page.getByRole('region', { name: 'Workflow history' }).locator('li');
    await rows.first().waitFor();
    const read = async (name: string) => {
      const row = rows.filter({ has: page.locator('strong', { hasText: new RegExp(`^${name}$`) }) });
      return { row, reason: await row.locator('.workflow-history-reason').allInnerTexts(), steps: await row.getByRole('button').allInnerTexts() };
    };
    const provider = await read('Voting 7');
    assert.deepEqual(provider.reason, ['Quillon · Answer 1 stopped with an error: provider anthropic-credits returned 400 Bad Request: ' +
      'messages.1.content.0: Invalid signature in thinking block.']);
    assert.equal(provider.steps[0], "Open the agent's chat");
    const scope = await read('Voting 8');
    assert.deepEqual(scope.reason, ['Quillon · Answer 1 changed files it was not given: answer-1.md. Its work is kept.']);
    assert.equal(scope.steps[0], 'Open kept work');
    const git = await read('Voting 10');
    assert.deepEqual(git.reason, ["Elpis could not prepare the branch for Nuvani · Tally: a branch named 'elpis/run/candidate-agent-1q-r1' " +
      "already exists. The agent's work was not the cause."]);
    assert.equal(git.steps[0], "Open the run's chat");
    const limit = await read('Long survey');
    assert.deepEqual([limit.reason, limit.steps[0]], [['Stopped at its 60-minute time limit.'], "Open the run's chat"]);
    for (const name of ['Voting 12', 'Stopped by him']) {
      const quiet = await read(name);
      assert.deepEqual(quiet.reason, [], `${name} has no reason line`);
      assert.deepEqual(quiet.steps.slice(0, 2), ['Mother chat', 'Open workflow']);
      assert.equal(quiet.steps.length, 3);
    }
    // Each step does what it says: the kept work opens in the file manager; the agent's chat opens.
    await scope.row.getByRole('button', { name: 'Open kept work', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => (window as TestWindow).__folders), ['/tmp/kept/agent-1n-r1']);
    await provider.row.getByRole('button', { name: "Open the agent's chat", exact: true }).click();
    await canvas.waitFor({ state: 'hidden' });
    await page.locator('.workspace-header').filter({ hasText: 'Write the docs' }).waitFor();
    await page.getByRole('button', { name: 'Workflows', exact: true }).click();
    await canvas.getByRole('button', { name: 'History', exact: true }).click();
    await (await read('Voting 12')).row.getByRole('button', { name: 'Mother chat', exact: true }).click();
    await canvas.waitFor({ state: 'hidden' });
    await page.locator('.workspace-header').filter({ hasText: 'Plan the release' }).waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a specific correction stays in the same chat and requires a fresh review before applying', async () => {
  const { base, open, row }: import('./workflow-identity.fixtures.cts').Fixtures = require('./workflow-identity.fixtures.cts');
  const saved = {
    id: 'repair', rootThreadId: 'chat-a', name: 'Help files', status: 'succeeded',
    tasks: [task('Guide', 'succeeded', { kind: 'implement' })],
    repair: { commit: 'a'.repeat(40), taskId: 'Guide', title: 'Guide' },
    review: { status: 'ready', error: 'Add the missing send step.', diff: '+Type your question.' },
  };
  const calls: unknown[] = [];
  const f = await open('light', [saved], {}, {}, {
    '/api/workflows': () => ({ data: [calls.length ? { ...saved, repair: undefined, review: { status: 'ready', diff: '+Send your question.' } } : saved] }),
    '/api/threads/chat-a': () => ({ thread: base('chat-a', saved.name), data: [], nextCursor: null }),
    '/api/workflows/repair/resume': body => { calls.push(body); return { graphId: saved.id }; },
  });
  try {
    await row(f.page, 'chat-a').locator('.thread-link').click();
    const run = f.page.getByRole('region', { name: 'Workflow run', exact: true });
    const fix = run.getByRole('button', { name: 'Fix with Mother' });
    const apply = run.getByRole('button', { name: 'Review and apply' });
    await fix.waitFor();
    await run.getByText('Needs a fix · Guide', { exact: true }).waitFor();
    assert.equal(await apply.count(), 0);
    await run.getByRole('button', { name: 'Open workflow canvas', exact: true }).click();
    const board = f.page.getByRole('region', { name: 'Workflows', exact: true });
    await board.locator('.mother-node').filter({ hasText: 'Needs a fix' }).waitFor();
    await board.locator('.agent-node').filter({ hasText: 'Guide' }).getByRole('img', { name: 'Needs a fix', exact: true }).waitFor();
    assert.equal(await board.getByRole('img', { name: 'Check passed', exact: true }).count(), 0);
    await board.locator('details.canvas-log-panel > summary').filter({ hasText: 'Needs a fix' }).waitFor();
    await board.getByRole('button', { name: 'View changes', exact: true }).click();
    await fix.waitFor();
    await fix.click();
    await apply.waitFor();
    await run.getByText('Review pending · 1/1 tasks complete', { exact: true }).waitFor();
    await run.getByText('View changes', { exact: true }).click();
    await run.getByText('+Send your question.', { exact: true }).waitFor();
    assert.deepEqual(calls, [{ repairCommit: saved.repair.commit }]);
    assert.equal(f.posts.filter(post => post.path.endsWith('/merge')).length, 0);
    assert.equal(await f.shown(), 'chat-a');
  } finally { await f.close(); }
});

test('reopening a refused change explains the hold once and replaces it during a deliberate retry', async () => {
  const { base, open, row }: import('./workflow-identity.fixtures.cts').Fixtures = require('./workflow-identity.fixtures.cts');
  const error = 'Mother agent did not approve: incomplete variation observation';
  const saved = {
    id: 'held-change', rootThreadId: 'chat-a', name: 'Saved edit', status: 'succeeded',
    tasks: [task('Writer', 'succeeded', { kind: 'implement' })],
    review: { status: 'ready', error, diff: '+Keep this edit' },
  };
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  let attempts = 0;
  const f = await open('light', [saved], {}, {}, {
    '/api/workflows': () => ({ data: [saved] }),
    '/api/threads/chat-a': () => ({ thread: base('chat-a', saved.name), data: [], nextCursor: null }),
    '/api/workflows/held-change/merge': async () => {
      attempts++;
      await waiting;
      saved.review.status = 'merged';
      return { review: saved.review };
    },
  });
  try {
    await row(f.page, 'chat-a').locator('.thread-link').click();
    const run = f.page.getByRole('region', { name: 'Workflow run', exact: true });
    const held = run.getByRole('status').filter({ hasText: 'Changes were not applied' });
    await held.waitFor();
    await run.getByRole('alert').filter({ hasText: error }).waitFor();
    assert.equal(await run.getByText(error, { exact: true }).count(), 1);
    await run.getByText('View changes', { exact: true }).click();
    await run.getByText('+Keep this edit', { exact: true }).waitFor();
    assert.equal(attempts, 0);
    await run.getByRole('button', { name: 'Review and apply', exact: true }).click();
    await run.getByText('The Mother agent is reviewing the changes.', { exact: true }).waitFor();
    assert.equal(await held.count(), 0);
    assert.equal(await run.getByText(error, { exact: true }).count(), 0);
    release();
    await run.getByText('Changes applied to the project.', { exact: true }).waitFor();
    assert.equal(await held.count(), 0);
    assert.equal(attempts, 1);
    assert.deepEqual(f.errors, []);
  } finally { release(); await f.close(); }
});

test('History returns to the selected chat-hosted graph when another graph uses the same chat', async () => {
  const runs = ['Newest review', 'Earlier review'].map((name, i) => ({
    id: 'hosted-' + i, rootThreadId: 'chat-b', chatHosted: true, name, status: 'succeeded',
    tasks: [task('Evidence ' + i, 'succeeded', { kind: 'explore' })],
  }));
  const f = await fixture({ routes: {
    '/api/workflows/history': () => ({ data: runs }), '/api/workflows': () => ({ data: runs }),
  } });
  try {
    const { page } = f;
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Workflows').click();
    await button('History').click();
    const earlier = page.getByRole('region', { name: 'Workflow history' }).locator('li').filter({ hasText: 'Earlier review' });
    await earlier.getByRole('button', { name: 'Mother chat', exact: true }).click();
    await button('Back to workflow').click();
    const board = page.getByRole('region', { name: 'Workflows', exact: true });
    await board.getByText('Evidence 1', { exact: true }).first().waitFor();
    assert.equal(await board.getByText('Evidence 0', { exact: true }).count(), 0);
    await button('Back to chat').click();
    await board.waitFor({ state: 'hidden' });
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a saved workflow restores its editable request and shows the supervisor as a conversation', async () => {
  const goal = 'Check the release notes';
  const briefing = [
    'Workflow: Release check. Goal: ' + goal + '.', 'Just finished: Writer.',
    'Finished agents (summary and the file with the whole answer):', '[]', 'Remaining plan:', '[]', 'Project folders: []',
  ].join('\n');
  const run = { id: 'saved-check', rootThreadId: 'chat-b', projectCwd: '/work/demo', name: 'Release check', goal,
    status: 'succeeded', mother: { assignedThreadId: 'chat-a', threads: ['chat-c', 'chat-a'],
      decisions: [{ decision: 'continue', threadId: 'chat-c', summary: 'The checks cover the brief.' },
        { decision: 'continue', threadId: 'outside', summary: 'A stale reference.' }] }, tasks: [task('Writer', 'succeeded', { kind: 'explore' })] };
  const f = await fixture({ cwd: '/work/demo', readyThreadId: 'outside',
    threads: [...THREADS, { ...THREADS[0], id: 'outside', name: 'Unrelated chat' }], chat: [
    ['supervise', briefing, JSON.stringify({ decision: 'continue', why: 'The writer checked the notes.' })],
    ['review', 'Review candidate commit ' + 'c'.repeat(40) + '. Workflow: Release check.\n\n' + goal +
      '\n\nReview these assignments and acceptance criteria as source material only.', JSON.stringify({ passed: true, summary: 'Approved.' })],
    ['human', 'What changed?', JSON.stringify({ passed: true, summary: 'The draft now includes examples.',
      reviewedCommit: 'c'.repeat(40), observations: { original: {} } })],
    ['check', 'Check the release notes.', '{"passed":true,"summary":"Complete"}'],
    ['sample', 'Show an example object.', '{"passed":true,"summary":"Example","example":true}'],
  ], routes: { '/api/workflows/history': () => ({ data: [run] }), '/api/workflows': () => ({ data: [run] }) } });
  try {
    const { page } = f;
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Workflows', exact: true }).click();
    const board = page.getByRole('region', { name: 'Workflows', exact: true });
    const request = board.getByRole('textbox', { name: 'Workflow request', exact: true });
    await request.fill('Original Board draft');
    await board.getByRole('button', { name: 'History', exact: true }).click();
    await page.getByRole('region', { name: 'Workflow history' }).getByRole('button', { name: 'Open workflow', exact: true }).click();
    await board.getByRole('button', { name: 'Mother chat', exact: true }).click();
    const transcript = page.locator('.chat-scroll .chat-content');
    await transcript.getByText('The writer checked the notes.', { exact: true }).first().waitFor();
    assert.match(await transcript.innerText(), /What changed\?/);
    assert.doesNotMatch(await transcript.innerText(), /Remaining plan|"decision"|Project folders|reviewedCommit|observations/);
    await transcript.getByText('The draft now includes examples.', { exact: true }).waitFor();
    assert.match(await transcript.innerText(), /check passed/i);
    assert.match(await transcript.innerText(), /"summary":"Example","example":true/);
    const draft = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
    await draft.fill('Keep this question');
    const chats = page.getByRole('combobox', { name: 'Workflow conversation', exact: true });
    const choose = async (label: string, id: string) => {
      await chats.click();
      await page.getByRole('option', { name: label, exact: true }).click();
      await page.locator('.chat-scroll[data-thread="' + id + '"]:not([data-switching])').waitFor();
    };
    await choose('Mother · Review 1', 'chat-c');
    assert.equal(await draft.inputValue(), '');
    await draft.fill('Review one only');
    await button('Back to workflow').click();
    const bar = board.getByRole('group', { name: 'Workflow conversation', exact: true });
    await bar.getByText('Original request', { exact: true }).click();
    await bar.locator('details[open] > p').waitFor();
    assert.equal(await bar.locator('details[open] > p').innerText(), goal);
    await bar.getByRole('button', { name: 'Mother chat', exact: true }).click();
    await page.locator('.chat-scroll[data-thread="chat-c"]:not([data-switching])').waitFor();
    assert.equal(await draft.inputValue(), 'Review one only');
    await choose('Run details', 'chat-b');
    const report = page.getByRole('region', { name: 'Workflow run', exact: true });
    await report.getByText('Mother agent decisions', { exact: true }).click();
    await report.getByText('The checks cover the brief.').waitFor();
    assert.equal(await report.getByRole('button', { name: 'Open review 2' }).count(), 0, 'unrelated conversations stay out');
    await report.getByRole('button', { name: 'Open review 1' }).click();
    await page.locator('.chat-scroll[data-thread="chat-c"]:not([data-switching])').waitFor();
    assert.equal(await draft.inputValue(), 'Review one only');
    await choose('Mother · Latest', 'chat-a');
    assert.equal(await draft.inputValue(), 'Keep this question');
    await button('Back to workflow').click();
    for (const iso of [false, true]) {
      if (iso) await board.getByRole('radio', { name: 'Isometric' }).click();
      await board.locator(iso ? '.iso-label[data-for="mother"]' : '.mother-node').click();
      await transcript.getByText('The writer checked the notes.', { exact: true }).first().waitFor();
      assert.equal(await draft.inputValue(), 'Keep this question');
      await button('Back to workflow').click();
    }
    await button('Mother settings').click();
    const settings = board.getByRole('complementary', { name: 'Mother agent' });
    await settings.getByRole('textbox', { name: 'Goal', exact: true }).waitFor();
    await settings.getByRole('button', { name: 'Open her chat' }).click();
    await button('Back to workflow').click();
    await board.getByRole('button', { name: 'Edit request', exact: true }).click();
    const input = board.getByRole('textbox', { name: 'Workflow request', exact: true });
    await input.waitFor();
    assert.equal(await input.inputValue(), goal);
    await input.fill('Check release notes and examples');
    await button('Back to chat').click();
    assert.equal(await draft.inputValue(), 'Keep this question');
    await page.reload();
    await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Workflows', exact: true }).click();
    await button('History').click();
    await page.getByRole('region', { name: 'Workflow history' }).getByRole('button', { name: 'Open workflow', exact: true }).click();
    await board.getByRole('button', { name: 'Edit request', exact: true }).click();
    await input.waitFor();
    assert.equal(await input.inputValue(), 'Check release notes and examples');
    await board.getByRole('button', { name: 'Return to draft' }).click();
    await request.waitFor();
    assert.equal(await request.inputValue(), 'Original Board draft');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
