// Worktree isolation on the agents canvas: a run in a git repository with several writing agents asks Elpis for one
// worktree per writer, and when the engine reports a merge clash the canvas stops on it: the files are listed and the
// agent is marked (engine contract: codex-rs core/src/tools/handlers/work_graph_worktrees.rs, docs/WORK_GRAPHS.md).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openCanvas } = require('./canvas-fixture.cts');

const writer = (id: string, title: string, x: number, y: number, folder: string) => ({ id, type: 'agent', position: { x, y }, data: { title, instruction: `Do ${title}`, model: null, writeScopes: [folder], acceptanceCriteria: [] } });
/** Two parts side by side and a join that waits for both. */
const TEAM = { name: 'Two parts', nodes: [writer('a1', 'Quillon · Part 1', 240, -60, 'src'), writer('a2', 'Veyra · Part 2', 240, 60, 'docs'), writer('a3', 'Join', 480, 0, 'tests')],
  edges: [{ id: 'a1->a3', source: 'a1', target: 'a3' }, { id: 'a2->a3', source: 'a2', target: 'a3' }] };
const KEPT = 'Kept for inspection: /tmp/demo-elpis/graph-1/a1 (branch elpis/graph-1/a1), /tmp/demo-elpis/graph-1/a2 (branch elpis/graph-1/a2).';

