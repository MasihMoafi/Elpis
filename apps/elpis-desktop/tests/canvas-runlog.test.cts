const { test } = require('node:test');
const assert = require('node:assert/strict');

const { openCanvas } = require('./canvas-fixture.cts');
const { openPatterns } = require('./controls.cts');

async function staged(options = {}) {
  let phase = 0;
  const f = await openCanvas({ ...options, listed(run: { graphId: string; tasks: { id: string; title: string; kind: string }[] }) {
    return { id: run.graphId, status: phase === 4 ? 'succeeded' : 'running', tasks: run.tasks.map(task => {
      const tally = task.title.includes('Tally'), check = task.kind === 'verify';
      const step = (tally ? 2 : 0) + (check ? 1 : 0);
      const status = phase > step ? 'succeeded' : phase === step ? 'running' : 'pending';
      return { id: task.id, status, assignedThreadId: `agent-${task.id}`, result: status === 'succeeded' && !check ? { summary: `${task.title} captured` } : null };
    }) };
  } });
  return { ...f, advance: (value: number) => { phase = value; } };
}

test('the complete chronological log retains starts, tasks, checks and actual reports; click and Enter open its agent', async () => {
  const f = await staged(); const { canvas, page } = f;
  try {
    await openPatterns(canvas);
    await canvas.getByRole('button', { name: /^Voting/ }).click();
    await canvas.getByRole('button', { name: 'Run graph', exact: true }).click();
    const log = canvas.getByRole('log', { name: 'Run log', exact: true });
    await log.getByRole('button', { name: /AGENT STARTED.*Quillon · Answer 1/ }).waitFor();
    assert.equal(await log.getByRole('button', { name: /REPORT RECEIVED/ }).count(), 0);
    for (let phase = 1; phase <= 4; phase++) {
      f.advance(phase);
      await log.getByRole('button', { name: phase === 1 ? /CHECK STARTED.*Quillon · Answer 1/ : phase === 2 ? /AGENT STARTED.*Tally/ : phase === 3 ? /CHECK STARTED.*Tally/ : /CHECK PASSED.*Tally/ }).waitFor();
    }
    const texts = await log.locator('li').allTextContents();
    assert.equal(texts.length, 20, 'all observed events survive, with no polling duplicates');
    assert.equal(texts.filter((text: string) => /DATASTORE CAPTURED/.test(text)).length, 4);
    assert.ok(texts.findIndex((text: string) => /AGENT STARTED.*Tally/.test(text)) > texts.findIndex((text: string) => /CHECK PASSED.*Orilo · Answer 3/.test(text)));
    const times = await log.locator('time').allTextContents(); assert.deepEqual(times, [...times].sort());
    await log.getByRole('button', { name: /AGENT STARTED.*Quillon · Answer 1/ }).click();
    const dashboard = canvas.getByRole('dialog', { name: 'Quillon · Answer 1 info' }); await dashboard.waitFor();
    await dashboard.getByRole('button', { name: 'Close info' }).click();
    await canvas.getByRole('radio', { name: 'Isometric', exact: true }).click();
    await log.getByRole('button', { name: /CHECK PASSED.*Tally/ }).focus(); await page.keyboard.press('Enter');
    await canvas.getByRole('dialog', { name: 'Nuvani · Tally the answers info' }).waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('the timer advances in either view and stops on completion, including a new run', async () => {
  const f = await staged(); const { canvas, page } = f;
  try {
    await canvas.getByRole('radio', { name: 'Isometric', exact: true }).click();
    await canvas.getByRole('button', { name: 'Run graph', exact: true }).click();
    const clock = canvas.getByRole('region', { name: 'Run clock', exact: true });
    await clock.waitFor(); const first = await clock.locator('strong').innerText();
    await page.waitForFunction((value: string) => document.querySelector('[aria-label="Run clock"] strong')?.textContent !== value, first);
    // 27 Oct: the clock is a small time beside the run's status in the header, not a block on the board.
    assert.equal(await clock.evaluate((el: Element) => Boolean(el.closest('.canvas-header'))), true);
    await canvas.getByRole('radio', { name: 'Flat', exact: true }).click(); await clock.waitFor();
    f.advance(4); await canvas.locator('.canvas-header').getByRole('status').filter({ hasText: 'Finished' }).waitFor();
    const ended = await clock.locator('strong').innerText(); await page.waitForTimeout(2100);
    assert.equal(await clock.locator('strong').innerText(), ended);
    await canvas.getByRole('radio', { name: 'Isometric', exact: true }).click(); assert.equal(await clock.locator('strong').innerText(), ended);
    f.advance(0); await canvas.getByRole('button', { name: 'Run graph', exact: true }).click();
    await page.waitForFunction((value: string) => document.querySelector('[aria-label="Run clock"] strong')?.textContent !== value, ended);
    assert.equal(await clock.locator('strong').innerText(), '00:00');
    assert.equal(await canvas.getByRole('log', { name: 'Run log' }).getByRole('button', { name: /REPORT RECEIVED/ }).count(), 0);
  } finally { await f.close(); }
});

test('the editable Board and its clock never announce delivery after Mother declines a checked assignment', async () => {
  const f = await openCanvas({ listed(run: { graphId: string; name: string; tasks: { id: string; title: string }[] }) {
    const writer = run.tasks[0]!;
    return {
      id: run.graphId, name: run.name, status: 'succeeded', review: { status: 'ready', error: 'The send step is missing.' },
      repair: { commit: 'a'.repeat(40), taskId: writer.id, title: writer.title },
      tasks: run.tasks.map(task => ({ id: task.id, status: 'succeeded', assignedThreadId: null })),
    };
  } });
  try {
    await f.canvas.getByRole('button', { name: 'Run graph', exact: true }).click();
    const header = f.canvas.locator('.canvas-header');
    await header.getByRole('status').filter({ hasText: 'Needs a fix' }).waitFor();
    await f.canvas.getByRole('img', { name: 'Needs a fix', exact: true }).waitFor();
    assert.doesNotMatch(await header.innerText(), /Finished|Run done/i);
    assert.match(await f.canvas.getByRole('region', { name: 'Run clock' }).innerText(), /Elapsed/i);
  } finally { await f.close(); }
});

test('failed checks stay in the log, explain blocked inputs, and stop the clock without inventing reports', async () => {
  const f = await openCanvas({ listed(run: { graphId: string; tasks: { id: string; title: string; kind: string }[] }) { return { id: run.graphId, status: 'failed', tasks: run.tasks.map((task, index) => ({ id: task.id, status: index === 1 ? 'failed' : index === 0 ? 'succeeded' : 'blocked', assignedThreadId: null, result: null })) }; } });
  try {
    await f.canvas.getByRole('button', { name: 'Run graph', exact: true }).click();
    const log = f.canvas.getByRole('log', { name: 'Run log' }); await log.getByRole('button', { name: /CHECK FAILED/ }).first().waitFor();
    assert.equal(await log.getByRole('button', { name: /REPORT RECEIVED/ }).count(), 0);
    await log.getByRole('button', { name: /CHECK FAILED/ }).first().click();
    const dashboard = f.canvas.getByRole('dialog', { name: / info$/ }); await dashboard.waitFor();
    await dashboard.getByRole('button', { name: 'Close info' }).click();
    await log.getByRole('button', { name: /INPUT BLOCKED.*Nuvani · Join the parts/ }).first().click();
    const clock = f.canvas.getByRole('region', { name: 'Run clock' }); const ended = await clock.locator('strong').innerText();
    await f.page.waitForTimeout(1600); assert.equal(await clock.locator('strong').innerText(), ended);
  } finally { await f.close(); }
});

test('an interrupted stage stops the clock and polling even when the next stage or its report is waiting', async () => {
  const graph = { name: 'Staged run', maxAgents: 11, edges: [], nodes: Array.from({ length: 11 }, (_, i) => ({
    id: `writer-${i}`, type: 'agent', position: { x: 240 + Math.floor(i / 6) * 260, y: (i % 6) * 100 },
    data: { title: `Writer ${i}`, instruction: 'Write the result', model: null, writeScopes: ['src'], acceptanceCriteria: [] },
  })) };
  for (const blocked of ['graph-1', 'graph-2']) {
    const reason = 'The outcome is unknown. Check the project before repeating the work.';
    let reads = 0;
    const f = await openCanvas({ graph, listed(run: { graphId: string; tasks: { id: string }[] }) {
      reads++;
      const status = run.graphId === blocked ? 'blocked' : 'succeeded';
      return { id: run.graphId, status, error: status === 'blocked' ? reason : null,
        tasks: run.tasks.map(task => ({ id: task.id, status, assignedThreadId: null })) };
    } });
    try {
      await f.canvas.getByRole('button', { name: 'Run graph', exact: true }).click();
      await f.canvas.locator('.canvas-header').getByRole('status').filter({ hasText: 'Blocked' }).waitFor();
      const log = f.canvas.getByRole('log', { name: 'Run log' });
      await log.getByText(/RUN BLOCKED.*outcome is unknown/).waitFor();
      assert.equal(await f.canvas.getByRole('region', { name: 'Workflow error details' }).innerText(), reason);
      assert.equal(await f.canvas.getByRole('button', { name: 'Stop run' }).count(), 0);
      assert.equal(f.runs.length, blocked === 'graph-1' ? 1 : 2);
      const clock = f.canvas.getByRole('region', { name: 'Run clock' });
      const stopped = await clock.innerText(), count = reads;
      assert.match(stopped, /Run ended/i);
      await f.page.waitForTimeout(2800);
      assert.equal(reads, count, 'no more requests for the interrupted run');
      assert.equal(await clock.innerText(), stopped);
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  }
});

test('a cancelled writer with an unconfirmed tool points to project review instead of another launch', async () => {
  const f = await openCanvas({ listed(run: { graphId: string; tasks: { id: string }[] }) {
    return { id: run.graphId, status: 'cancelled', tasks: run.tasks.map((task, index) => ({
      id: task.id, status: 'cancelled', assignedThreadId: null,
      ...(index === 0 ? { ledgerTaskId: 'draft', ledgerOutcomeUnknown: true } : {}),
    })) };
  } });
  try {
    await f.canvas.getByRole('button', { name: 'Run graph', exact: true }).click();
    const notice = await f.canvas.getByRole('region', { name: 'Workflow error details' }).innerText();
    assert.match(notice, /Ledger task draft.*Check the project before repeating the work/);
    assert.doesNotMatch(notice, /try Run graph again/);
    assert.equal(f.runs.length, 1);
  } finally { await f.close(); }
});
