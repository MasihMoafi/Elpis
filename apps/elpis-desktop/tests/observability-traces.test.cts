// Traces is Observability's management view: one objective, a few evidence-backed checkpoints per agent, paired
// quantity/quality indicators, the exact failure point and one next action. Raw turns stay behind Trajectory.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, THREADS, CWD } = require('./parity-fixture.cts');

const checkpoint = (id: string, label: string, state: string, extra: object = {}) => ({
  id, label, state, source: id === 'check' ? 'verifier' : id === 'result' ? 'worker' : 'engine', evidence: [], ...extra,
});
const traceRun = (overrides: object = {}) => ({
  id: 'run-1',
  name: 'Engine workflow name',
  goal: 'Fix export without breaking import',
  status: 'failed',
  origin: 'workflow',
  rootThreadId: 'chat-a',
  startedAt: 1_000,
  endedAt: 61_000,
  lanes: [
    {
      id: 'writer', title: 'Fix export', kind: 'implement', status: 'failed', threadId: 'writer-chat', checkThreadId: 'check-chat',
      acceptanceCriteria: ['Empty rows export correctly'], repairCount: 0,
      current: undefined,
      checkpoints: [
        checkpoint('brief', 'Brief', 'done', { evidence: [{ kind: 'proof', label: 'Acceptance evidence', detail: 'Empty rows export correctly' }] }),
        checkpoint('work', 'Work', 'done'),
        checkpoint('result', 'Result', 'claimed', { evidence: [
          { kind: 'result', label: 'Claimed result', detail: 'Export fixed; focused regression test passes.', path: 'reports/export-fix.md', threadId: 'writer-chat' },
        ] }),
        checkpoint('check', 'Check', 'failed', {
          summary: 'Check failed: empty rows still export as null',
          evidence: [{ kind: 'failure', label: 'Failure', detail: 'Check failed: empty rows still export as null', threadId: 'check-chat' }],
        }),
      ],
    },
  ],
  indicators: { lanes: 1, done: 0, active: 0, failed: 1, checkable: 1, verified: 0, repairs: 0 },
  failure: {
    reason: 'Fix export stopped with an error: empty rows still export as null.',
    laneTitle: 'Fix export', checkpoint: 'Check',
    action: { label: "Open the agent's chat", threadId: 'check-chat' },
  },
  ...overrides,
});
const traces = (runs: object[]) => ({ data: runs, generatedAt: 61_000 });
const agentThread = (id: string, name: string) => ({
  id, name, preview: name, cwd: CWD, model: 'sol', modelProvider: 'openai', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' },
});
const threads = [...THREADS, agentThread('writer-chat', 'Writer agent'), agentThread('check-chat', 'Check agent')];

