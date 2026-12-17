import type { Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
type View = {
  page: Page;
  requests: { path: string }[];
  errors: string[];
  open(id: string): Promise<void>;
  emit(event: string, value: object): void;
  close(): Promise<void>;
};
const { fixture, CWD }: { fixture(options: object): Promise<View>; CWD: string } = require('./parity-fixture.cts');

const parent = { id: 'chat-a', name: 'Parser project', cwd: CWD, status: { type: 'idle' } };
const agent = (id: string, parentThreadId: string, name: string) => ({
  id, cwd: CWD, name, parentThreadId, model: 'sol', status: { type: 'active' },
  source: { subAgent: { thread_spawn: { parent_thread_id: parentThreadId, agent_path: `/root/${id}` } } },
});
const assignment = 'Verify the parser handles escaped delimiters and labels across multiple lines in all supported formats before the release candidate is signed.';
const lead = agent('lead', parent.id, 'Review parser changes');
const worker = { ...agent('worker', lead.id, 'Parser reviewer'), workflowTaskTitle: assignment };
const unnamed = { ...agent('check_dates', lead.id, ''), preview: 'You are PRIVATE_KICKOFF' };
const team = [lead, worker, unnamed];
const threads = [parent, ...team];
const step = 'Checking quoted newlines in the import fixture';
const workerReads = (f: View) => f.requests.filter(({ path }) => /^\/api\/threads\/(?:worker|check_dates)(?:\/|$)/.test(path));

async function openTeam() {
  const f = await fixture({
    width: 1440, height: 900, threads, storage: { 'elpis-workflows-view-v1': 'map' },
    routes: {
      '/api/threads': (_: unknown, url: URL) => {
        const owner = url.searchParams.get('ancestorThreadId');
        return { data: owner ? team.filter(t => t.parentThreadId === owner) : threads, nextCursor: null };
      },
      '/api/threads/worker': () => ({ thread: worker, nextCursor: null,
        data: [{ turnId: 'earlier', item: { id: 'reply', type: 'agentMessage', text: 'Parser review started' } }] }),
      '/api/threads/worker/resume': () => ({ thread: worker, activeTurnId: 'review' }),
      '/api/sessions-map': () => ({ nodes: [], edges: [] }),
      '/api/workflows/workspace': () => ({ cwd: CWD }),
    },
  });
  try {
    await f.open(parent.id);
    await f.page.locator('.team-row[data-thread-id="worker"]').waitFor();
    f.emit('message', { method: 'turn/started', params: { threadId: worker.id, turn: { id: 'review', status: 'inProgress', items: [] } } });
    f.emit('message', { method: 'turn/plan/updated', params: { threadId: worker.id, turnId: 'review',
      plan: [{ step: 'Outdated step', status: 'completed' }, { step, status: 'inProgress' }, { step: 'Future step', status: 'pending' }] } });
    return f;
  } catch (error) {
    await f.close();
    throw error;
  }
}

test('Agents distinguishes the assignment from the current step on hover and keyboard focus, with full text in the chat', async () => {
  const f = await openTeam();
  const { page } = f;
  try {
    const row = page.locator('.team-branch[data-agent-id="lead"] .team-row[data-thread-id="worker"]');
    const tip = page.getByRole('tooltip').filter({ hasText: step });
    await row.hover();
    await tip.waitFor();
    const text = await tip.innerText();
    assert.match(text, /Assigned · Verify the parser.*…/s);
    assert.ok(text.includes(`Now · ${step}`));
    assert.doesNotMatch(text, /candidate is signed|Outdated step|Future step/);
    await page.mouse.move(2, 2);
    await tip.waitFor({ state: 'hidden' });
    const leadToggle = page.locator('.team-panel').getByRole('button', { name: 'Collapse Review parser changes', exact: true });
    await leadToggle.press('Tab');
    // Either direct report can come first as activity changes.
    if (await page.locator('.team-row[data-thread-id="check_dates"]:focus').count()) await page.keyboard.press('Tab');
    assert.ok(await row.evaluate(node => document.activeElement === node), 'Tab reaches the worker from its lead');
    await tip.waitFor();
    assert.deepEqual(workerReads(f), []);
    await page.keyboard.press('Enter');
    await page.getByText('Parser review started', { exact: true }).waitFor();
    const open = page.getByRole('button', { name: 'Assignment', exact: true });
    await open.press('Enter');
    const detail = page.getByRole('dialog', { name: 'Agent assignment' });
    await detail.getByText(assignment, { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await detail.waitFor({ state: 'hidden' });
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Map keeps the graph keyboard target and opens its agent only on activation', async () => {
  const f = await openTeam();
  const { page } = f;
  try {
    await page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    const card = page.locator('.react-flow__node[data-id="thread:worker"]');
    const tip = page.getByRole('tooltip').filter({ hasText: step });
    await card.hover();
    await tip.waitFor();
    assert.ok((await tip.innerText()).includes(assignment));
    await page.mouse.move(2, 2);
    await tip.waitFor({ state: 'hidden' });
    await card.focus();
    await tip.waitFor();
    assert.ok(await card.evaluate(node => document.activeElement === node));
    await card.press('Escape');
    await tip.waitFor({ state: 'hidden' });
    assert.deepEqual(workerReads(f), []);
    await card.press('Enter');
    await page.getByText('Parser review started', { exact: true }).waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Agent summaries distinguish waiting, starting and searching and clear finished actions', async () => {
  const f = await openTeam();
  try {
    const threadId = unnamed.id;
    const turnId = 'tasks';
    f.emit('message', { method: 'turn/started', params: { threadId, turn: { id: turnId, status: 'inProgress', items: [] } } });
    await f.page.locator('.team-row[data-thread-id="check_dates"]').hover();
    const tip = f.page.getByRole('tooltip').filter({ hasText: 'Assigned · Check dates' });
    await tip.getByText('Now · Thinking…', { exact: true }).waitFor();
    for (const [item, label] of [
      [{ id: 'a', type: 'collabAgentToolCall', tool: 'wait', receiverThreadIds: ['worker'] }, 'Waiting for agents'],
      [{ id: 'b', type: 'collabAgentToolCall', tool: 'spawnAgent', prompt: 'PRIVATE_TASK' }, 'Starting an agent'],
      [{ id: 'c', type: 'collabAgentToolCall', tool: 'sendInput', prompt: 'PRIVATE_MESSAGE' }, 'Using a tool'],
      [{ id: 'd', type: 'webSearch', query: 'PRIVATE_QUERY' }, 'Searching the web'],
    ] as const) {
      f.emit('message', { method: 'item/started', params: { threadId, turnId, item: { ...item, status: 'inProgress' } } });
      await tip.getByText(`Now · ${label}`, { exact: true }).waitFor();
      assert.doesNotMatch(await tip.innerText(), /PRIVATE_/);
      f.emit('message', { method: 'item/completed', params: { threadId, turnId, item: { ...item, status: 'completed' } } });
      await tip.getByText(/^Now ·/).waitFor({ state: 'hidden' });
      assert.doesNotMatch(await tip.innerText(), /Now ·|PRIVATE_/);
    }
    assert.deepEqual(workerReads(f), []);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Agent summaries ignore private previews, command arguments, stale plans and inactive work', async () => {
  const f = await openTeam();
  const { page } = f;
  try {
    const threadId = unnamed.id;
    f.emit('message', { method: 'turn/started', params: { threadId, turn: { id: 'fresh', status: 'inProgress', items: [] } } });
    f.emit('message', { method: 'turn/plan/updated', params: { threadId, turnId: 'previous', plan: [{ step: 'Old assignment', status: 'inProgress' }] } });
    f.emit('message', { method: 'item/started', params: { threadId, turnId: 'fresh',
      item: { id: 'cmd', type: 'commandExecution', command: 'echo PRIVATE_ARGUMENT' } } });
    await page.getByRole('button', { name: 'Working agents only' }).click();
    const row = page.locator('.team-row[data-thread-id="check_dates"]');
    await row.hover();
    const tip = page.getByRole('tooltip').filter({ hasText: 'Assigned · Check dates' });
    await tip.getByText('Now · Running a command', { exact: true }).waitFor();
    assert.doesNotMatch(await tip.innerText(), /PRIVATE_|Old assignment/);
    f.emit('message', { method: 'thread/status/changed', params: { threadId, status: { type: 'idle' } } });
    await row.getByText('Idle', { exact: true }).waitFor();
    await row.hover();
    await tip.waitFor();
    assert.doesNotMatch(await tip.innerText(), /Now ·|PRIVATE_|Old assignment/);
    assert.deepEqual(workerReads(f), []);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
