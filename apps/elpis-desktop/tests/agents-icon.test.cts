const { test } = require('node:test');
const assert = require('node:assert/strict');


const { fixture, CWD } = require('./parity-fixture.cts');

const parent = { id: 'chat-a', name: 'Agents icon acceptance', cwd: CWD, status: { type: 'idle' } };
const children = Array.from({ length: 16 }, (_, i) => ({ id: `agent-${i}`, name: i === 0 ? 'Agent 1 · inspect' : i === 8 ? 'An agent with a very long descriptive name '.repeat(8) : `Agent ${i + 1}`, ...(i === 0 ? { agentNickname: 'Agent 1' } : {}), cwd: CWD, model: 'gpt-6-luna', modelProvider: 'openai', reasoningEffort: 'max', parentThreadId: parent.id, source: { subAgent: { thread_spawn: { agent_path: `/root/agent-${i}` } } }, status: { type: i === 1 ? 'active' : ['idle', 'notLoaded', 'systemError'][i % 3] } }));

test('working-only Agents filter follows live status without closing the selected chat', async () => {
  const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, width: 1440, height: 1000, routes: {
    '/api/threads': (_: unknown, url: URL) => ({ data: url.searchParams.has('ancestorThreadId') ? children : [parent, ...children], nextCursor: null }),
    ...Object.fromEntries(children.flatMap(thread => [
      [`/api/threads/${thread.id}`, () => ({ thread, data: [], nextCursor: null })],
      [`/api/threads/${thread.id}/resume`, () => ({ thread, activeTurnId: null })],
    ])),
  } });
  try {
    const { page } = f;
    // The fixture is the desktop app, whose header shows chat tabs, not a title: the selected chat is the selected tab.
    const openTab = (name: string) => page.getByRole('tablist', { name: 'Chat tabs' }).getByRole('tab', { name, exact: true, selected: true });
    await f.open('chat-a');
    const filter = page.getByRole('button', { name: 'Working agents only', exact: true });
    assert.equal(await filter.getAttribute('aria-pressed'), 'true');
    await page.locator('.team-row[data-thread-id="agent-1"]').click();
    await openTab('Agent 2').waitFor();
    const colour = await page.locator('.team-row[data-thread-id="agent-1"] .agent-mark').evaluate((mark: Element) => getComputedStyle(mark).backgroundColor);
    f.emit('message', { method: 'thread/status/changed', params: { threadId: 'agent-1', status: { type: 'idle' } } });
    await page.locator('.team-row[data-thread-id="agent-1"]').waitFor({ state: 'hidden' });
    await page.getByText('No working agents', { exact: true }).waitFor();
    assert.equal(await page.locator('.team-row.root').count(), 1, 'the main chat stays in the panel');
    await openTab('Agent 2').waitFor();
    f.emit('message', { method: 'thread/status/changed', params: { threadId: 'agent-2', status: { type: 'active', activeFlags: [] } } });
    await page.locator('.team-row[data-thread-id="agent-2"]').waitFor();
    await filter.click();
    assert.equal(await page.locator('.team-row').count(), 17, 'show all restores every agent');
    assert.equal(await page.locator('.team-row[data-thread-id="agent-1"] .agent-mark').evaluate((mark: Element) => getComputedStyle(mark).backgroundColor), colour, 'status and filter changes do not recolor an agent');
    await openTab('Agent 2').waitFor();
    await filter.click();
    assert.equal(await page.locator('.team-row').count(), 2, 'working-only can be restored');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Agents counts live spawns before they appear in history and retires each worker once', async () => {
  const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, width: 1440, height: 1000, threads: [parent],
    routes: { '/api/threads': (_: unknown, url: URL) => ({ data: url.searchParams.has('ancestorThreadId') ? [] : [parent], nextCursor: null }) },
  });
  try {
    await f.open(parent.id);
    const panel = f.page.getByRole('complementary', { name: 'Agents in this chat' });
    const count = (working: number, total: number) =>
      panel.getByText(`${working} working · ${total} total`, { exact: true }).waitFor();
    const item = (item: object) => f.emit('message', { method: 'item/completed', params: { threadId: parent.id, turnId: 'run', item } });
    const activity = (agentThreadId: string, kind: string) => item({
      type: 'subAgentActivity', id: `${kind}-${agentThreadId}`, kind, agentThreadId, agentPath: `/root/${agentThreadId}`,
    });
    f.emit('message', { method: 'thread/status/changed', params: { threadId: parent.id, status: { type: 'active' } } });
    activity('review', 'started');
    await count(1, 1);
    activity('review', 'started');
    item({ type: 'collabAgentToolCall', id: 'spawn', tool: 'spawnAgent', status: 'completed',
      senderThreadId: parent.id, receiverThreadIds: ['verify'], agentsStates: { verify: { status: 'running' } } });
    await count(2, 2);
    assert.equal(await panel.locator('.team-row.working').count(), 2);
    activity('review', 'completed');
    activity('review', 'interacted');
    await count(1, 2);
    activity('verify', 'interrupted');
    await count(0, 2);
    await panel.getByText('No working agents', { exact: true }).waitFor();
    f.emit('message', { method: 'turn/started', params: { threadId: 'review', turn: { id: 'again', status: 'inProgress', items: [] } } });
    await count(1, 2);
    await panel.locator('.team-row.working[data-thread-id="review"]').waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Agents follows a second assignment without treating every message as work', async () => {
  const agent = (id: string, type: string) => ({
    id, name: id, cwd: CWD, parentThreadId: parent.id, status: { type },
    source: { subAgent: { thread_spawn: { parent_thread_id: parent.id, agent_path: `/root/${id}` } } },
  });
  let review = agent('review', 'idle');
  const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, width: 1440, height: 1000, threads: [parent],
    routes: {
      '/api/threads': (_: unknown, url: URL) => {
        if (url.searchParams.get('ancestorThreadId') !== parent.id) return { data: [parent], nextCursor: null };
        if (url.searchParams.get('cursor') === 'more-children') return { data: [review], nextCursor: null };
        return { data: [agent('older', 'idle')], nextCursor: 'more-children' };
      },
    },
  });
  try {
    await f.open(parent.id);
    const panel = f.page.getByRole('complementary', { name: 'Agents in this chat' });
    const check = async (total: number, ...working: string[]) => {
      await panel.getByText(`${working.length} working · ${total} total`, { exact: true }).waitFor();
      const rows = panel.locator('.team-row[data-thread-id]');
      assert.deepEqual(await rows.evaluateAll((nodes: HTMLElement[]) => nodes.map(n => n.dataset.threadId).sort()), working.sort());
      assert.equal(await panel.locator('.team-row.working').count(), working.length);
    };
    const activity = (agentThreadId: string, kind: string, id: string) => {
      const item = { type: 'subAgentActivity', id, kind, agentThreadId, agentPath: `/root/${agentThreadId}`,
        model: null, reasoningEffort: null };
      for (const method of ['item/started', 'item/completed'])
        f.emit('message', { method, params: { threadId: parent.id, turnId: 'run', item } });
    };
    await check(2);
    activity('review', 'started', 'spawn-review');
    await check(2, 'review');
    activity('review', 'completed', 'subagent-completed-first');
    await check(2);
    // Both send_message and followup_task report "interacted". Only the latter restarted review.
    const response = f.page.waitForResponse((r: { url(): string }) =>
      new URL(r.url()).searchParams.get('cursor') === 'more-children');
    activity('review', 'interacted', 'message');
    await (await response).finished();
    activity('verify', 'started', 'spawn-verify');
    await check(3, 'verify');
    review = agent('review', 'active');
    activity('review', 'interacted', 'followup');
    await check(3, 'review', 'verify');
    activity('review', 'completed', 'subagent-completed-first');
    activity('verify', 'completed', 'subagent-completed-parallel');
    await check(3, 'review');
    f.emit('message', { method: 'turn/started', params: {
      threadId: 'review', turn: { id: 'second', status: 'inProgress', items: [] },
    } });
    activity('review', 'completed', 'subagent-completed-older');
    activity('verify', 'started', 'spawn-another');
    await check(3, 'review', 'verify');
    activity('review', 'completed', 'subagent-completed-second');
    await check(3, 'verify');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Agents includes later pages on open while the sidebar still loads them on demand', async () => {
  const team = Array.from({ length: 103 }, (_, i) => ({
    ...children[0], id: `worker-${i + 1}`, name: `Worker ${i + 1}`, status: { type: i === 102 ? 'active' : 'idle' },
  }));
  let laterReads = 0;
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, width: 1440, height: 1000, threads: [parent],
    routes: { '/api/threads': async (_: unknown, url: URL) => {
      if (url.searchParams.get('ancestorThreadId') !== parent.id) return { data: [parent], nextCursor: null };
      if (!url.searchParams.has('cursor')) return { data: team.slice(0, 100), nextCursor: 'later' };
      laterReads++;
      await delayed;
      return { data: team.slice(99), nextCursor: laterReads === 1 ? 'later' : null };
    } },
  });
  try {
    await f.open(parent.id);
    const panel = f.page.getByRole('complementary', { name: 'Agents in this chat' });
    await panel.getByText('0 working · 100 total', { exact: true }).waitFor();
    const status = (threadId: string, type: string) =>
      f.emit('message', { method: 'thread/status/changed', params: { threadId, status: { type } } });
    status('worker-102', 'active');
    status('worker-100', 'active');
    await panel.locator('[data-thread-id="worker-100"].working').waitFor();
    release();
    await panel.getByText('3 working · 103 total', { exact: true }).waitFor();
    assert.deepEqual(await panel.locator('.team-row.working').evaluateAll(
      (rows: HTMLElement[]) => rows.map(row => row.dataset.threadId).sort()), ['worker-100', 'worker-102', 'worker-103']);
    assert.equal(laterReads, 1, 'a repeated cursor ends the automatic scan');
    await panel.getByRole('button', { name: 'Working agents only' }).click();
    assert.equal(await panel.locator('.team-row[data-thread-id]').count(), 103);
    const sidebar = f.page.locator('aside.sidebar');
    await sidebar.getByRole('button', { name: `Expand agents in ${parent.name}`, exact: true }).click();
    const more = sidebar.getByRole('button', { name: `More agents from ${parent.name}`, exact: true });
    await more.waitFor();
    const last = sidebar.locator('.thread-row[data-thread-id="worker-103"]');
    assert.equal(await last.count(), 0);
    await more.click();
    await last.waitFor();
    await more.waitFor({ state: 'detached' });
    assert.equal(await panel.locator('.team-row[data-thread-id]').count(), 103);
    assert.deepEqual(f.errors, []);
  } finally { release(); await f.close(); }
});