for (const colorScheme of ['light', 'dark']) test(`Traces opens first with the roadmap, failure point, evidence and next action (${colorScheme})`, async () => {
  const f = await fixture({
    width: 1180, height: 780, colorScheme, threads,
    storage: { 'elpis-workflow-identities-v1': JSON.stringify({ 'run-1': { id: 'run-1', name: 'Export repair review', colour: 'blue', rootThreadId: 'chat-a' } }) },
    routes: { '/api/traces': () => traces([traceRun()]) },
  });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Observability', exact: true }).click();
    const view = page.getByRole('region', { name: 'Workflow traces' });
    await view.waitFor();
    assert.equal(await page.getByRole('radio', { name: 'Traces', exact: true }).getAttribute('aria-checked'), 'true', 'Traces is the observability home');
    const stepHelp = await view.locator('.traces-step-help > div').evaluateAll((items: HTMLElement[]) => items.map(item => [
      item.querySelector('dt')?.textContent,
      item.querySelector('dd')?.textContent,
    ]));
    assert.deepEqual(stepHelp, [
      ['Brief', 'what was asked'],
      ['Work', 'what is happening'],
      ['Result', 'what the worker claims'],
      ['Check', 'what independent verification confirms'],
    ]);
    const run = view.locator('.trace-run').first();
    await run.getByText('Export repair review', { exact: true }).waitFor();
    assert.equal(await run.getByText('Engine workflow name', { exact: true }).count(), 0, 'his workflow name replaces the engine name');
    await run.getByText('Fix export without breaking import', { exact: true }).waitFor();
    await view.getByText('0 of 1 lanes done', { exact: true }).waitFor();
    await view.getByText('0 of 1 checked', { exact: true }).waitFor();
    const states = await run.locator('.trace-step').evaluateAll((items: HTMLElement[]) => items.map(item => [
      item.querySelector('.trace-step-label')?.textContent,
      item.querySelector('.trace-step-state')?.textContent,
      item.dataset.state,
    ]));
    assert.deepEqual(states, [
      ['Brief', 'done', 'done'], ['Work', 'done', 'done'], ['Result', 'claimed', 'claimed'], ['Check', 'failed', 'failed'],
    ]);
    const failure = run.getByRole('alert');
    await failure.getByText('Failed at Check · Fix export', { exact: true }).waitFor();
    await failure.getByText(/empty rows still export as null/).waitFor();
    await run.locator('.trace-evidence > summary').click();
    await run.getByText('Export fixed; focused regression test passes.', { exact: true }).waitFor();
    await run.getByText('reports/export-fix.md', { exact: true }).waitFor();
    await failure.getByRole('button', { name: "Open the agent's chat" }).click();
    await page.locator('.thread-row.active[data-thread-id="check-chat"]').waitFor();
    await page.locator('.nav-list').getByRole('button', { name: 'Observability', exact: true }).click();
    await page.getByRole('region', { name: 'Workflow traces' }).waitFor();
    await page.locator('.trace-evidence > summary').click();
    await page.getByRole('button', { name: 'Open trajectory' }).first().click();
    await page.locator('iframe[title="Trajectory"]').waitFor();
    assert.equal(await page.getByRole('radio', { name: 'Trajectory', exact: true }).getAttribute('aria-checked'), 'true');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Traces polls only active runs, keeps good data beside a later read error, and succeeds on retry', async () => {
  let reads = 0, fail = false;
  const activeRun = traceRun({ status: 'running', failure: undefined, lanes: [{ ...traceRun().lanes[0], status: 'running', current: 'Editing exporter', checkpoints: [
    checkpoint('brief', 'Brief', 'done'), checkpoint('work', 'Work', 'current'), checkpoint('result', 'Result', 'waiting'), checkpoint('check', 'Check', 'waiting'),
  ] }], indicators: { lanes: 1, done: 0, active: 1, failed: 0, checkable: 1, verified: 0, repairs: 0 } });
  const f = await fixture({ clockTime: 100_000, routes: {
    '/api/traces': () => { reads++; return fail ? { __http: 503, error: 'History temporarily unavailable' } : traces([activeRun]); },
  } });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Observability', exact: true }).click();
    const view = page.getByRole('region', { name: 'Workflow traces' });
    await view.getByText('Now: Editing exporter', { exact: true }).waitFor();
    const firstReads = reads;
    await page.clock.runFor(4_200);
    for (const deadline = Date.now() + 1_000; reads === firstReads && Date.now() < deadline;) await new Promise(resolve => setTimeout(resolve, 25));
    assert.ok(reads > firstReads, 'an active trace polls');
    fail = true;
    await view.getByRole('button', { name: 'Refresh traces' }).click();
    await view.getByRole('alert').filter({ hasText: 'History temporarily unavailable' }).waitFor();
    assert.equal(await view.getByText('Now: Editing exporter', { exact: true }).count(), 1, 'a failed refresh does not erase the last good trace');
    fail = false;
    const retryReads = reads;
    await view.getByRole('button', { name: 'Retry traces' }).click();
    for (const deadline = Date.now() + 1_000; reads === retryReads && Date.now() < deadline;) await new Promise(resolve => setTimeout(resolve, 25));
    await view.getByRole('alert').filter({ hasText: 'History temporarily unavailable' }).waitFor({ state: 'detached' });
    assert.equal(await view.getByText('History temporarily unavailable', { exact: true }).count(), 0);
  } finally { await f.close(); }
});

test('an empty Traces page says what appears here and keeps the other observability pages available', async () => {
  const f = await fixture({ routes: { '/api/traces': () => traces([]), '/api/smart-prune': () => ({ data: [], nextCursor: null }) } });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Observability', exact: true }).click();
    await page.getByText('No workflow traces yet. Run a Workflows team or agent graph; its roadmap appears here.', { exact: true }).waitFor();
    await page.getByRole('radio', { name: 'Smart Prune', exact: true }).click();
    await page.getByRole('region', { name: 'Smart Prune history' }).waitFor();
    assert.equal(await page.getByRole('radio', { name: 'Traces', exact: true }).count(), 1);
  } finally { await f.close(); }
});
