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
    for (const lead of leads) {
      const branch = panel.locator(`.team-branch[data-agent-id="${lead.id}"]`);
      const direct = branch.locator(':scope > .team-children > li');
      assert.deepEqual(await direct.evaluateAll((items: HTMLElement[]) => items.map(item => item.dataset.agentId).sort()),
        helpers.filter(helper => helper.parentThreadId === lead.id).map(helper => helper.id).sort());
    }
    assert.equal(await panel.locator('[data-thread-id="unrelated"]').count(), 0);
    const status = (threadId: string, type: string) =>
      f.emit('message', { method: 'thread/status/changed', params: { threadId, status: { type } } });
    status('lead-0', 'idle');
    await panel.getByText('49 working · 50 total', { exact: true }).waitFor();
    await panel.locator('.team-row.idle[data-thread-id="lead-0"]').waitFor();
    assert.equal(await rows.count(), 50, 'an idle lead remains visible above working helpers');
    await panel.locator('[data-thread-id="lead-0-helper-0"]').waitFor();
    status('lead-0-helper-0', 'idle');
    await panel.getByText('48 working · 50 total', { exact: true }).waitFor();
    assert.equal(await rows.count(), 49, 'the idle leaf is filtered while its lead stays');
    for (const helper of helpers.filter(item => item.parentThreadId === 'lead-1')) status(helper.id, 'idle');
    const count = panel.getByText('39 working · 50 total', { exact: true });
    await count.waitFor();
    const branch = panel.locator('.team-branch[data-agent-id="lead-1"]');
    const expand = branch.getByRole('button', { name: 'Expand lead-1', expanded: false });
    await expand.getByText('9', { exact: true }).waitFor();
    assert.equal(await branch.locator('.team-row.idle').count(), 0);
    await expand.press('Enter');
    assert.equal(await branch.locator('.team-row.idle').count(), 9);
    assert.equal(await panel.locator('[data-thread-id="lead-0-helper-0"]').count(), 0, 'only the opened team reveals idle reports');
    await count.waitFor();
    await branch.getByRole('button', { name: 'Collapse lead-1', expanded: true }).click();
    assert.equal(await branch.locator('.team-row.idle').count(), 0);
    await panel.getByRole('button', { name: 'Working agents only' }).click();
    assert.equal(await rows.count(), 50);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('switching nested siblings during a team scan keeps the final page and reads each cursor once', async () => {
  const member = (id: string, parentThreadId: string, type = 'active') => ({
    id, name: id, cwd: CWD, parentThreadId, status: { type },
    source: { subAgent: { thread_spawn: { parent_thread_id: parentThreadId, agent_path: `/root/lead/${id}` } } },
  });
  const lead = member('lead', parent.id, 'idle');
  const first = member('first', lead.id), second = member('second', lead.id);
  const middle = member('middle', lead.id), last = member('last', lead.id);
  const reads: string[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, width: 1440, height: 1000, threads: [parent, lead, first, second],
    routes: {
      '/api/threads': async (_: unknown, url: URL) => {
        const owner = url.searchParams.get('ancestorThreadId');
        if (!owner) return { data: [parent, lead, first, second], nextCursor: null };
        if (owner !== parent.id) return { data: [], nextCursor: null };
        const cursor = url.searchParams.get('cursor') ?? 'start';
        reads.push(cursor);
        if (cursor === 'start') return { data: [lead, first, second], nextCursor: 'middle' };
        if (cursor === 'middle') { await held; return { data: [middle], nextCursor: 'last' }; }
        return { data: [last], nextCursor: null };
      },
      ...Object.fromEntries([first, second].flatMap(thread => [
        [`/api/threads/${thread.id}`, () => ({ thread, data: [
          { turnId: thread.id, item: { id: thread.id, type: 'agentMessage', text: `Opened ${thread.name} worker` } },
        ], nextCursor: null })],
        [`/api/threads/${thread.id}/resume`, () => ({ thread, activeTurnId: thread.id })],
      ])),
    },
  });
  try {
    const panel = f.page.getByRole('complementary', { name: 'Agents in this chat' });
    const pending = f.page.waitForRequest((request: { url(): string }) => new URL(request.url()).searchParams.get('cursor') === 'middle');
    await f.open(parent.id);
    await pending;
    for (const thread of [first, second]) {
      await panel.locator(`.team-row[data-thread-id="${thread.id}"]`).click();
      await f.page.getByText(`Opened ${thread.name} worker`, { exact: true }).waitFor();
    }
    assert.deepEqual(reads, ['start', 'middle']);
    release();
    await panel.getByText('4 working · 5 total', { exact: true }).waitFor();
    await panel.getByText('Main chat · 1 direct', { exact: true }).waitFor();
    const branch = panel.locator('.team-branch[data-agent-id="lead"]');
    await branch.getByRole('button', { name: 'Collapse lead', exact: true }).getByText('4', { exact: true }).waitFor();
    await branch.locator(':scope > .team-children > li[data-agent-id="last"]').waitFor();
    assert.equal(await branch.locator(':scope > .team-children > li').count(), 4);
    await branch.locator('.team-row.active[data-thread-id="second"]').waitFor();
    assert.deepEqual(reads, ['start', 'middle', 'last']);
    assert.deepEqual(f.errors, []);
  } finally { release(); await f.close(); }
});