test('Agents shows the five leads and their 45 helpers, even when a lead becomes idle', async () => {
  const agent = (id: string, parentThreadId: string) => ({
    ...children[0], id, name: id, parentThreadId, status: { type: 'active' },
  });
  const leads = Array.from({ length: 5 }, (_, i) => agent(`lead-${i}`, parent.id));
  const helpers = leads.flatMap(lead => Array.from({ length: 9 }, (_, i) => agent(`${lead.id}-helper-${i}`, lead.id)));
  const other = agent('unrelated', 'another-chat');
  const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, width: 1440, height: 1000, threads: [parent],
    routes: { '/api/threads': (_: unknown, url: URL) => {
      if (url.searchParams.get('ancestorThreadId') !== parent.id) return { data: [parent, other], nextCursor: null };
      if (url.searchParams.get('cursor')) return { data: [...leads, helpers[0]], nextCursor: null };
      return { data: helpers, nextCursor: 'leads' };
    } },
  });
  try {
    await f.open(parent.id);
    const panel = f.page.getByRole('complementary', { name: 'Agents in this chat' });
    const rows = panel.locator('.team-row[data-thread-id]');
    await panel.getByText('50 working · 50 total', { exact: true }).waitFor();
    assert.equal(await rows.count(), 50);
    assert.equal(await panel.locator('[data-thread-id="unrelated"]').count(), 0);
    const status = (threadId: string, type: string) =>
      f.emit('message', { method: 'thread/status/changed', params: { threadId, status: { type } } });
    status('lead-0', 'idle');
    await panel.getByText('49 working · 50 total', { exact: true }).waitFor();
    await panel.locator('[data-thread-id="lead-0-helper-0"]').waitFor();
    status('lead-0-helper-0', 'idle');
    await panel.getByText('48 working · 50 total', { exact: true }).waitFor();
    await panel.getByRole('button', { name: 'Working agents only' }).click();
    assert.equal(await rows.count(), 50);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
