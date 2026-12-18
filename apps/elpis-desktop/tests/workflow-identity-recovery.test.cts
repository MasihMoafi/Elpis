import type { Locator } from './playwright-types.mts';
const { test } = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { chooseTheme } = require('./controls.cts');
const { base, open, row, eventually, shot }: import("./workflow-identity.fixtures.cts").Fixtures = require("./workflow-identity.fixtures.cts");

test('saved workflow board folds checker chats into their agent while retaining real helpers', async () => {
  const saved = { id: 'checks-run', rootThreadId: 'chat-a', name: 'Checks', status: 'succeeded', tasks: [
    { id: 'writer', title: 'Writer', kind: 'implement', assignedThreadId: 'writer-chat', status: 'succeeded' },
    { id: 'writer-check', title: 'Check: Writer', kind: 'verify', assignedThreadId: 'check-chat', status: 'succeeded', dependsOn: ['writer'] },
  ] };
  const children = [
    { ...base('writer-chat', 'Writer'), parentThreadId: 'chat-a' },
    { ...base('check-chat', 'Check: Writer'), parentThreadId: 'chat-a' },
    { ...base('helper-chat', 'Real helper'), parentThreadId: 'writer-chat' },
    { ...base('old-session', ''), parentThreadId: 'writer-chat' },
  ];
  const f = await open('light', [saved], {}, {}, {
    '/api/workflows': () => ({ data: [saved] }),
    '/api/threads': (_body, url) => ({ data: url.searchParams.has('ancestorThreadId') ? children : [base('chat-a', saved.name), ...children], nextCursor: null }),
    '/api/threads/chat-a': () => ({ thread: base('chat-a', saved.name), data: [], nextCursor: null }),
  });
  try {
    await row(f.page, 'chat-a').locator('.thread-link').click();
    await f.page.getByRole('button', { name: 'Open workflow canvas', exact: true }).click();
    const board = f.page.getByRole('application', { name: 'Workflow board' });
    await board.locator('.react-flow__node[data-id="live:helper-chat"]').waitFor();
    assert.equal(await board.locator('.react-flow__node[data-id="writer"]').count(), 1);
    assert.equal(await board.locator('.react-flow__node[data-id="live:check-chat"]').count(), 0);
    assert.equal(await board.locator('.react-flow__node[data-id="live:old-session"]').count(), 0, 'idle anonymous chats are not waiting tasks');
    await eventually(async () => assert.match(await board.locator('.mother-node').innerText(), /finished/));
  } finally { await f.close(); }
});