test('Agents keeps uneven branches, keyboard disclosure and nested navigation scoped to their main chat', async () => {
  const member = (id: string, name: string, parentThreadId: string, type = 'idle') => ({
    id, name, cwd: CWD, parentThreadId, status: { type },
    source: { subAgent: { thread_spawn: { parent_thread_id: parentThreadId, agent_path: `/root/${id}` } } },
  });
  const lead = member('parser', 'Parser lead', parent.id);
  const review = member('review', 'Check parser', lead.id);
  const worker = member('unicode', 'Unicode checks', review.id, 'active');
  const idle = member('types', 'Type checks', lead.id);
  const side = member('release', 'Release lead', parent.id, 'active');
  const other = { ...parent, id: 'chat-b', name: 'Another project' };
  const outside = member('independent', 'Independent task', other.id, 'active');
  const team = [worker, side, idle, review, lead];
  const threads = [parent, other, ...team, outside];
  const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, width: 1440, height: 1000, threads,
    routes: {
      '/api/threads': (_: unknown, url: URL) => {
        const owner = url.searchParams.get('ancestorThreadId');
        const data = !owner ? threads : owner === parent.id ? team : owner === other.id ? [outside] :
          team.filter(member => member.parentThreadId === owner);
        return { data, nextCursor: null };
      },
      '/api/threads/unicode': () => ({ thread: worker, nextCursor: null, data: [
        { turnId: 'running', item: { id: 'status', type: 'agentMessage', text: 'Checking Unicode offsets.' } },
      ] }),
      '/api/threads/unicode/resume': () => ({ thread: worker, activeTurnId: 'running' }),
    },
  });
  try {
    const panel = f.page.getByRole('complementary', { name: 'Agents in this chat' });
    const branch = (id: string) => panel.locator(`.team-branch[data-agent-id="${id}"]`);
    const row = (id: string) => panel.locator(`.team-row[data-thread-id="${id}"]`);
    const toggle = (action: string) => panel.getByRole('button', { name: `${action} ${lead.name}`, exact: true });
    const filter = panel.getByRole('button', { name: 'Working agents only' });
    const count = panel.getByText('2 working · 5 total', { exact: true });
    await f.open(parent.id);
    await count.waitFor();
    await branch(lead.id).locator(':scope > .team-children > li[data-agent-id="review"] > .team-children > li[data-agent-id="unicode"]').waitFor();
    assert.equal(await panel.locator('.team-row.idle').count(), 2);
    assert.equal(await panel.locator('.team-row.working').count(), 2);
    assert.equal(await row(idle.id).count(), 0);
    assert.equal(await row(outside.id).count(), 0);
    assert.equal(await toggle('Collapse').getAttribute('aria-expanded'), 'true');
    await toggle('Collapse').press('Enter');
    await row(worker.id).waitFor({ state: 'hidden' });
    assert.equal(await toggle('Expand').getAttribute('aria-expanded'), 'false');
    await row(side.id).waitFor();
    await count.waitFor();
    // The nested reviewer is still expanded, but hidden behind the collapsed parser lead.
    const expandAll = panel.getByRole('button', { name: 'Expand all', exact: true });
    await expandAll.waitFor();
    await toggle('Expand').press('Space');
    await row(worker.id).waitFor();
    await panel.getByRole('button', { name: 'Collapse all', exact: true }).press('Enter');
    await row(review.id).waitFor({ state: 'hidden' });
    await expandAll.press('Enter');
    await row(worker.id).waitFor();
    await filter.click();
    await toggle('Collapse').getByText('2', { exact: true }).waitFor();
    await branch(review.id).getByRole('button', { name: 'Collapse Check parser', exact: true }).getByText('1', { exact: true }).waitFor();
    assert.equal(await branch(lead.id).locator(':scope > .team-children > li').count(), 2);
    await row(idle.id).waitFor();
    await filter.click();
    await row(worker.id).press('Enter');
    await f.page.getByText('Checking Unicode offsets.', { exact: true }).waitFor();
    await panel.locator('.team-row.active[data-thread-id="unicode"]').waitFor();
    await panel.locator('.team-row.root').getByText(parent.name, { exact: true }).waitFor();
    await row(side.id).waitFor();
    await f.open(other.id);
    await panel.getByText('1 working · 1 total', { exact: true }).waitFor();
    await row(outside.id).waitFor();
    assert.equal(await branch(lead.id).count(), 0);
    await f.open(parent.id);
    await count.waitFor();
    await row(worker.id).waitFor();
    assert.equal(await row(outside.id).count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
