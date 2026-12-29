const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { fixture, THREADS } = require('./parity-fixture.cts');

async function checkAgentList(panel: import('playwright-core').Locator) {
  const list = panel.locator('.team-list');
  const last = list.locator('.team-row[data-thread-id]').last();
  const filter = panel.getByRole('button', { name: 'Working agents only' });
  const tooltip = panel.page().getByRole('tooltip').filter({ hasText: 'GPT-6.1-Sol · high' });
  assert.equal(await panel.locator('.agent-model').count(), 0);
  const original = await panel.evaluate(el => el.style.width);
  try {
    for (const width of [300, 360]) {
      if (width === 360) await panel.evaluate(el => { el.style.width = '360px'; });
      assert.equal(await panel.evaluate(el => el.getBoundingClientRect().width), width);
      await last.scrollIntoViewIfNeeded();
      assert.ok(await list.evaluate(el => el.scrollTop > 0 && el.scrollWidth <= el.clientWidth + 1), `vertical scrolling only at ${width}px`);
      assert.ok(await filter.evaluate(el => {
        const button = el.getBoundingClientRect();
        const heading = el.closest('.team-heading')!.getBoundingClientRect();
        const panel = el.closest('.team-panel')!.getBoundingClientRect();
        return heading.top >= panel.top && heading.bottom <= panel.bottom &&
          el.contains(document.elementFromPoint(button.x + button.width / 2, button.y + button.height / 2));
      }), 'the heading stays in view and the filter can be clicked');
      assert.ok(await last.locator('.team-title').evaluate(el => {
        const title = el.getBoundingClientRect();
        const list = el.closest('.team-list')!.getBoundingClientRect();
        return title.width > 0 && title.height > 0 && title.top >= list.top && title.bottom <= list.bottom &&
          title.left >= list.left && title.right <= list.right;
      }), 'the last worker title is visible inside the list');
      await last.hover();
      await tooltip.waitFor();
      await filter.hover();
      await tooltip.waitFor({ state: 'hidden' });
    }
  } finally { await panel.evaluate((el, width) => { el.style.width = width; }, original); }
}

async function waitForCenteredCard(page: import('playwright-core').Page, threadId: string) {
  await page.waitForFunction(id => {
    const pane = document.querySelector('.react-flow__pane')?.getBoundingClientRect();
    const card = document.querySelector(`.react-flow__node[data-id="thread:${id}"]`)?.getBoundingClientRect();
    return pane && card && Math.abs(card.x + card.width / 2 - pane.x - pane.width / 2) < 4 &&
      Math.abs(card.y + card.height / 2 - pane.y - pane.height / 2) < 4;
  }, threadId);
}