for (const stage of ['first', 'next']) test(`saved Board opens the ${stage} agent when both stages reuse task and check IDs`, async () => {
  const tasks = (title: string, chat: string, status: string) => [
    { id: 'writer', title, assignedThreadId: chat, status },
    { id: 'writer-check', title: 'Check ' + title, kind: 'verify', dependsOn: ['writer'], status },
    { id: 'submit', title: 'Submit ' + title, dependsOn: ['writer-check'], status },
  ];
  const saved = { id: 'shared-run', rootThreadId: 'chat-a', name: 'Two stages', status: 'succeeded',
    tasks: tasks('Draft', 'draft-chat', 'succeeded'),
    next: { threadId: 'next-root', graphId: 'next-run', status: 'blocked', reported: true,
      tasks: tasks('Revision', 'revision-chat', 'blocked') } };
  const root = base('chat-a', saved.name);
  const children = [base('draft-chat', 'Draft agent'), base('revision-chat', 'Revision agent')];
  const history = (id: string, text: string) => ({
    thread: children.find(child => child.id === id), nextCursor: null,
    data: [{ turnId: 'turn', item: { id: 'report', type: 'agentMessage', text } }],
  });
  const f = await open('light', [saved], {}, {}, {
    '/api/workflows': () => ({ data: [saved] }),
    '/api/threads': (_body, url) => ({ data: url.searchParams.has('ancestorThreadId') ? children : [root, ...children], nextCursor: null }),
    '/api/threads/chat-a': () => ({ thread: root, data: [], nextCursor: null }),
    '/api/workflows/shared-run/nodes/writer/output': () => ({}),
    '/api/workflows/next-run/nodes/writer/output': () => ({ did: 'Reviewed the draft', report: null, outputs: [], check: null }),
    '/api/threads/draft-chat': () => history('draft-chat', 'Original draft report'),
    '/api/threads/revision-chat': () => history('revision-chat', 'Revised draft report'),
    '/api/threads/revision-chat/resume': () => ({ thread: children[1], activeTurnId: null }),
  });
  try {
    const { page } = f;
    await row(page, 'chat-a').locator('.thread-link').click();
    await page.getByRole('button', { name: 'Open workflow canvas', exact: true }).click();
    const board = page.getByRole('application', { name: 'Workflow board' });
    const node = (name: string) => board.locator(`.react-flow__node:has(.agent-node-title[title="${name}"])`);
    await board.locator('.agent-node-title').filter({ hasText: /^Revision$/ }).waitFor();
    assert.equal(await board.locator('[data-kind="mother"]').count(), 1);
    assert.equal(await board.locator('.agent-node[data-kind="agent"]').count(), 4);
    const expectedWires: string[] = [];
    for (const [title, status] of [['Draft', 'succeeded'], ['Revision', 'blocked']] as const) {
      const writer = node(title);
      assert.equal(await writer.locator('.agent-node').getAttribute('data-status'), status);
      const from = await writer.getAttribute('data-id'), to = await node('Submit ' + title).getAttribute('data-id');
      expectedWires.push(`${from}->${to}`);
    }
    await eventually(async () => {
      const visible = await board.locator('.react-flow__edge:not(.canvas-edge-mother)').evaluateAll(edges =>
        edges.filter(edge => edge.querySelector('path.react-flow__edge-path')?.getAttribute('d')).map(edge => edge.getAttribute('data-id')));
      assert.deepEqual(visible.sort(), expectedWires.slice().sort(), 'Each stage needs its own visible dependency and no cross-stage wire');
    });
    const selected = stage === 'first' ? 'Draft' : 'Revision';
    await node(selected).locator('.agent-node-title').click();
    const inspector = page.getByRole('complementary', { name: 'Selected agent', exact: true });
    const report = stage === 'first' ? 'This agent’s report is unavailable.' : 'Reviewed the draft';
    await inspector.getByText(report, { exact: true }).waitFor();
    await inspector.getByRole('button', { name: 'Open its chat', exact: true }).click();
    await board.waitFor({ state: 'hidden' });
    await page.getByText(stage === 'first' ? 'Original draft report' : 'Revised draft report', { exact: true }).first().waitFor();
    assert.equal(f.posts.some(post => /^\/api\/workflows\/(?:run|[^/]+\/resume)$/.test(post.path)), false);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a resumed earlier second-stage chat updates its saved Board node and returns to blocked when idle', async () => {
  const saved = {
    id: 'later-run', rootThreadId: 'chat-a', name: 'Later stage', status: 'succeeded',
    tasks: [{ id: 'write', title: 'Write', status: 'succeeded' }],
    next: {
      status: 'blocked', threadId: 'next-root', reported: true,
      tasks: [{
        id: 'inspect', title: 'Inspect', assignedThreadId: 'latest-chat', status: 'blocked',
        threads: ['earlier-chat', 'latest-chat'],
      }],
    },
  };
  let active = true;
  const root = base('chat-a', saved.name);
  const latest = { ...base('latest-chat', 'Latest attempt'), parentThreadId: 'next-root' };
  const earlier = () => ({ ...base('earlier-chat', 'Earlier attempt', active), parentThreadId: 'next-root' });
  const f = await open('light', [saved], {}, {}, {
    '/api/workflows': () => ({ data: [saved] }),
    '/api/threads': (_body, url) => ({
      data: url.searchParams.has('ancestorThreadId') ? [latest, earlier()] : [root, latest], nextCursor: null,
    }),
    '/api/threads/chat-a': () => ({ thread: root, data: [], nextCursor: null }),
    '/api/threads/earlier-chat': () => ({ thread: earlier(), data: [], nextCursor: null }),
    '/api/threads/latest-chat': () => ({ thread: latest, data: [], nextCursor: null }),
  });
  try {
    const { page } = f;
    await row(page, 'chat-a').locator('.thread-link').click();
    await page.getByRole('button', { name: 'Open workflow canvas', exact: true }).click();
    const board = page.getByRole('region', { name: 'Workflows', exact: true });
    const node = board.locator('.react-flow__node[data-id="inspect"] .agent-node');
    await eventually(async () => assert.equal(await node.getAttribute('data-status'), 'running'));
    await board.getByText('Live team · 1 working · 1 total', { exact: true }).waitFor();
    assert.equal(await board.locator('.react-flow__node[data-id="live:earlier-chat"]').count(), 0);
    active = false;
    await board.getByRole('button', { name: 'Refresh live progress', exact: true }).click();
    await eventually(async () => assert.equal(await node.getAttribute('data-status'), 'blocked'));
    await board.getByText('Live team · 0 working · 1 total', { exact: true }).waitFor();
    assert.equal(f.posts.some(post => /^\/api\/workflows\/(?:run|[^/]+\/resume)$/.test(post.path)), false);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('duplicating an editable Board leaves its running chat with the original workflow', async () => {
  const saved = {
    id: 'run-0', rootThreadId: 'chat-a', name: 'Fix a bug', status: 'failed',
    tasks: [{ id: 'writer', title: 'Build', assignedThreadId: 'active-writer', status: 'failed' }],
  };
  const writer = { ...base('active-writer', 'Build', true), parentThreadId: 'chat-a' };
  const root = base('chat-a', saved.name);
  const f = await open('light', [saved], {}, {}, {
    '/api/workflows': () => ({ data: [saved] }),
    '/api/threads': (_body, url) => ({
      data: url.searchParams.has('ancestorThreadId') ? [writer] : [root, writer], nextCursor: null,
    }),
    '/api/threads/chat-a': () => ({ thread: root, data: [], nextCursor: null }),
    '/api/threads/active-writer': () => ({ thread: writer, data: [], nextCursor: null }),
  });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    await page.getByRole('radio', { name: 'Board', exact: true }).click();
    const board = page.getByRole('region', { name: 'Workflows', exact: true });
    // A linked run opens with the editor expanded. Its header has no compact-prompt toggle.
    await board.getByRole('form', { name: 'New workflow', exact: true }).waitFor();
    const node = board.locator('.react-flow__node[data-id="writer"] .agent-node');
    await eventually(async () => assert.equal(await node.getAttribute('data-status'), 'running'));
    await board.getByRole('button', { name: 'Duplicate workflow', exact: true }).click();
    await eventually(async () => assert.equal(await node.getAttribute('data-status'), 'idle'));
    assert.equal(await node.locator('.agent-node-title').innerText(), 'Build');
    assert.equal(f.posts.some(post => post.path.endsWith('/cancel') || post.path === '/api/workflows/run'), false);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('workflow chat recovers from a failed read and stops polling once the run succeeds', async () => {
  const run = { id: 'recover-read', rootThreadId: 'chat-a', name: 'Saved run', status: 'running', tasks: [] };
  let reads = 0;
  const f = await open('light', [run], {}, {}, {
    '/api/workflows': (_body, url) => {
      if (url.searchParams.get('threadId') !== run.rootThreadId) return { data: [run] };
      reads++;
      return reads === 1 ? { __http: 503, error: 'Workflow history temporarily unavailable' }
        : { data: [{ ...run, status: 'succeeded', tasks: [{ id: 'final', title: 'Final check', status: 'succeeded' }] }] };
    },
  });
  try {
    await row(f.page, 'chat-a').locator('.thread-link').click();
    const summary = f.page.getByRole('region', { name: 'Workflow run', exact: true });
    await summary.getByRole('alert').filter({ hasText: 'temporarily unavailable' }).waitFor();
    await summary.getByText('succeeded · 1/1 tasks complete', { exact: true }).waitFor({ timeout: 12000 });
    assert.equal(await summary.getByRole('alert').count(), 0);
    const settled = reads;
    await new Promise(resolve => setTimeout(resolve, 5500));
    assert.equal(reads, settled, 'a completed run does not poll its saved history');
    assert.equal(f.posts.some(post => post.path.endsWith('/resume') && post.path.includes('/workflows/')), false);
  } finally { await f.close(); }
});

test('failed workflow follows a resumed agent and paginated descendants without duplicate recovery', async () => {
  const saved = { id: 'observed-run', rootThreadId: 'chat-a', name: 'Observed team', status: 'failed', tasks: [
    { id: 'inspect', title: 'Inspect evidence', kind: 'research', assignedThreadId: 'observed-child', status: 'failed', failureReason: 'Previous attempt reached the weekly limit.', writeScopes: [], acceptanceCriteria: [], dependsOn: [] },
  ] };
  let working = true, helperWorking = true, rootHistoryReads = 0;
  const mother = () => base('chat-a', saved.name, working);
  const child = () => ({ ...base('observed-child', 'Evidence agent', working), parentThreadId: 'chat-a' });
  const helper = () => ({ ...base('observed-helper', 'Source checker', helperWorking), parentThreadId: 'observed-child' });
  const other = { ...base('other-run-child', 'Unrelated workflow worker', true), parentThreadId: 'other-root' };
  const f = await open('light', [saved], {}, {}, {
    '/api/workflows': () => ({ data: [saved] }),
    '/api/threads': (_body: unknown, url: URL) => ({ data: url.searchParams.has('ancestorThreadId') ? url.searchParams.has('cursor') ? [helper(), other] : [child()] : [mother(), child()], nextCursor: url.searchParams.has('ancestorThreadId') && !url.searchParams.has('cursor') ? 'second-page' : null }),
    '/api/threads/chat-a': (_body, url) => { if (url.searchParams.get('limit') === '100') rootHistoryReads++; return { thread: mother(), data: [{ turnId: 'mother-turn', item: { id: 'mother-update', type: 'agentMessage', text: 'The evidence agent is checking the source material.' }, completedAtMs: 200 }], nextCursor: null }; },
    '/api/threads/observed-child': () => ({ thread: child(), data: [], nextCursor: null }),
    '/api/threads/observed-helper': () => ({ thread: helper(), data: [], nextCursor: null }),
  });
  try {
    const { page } = f;
    await row(page, 'chat-a').locator('.thread-link').click();
    const summary = page.getByRole('region', { name: 'Workflow run', exact: true });
    const progress = page.getByRole('region', { name: 'Live workflow progress', exact: true });
    await progress.getByText(/Live: 2 working/).waitFor();
    await progress.getByText('Live team · 2 working · 2 total', { exact: true }).waitFor();
    await progress.getByText('Mother agent', { exact: true }).waitFor();
    await progress.getByText('Source checker', { exact: true }).waitFor();
    await progress.getByText(/Mother agent: The evidence agent is checking/).waitFor();
    for (const colorScheme of ['light']) {
      void colorScheme;
      for (const width of [1440, 820]) {
        await page.setViewportSize({ width, height: 900 });
        const columns = await progress.locator('.workflow-progress-row').evaluateAll(rows => rows.map(row => {
          const statusNode = row.querySelector('.workflow-progress-status'), openNode = row.querySelector('button'), identityNode = row.querySelector('.agent-identity'); if (!statusNode || !openNode || !identityNode) throw Error('Progress row is incomplete');
          const status = statusNode.getBoundingClientRect(), open = openNode.getBoundingClientRect(), identity = identityNode.getBoundingClientRect();
          return { statusX: status.x, actionX: open.x, actionRight: open.right, identityRight: identity.right };
        }));
        assert.equal(columns.length, 3, 'Mother agent, child and nested child share the row layout');
        const colours = await progress.locator('.workflow-progress-row .agent-mark').evaluateAll(marks => marks.map(mark => getComputedStyle(mark).backgroundColor));
        assert.equal(new Set(colours).size, 3, `${colorScheme}/${width}: workflow agent identities use distinct colors`);
        const firstColumn = columns[0]; assert.ok(firstColumn);
        for (const column of columns) {
          assert.ok(Math.abs(column.statusX - firstColumn.statusX) <= 1, `${colorScheme}/${width}: statuses share a column`);
          assert.ok(Math.abs(column.actionX - firstColumn.actionX) <= 1 && Math.abs(column.actionRight - firstColumn.actionRight) <= 1, `${colorScheme}/${width}: Open buttons share a column`);
          assert.ok(column.identityRight <= column.statusX, `${colorScheme}/${width}: identity fits before status`);
        }
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await shot(page, `resumed-team-chat-${colorScheme}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await eventually(async () => assert.ok(f.posts.some(post => post.path === '/api/threads/chat-a/resume')));
    const beforeOpen = { history: rootHistoryReads, resumes: f.posts.filter(post => post.path === '/api/threads/chat-a/resume').length };
    await f.composer.fill('Keep this unsent draft');
    for (const target of [progress.getByRole('button', { name: 'Open Mother agent chat', exact: true }), row(page, 'chat-a').locator('.thread-link')]) {
      await target.click(); await target.click();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(rootHistoryReads, beforeOpen.history, 'opening the visible chat does not reload its history');
      assert.equal(f.posts.filter(post => post.path === '/api/threads/chat-a/resume').length, beforeOpen.resumes, 'opening the visible chat does not resume it again');
      assert.equal(await f.composer.inputValue(), 'Keep this unsent draft');
      assert.equal(await f.shown(), 'chat-a');
    }
    assert.equal(await progress.getByText('Unrelated workflow worker', { exact: true }).count(), 0, 'another run cannot enter this team');
    assert.equal(await summary.getByRole('button', { name: 'Resume workflow', exact: true }).isDisabled(), true, 'a resumed child prevents duplicate recovery');
    await summary.getByRole('button', { name: 'Open workflow canvas', exact: true }).click();
    const board = page.getByRole('region', { name: 'Workflows', exact: true });
    await board.locator('.react-flow__node[data-id="live:observed-helper"]').waitFor();
    assert.equal(await board.locator('.mother-node[data-status="running"]').count(), 1, 'Mother agent shows the observed active root');
    assert.equal(await board.locator('.react-flow__node[data-id="inspect"] .agent-node').getAttribute('data-status'), 'running');
    const visibleHeight = (locator: Locator) => locator.evaluate(element => { const box = element.getBoundingClientRect(); return Math.min(innerHeight, box.bottom) - Math.max(0, box.top); });
    assert.ok(await visibleHeight(board.locator('.canvas-board > .react-flow')) >= 300, 'the actual flat canvas has at least 300 visible pixels');
    assert.equal(await board.locator('details.canvas-log-panel').getAttribute('open'), null, 'historical failure starts collapsed');
    await shot(page, 'resumed-team-flat-light');
    await chooseTheme(page, 'dark');
    await shot(page, 'resumed-team-flat-dark');
    await chooseTheme(page, 'light');
    await page.getByRole('radio', { name: 'Isometric', exact: true }).click();
    const iso = page.getByRole('region', { name: 'Isometric board', exact: true });
    await iso.getByRole('button', { name: /^Source checker:/ }).waitFor();
    assert.ok(await visibleHeight(iso) >= 300, 'the actual isometric canvas has at least 300 visible pixels');
    await eventually(async () => {
      const framing = await iso.evaluate(element => {
        const pane = element.getBoundingClientRect();
        return [...element.querySelectorAll('.iso-node')].map(node => {
          const box = node.getBoundingClientRect();
          return { id: node.getAttribute('data-id'), fits: box.width > 0 && box.left >= pane.left && box.top >= pane.top && box.right <= pane.right && box.bottom <= pane.bottom };
        });
      });
      assert.equal(framing.length, 3, 'Mother agent, child and nested helper are actually drawn');
      assert.deepEqual(framing.filter(node => !node.fits), [], 'the settled view frames every agent, including Mother agent');
    });
    await shot(page, 'resumed-team-isometric-light');
    await chooseTheme(page, 'dark');
    await shot(page, 'resumed-team-isometric-dark');
    const refresh = board.getByRole('button', { name: 'Refresh live progress', exact: true });
    helperWorking = false;
    await refresh.click();
    await board.getByText('Live team · 1 working · 2 total', { exact: true }).waitFor();
    working = false;
    await refresh.click();
    await board.getByText('Live team · 0 working · 2 total', { exact: true }).waitFor();
    const boardProgress = board.getByRole('region', { name: 'Live workflow progress', exact: true });
    assert.equal(await boardProgress.getByText(/0 working · 2 total/).count(), 1, 'one team count on the Board');
    assert.match(await board.locator('details.canvas-log-panel > summary').innerText(), /Previous attempt.*failed/, 'a live idle transition does not invent workflow success');
    await page.getByRole('radio', { name: 'Flat', exact: true }).click();
    await eventually(async () => assert.match(await board.locator('.mother-node').innerText(), /failed/));
    assert.equal(f.posts.some(post => /^\/api\/workflows\/(?:run|[^/]+\/resume)$/.test(post.path)), false, 'viewing and refreshing never starts a model request');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

for (const colorScheme of ['light']) test(`exact quota fallback shows the preserved run and actual subscription (${colorScheme})`, async () => {
  const quota = 'Claude (ACP) error: You have hit your weekly limit.';
  const saved = { id: 'fallback-run', rootThreadId: 'chat-a', name: 'Quota recovery', status: 'succeeded', startedAt: 100, endedAt: 200, tasks: [{
    id: 'continue', title: 'Continue retained work', status: 'succeeded', assignedThreadId: 'fallback-child', dependsOn: [], writeScopes: [], acceptanceCriteria: ['Keep partial work'],
    result: { summary: 'Read planted result: work from the exhausted subscription' },
    routing: { requested: { model: 'claude/opus', provider: 'claude' }, actual: { model: 'gpt-6-luna', provider: 'openai' }, attempts: [
      { model: 'claude/opus', provider: 'claude', status: 'failed', reason: quota },
      { model: 'gpt-6-luna', provider: 'openai', status: 'succeeded' },
    ] },
  }] };
  const f = await open(colorScheme, [saved], {}, {}, {
    '/api/workflows': () => ({ data: [saved] }),
    '/api/threads/chat-a': () => ({ thread: base('chat-a', saved.name), data: [], nextCursor: null }),
  });
  try {
    const { page } = f;
    await row(page, 'chat-a').locator('.thread-link').click();
    const summary = page.getByRole('region', { name: 'Workflow run', exact: true });
    const task = summary.locator('li').filter({ hasText: 'Continue retained work' });
    await task.getByText('Result', { exact: true }).click();
    await task.getByText('Read planted result: work from the exhausted subscription', { exact: true }).waitFor();
    await summary.getByText('OpenAI · gpt-6-luna', { exact: true }).waitFor();
    await task.getByText('Model attempts', { exact: true }).click();
    await summary.getByText(quota, { exact: false }).waitFor();
    await shot(page, `quota-fallback-${colorScheme}`);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('cancelled workflow offers explicit same-run recovery without replaying completed tasks', async () => {
  const saved = { id: 'cancelled-run', rootThreadId: 'chat-a', name: 'Interrupted evidence review', status: 'cancelled', tasks: [
    { id: 'done', title: 'Retained evidence', kind: 'research', status: 'succeeded', result: { summary: 'Observed completed evidence' }, dependsOn: [], writeScopes: [], acceptanceCriteria: [] },
    { id: 'interrupted', title: 'Interrupted summary', kind: 'research', status: 'cancelled', dependsOn: ['done'], writeScopes: [], acceptanceCriteria: [] },
  ] };
  const f = await open('light', [saved], {}, {}, {
    '/api/workflows': () => ({ data: [saved] }),
    '/api/threads/chat-a': () => ({ thread: base('chat-a', saved.name), data: [], nextCursor: null }),
    '/api/workflows/cancelled-run/resume': () => ({ graphId: saved.id, threadId: saved.rootThreadId }),
  });
  try {
    const { page } = f;
    await row(page, 'chat-a').locator('.thread-link').click();
    const summary = page.getByRole('region', { name: 'Workflow run', exact: true });
    await summary.getByRole('list', { name: 'Saved workflow tasks', exact: true }).locator('li').filter({ hasText: 'Retained evidence' }).locator('details > summary').click();
    await summary.getByText('Observed completed evidence', { exact: true }).waitFor();
    const resume = summary.getByRole('button', { name: 'Resume workflow', exact: true });
    await eventually(async () => assert.equal(await resume.isEnabled(), true));
    assert.equal(f.posts.some(post => /^\/api\/workflows\/[^/]+\/resume$/.test(post.path)), false, 'opening a stopped run cannot resume it');
    assert.equal(f.posts.some(post => /^\/api\/threads\/[^/]+\/(?:turns|steer)$/.test(post.path)), false, 'reading the retained history cannot start or steer a model turn');
    await resume.click();
    await eventually(async () => assert.equal(f.posts.filter(post => post.path === '/api/workflows/cancelled-run/resume').length, 1));
    assert.equal(f.posts.some(post => post.path === '/api/workflows/run'), false, 'recovery sends the retained identity rather than starting another workflow');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('completed work stays separate until requested, keeps the diff after refusal and shows a confirmed application', async () => {
  const saved = {
    id: 'changes-run', rootThreadId: 'chat-a', name: 'Recovered work', status: 'succeeded',
    tasks: [{ id: 'writer', title: 'Write', kind: 'implement', status: 'succeeded' }],
    review: { status: 'ready', source: '/project/demo', diff: '+Recovered edit 923', diffTruncated: true, stat: 'notes.md | 1 +' },
  };
  let requests = 0;
  const f = await open('light', [saved], {}, {}, {
    '/api/workflows': () => ({ data: [saved] }),
    '/api/threads/chat-a': () => ({ thread: base('chat-a', saved.name), data: [], nextCursor: null }),
    '/api/workflows/changes-run/merge': () => {
      if (++requests === 1) return { __http: 409, error: 'The project changed during the run.' };
      saved.review.status = 'merged';
      return { review: saved.review };
    },
  });
  try {
    await row(f.page, 'chat-a').locator('.thread-link').click();
    const run = f.page.getByRole('region', { name: 'Workflow run', exact: true });
    await run.getByRole('button', { name: 'Open workflow canvas', exact: true }).click();
    await f.page.locator('.canvas-header').getByRole('button', { name: 'View changes', exact: true }).click();
    const button = run.getByRole('button', { name: 'Review and apply', exact: true });
    await run.getByText('View changes', { exact: true }).click();
    await run.getByText('+Recovered edit 923', { exact: true }).waitFor();
    await run.getByText('Only part of the diff is shown.', { exact: true }).waitFor();
    assert.equal(requests, 0);
    await button.click();
    await run.getByRole('alert').filter({ hasText: 'The project changed' }).waitFor();
    assert.equal(requests, 1);
    assert.ok(await run.getByText('+Recovered edit 923', { exact: true }).isVisible());
    await button.click();
    await run.getByText('Changes applied to the project.', { exact: true }).waitFor();
    assert.equal(requests, 2);
    assert.equal(await button.count(), 0);
    // Opening the chat subscribes to its thread. Only the two explicit review requests can act on the workflow.
    const actions = f.posts.map(post => post.path).filter(path => path.startsWith('/api/workflows/'));
    assert.deepEqual(actions, ['/api/workflows/changes-run/merge', '/api/workflows/changes-run/merge']);
  } finally { await f.close(); }
});

test('a saved workflow waiting for the Mother review cannot start a second review', async () => {
  const saved = { id: 'reviewing-run', rootThreadId: 'chat-a', name: 'Review pending', status: 'succeeded',
    tasks: [], review: { status: 'reviewing' } };
  const f = await open('light', [saved], {}, {}, {
    '/api/workflows': () => ({ data: [saved] }),
    '/api/threads/chat-a': () => ({ thread: base('chat-a', saved.name), data: [], nextCursor: null }),
  });
  try {
    await row(f.page, 'chat-a').locator('.thread-link').click();
    const run = f.page.getByRole('region', { name: 'Workflow run', exact: true });
    await run.getByText('The Mother agent is reviewing the changes.', { exact: true }).waitFor();
    assert.equal(await run.getByRole('button', { name: 'Review and apply' }).count(), 0);
    saved.review.status = 'merged';
    await run.getByText('Changes applied to the project.', { exact: true }).waitFor({ timeout: 10000 });
    assert.equal(f.posts.some(post => post.path.endsWith('/merge')), false);
  } finally { await f.close(); }
});

test('workflow completion checks every stage, independent proof and the recorded run status', async () => {
  const criteria = ['Reopen the saved draft'];
  const write = { id: 'write', title: 'Save draft', assignedThreadId: 'writer', kind: 'implement', status: 'succeeded', acceptanceCriteria: criteria };
  const check = { id: 'check', title: 'Check draft', assignedThreadId: 'checker', kind: 'verify', status: 'succeeded',
    dependsOn: ['write'], acceptanceCriteria: criteria, result: { checks: ['Reopened the draft'] }, evidence: ['One draft restored'] };
  const saved = { id: 'completion', rootThreadId: 'chat-a', name: 'Drafts', status: 'succeeded', tasks: [write, check] };
  let current: import('./workflow-identity.fixtures.cts').Run = { ...saved, tasks: [write, { ...check, evidence: [' '] }] };
  const f = await open('light', [current], {}, { writer: 'Draft writer', checker: 'Draft reviewer' }, {
    '/api/workflows': () => ({ data: [current] }),
    '/api/threads/writer': () => ({ thread: base('writer', 'Draft writer'), data: [], nextCursor: null }),
    '/api/threads/checker': () => ({ thread: base('checker', 'Draft reviewer'), data: [], nextCursor: null }),
  });
  try {
    await row(f.page, 'chat-a').locator('.thread-link').click();
    const progress = f.page.getByRole('region', { name: 'Live workflow progress' });
    const refresh = () => progress.getByRole('button', { name: 'Refresh live progress' }).click();
    await progress.getByText('2 checkpoints remaining').waitFor();
    await progress.getByText('Record the results of an independent check').first().waitFor();
    current = { ...saved, next: { status: 'failed', tasks: [
      { ...write, title: 'Send draft', status: 'blocked', failureReason: 'Missing destination' },
      { id: 'report', title: 'Send receipt', dependsOn: ['write'], status: 'pending' },
    ] } };
    await refresh();
    const remaining = progress.getByRole('list', { name: 'Remaining checkpoints' });
    await remaining.getByText(/Missing destination/).waitFor();
    await remaining.getByText(/Draft writer/).waitFor();
    assert.match(await remaining.innerText(), /Unassigned/);
    assert.match(await remaining.innerText(), /Resolve Send draft/);
    current = { ...saved, status: 'cancelled' };
    await refresh();
    await progress.getByText(/Run cancelled/).waitFor();
    assert.equal(await progress.getByText('Run verified').count(), 0);
    current = saved;
    await refresh();
    await progress.getByText('Run verified').waitFor();
    assert.equal(await remaining.count(), 0);
    assert.equal(f.posts.some(post => /^\/api\/workflows\/(?:run|[^/]+\/(?:resume|merge))$/.test(post.path)), false);
  } finally { await f.close(); }
});
