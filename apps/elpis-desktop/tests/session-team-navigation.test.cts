import type { Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
type View = { page: Page; requests: { path: string }[]; errors: string[]; close(): Promise<void> };
const { fixture, CWD }: { fixture(options: object): Promise<View>; CWD: string } = require('./parity-fixture.cts');

const root = { id: 'chat-a', name: 'Parser project', cwd: CWD, source: 'cli', model: 'sol', status: { type: 'idle' } };
const agent = (id: string, name: string, parentThreadId: string, type = 'idle') => ({
  ...root, id, name, parentThreadId, status: { type },
  source: { subAgent: { thread_spawn: { parent_thread_id: parentThreadId, agent_path: `/root/${id}` } } },
});
const lead = agent('lead', 'Parser lead', root.id);
const reviewer = agent('review', 'Release reviewer', root.id);
const selected = agent('nested', 'Check parser errors', lead.id);
const worker = agent('worker', 'Check Unicode', lead.id, 'active');
const other = { ...root, id: 'other', name: 'Independent project', cwd: '/tmp/other-project' };
const threads = [root, lead, reviewer, selected, worker, other];
const globalGraph = {
  nodes: [
    { id: 'thread:other', threadId: 'other', title: other.name, kind: 'chat', state: 'idle' },
    { id: 'thread:outside', threadId: 'outside', title: 'Unrelated helper', kind: 'agent', state: 'working' },
  ],
  edges: [{ source: 'thread:other', target: 'thread:outside' }],
};
const history = (thread: typeof selected) => ({
  thread, data: [{ turnId: 'result', item: { id: 'reply', type: 'agentMessage', text: `Result from ${thread.name}` } }], nextCursor: null,
});

test('Map follows a nested worker to its team, jumps without opening a chat, and restores the global view', async () => {
  const f = await fixture({
    threads, width: 1160, height: 760,
    storage: {
      'elpis-workflows-view-v1': 'map',
      'elpis-chat-tabs-v1': JSON.stringify({ tabs: [{ id: 'current', threadId: selected.id, title: selected.name }], activeId: 'current' }),
      'elpis-projects-v1': JSON.stringify({ projects: [{ id: 'other', name: 'Other project', cwd: other.cwd }], selectedId: null }),
      'elpis-project-chats-v1': JSON.stringify({ [other.id]: 'other' }),
    },
    routes: {
      '/api/threads': (_: unknown, url: URL) => {
        const parent = url.searchParams.get('ancestorThreadId');
        return { data: parent ? [lead, reviewer, selected, worker].filter(child => child.parentThreadId === parent) : threads, nextCursor: null };
      },
      '/api/threads/nested': () => history(selected),
      '/api/threads/review': () => history(reviewer),
      '/api/sessions-map': () => globalGraph,
      '/api/workflows/workspace': () => ({ cwd: CWD }),
    },
  });
  const { page } = f;
  try {
    await page.getByText(`Result from ${selected.name}`, { exact: true }).waitFor();
    await page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    const map = page.getByRole('region', { name: 'Sessions map' });
    const card = (id: string) => map.locator(`.react-flow__node[data-id="thread:${id}"]`);
    const jump = map.getByRole('button', { name: 'Jump to team member', exact: true });
    const all = map.getByRole('switch', { name: 'Show all chats', exact: true });
    await card(worker.id).getByRole('img', { name: 'working' }).waitFor();
    await card(lead.id).getByRole('img', { name: 'idle' }).waitFor();
    await card(selected.id).getByText(selected.name, { exact: true }).waitFor();
    await map.locator('.react-flow__edge[data-id="thread:lead:thread:nested"]').waitFor({ state: 'attached' });
    await map.locator('.react-flow__edge[data-id="thread:lead:thread:worker"]').waitFor({ state: 'attached' });
    assert.equal(await map.locator('.react-flow__node').count(), 5);
    assert.equal(await card(other.id).count(), 0);
    assert.equal(await card('outside').count(), 0);
    await jump.waitFor();
    assert.match(await jump.innerText(), /1 of 4 working/);

    const reads = () => f.requests.filter(({ path }) => /^\/api\/threads\/review(?:\/resume)?$/.test(path)).length;
    const before = reads();
    await jump.press('Enter');
    const menu = page.getByRole('menu');
    await menu.getByRole('menuitem', { name: root.name, exact: true }).waitFor();
    assert.equal(await menu.getByRole('menuitem').count(), 3, 'jump destinations are the root and direct leads');
    await menu.getByRole('menuitem', { name: reviewer.name, exact: true }).press('Enter');
    await menu.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => {
      const pane = document.querySelector('.react-flow__pane')?.getBoundingClientRect();
      const node = document.querySelector('.react-flow__node[data-id="thread:review"]')?.getBoundingClientRect();
      return pane && node && Math.abs(node.x + node.width / 2 - pane.x - pane.width / 2) < 2 &&
        Math.abs(node.y + node.height / 2 - pane.y - pane.height / 2) < 2;
    });
    assert.equal(reads(), before, 'centering a member does not fetch or resume its chat');
    await all.click();
    await card(other.id).getByText(other.name, { exact: true }).waitFor();
    await card('outside').getByText('Unrelated helper', { exact: true }).waitFor();
    await card(reviewer.id).getByText(reviewer.name, { exact: true }).waitFor();
    assert.equal(await jump.count(), 0);
    await all.click();
    // Both maps include the reviewer. Only the focused team offers Jump.
    await jump.waitFor();
    await card(reviewer.id).getByText(reviewer.name, { exact: true }).waitFor();
    assert.equal(await card(other.id).count(), 0);
    assert.equal(await card('outside').count(), 0);
    await card(reviewer.id).press('Enter');
    await page.getByText(`Result from ${reviewer.name}`, { exact: true }).waitFor();
    assert.ok(reads() > before, 'opening the member loads its chat');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