test('Map follows a paged native team through the leads to the last worker', async () => {
  const root = { ...THREADS[0], status: { type: 'active' } };
  const member = (id: string, parent: string) => ({
    id, name: id, cwd: root.cwd, status: { type: 'active' }, model: 'sol', reasoningEffort: 'high',
    source: { subAgent: { thread_spawn: { parent_thread_id: parent, agent_path: parent === root.id ? `/root/${id}` : `/root/${parent}/${id}` } } },
  });
  const leads = Array.from({ length: 5 }, (_, i) => member(`lead-${i + 1}`, root.id));
  const workers = leads.flatMap(lead => Array.from({ length: 9 }, (_, i) => member(`${lead.id}-worker-${i + 1}`, lead.id)));
  const team = [...leads, ...workers];
  const last = workers.at(-1)!;
  const shuffled = [...workers].sort((a, b) => a.id.slice(-1).localeCompare(b.id.slice(-1)));
  const reads: string[] = [];
  const f = await fixture({ width: 1440, height: 1280, running: true, threads: [root, ...THREADS.slice(1), ...team],
    storage: { 'elpis-workflows-view-v1': 'map' }, routes: {
      '/api/sessions-map': () => ({ nodes: [], edges: [] }),
      '/api/workflows/workspace': () => ({ cwd: root.cwd }),
      '/api/threads': (_: unknown, url: URL) => {
        const ancestor = url.searchParams.get('ancestorThreadId');
        if (url.searchParams.get('archived') === 'true') return { data: [], nextCursor: null };
        if (!ancestor) return { data: [root, ...THREADS.slice(1)], nextCursor: null };
        reads.push(ancestor);
        if (ancestor !== root.id) return { data: [], nextCursor: null };
        return url.searchParams.get('cursor') === 'remaining'
          ? { data: [leads.at(-1), ...shuffled.slice(20)], nextCursor: null }
          : { data: [root, ...shuffled.slice(0, 20), ...leads], nextCursor: 'remaining' };
      },
      [`/api/threads/${last.id}`]: () => ({ thread: last, nextCursor: null,
        data: [{ turnId: 'work', item: { id: 'output', type: 'agentMessage', text: 'Final worker result' } }] }),
    },
  });
  try {
    await f.open(root.id);
    const { page } = f;
    const panel = page.getByRole('complementary', { name: 'Agents in this chat' });
    await panel.getByText('50 working · 50 total', { exact: true }).waitFor();
    const visibleAgents = () => panel.locator('.team-row[data-thread-id]:visible').evaluateAll(
      (rows: HTMLElement[]) => rows.map(row => row.dataset.threadId).sort());
    assert.deepEqual(await visibleAgents(), team.map(t => t.id).sort());
    assert.equal(await panel.locator('.team-branch[data-agent-id]:has(> .team-children)').count(), 5);
    await checkAgentList(panel);
    const beforeCollapse = reads.length;
    for (const lead of leads) {
      const branch = panel.locator(`.team-branch[data-agent-id="${lead.id}"]`);
      const direct = branch.locator(':scope > .team-children > li');
      const collapse = branch.getByRole('button', { name: `Collapse ${lead.name}`, exact: true, expanded: true });
      await collapse.getByText('9', { exact: true }).waitFor();
      assert.equal(await collapse.getAttribute('aria-description'), `9 agents reporting directly to ${lead.name}`);
      if (lead === leads[0]) {
        await collapse.hover();
        await page.getByRole('tooltip').filter({ hasText: `9 agents reporting directly to ${lead.name}` }).waitFor();
      }
      assert.equal(await direct.count(), 9);
      const listed = await direct.locator('.team-row[data-thread-id]').evaluateAll(
        (rows: HTMLElement[]) => rows.map(row => row.dataset.threadId).sort());
      assert.deepEqual(listed, workers.filter(w => w.source.subAgent.thread_spawn.parent_thread_id === lead.id).map(w => w.id).sort());
      await collapse.click();
      await branch.getByRole('button', { name: `Expand ${lead.name}`, exact: true, expanded: false }).waitFor();
    }
    assert.deepEqual(await visibleAgents(), leads.map(lead => lead.id).sort());
    assert.equal(reads.length, beforeCollapse, 'collapsing branches does not reload the team');
    await page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    const map = page.getByRole('region', { name: 'Sessions map' });
    const nodes = map.locator('.react-flow__node');
    const edges = map.locator('.react-flow__edge');
    await edges.nth(49).waitFor({ state: 'attached' });
    const branches = map.getByRole('group', { name: 'Team branches' });
    const jump = map.getByRole('button', { name: 'Jump to team member' });
    const leadButton = (name: string) => branches.getByRole('button', { name, exact: true });
    assert.equal(await branches.isVisible(), true, 'branches are already visible when the team appears');
    assert.match(await jump.innerText(), /50 of 50 working/);
    for (const lead of leads) {
      const button = leadButton(lead.name);
      assert.match(await button.innerText(), /10\/10 working/);
      assert.equal(await button.evaluate((el: HTMLElement) => {
        const box = el.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight &&
          el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }), true, `${lead.name} is visible and reachable without moving the map`);
    }
    assert.equal(await branches.evaluate((el: HTMLElement) => {
      const panel = el.getBoundingClientRect();
      return [...document.querySelectorAll('.react-flow__node')].some(node => {
        const card = node.getBoundingClientRect();
        return card.left < panel.right && card.right > panel.left && card.top < panel.bottom && card.bottom > panel.top;
      });
    }), false, 'the branch list does not cover cards');
    const cards: { id: string; y: number; clickable: boolean }[] = await nodes.evaluateAll((elements: HTMLElement[]) => elements.map(el => ({
      id: el.dataset.id!, y: el.getBoundingClientRect().y, clickable: getComputedStyle(el).pointerEvents !== 'none',
    })));
    assert.deepEqual(cards.map(card => card.id).sort(), [root, ...team].map(t => `thread:${t.id}`).sort());
    assert.ok(cards.every(card => card.clickable));
    const wires = await edges.evaluateAll((elements: Element[]) => elements.map(el => el.getAttribute('data-id')).sort());
    assert.deepEqual(wires, team.map(t => `thread:${t.source.subAgent.thread_spawn.parent_thread_id}:thread:${t.id}`).sort());
    const positions = new Map(cards.map(({ id, y }) => [id, y]));
    for (const lead of leads) {
      const ys = workers.filter(w => w.source.subAgent.thread_spawn.parent_thread_id === lead.id)
        .map(w => positions.get(`thread:${w.id}`)!).sort((a, b) => a - b);
      assert.ok(Math.abs(positions.get(`thread:${lead.id}`)! - ys[4]!) < 4, `${lead.id} is centered on its workers`);
    }
    f.emit('message', { method: 'thread/status/changed', params: { threadId: last.id, status: { type: 'idle' } } });
    await leadButton('lead-5').filter({ hasText: '9/10 working' }).waitFor();
    assert.match(await jump.innerText(), /49 of 50 working/);
    await jump.click();
    await branches.waitFor({ state: 'hidden' });
    await page.getByRole('radio', { name: 'Scheduled', exact: true }).click();
    await page.getByRole('radio', { name: 'Map', exact: true }).click();
    await edges.nth(49).waitFor({ state: 'attached' });
    assert.equal(await branches.isVisible(), false, 'returning to this team respects the closed branch list');
    await jump.click();
    await leadButton('lead-5').click();
    await waitForCenteredCard(page, 'lead-5');
    await map.getByRole('button', { name: /fit view/i }).click();
    await map.locator(`.react-flow__node[data-id="thread:${last.id}"]`).click();
    await page.locator(`.chat-scroll[data-thread="${last.id}"]`).getByText('Final worker result', { exact: true }).waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Map reuses all three Agents pages and adds live spawns without reopening the chat', async () => {
  const root = THREADS[0];
  const children = Array.from({ length: 203 }, (_, i) => ({
    id: `agent-${i + 1}`, name: `Agent ${i + 1}`, cwd: root.cwd, parentThreadId: root.id,
    source: { subAgent: { thread_spawn: { agent_path: `/root/agent-${i + 1}` } } }, status: { type: 'idle' },
  }));
  const workers = children.slice(0, 5).flatMap(lead => Array.from({ length: 9 }, (_, i) => ({
    ...lead, id: `${lead.id}-worker-${i + 1}`, name: `Worker ${lead.id}-${i + 1}`, parentThreadId: lead.id,
    source: { subAgent: { thread_spawn: { agent_path: `/root/${lead.id}/worker-${i + 1}` } } },
  })));
  const family = [...children, ...workers];
  const last = workers.at(-1)!;
  const pages: number[] = [];
  const f = await fixture({ width: 1440, height: 1000, threads: [root], storage: { 'elpis-workflows-view-v1': 'map' }, routes: {
    '/api/threads': (_: unknown, url: URL) => {
      const query = url.searchParams;
      if (query.get('archived') === 'true') return { data: [], nextCursor: null };
      if (!query.has('ancestorThreadId')) return { data: [root], nextCursor: null };
      if (query.get('ancestorThreadId') !== root.id) return { data: [], nextCursor: null };
      const start = Number(query.get('cursor'));
      pages.push(start);
      return { data: family.slice(start, start + 100), nextCursor: start + 100 < family.length ? String(start + 100) : null };
    },
    '/api/sessions-map': () => ({
      nodes: [
        { id: `thread:${root.id}`, threadId: root.id, kind: 'chat', title: root.name, state: 'idle' },
        { id: `thread:${last.id}`, threadId: last.id, kind: 'agent', title: last.name, state: 'working' },
      ],
      edges: [{ source: `thread:${root.id}`, target: `thread:${last.id}` }],
    }),
    '/api/workflows/workspace': () => ({ cwd: root.cwd }),
  } });
  try {
    const { page } = f;
    await f.open(root.id);
    const panel = page.getByRole('complementary', { name: 'Agents in this chat' });
    await panel.getByText('0 working · 248 total', { exact: true }).waitFor();
    assert.deepEqual(pages, [0, 100, 200]);
    await page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    const map = page.getByRole('region', { name: 'Sessions map' });
    await map.locator('[data-id="thread:agent-203"]').waitFor();
    const branches = map.getByRole('group', { name: 'Team branches' });
    const search = map.getByRole('searchbox', { name: 'Search team' });
    const button = (name: string) => branches.getByRole('button', { name, exact: true });
    await search.waitFor();
    assert.equal(await map.locator('.react-flow__node').count(), 249);
    const filter = map.getByRole('combobox', { name: 'Filter teams' });
    await filter.click();
    await page.getByRole('option', { name: '5 teams of 10', exact: true }).click();
    await map.locator('[data-id="thread:agent-203"]').waitFor({ state: 'detached' });
    assert.equal(await map.locator('.react-flow__node').count(), 51);
    const choose = map.getByRole('button', { name: 'Choose teams', exact: true });
    await choose.click();
    const pick = (n: number) => page.getByRole('checkbox', { name: 'Agent ' + n + ' · 10', exact: true });
    await pick(1).click();
    await pick(5).press('Space');
    await map.locator('[data-id="thread:agent-2"]').waitFor({ state: 'detached' });
    assert.equal(await map.locator('.react-flow__node').count(), 21);
    await map.locator('[data-id="thread:agent-1-worker-9"]').waitFor();
    await map.locator('[data-id="thread:agent-5-worker-9"]').waitFor();
    await page.keyboard.press('Escape');
    await choose.click();
    assert.equal(await pick(5).getAttribute('aria-checked'), 'true');
    await page.keyboard.press('Escape');
    await filter.click();
    await page.getByRole('option', { name: 'All agents', exact: true }).click();
    await map.locator('[data-id="thread:agent-203"]').waitFor();
    await search.waitFor();
    assert.equal(await button('Solo agents').getAttribute('aria-expanded'), 'false');
    assert.equal(await button('Agent 203').count(), 0);
    await button('Expand Agent 5').press('Enter');
    await button(last.name).hover();
    await page.getByRole('tooltip').filter({ hasText: 'Assigned · ' + last.name }).waitFor();
    await button('Collapse Agent 5').click();
    assert.equal(await button(last.name).count(), 0);
    await search.fill('AGENT 203');
    await button('Agent 203').waitFor();
    assert.equal(await button('Agent 5').count(), 0);
    await search.fill('WORKER AGENT-5-9');
    await button(last.name).waitFor();
    assert.match(await button('Agent 5').innerText(), /0\/10 working/);
    assert.equal(await button('Worker agent-5-8').count(), 0);
    assert.equal(await button('Agent 203').count(), 0);
    await button(last.name).click();
    await waitForCenteredCard(page, last.id);
    assert.deepEqual(pages, [0, 100, 200], 'opening Map must not request the selected team again');
    f.emit('message', { method: 'item/completed', params: { threadId: root.id, turnId: 'live', item: {
      type: 'subAgentActivity', id: 'spawn-new', kind: 'started', agentThreadId: 'new', agentPath: '/root/new',
    } } });
    await map.locator('[data-id="thread:new"]').getByRole('img', { name: 'working' }).waitFor();
    assert.equal(await map.locator('.react-flow__node').count(), 250);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

const graph = {
  nodes: [
    { id: 'thread:chat-a', threadId: 'chat-a', title: 'Elpis', kind: 'router', state: 'working', model: 'sol' },
    { id: 'thread:chat-b', threadId: 'chat-b', title: 'Ticket worker', kind: 'worker', state: 'done' },
    { id: 'thread:chat-c', threadId: 'chat-c', title: 'Research chat', kind: 'chat', state: 'idle' },
    { id: 'thread:agent', threadId: 'agent', title: 'Research agent', kind: 'agent', state: 'failed' },
    { id: 'workflow:run', threadId: 'chat-c', title: 'Review workflow', kind: 'workflow', state: 'working' },
    { id: 'thread:review', threadId: 'review', title: 'Review agent', kind: 'agent', state: 'working' },
  ],
  edges: [
    { source: 'thread:chat-a', target: 'thread:chat-b' },
    { source: 'thread:chat-c', target: 'thread:agent' },
    { source: 'workflow:run', target: 'thread:review' },
  ],
};

for (const colorScheme of ['light', 'dark']) test(`sessions map navigation and readability (${colorScheme})`, async () => {
  let currentGraph = graph;
  const f = await fixture({ width: 1100, height: 750, colorScheme, storage: { 'elpis-workflows-view-v1': 'map' }, routes: {
    '/api/sessions-map': () => currentGraph, '/api/workflows/workspace': () => ({ cwd: '/tmp/parity-fixture' }),
  } });
  const { page } = f;
  try {
    await page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    assert.equal(await page.getByRole('radio', { name: 'Map', exact: true }).getAttribute('aria-checked'), 'true');
    const map = page.getByRole('region', { name: 'Sessions map' });
    await map.getByText('Ticket worker', { exact: true }).waitFor();
    assert.equal(await map.locator('.react-flow__node').count(), 6);
    // Wires are drawn once their cards are measured, a moment after the cards.
    await map.locator('.react-flow__edge').nth(2).waitFor({ state: 'attached' });
    assert.equal(await map.locator('.react-flow__edge').count(), 3);
    const boxes = await map.locator('.agent-node').evaluateAll((items: HTMLElement[]) => items.map(item => {
      const box = item.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    }));
    for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) {
      assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y);
    }
    const size = await map.locator('.agent-node-title').first().evaluate((el: HTMLElement) => {
      const transform = el.closest('.react-flow__viewport');
      if (!transform) throw Error('Map viewport missing');
      return parseFloat(getComputedStyle(el).fontSize) * new DOMMatrix(getComputedStyle(transform).transform).a;
    });
    // The map opens zoomed out (11 Nov, Masih: "more zoomed-out"), and its controls zoom further out and back in.
    assert.ok(size > 9 && size < 12, `the map opens zoomed out: card text renders at ${size}px`);
    const scale = () => map.locator('.react-flow__viewport').evaluate((el: HTMLElement) => new DOMMatrix(getComputedStyle(el).transform).a);
    const opened = await scale();
    await map.getByRole('button', { name: /zoom out/i }).click();
    await page.waitForTimeout(350);
    const out = await scale();
    assert.ok(out < opened, `zoom out shows more: ${opened} to ${out}`);
    await map.getByRole('button', { name: /zoom in/i }).click();
    await page.waitForTimeout(350);
    assert.ok((await scale()) > out, 'zoom in comes back');
    if (colorScheme === 'light') {
      // A re-reading never hides the cards, not for a moment: a hidden card that misses its re-measuring stays
      // hidden (GitHub, 11 Nov: "Ticket worker" was hidden for 6 s after two readings landed together).
      await page.evaluate(() => {
        const seen = window as unknown as { hiddenCards: number };
        seen.hiddenCards = 0;
        new MutationObserver(records => {
          for (const { target } of records) {
            const card = target as HTMLElement;
            if (card.classList.contains('react-flow__node') && card.style.visibility === 'hidden') seen.hiddenCards++;
          }
        }).observe(document.querySelector('.react-flow__viewport')!, { subtree: true, attributes: true, attributeFilter: ['style'] });
      });
      currentGraph = { ...graph, nodes: graph.nodes.map(node =>
        node.id === 'thread:chat-b' ? { ...node, state: 'failed' } : node) };
      await map.locator('[data-id="thread:chat-b"]').getByRole('img', { name: 'failed' }).waitFor({ timeout: 9000 });
      assert.equal(await page.evaluate(() => (window as unknown as { hiddenCards: number }).hiddenCards), 0,
        'a re-reading does not hide the cards');
    }
    const pane = map.locator('.react-flow__pane');
    const box = await pane.boundingBox(); assert.ok(box);
    // The map opens with its newest group at the top, so drag it down: the cards stay inside the pane.
    await page.mouse.move(box.x + 30, box.y + 320); await page.mouse.down();
    await page.mouse.move(box.x + 30, box.y + 450, { steps: 5 }); await page.mouse.up();
    await fs.mkdir('/tmp/elpis-map-shots', { recursive: true });
    await page.screenshot({ path: `/tmp/elpis-map-shots/${colorScheme}.png` });
    await page.mouse.wheel(0, -120);
    await page.waitForTimeout(250);
    const transform = await map.locator('.react-flow__viewport').getAttribute('style');
    assert.ok(transform, 'the map keeps a place and a zoom');
    await map.getByText('Ticket worker', { exact: true }).click();
    await page.locator('.thread-row.active[data-thread-id="chat-b"]').waitFor();
    await page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    await map.getByText('Ticket worker', { exact: true }).waitFor();
    assert.equal(await map.locator('.react-flow__viewport').getAttribute('style'), transform);
    await page.getByRole('radio', { name: 'Board', exact: true }).click();
    await page.getByRole('region', { name: 'Workflows', exact: true }).waitFor();
    await page.getByRole('radio', { name: 'Scheduled', exact: true }).click();
    assert.equal(await page.getByRole('radio', { name: 'Scheduled', exact: true }).getAttribute('aria-checked'), 'true');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('empty map keeps its switch and can show independent chats', async () => {
  const f = await fixture({ storage: { 'elpis-workflows-view-v1': 'map' }, routes: { '/api/sessions-map': (_body: unknown, url: URL) =>
    url.searchParams.get('all') ? { nodes: [graph.nodes[2]], edges: [] } : { nodes: [], edges: [] } } });
  try {
    await f.page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    await f.page.getByText('No chats with agents yet. Start a workflow on the Board, or ask Elpis to run something.').waitFor();
    await f.page.getByRole('switch', { name: 'Show all chats' }).click();
    await f.page.getByText('Research chat', { exact: true }).waitFor();
  } finally { await f.close(); }
});

// 11 Nov: a run he had named "Arash — manual review" was on the Map under the engine's name, so he could not find it.
test('a workflow run is on the Map under the name he gave it', async () => {
  const given = { run: { id: 'run', name: 'Arash — manual review', colour: 'blue', rootThreadId: 'chat-c' } };
  const f = await fixture({ width: 1100, height: 750, storage: { 'elpis-workflows-view-v1': 'map', 'elpis-workflow-identities-v1': JSON.stringify(given) }, routes: {
    '/api/sessions-map': () => graph, '/api/workflows/workspace': () => ({ cwd: '/tmp/parity-fixture' }),
    '/api/workflows/history': () => ({ data: [{ id: 'run', rootThreadId: 'chat-c', name: 'Review workflow', status: 'running', tasks: [] }] }),
  } });
  try {
    await f.page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    const map = f.page.getByRole('region', { name: 'Sessions map' });
    await map.getByText('Arash — manual review', { exact: true }).waitFor();
    assert.equal(await map.getByText('Review workflow', { exact: true }).count(), 0, 'his name replaces the engine name');
    // Negative: a card that is not a run keeps its own title.
    assert.equal(await map.getByText('Ticket worker', { exact: true }).count(), 1);
  } finally { await f.close(); }
});

test('a recorded exchange between two independent chats opens from its directed edge', async () => {
  const { captureReview } = require('./controls.cts');
  const f = await fixture({ storage: { 'elpis-workflows-view-v1': 'map' }, routes: {
    '/api/sessions-map': () => ({ nodes: [], edges: [] }),
    '/api/workflows/workspace': () => ({ cwd: '/tmp/parity-fixture' }),
    '/api/workflows/messages': () => ({ messages: [{ from: 'chat-b', to: 'chat-a', at: 1797174004910,
      text: 'Check the release gate.', item: 'command-1', turn: 'thread-turn', source: 'steer', receipt: { turn: 'recipient-turn', item: 'prompt-3' } }], before: null }),
  } });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    const edge = page.locator('.react-flow__edge[aria-label="Messages from chat-b to chat-a"]');
    await edge.waitFor({ state: 'attached' });
    assert.equal(await page.locator('.react-flow__node').count(), 2);
    await captureReview(page, 'message-graph');
    await page.getByRole('button', { name: 'Inspect messages from Write the docs to Fix the parser' }).click();
    const panel = page.getByRole('region', { name: 'Message exchange' });
    await panel.getByText('Check the release gate.').waitFor();
    await panel.getByText('Recorded in recipient chat').waitFor();
    await captureReview(page, 'message-source');
    await panel.getByRole('button', { name: 'Open source chat' }).click();
    await page.locator('.thread-row.active[data-thread-id="chat-b"]').waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('map dialogue follows the clicked wire, pages through replies and returns focus', async () => {
  const { captureReview } = require('./controls.cts');
  const sent = { from: 'chat-a', to: 'chat-b', at: 1797174004910, text: 'Send the final proof.', item: 'one', turn: 't1', source: 'sendInput' };
  const reply = { ...sent, from: 'chat-b', to: 'chat-a', at: sent.at + 500, text: 'تأیید شد. Release 42', item: 'two' };
  const f = await fixture({ width: 1100, height: 750, colorScheme: 'dark', storage: { 'elpis-workflows-view-v1': 'map' }, routes: {
    '/api/sessions-map': () => graph,
    '/api/workflows/workspace': () => ({ cwd: '/tmp/parity-fixture' }),
    '/api/workflows/messages': () => ({ messages: [reply, sent], before: null }),
  } });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    const map = page.getByRole('region', { name: 'Sessions map' });
    const panel = map.getByRole('region', { name: 'Message exchange' });
    const wire = map.locator('.react-flow__edge[aria-label="Messages from chat-a to chat-b"]');
    await wire.waitFor({ state: 'attached' });
    const workflow = page.locator('[data-nav-page="canvas"]');
    assert.ok(await workflow.evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth + 1), 'the shortcut must not clip');
    await captureReview(page, 'before-open');
    const line = wire.locator('.react-flow__edge-interaction');
    const point = await line.evaluate((el: SVGPathElement) => {
      const p = el.getPointAtLength(el.getTotalLength() * 0.1).matrixTransform(el.getScreenCTM()!);
      return { x: p.x, y: p.y };
    });
    await page.mouse.click(point.x, point.y);
    await panel.getByText(sent.text, { exact: true }).waitFor();
    assert.equal(await panel.getByText(reply.text).count(), 0, 'start on the selected direction');
    await captureReview(page, 'dialogue');
    await panel.getByRole('button', { name: 'Newer message' }).click();
    await panel.getByText(reply.text, { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
    await map.getByRole('button', { name: 'Inspect messages from Write the docs to Fix the parser' }).click();
    await panel.getByText(reply.text, { exact: true }).waitFor();
    await panel.getByRole('button', { name: 'Close exchange' }).click();
    const relation = map.locator('.react-flow__edge[data-id="thread:chat-c:thread:agent"]');
    await relation.press('Enter');
    await panel.getByText(/No recorded message/).waitFor();
    assert.equal(await panel.getByText(sent.text).count(), 0);
    await page.setViewportSize({ width: 800, height: 600 });
    await captureReview(page, 'relationship');
    await page.keyboard.press('Escape');
    assert.ok(await relation.evaluate((el: Element) => el === document.activeElement));
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('the full Map distinguishes team paths, chat messages and direct agent messages in both themes', async () => {
  const names = ['Release plan', 'Review examples', 'Check files'];
  const ids = ['chat-a', 'chat-b', 'chat-c'];
  const nodes = ids.map((threadId, i) => ({ id: 'thread:' + threadId, threadId, title: names[i],
    kind: i ? 'agent' : 'chat', state: 'done' }));
  const edges = nodes.slice(1).map(n => ({ source: nodes[0]!.id, target: n.id }));
  const messages = [[0, 1], [1, 2], [2, 1]].map(([a, b], i) => ({
    from: ids[a!], to: ids[b!], item: 'demo-' + i, turn: '', source: 'inbox', opened: true,
    text: ['Please verify both examples.', 'What is missing?', 'The second needs sample.csv.'][i], at: 1797174004910 + i,
  }));
  for (const colorScheme of ['light', 'dark'] as const) {
    const f = await fixture({ width: 1280, height: 800, colorScheme,
      storage: { 'elpis-workflows-view-v1': 'map', 'elpis-theme': colorScheme },
      threads: ids.map((id, i) => ({ ...THREADS[0], id, name: names[i] })),
      routes: {
        '/api/sessions-map': () => ({ nodes, edges }),
        '/api/workflows/workspace': () => ({ cwd: '/tmp/parity-fixture' }),
        '/api/workflows/messages': () => ({ messages, before: null }),
      } });
    try {
      const { page } = f;
      await page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
      const map = page.getByRole('region', { name: 'Sessions map' });
      const legend = map.getByRole('group', { name: 'Map connections' });
      const colors = [];
      for (const name of ['Team', 'Chat', 'Agent to agent']) {
        const mark = legend.getByText(name, { exact: true });
        await mark.waitFor();
        colors.push(await mark.evaluate((el: HTMLElement) => getComputedStyle(el).color));
      }
      assert.equal(new Set(colors).size, 3);
      for (const [i, note] of messages.entries()) {
        const path = map.locator(`.react-flow__edge[aria-label="Messages from ${note.from} to ${note.to}"] .react-flow__edge-path`);
        const stroke = await path.evaluate((el: SVGElement) => getComputedStyle(el).stroke);
        assert.equal(stroke, colors[i === 0 ? 1 : 2]);
        const from = names[ids.indexOf(note.from!)]!, to = names[ids.indexOf(note.to!)]!;
        const button = map.getByRole('button', { name: `Inspect messages from ${from} to ${to}` });
        await button.click();
        const panel = map.getByRole('region', { name: 'Message exchange' });
        await panel.getByText(note.text!, { exact: true }).waitFor();
        await page.keyboard.press('Escape');
        await panel.waitFor({ state: 'detached' });
      }
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  }
});

test('two chats can each send and receive without covering another exchange', async () => {
  const { captureReview } = require('./controls.cts');
  const names = ['Fix the parser', 'Write the docs', 'Plan the release'];
  const ids = ['chat-a', 'chat-b', 'chat-c'];
  const messages = [[0, 1], [1, 0], [0, 2], [2, 0]].map(([from, to], i) => ({
    from: ids[from!], to: ids[to!], text: `Message ${i}`, description: `Inspect messages from ${names[from!]} to ${names[to!]}`,
    item: String(i), at: 1797174004910 + i, turn: '', source: 'inbox', opened: true,
  }));
  // Let the cards arrive first. Their exchanges must work even if another graph read stalls.
  let sendMessages = () => {}, finishRefresh = () => {}, reads = 0;
  const history = new Promise<void>(resolve => { sendMessages = resolve; });
  const refresh = new Promise<void>(resolve => { finishRefresh = resolve; });
  const f = await fixture({ width: 1100, height: 750, colorScheme: 'dark', storage: { 'elpis-workflows-view-v1': 'map' }, routes: {
    '/api/sessions-map': async () => {
      if (reads++ > 0) await refresh;
      return { nodes: graph.nodes.slice(0, 3), edges: [] };
    },
    '/api/workflows/workspace': () => ({ cwd: '/tmp/parity-fixture' }),
    '/api/workflows/messages': async () => { await history; return { messages, before: null }; },
  } });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    const map = page.getByRole('region', { name: 'Sessions map' });
    const panel = map.getByRole('region', { name: 'Message exchange' });
    await map.getByText('Research chat', { exact: true }).waitFor();
    assert.equal(await map.getByRole('button', { name: /Inspect messages from/ }).count(), 0);
    sendMessages();
    await map.getByRole('button', { name: messages[3]!.description }).waitFor();
    await captureReview(page, 'two-exchanges');
    for (const message of messages) {
      await map.getByRole('button', { name: message.description }).click();
      await panel.getByText(message.text, { exact: true }).waitFor();
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'detached' });
    }
    assert.deepEqual(f.errors, []);
  } finally { sendMessages(); finishRefresh(); await f.close(); }
});

test('siblings have a direct Map path, a readable exchange and separate work reports', async () => {
  const { captureReview } = require('./controls.cts');
  const siblings = {
    nodes: [
      { id: 'thread:chat-a', threadId: 'chat-a', title: 'Release guide', kind: 'chat', state: 'idle' },
      { id: 'thread:chat-b', threadId: 'chat-b', title: 'Check the links', kind: 'agent', state: 'done' },
      { id: 'thread:chat-c', threadId: 'chat-c', title: 'Run the examples', kind: 'agent', state: 'done' },
    ],
    edges: ['chat-b', 'chat-c'].map(child => ({ source: 'thread:chat-a', target: 'thread:' + child })),
  };
  const time = Date.UTC(2026, 9, 9, 9, 45, 0);
  const sent = { from: 'chat-b', to: 'chat-c', at: time, item: 'ask', turn: 'sample', source: 'sibling', text: '',
    sibling: { parent: 'chat-a', parentName: 'Release guide', sender: 'Kepler', recipient: 'Curie' } };
  const answer = { ...sent, from: 'chat-c', to: 'chat-b', at: time + 18000, item: 'answer',
    sibling: { ...sent.sibling, sender: 'Curie', recipient: 'Kepler' } };
  const message = 'Run the second example with sample.csv.';
  const report = 'Both examples ran after restoring the sample data.';
  const f = await fixture({ width: 1240, height: 780, deviceScaleFactor: 1.8, storage: {
    'elpis-workflows-view-v1': 'map',
    'elpis-preferences-v1': JSON.stringify({ interfaceFont: 'serif', interfaceSize: 's', selectedPalette: 'palette-teal', cornerStyle: 'rounded' }),
  }, routes: {
    '/api/sessions-map': () => siblings,
    '/api/workflows/workspace': () => ({ cwd: '/tmp/parity-fixture' }),
    '/api/workflows/messages': () => ({ messages: [answer, sent], before: null }),
    '/api/workflows/sibling-messages': () => ({
      messages: [
        { from: sent.from, sent: time, delivered: time + 1000, item: sent.item, encrypted: true },
        { from: answer.from, sent: answer.at, delivered: answer.at + 1500, item: answer.item, text: message },
      ],
      reports: [{ at: time + 35000, item: 'result', text: report, author: answer.from }],
    }),
  } });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    const map = page.getByRole('region', { name: 'Sessions map' });
    const opener = map.getByRole('button', { name: 'Sibling messages', exact: true });
    await opener.waitFor();
    await map.getByRole('button', { name: /fit view/i }).click();
    const line = map.locator('.react-flow__edge[aria-label="Messages from chat-b to chat-c"] .react-flow__edge-interaction');
    await line.waitFor({ state: 'attached' });
    await page.waitForFunction(() => {
      const first = document.querySelector('.react-flow__node[data-id="thread:chat-b"]')?.getBoundingClientRect();
      const second = document.querySelector('.react-flow__node[data-id="thread:chat-c"]')?.getBoundingClientRect();
      return first && second && Math.abs(first.x - second.x) < 1 && first.bottom < second.top;
    }, null, {timeout: 3000});
    await captureReview(page, 'sibling-paths');
    const tip = await line.evaluate((el: SVGPathElement) => {
      for (const fraction of [.2, .8, .12, .88, .04, .96]) {
        const { x, y } = el.getPointAtLength(fraction * el.getTotalLength()).matrixTransform(el.getScreenCTM()!);
        if (document.elementFromPoint(x, y) === el) return { x, y };
      }
      throw Error('The sibling path is not reachable');
    });
    await page.mouse.click(tip.x, tip.y);
    const panel = map.getByRole('region', { name: 'Sibling messages' });
    const timeline = panel.getByRole('region', { name: 'Delivery history' });
    const work = panel.getByRole('region', { name: 'Work reports' });
    const checkColumns = async (state: string) => {
      await work.getByText(report).waitFor();
      const history = await timeline.getByRole('list').boundingBox();
      const firstReport = await work.getByRole('article').first().boundingBox();
      assert.ok(history && firstReport && history.x < firstReport.x, 'the two columns must be visible');
      const lines = await work.locator('p').first().evaluate((el: HTMLElement) =>
        Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
      await captureReview(page, 'sibling-columns-' + state);
      console.log(state, { history: history.y, report: firstReport.y, width: firstReport.width, lines });
      assert.equal(lines, 1, 'keep the work report caption on one line at desktop width');
      assert.ok(Math.abs(history.y - firstReport.y) < 1, 'first delivery and first report start on the same row');
    };
    await timeline.getByText('Encrypted messages show delivery times only.').waitFor();
    await page.setViewportSize({ width: 1070, height: 780 });
    await checkColumns('encrypted');
    const row = timeline.locator('summary').first();
    await row.click();
    await timeline.getByText('This message is encrypted. Its text is unavailable.').waitFor();
    await row.click();
    assert.equal(await timeline.getByText(message).count(), 0);
    await panel.getByRole('button', { name: 'Messages from Curie to Kepler' }).click();
    await timeline.getByText(message).waitFor({ state: 'attached' });
    assert.equal(await timeline.getByText(message).isVisible(), false);
    await row.press('Enter');
    await timeline.getByText(message).waitFor();
    await checkColumns('readable');
    await row.press('Space');
    await timeline.getByText(message).waitFor({ state: 'hidden' });
    await panel.getByRole('button', { name: 'Show both directions' }).click();
    assert.equal(await timeline.getByRole('listitem').count(), 2);
    const entries = timeline.getByRole('listitem');
    const readable = entries.filter({ hasText: message });
    await readable.locator('summary').click();
    await readable.getByText(message).waitFor();
    assert.equal(await entries.first().getByText(message).count(), 0);
    await checkColumns('both');
    assert.equal(await timeline.getByText(report).count(), 0);
    await captureReview(page, 'sibling-exchange');
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
    await opener.focus();
    await page.keyboard.press('Enter');
    await panel.getByText('2 of 2 delivered').waitFor();
    await page.setViewportSize({ width: 500, height: 670 });
    assert.equal(await panel.evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth + 1), true);
    const stacked = await work.boundingBox(), above = await timeline.boundingBox();
    assert.ok(stacked && above && stacked.y >= above.y + above.height, 'stack the reports after history in a narrow pane');
    await captureReview(page, 'sibling-narrow');
    await panel.getByRole('button', { name: 'Back to Map' }).click();
    await panel.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Sibling messages');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