/** Waits until `read()` is truthy, naming the step on failure. */
async function eventually<T>(read: () => T | undefined, label: string) {
  const until = Date.now() + 8000;
  for (;;) {
    const value = read(); if (value) return value;
    if (Date.now() > until) throw new Error(`timed out: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}
const run = (canvas: { getByRole: (role: string, options: { name: string; exact: boolean }) => { click: () => Promise<void> } }) => canvas.getByRole('button', { name: 'Run graph', exact: true }).click();
/** A look at the run once its first look is past: the graph ended as `status`, each task as `tasks` says (default: done). */
type GraphItem = { graphId: string; name: string; tasks: { id: string; kind: string; title: string }[] };
const ended = (status: string, error: string, tasks: Record<string, { status: string; failureReason?: string }> = {}) => (item: GraphItem, looks: number) => looks === 0 ? undefined : { id: item.graphId, name: item.name, status, error, worktreeReport: error, eventCount: 9,
  tasks: item.tasks.map(task => ({ id: task.id, kind: task.kind, title: task.title, status: 'succeeded', assignedThreadId: null, failureReason: null, ...tasks[task.id] })) };
const status = async (node: { locator: (selector: string) => { first: () => { getAttribute: (name: string) => Promise<string | null> } } }, selector = '.agent-node') => node.locator(selector).first().getAttribute('data-status');

test('Board cards show the check verdict after a writer finishes and leave unchecked work done', async () => {
  const solo = writer('solo', 'Solo', 240, 180, 'tests');
  const graph = { name: 'Writers', edges: [], nodes: [
    writer('draft', 'Draft', 240, -60, 'src'), writer('search', 'Search', 240, 60, 'docs'),
    { ...solo, data: { ...solo.data, check: false } },
  ] };
  let report = ended('running', '', { 'draft-check': { status: 'running' }, 'search-check': { status: 'pending' } });
  const f = await openCanvas({ graph, listed: (item: GraphItem, looks: number) => report(item, looks) });
  try {
    await run(f.canvas);
    const draft = f.node('Draft'), search = f.node('Search');
    await f.node('Solo').getByText(/· done$/).waitFor();
    assert.equal(await draft.locator('.agent-node-meta').innerText(), 'Being checked');
    assert.equal(await search.locator('.agent-node-meta').innerText(), 'Check pending');
    report = ended('failed', '', { 'draft-check': { status: 'failed' } });
    await draft.getByRole('img', { name: 'Check failed' }).waitFor();
    assert.equal(await draft.locator('.agent-node-meta').innerText(), 'Check failed');
    assert.equal(await status(draft), 'failed');
    assert.match(await search.locator('.agent-node-meta').innerText(), /· done$/);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

// 28 Oct (arch-drawer, filming for Masih): "a running workflow has no cancel control anywhere". The run's status has
// Stop beside it while the run goes on; Stop asks the engine to cancel the run (its root chat's interrupt), and the
// status then says Cancelled. A board with no run has no Stop.
test('a running workflow has Stop beside its status, and Stop cancels it', async () => {
  let posts: { path: string }[] = [];
  const stopped = () => posts.some(post => /^\/api\/threads\/[^/]+\/interrupt$/.test(post.path));
  const look = (item: GraphItem) => ({ id: item.graphId, name: item.name, status: stopped() ? 'cancelled' : 'running', error: stopped() ? 'Workflow cancelled' : undefined,
    tasks: item.tasks.map(task => ({ id: task.id, kind: task.kind, title: task.title, status: stopped() ? 'cancelled' : 'running', assignedThreadId: null })) });
  const f = await openCanvas({ graph: TEAM, listed: look });
  posts = f.posts;
  try {
    const stop = f.canvas.getByRole('button', { name: 'Stop run', exact: true });
    assert.equal(await stop.count(), 0, 'no run, no Stop');
    await run(f.canvas);
    await stop.click();
    assert.equal(f.posts.filter((post: { path: string }) => post.path.endsWith('/interrupt')).map((post: { path: string }) => post.path)[0], `/api/threads/${f.runs[0].rootThreadId}/interrupt`);
    await f.canvas.getByRole('status').filter({ hasText: /Cancelled · 0 of 3 done/ }).waitFor();
    assert.equal(await stop.count(), 0, 'an ended run has no Stop');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

// 28 Oct, Masih's screenshot: "Finished · 0 of 2 done" over a run whose steps were all cancelled. A run is Finished only
// when it succeeded; one that stopped says Cancelled or Failed and the run log says why.
test('a stopped run says Cancelled, not Finished, and the run log says why it stopped', async () => {
  const why = 'The desktop stopped before this ACP run finished.', cancelled = { status: 'cancelled' };
  const { canvas, errors, close } = await openCanvas({ graph: TEAM, listed: ended('cancelled', why, { a1: cancelled, a2: cancelled, a3: cancelled, 'a1-check': cancelled, 'a2-check': cancelled, 'a3-check': cancelled }) });
  try {
    await run(canvas);
    await canvas.getByRole('status').filter({ hasText: /Cancelled · 0 of 3 done/ }).waitFor();
    assert.equal(await canvas.getByRole('status').filter({ hasText: /Finished/ }).count(), 0);
    assert.match(await canvas.getByRole('log', { name: 'Run log' }).innerText(), /RUN CANCELLED · The desktop stopped before this ACP run finished\./);
    assert.match(await canvas.locator('.react-flow__node').filter({ hasText: 'MOTHER' }).first().locator('.agent-node-meta').innerText(), /· cancelled$/, 'her card says so too');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('a clash at the end of the run stops it: the files are listed and the agent whose work clashed is marked', async () => {
  const error = `Not merged: elpis/graph-1/a2 clashes with main in src/app.ts, README.md; main is untouched. ${KEPT}`;
  const { canvas, node, errors, close } = await openCanvas({ graph: TEAM, repository: true, listed: ended('failed', error) });
  try {
    await run(canvas);
    const notice = canvas.locator('.canvas-notice');
    await notice.waitFor({ timeout: 8000 });
    assert.equal(await notice.innerText(), `Merge stopped: “Veyra · Part 2” clashes with main in src/app.ts, README.md. main is untouched. ${KEPT}`);
    assert.equal(await notice.getAttribute('role'), 'alert');
    // The agent whose result clashed is marked failed, in words as well as colour; the others are done.
    assert.equal(await status(node('Veyra · Part 2')), 'failed');
    assert.match(await node('Veyra · Part 2').locator('.agent-node-meta').innerText(), /clash$/);
    for (const title of ['Quillon · Part 1', 'Join']) { assert.equal(await status(node(title)), 'succeeded', title); assert.match(await node(title).locator('.agent-node-meta').innerText(), /done$/, title); }
    // The run log says it too, and the run is over.
    assert.match(await canvas.getByRole('log', { name: 'Run log' }).innerText(), /Veyra · Part 2: merge clash in src\/app\.ts, README\.md/);
    // The run is over, and the agent whose work clashed is not counted as done.
    await canvas.getByRole('status').filter({ hasText: /Failed · 2 of 3 done/ }).waitFor();
    // The agent's dashboard lists every clashing file.
    await node('Veyra · Part 2').dblclick();
    const dashboard = canvas.getByRole('dialog', { name: 'Veyra · Part 2 info' });
    assert.equal(await dashboard.locator('dt', { hasText: 'Merge clash' }).locator('xpath=following-sibling::dd').innerText(), 'src/app.ts\nREADME.md');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('a clash between the work an agent builds on marks that agent and lists the files', async () => {
  const reason = 'task `a3` builds on elpis/graph-1/a1 and elpis/graph-1/a2, whose results clash in: src/shared.ts, src/util.ts; the conflicted worktree is kept at /tmp/demo-elpis/graph-1/a3 (branch elpis/graph-1/a3)';
  const error = `one or more work graph tasks failed or were blocked. Not built: ${reason}. Kept worktrees with work: /tmp/demo-elpis/graph-1/a1 (branch elpis/graph-1/a1).`;
  const { canvas, node, errors, close } = await openCanvas({ graph: TEAM, repository: true,
    listed: ended('failed', error, { a3: { status: 'failed', failureReason: reason }, 'a3-check': { status: 'blocked', failureReason: 'it waits for a3, which failed' } }) });
  try {
    await run(canvas);
    const notice = canvas.locator('.canvas-notice');
    await notice.waitFor({ timeout: 8000 });
    assert.equal(await notice.innerText(), 'Merge stopped: the work “Join” builds on clashes in src/shared.ts, src/util.ts. Your branch is untouched. Kept worktrees with work: /tmp/demo-elpis/graph-1/a1 (branch elpis/graph-1/a1).');
    assert.equal(await status(node('Join')), 'failed');
    assert.match(await node('Join').locator('.agent-node-meta').innerText(), /clash$/);
    assert.equal(await status(node('Quillon · Part 1')), 'succeeded');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('an ordinary task failure shows its reason without a merge notice or merge clash', async () => {
  const { canvas, node, errors, close } = await openCanvas({ graph: TEAM, repository: true,
    listed: ended('failed', 'one or more work graph tasks failed or were blocked. No worktree was created.', { a2: { status: 'failed', failureReason: 'the model stopped' } }) });
  try {
    await run(canvas);
    await canvas.getByText(/Failed ·/).first().waitFor({ timeout: 8000 });
    assert.equal(await canvas.locator('.canvas-notice').innerText(), "Veyra · Part 2: the model stopped Review this message and the agents' Info, then try Run graph again.");
    assert.doesNotMatch(await canvas.locator('.canvas-notice').innerText(), /Merge stopped/);
    assert.equal(await status(node('Veyra · Part 2')), 'failed');
    assert.doesNotMatch(await node('Veyra · Part 2').locator('.agent-node-meta').innerText(), /clash/);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

// A saved route never changes subscription merely because its model is unavailable.
for (const entry of [
  { name: 'keeps the available subscription model', offered: true, provider: null, starts: true },
  { name: 'stops when the saved subscription model is unavailable', offered: false, provider: null, starts: false },
  { name: 'does not substitute the same model from another provider', offered: true, provider: 'anthropic-credits', starts: false },
]) test(`Mother agent ${entry.name}`, async () => {
  const graph = { ...TEAM, mother: { brief: 'Build it', model: 'claude/opus', provider: entry.provider } };
  const f = await openCanvas({ graph, extraModels: entry.offered ? [{ id: 'opus', model: 'claude/opus', displayName: 'Opus 5.5' }] : [] });
  try {
    await run(f.canvas);
    if (entry.starts) {
      const sent = await eventually(() => f.posts.find((post: { path: string }) => post.path === '/api/threads'), 'the run chat was asked for');
      assert.equal(sent.body.model, 'claude/opus');
      assert.equal(sent.body.provider, undefined);
      const workflow = await eventually(() => f.posts.find((post: { path: string }) => post.path === '/api/workflows/run'), 'the workflow was asked for');
      assert.equal(workflow.body.motherModel.model, 'claude/opus');
    } else {
      await f.canvas.getByText(/Mother agent's model.*is unavailable. Choose an available model in Mother agent settings and run again/).waitFor();
      assert.equal(f.posts.some((post: { path: string }) => ['/api/threads', '/api/workflows/run', '/api/canvas/plan'].includes(post.path)), false);
      assert.equal((await f.saved()).mother.model, 'claude/opus');
      assert.equal((await f.saved()).mother.provider, entry.provider);
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
