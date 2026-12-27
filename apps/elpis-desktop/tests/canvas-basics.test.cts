// The basics every node editor has (Blender, ComfyUI, Resolve, Node-RED, Slate; lat.md/tasks.md, 17 October 2026):
// undo and redo, copy and paste with the wires among the copies, duplicate, delete keeping the flow, right-click
// menus on agents, the board and wires, F2 to rename, and Home to fit the whole graph.
import type { Locator, Page } from 'playwright-core';
import type { CanvasGraph, CanvasNode } from '../lib/canvas.ts';
import type { CanvasHelpers } from './canvas-fixture.cts';
type PlanBody = Parameters<CanvasHelpers['planFor']>[0];
type RecordedBody = PlanBody & { cwd: string; rootThreadId: string; tasks: { writeScopes: string[] }[]; maxConcurrency: number; isolation?: string };
type ParityOptions = { colorScheme?: string; cwd?: string; width?: number; height?: number; storage?: Record<string, string>; routes?: Record<string, (body: PlanBody) => unknown> };
type ParityFixture = { page: Page; posts: { path: string; body: RecordedBody }[]; errors: string[]; emit(event: string, data: unknown): void; close(): Promise<void> };
type ChatTabs = { activeId: string; tabs: { threadId: string }[] };
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { openCanvas, planFor }: CanvasHelpers = require('./canvas-fixture.cts');
const { assertUiFit }: { assertUiFit(locator: Locator, label: string): Promise<void> } = require('./ui-fit.cts');
const { openBoardTools, captureReview, chooseOption, chooseTheme }: { openBoardTools(scope: Locator | Page): Promise<void>; captureReview(page: Page, name: string): Promise<void>; chooseOption(locator: Locator, value: unknown): Promise<void>; chooseTheme(page: Page, theme: string): Promise<void> } = require('./controls.cts');
const { fixture, THREADS }: { fixture(options?: ParityOptions): Promise<ParityFixture>; THREADS: { id: string; [key: string]: unknown }[] } = require('./parity-fixture.cts');
function required<T>(value: T | null | undefined): T { assert(value !== null && value !== undefined); return value; }
const reportPlan = (body: PlanBody) => ({ name: 'Harbor review', agents: [{ key: 'evidence', title: 'Review evidence', prompt: body.goal, folders: [], doneWhen: ['Return the observed findings'], waitsFor: [] }] });

test('the Mother starts on ChatGPT Astra and uses the selected route for the next plan', async () => {
  const astra = { id: 'astra', model: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra',
    supportedReasoningEfforts: [{ reasoningEffort: 'high' }, { reasoningEffort: 'persistent' }] };
  const sol = { id: 'sol', model: 'gpt-6.1-sol', displayName: 'Sol 6.1' };
  const f = await openCanvas({ tools: false, providerModels: { openai: [sol, astra] },
    settings: { main: { provider: 'openai', model: astra.model } } });
  try {
    const picker = f.canvas.getByRole('combobox', { name: 'Mother agent model', exact: true });
    const request = f.canvas.getByRole('textbox', { name: 'Workflow request', exact: true });
    await picker.getByText(astra.displayName, { exact: true }).waitFor();
    for (const [index, model] of [astra, sol, astra].entries()) {
      if (index) await chooseOption(picker, 'openai|' + model.model);
      await request.fill('Design option ' + index + ' from scratch');
      const [response] = await Promise.all([f.page.waitForResponse('**/api/canvas/plan'), request.press('Enter')]);
      assert.deepEqual(response.request().postDataJSON().motherModel, {
        model: model.model, provider: 'openai', ...(model === astra ? { reasoningEffort: 'persistent' } : {}),
      });
      await f.canvas.getByRole('button', { name: 'Run graph', exact: true }).waitFor();
    }
    assert.equal(f.runs.length, 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a new Board plans directly from one request and waits for an explicit run', async () => {
  const f = await openCanvas({ tools: false, width: 960, height: 750 });
  try {
    const { canvas, page } = f;
    const request = canvas.getByRole('textbox', { name: 'Workflow request', exact: true });
    const create = canvas.getByRole('button', { name: 'New workflow', exact: true });
    const tools = canvas.getByRole('button', { name: 'Board tools', exact: true });
    await request.waitFor();
    assert.equal(await canvas.getByRole('textbox').count(), 1);
    assert.equal(await tools.getAttribute('aria-expanded'), 'false');
    assert.equal(await canvas.getByRole('combobox', { name: 'Workflow pattern' }).count(), 0);
    assert.equal(await canvas.getByRole('button', { name: /^(Run graph|Update current|Add agent|Mother agent|History|Prepare team)$/ }).count(), 0);
    assert.equal(await canvas.locator('.react-flow:visible, .iso-board:visible').count(), 0);
    assert.equal(await create.isDisabled(), true);
    await captureReview(page, 'workflow-first-prompt');
    const goal = 'Build a dark theme from scratch.\nمتن فارسی را هم بررسی کن.';
    await request.fill(goal);
    await request.press('Control+Enter');
    await request.press('Meta+Enter');
    await request.blur();
    await page.keyboard.press('Control+Enter');
    assert.equal((await f.saved()).request, goal);
    assert.deepEqual(f.posts.filter(post => ['/api/canvas/plan', '/api/threads', '/api/workflows/run'].includes(post.path)), [],
      'a run shortcut cannot plan the draft or start the hidden template');
    await create.click();
    await f.agentCount(2, 'the first request reveals the planned team');
    assert.deepEqual(f.plans.map(plan => [plan.goal, plan.agents]), [[goal, []]]);
    assert.equal(await request.inputValue(), goal);
    assert.equal(await tools.getAttribute('aria-expanded'), 'false');
    await canvas.getByRole('button', { name: 'Run graph', exact: true }).waitFor();
    assert.equal(f.posts.some(post => ['/api/threads', '/api/workflows/run'].includes(post.path)), false);
    const planInView = () => page.waitForFunction(() => {
      const board = document.querySelector('[aria-label="Workflow board"]');
      const cards = board?.querySelectorAll('.react-flow__node');
      if (!board || cards?.length !== 3) return false;
      const box = board.getBoundingClientRect();
      return [...cards].every(card => {
        const rect = card.getBoundingClientRect();
        return rect.width > 0 && rect.left >= box.left && rect.right <= box.right &&
          rect.top >= box.top && rect.bottom <= box.bottom;
      });
    }, undefined, { timeout: 5000 });
    await planInView();
    await captureReview(page, 'workflow-first-plan');
    for (const width of [490, 390, 960]) {
      await page.setViewportSize({ width, height: 750 });
      await planInView();
      const row = canvas.getByRole('form', { name: 'New workflow' }).locator('.composer-controls');
      const frame = required(await row.boundingBox());
      const send = required(await create.boundingBox());
      assert.ok(Math.abs(frame.x + frame.width - send.x - send.width) <= 1, `Send pinned at ${width}px`);
      for (const button of await row.locator('button:visible').all()) {
        const rect = required(await button.boundingBox());
        assert.ok(Math.abs(rect.y + rect.height / 2 - frame.y - frame.height / 2) <= 1, `one Board row at ${width}px`);
      }
      const run = canvas.getByRole('button', { name: 'Run graph', exact: true });
      await run.click({ trial: true });
      assert.equal(await request.inputValue(), goal);
      if (width === 390) await captureReview(page, 'workflow-narrow-plan');
    }
    const card = canvas.locator('.react-flow__node').first();
    const beforeZoom = required(await card.boundingBox()).width;
    await canvas.getByRole('button', { name: /zoom in/i }).click();
    await page.waitForFunction(width => (document.querySelector('.react-flow__node')?.getBoundingClientRect().width ?? 0) > width + 1, beforeZoom);
    const chosenZoom = required(await card.boundingBox()).width;
    await page.setViewportSize({ width: 900, height: 750 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(Math.abs(required(await card.boundingBox()).width - chosenZoom) < 1, 'user zoom survives a resize');
    await request.fill('Different work');
    assert.equal(await canvas.getByRole('button', { name: 'Run graph', exact: true }).isDisabled(), true);
    await request.fill(goal);
    assert.equal(await canvas.getByRole('button', { name: 'Run graph', exact: true }).isEnabled(), true);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a running Board leaves room for both workers even with a long request', async () => {
  const request = 'Write both guides and check their controls. هر دو راهنما را بررسی کن. '.repeat(16);
  const graph: CanvasGraph = { name: 'Release guides', request, plannedRequest: request, edges: [],
    nodes: ['Workflow recovery help', 'Spoken playback recovery help'].map((title, i) => ({
      id: 'help-' + i, type: 'agent', position: { x: 310, y: i * 145 },
      data: { title, instruction: 'Review ' + title, model: null, writeScopes: [], acceptanceCriteria: ['Return findings'] },
    })) };
  const f = await openCanvas({ graph, tools: false, width: 1200, height: 818, listed: run => ({
    id: run.graphId, name: run.name, status: 'running',
    tasks: run.tasks.map(task => ({ id: task.id, status: 'running', assignedThreadId: null })),
  }) });
  try {
    await f.canvas.getByRole('button', { name: 'Run graph', exact: true }).click();
    await f.canvas.getByRole('log', { name: 'Run log' }).waitFor();
    const field = f.canvas.getByRole('textbox', { name: 'Workflow request' });
    const compact = await field.evaluate(el => el.clientHeight);
    assert.ok(compact <= 60, 'the request does not take the space of a worker card');
    await f.page.waitForFunction(() => {
      const area = document.querySelector('.agents-canvas .react-flow')!.getBoundingClientRect();
      const cards = [...document.querySelectorAll('.agents-canvas .react-flow__node')];
      return cards.length === 3 && cards.every(card => {
        const rect = card.getBoundingClientRect();
        return rect.height > 0 && rect.top >= area.top - 1 && rect.bottom <= area.bottom + 1;
      });
    });
    await captureReview(f.page, 'workflow-long-request-running');
    await field.focus();
    assert.ok(await field.evaluate(el => el.clientHeight) > compact);
    assert.equal(await field.inputValue(), request);
    await f.page.route('**/api/canvas/plan', route => route.fulfill({ status: 422, json: { error: 'Keep this draft' } }));
    const [response] = await Promise.all([
      f.page.waitForResponse('**/api/canvas/plan'),
      f.canvas.getByRole('button', { name: 'New workflow', exact: true }).click(),
    ]);
    assert.equal(response.request().postDataJSON().goal.trim(), request.trim(), 'one click submits the expanded request');
    assert.equal(f.runs.length, 1, 'designing a plan does not run it');
  } finally { await f.close(); }
});

test('a saved Board opens with its request and graph and keeps the selected agent across tools', async () => {
  const graph: CanvasGraph = { name: 'Saved review', request: 'Review the notes. بررسی کن.', nodes: [
    { id: 'reviewer', type: 'agent', position: { x: 300, y: 0 },
      data: { title: 'Reviewer', instruction: 'Review the notes.', model: null, provider: null, effort: null, writeScopes: [], acceptanceCriteria: ['Return findings'] } },
  ], edges: [] };
  const f = await openCanvas({ graph, tools: false, width: 960, height: 750 });
  try {
    const { canvas } = f;
    const tools = canvas.getByRole('button', { name: 'Board tools', exact: true });
    const request = canvas.getByRole('textbox', { name: 'Workflow request', exact: true });
    assert.equal(await tools.getAttribute('aria-expanded'), 'false');
    assert.equal(await request.inputValue(), graph.request);
    assert.equal(await canvas.getByRole('combobox', { name: 'Workflow pattern' }).count(), 0);
    await f.node('Reviewer').waitFor();
    await captureReview(f.page, 'workflow-saved-prompt');
    await request.fill('Keep this edited request');
    await f.node('Reviewer').click();
    const selected = canvas.locator('.react-flow__node-agent.selected').filter({ hasText: 'Reviewer' });
    await selected.waitFor();
    await openBoardTools(canvas);
    assert.equal(await request.inputValue(), 'Keep this edited request');
    assert.equal(await selected.count(), 1);
    await tools.click();
    assert.equal(await tools.getAttribute('aria-expanded'), 'false');
    assert.equal(await selected.count(), 1);
    assert.equal((await f.saved()).request, 'Keep this edited request');
    assert.equal(f.plans.length + f.runs.length, 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a saved manual Board requires a fresh plan for an edited request even after reopening', async () => {
  const graph: CanvasGraph = { name: 'Manual review', request: 'Check the notes.', nodes: [
    { id: 'notes', type: 'agent', position: { x: 300, y: 0 },
      data: { title: 'Review notes', instruction: 'Review the notes.', model: null, writeScopes: ['docs'], acceptanceCriteria: ['Return findings'] } },
  ], edges: [] };
  const f = await openCanvas({ graph, tools: false });
  try {
    const { canvas, page } = f;
    const run = canvas.getByRole('button', { name: 'Run graph', exact: true });
    const request = canvas.getByRole('textbox', { name: 'Workflow request', exact: true });
    const reason = canvas.getByRole('status').filter({ hasText: 'The request changed. Press Enter to create a new plan before running.' });
    assert.equal(await run.isEnabled(), true);
    const goal = 'Build a theme from scratch.\nKeep Persian labels readable.';
    await request.fill(goal);
    await reason.waitFor();
    assert.equal(await run.isDisabled(), true);
    assert.equal((await f.saved()).request, goal);
    await page.reload();
    await page.getByRole('button', { name: 'Workflows', exact: true }).click();
    await reason.waitFor();
    assert.equal(await request.inputValue(), goal);
    assert.equal(await run.isDisabled(), true);
    await f.node('Review notes').waitFor();
    await request.press('Enter');
    await f.agentCount(2, 'Enter replaces the manual plan with the revised team');
    await reason.waitFor({ state: 'hidden' });
    assert.deepEqual(f.plans.map(plan => [plan.goal, plan.agents]), [[goal, []]]);
    assert.equal(f.posts.some(post => ['/api/threads', '/api/workflows/run'].includes(post.path)), false);
    const [response] = await Promise.all([page.waitForResponse('**/api/workflows/run'), run.click()]);
    assert.equal(response.request().postDataJSON().goal, goal);
    assert.equal(f.runs.length, 1);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('first-prompt planning failures give distinct recovery steps and wait for an explicit retry', async () => {
  const cases = [
    ['Usage limit', 'Wait for it to reset'],
    ['Connection unavailable', 'Reconnect to the provider'],
    ['Timeout', 'Planning timed out.'],
  ] as const;
  const f = await openCanvas({ tools: false, extraModels: [{ id: 'opus', model: 'claude/opus', displayName: 'Opus 5.5' }] });
  try {
    const goal = 'Review the example glossary.';
    const request = f.canvas.getByRole('textbox', { name: 'Workflow request', exact: true });
    const attempts: PlanBody[] = [];
    await f.page.route('**/api/canvas/plan', route => {
      const problem = cases[attempts.length]?.[0];
      attempts.push(route.request().postDataJSON());
      return route.fulfill({ status: 503, json: { error: `Elpis could not plan: claude/opus: ${problem}` } });
    });
    await request.fill(goal);
    for (const [index, [, recovery]] of cases.entries()) {
      await request.press('Enter');
      const notice = f.canvas.getByRole('alert').filter({ hasText: recovery });
      await notice.waitFor();
      assert.match(await notice.innerText(), /claude\/opus/);
      assert.equal(await request.inputValue(), goal);
      assert.equal(attempts.length, index + 1);
      assert.equal(required(attempts[index]).goal, goal);
    }
    assert.equal((await f.saved()).request, goal);
    assert.equal(attempts.length, cases.length);
    assert.deepEqual(f.posts.filter(post => ['/api/threads', '/api/workflows/run'].includes(post.path)), []);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a Claude planning failure during Run keeps the draft and retries only with the chosen Mother model', async () => {
  const goal = 'Review the example notes.\nPreserve the glossary.';
  const graph: CanvasGraph = { name: 'Glossary review', request: goal,
    mother: { brief: goal, model: 'claude/opus', provider: null },
    nodes: [{ id: 'notes', type: 'agent', position: { x: 300, y: 0 }, data: {
      title: 'Review notes', instruction: '', model: 'gpt-6.1-sol', effort: 'high', writeScopes: ['docs'],
      acceptanceCriteria: ['List changed terms'], check: 'Confirm the glossary is unchanged.',
    } }], edges: [] };
  const retryModel = 'agy/gemini-3.8-flash-medium';
  const opus = { id: 'opus', model: 'claude/opus', displayName: 'Opus 5.5' };
  const sol = { id: 'sol', model: 'gpt-6.1-sol', displayName: 'Sol 6.1' };
  const f = await openCanvas({ graph, tools: false, providerModels: { openai: [opus, sol] }, extraModels: [
    opus,
    { id: 'flash', model: retryModel, displayName: 'Gemini 3.8 Flash (Medium)' },
  ] });
  try {
    const { page, canvas } = f;
    const run = canvas.getByRole('button', { name: 'Run graph', exact: true });
    const requestId = '00000000-0000-4000-8000-000000000042';
    const attempts: (PlanBody & { motherModel: { model: string } })[] = [];
    await page.route('**/api/canvas/plan', async route => {
      attempts.push(route.request().postDataJSON());
      if (attempts.length > 1) return route.continue();
      await route.fulfill({ status: 500, json: {
        error: 'Elpis could not plan: Claude (ACP) error: Internal error', code: 'ELPIS_REQUEST_FAILED', requestId,
      } });
    });
    const before = await f.saved();
    await run.click();
    const alert = canvas.getByRole('alert').filter({ hasText: 'Planning failed' });
    await alert.waitFor();
    const message = await alert.innerText();
    assert.ok(message.includes('Planning failed with claude/opus on Anthropic.'));
    assert.doesNotMatch(message, /ACP|Internal error/);
    assert.equal(message.includes(requestId), false);
    assert.doesNotMatch(message, /ELPIS_REQUEST_FAILED/);
    assert.match(message, /Your draft is unchanged\./);
    assert.match(message, /Choose another Mother agent model or try again\./);
    assert.doesNotMatch(message, /Elpis could not (plan|fill in the team)/);
    assert.equal(await canvas.getByRole('textbox', { name: 'Workflow request', exact: true }).inputValue(), goal);
    assert.deepEqual(await f.saved(), before);
    assert.deepEqual(attempts.map(call => [call.goal, call.motherModel]), [[goal, { model: 'claude/opus' }]]);
    assert.deepEqual(required(attempts[0]).agents.map(agent => agent.key), ['notes']);
    const launches = () => f.posts.filter(post => ['/api/threads', '/api/workflows/run'].includes(post.path));
    assert.deepEqual(launches(), []);
    const distinctModels = async (control: Locator) => {
      await control.click();
      const options = page.getByRole('option');
      for (const value of ['|claude/opus', 'openai|gpt-6.1-sol', `|${retryModel}`]) {
        const matching = options.and(page.locator(`[data-value="${value}"]`));
        await matching.first().waitFor();
        assert.equal(await matching.count(), 1, `one option for ${value}`);
        assert.equal(await matching.isEnabled(), true);
      }
      assert.equal(await options.and(page.locator('[data-value="openai|claude/opus"]')).count(), 0);
      await page.keyboard.press('Escape');
      await options.first().waitFor({ state: 'detached' });
    };
    const model = canvas.getByRole('combobox', { name: 'Mother agent model', exact: true });
    await distinctModels(model);
    await openBoardTools(canvas);
    await canvas.getByRole('button', { name: 'Mother agent', exact: true }).click();
    await distinctModels(canvas.getByRole('combobox', { name: 'Her model', exact: true }));
    await canvas.getByRole('button', { name: 'Board tools', exact: true }).click();
    await chooseOption(model, `|${retryModel}`);
    assert.equal(attempts.length, 1);
    assert.deepEqual(launches(), []);
    const [response] = await Promise.all([page.waitForResponse('**/api/workflows/run'), run.click()]);
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[1], { ...attempts[0], motherModel: { model: retryModel } });
    assert.deepEqual(launches().map(post => post.path), ['/api/threads', '/api/workflows/run']);
    assert.deepEqual(response.request().postDataJSON().motherModel, { model: retryModel });
    await alert.waitFor({ state: 'hidden' });
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

for (const colorScheme of ['light']) test(`workflows start in their sandbox without a project and keep reports scoped (${colorScheme})`, async () => {
  const sandbox = '/tmp/elpis-workflow-sandbox';
  const root = { id: 'sandbox-root', name: 'Harbor review', cwd: sandbox, status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } };
  const f = await fixture({ colorScheme, cwd: '', storage: {
    'elpis-projects-v1': JSON.stringify({ projects: [], selectedId: null }),
  }, routes: {
    '/api/workflows/workspace': () => ({ cwd: sandbox }),
    '/api/folders': () => ({ data: ['agents/previous', 'src'] }),
    '/api/canvas/plan': reportPlan,
    '/api/threads': body => body ? { thread: root } : { data: THREADS.map(thread => ({ ...thread, cwd: '' })), nextCursor: null },
    '/api/repository': () => ({ repository: false }),
    '/api/workflows/run': () => ({ graphId: '00000000-0000-0000-0000-000000000011' }),
    '/api/workflows': () => ({ data: [] }),
  } });
  try {
    const { page } = f;
    await page.getByRole('button', { name: 'Workflows', exact: true }).click();
    const canvas = page.getByRole('region', { name: 'Workflows', exact: true });
    await canvas.getByRole('button', { name: 'Choose project', exact: true }).filter({ hasText: 'Sandbox' }).waitFor();
    const request = canvas.getByRole('textbox', { name: 'Workflow request', exact: true });
    const goal = 'Review Harbor and tell me the next three steps.';
    await request.fill(goal);
    await canvas.getByRole('button', { name: 'New workflow', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.react-flow__node-agent').length === 1);
    const plan = required(f.posts.find(post => post.path === '/api/canvas/plan'));
    assert.equal(plan.body.cwd, sandbox); assert.equal(plan.body.goal, goal); assert.deepEqual(plan.body.agents, []);
    const sent = page.waitForResponse(response => response.url().endsWith('/api/workflows/run') && response.request().method() === 'POST');
    await canvas.getByRole('button', { name: 'Run graph', exact: true }).click(); await sent;
    assert.equal(required(f.posts.find(post => post.path === '/api/threads')).body.cwd, sandbox);
    const run = required(f.posts.find(post => post.path === '/api/workflows/run')).body;
    // The session's agents-at-once limit: Elpis's default 6 when settings name none (components/agents-canvas.tsx `allowed`).
    assert.equal(run.maxConcurrency, 6); assert.equal(run.isolation, undefined);
    assert.equal(f.posts.filter(post => post.path === '/api/canvas/plan').length, 1, 'running keeps the reviewed folder choices');
    assert.ok(run.tasks.every(task => task.writeScopes.length === 1 && required(task.writeScopes[0]).startsWith('agents/')), 'review tasks write only their own report/check folders');
    assert.equal(await request.inputValue(), goal);
    assert.equal(f.posts.filter(post => post.path === '/api/workflows/workspace').length, 1);
    if (process.env.ELPIS_SHOTS) await page.screenshot({ path: `${process.env.ELPIS_SHOTS}/workflow-sandbox-${colorScheme}.png` });
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a legacy Roadmap preference opens the Board without Activity and project changes keep its draft', async () => {
  const projects = [
    { id: 'one', name: 'Desktop', cwd: '/tmp/desktop' },
    { id: 'two', name: 'Study', cwd: '/tmp/study' },
  ];
  const f = await fixture({ storage: {
    'elpis-workflows-view-v1': 'roadmap',
    'elpis-projects-v1': JSON.stringify({ projects, selectedId: 'one' }),
  }, routes: {
    '/api/workflows/history': () => ({ data: [] }),
    '/api/folders': () => ({ data: [] }),
    '/api/canvas/plan': reportPlan,
  } });
  try {
    const { page } = f;
    await page.getByRole('button', { name: 'Workflows', exact: true }).click();
    const canvas = page.getByRole('region', { name: 'Workflows', exact: true });
    const request = canvas.getByRole('textbox', { name: 'Workflow request', exact: true });
    const project = canvas.getByRole('button', { name: 'Choose project', exact: true });
    await request.waitFor();
    assert.equal(await page.getByRole('radio', { name: 'Roadmap', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Project activity', exact: true }).count(), 0);
    assert.equal(await canvas.getByText('Activity', { exact: true }).count(), 0);
    await canvas.getByRole('button', { name: 'Board tools', exact: true }).click();
    assert.equal(await canvas.getByRole('button', { name: /Prepare team|Project delivery|Roadmap/ }).count(), 0);
    await canvas.getByRole('button', { name: 'Board tools', exact: true }).click();
    assert.equal(await project.getAttribute('title'), '/tmp/desktop');
    const goal = 'Review the notes.\nKeep the examples.';
    await request.fill(goal);
    await project.click();
    await page.getByRole('menuitem', { name: /Study/ }).click();
    await project.filter({ hasText: 'Study' }).waitFor();
    assert.equal(await project.getAttribute('title'), '/tmp/study');
    assert.equal(await request.inputValue(), goal);
    assert.deepEqual(f.posts.filter(post => ['/api/canvas/plan', '/api/threads', '/api/workflows/run'].includes(post.path)), []);
    const planned = page.waitForResponse(response => response.url().endsWith('/api/canvas/plan'));
    await canvas.getByRole('button', { name: 'New workflow', exact: true }).click();
    await planned;
    const plan = required(f.posts.filter(post => post.path === '/api/canvas/plan').at(-1));
    assert.equal(plan.body.cwd, '/tmp/study');
    assert.equal(plan.body.goal, goal);
    await project.click();
    await page.getByRole('menuitem', { name: /Desktop/ }).click();
    await project.filter({ hasText: 'Desktop' }).waitFor();
    assert.equal(await project.getAttribute('title'), '/tmp/desktop');
    assert.equal(await request.inputValue(), goal);
    assert.equal(f.posts.filter(post => post.path === '/api/canvas/plan').length, 1);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('choosing a workflow project stays on the board, preserves its request and can return to the sandbox', async () => {
  const sandbox = '/tmp/elpis-workflow-sandbox', project = { id: 'harbor', name: 'Harbor', cwd: '/tmp/harbor' };
  const f = await fixture({ cwd: '', storage: {
    'elpis-projects-v1': JSON.stringify({ projects: [project], selectedId: null }),
  }, routes: { '/api/workflows/workspace': () => ({ cwd: sandbox }), '/api/folders': () => ({ data: [] }), '/api/canvas/plan': reportPlan } });
  try {
    const { page } = f; await page.getByRole('button', { name: 'Workflows', exact: true }).click();
    const canvas = page.getByRole('region', { name: 'Workflows', exact: true });
    const request = canvas.getByRole('textbox', { name: 'Workflow request', exact: true });
    await request.fill('Keep this exact review request.');
    await canvas.getByRole('button', { name: 'Choose project', exact: true }).click();
    await page.getByRole('menuitem', { name: /Harbor/ }).click();
    await canvas.waitFor(); assert.equal(await request.inputValue(), 'Keep this exact review request.');
    await canvas.getByRole('button', { name: 'New workflow', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.react-flow__node-agent').length === 1);
    assert.equal(required(f.posts.filter(post => post.path === '/api/canvas/plan').at(-1)).body.cwd, project.cwd);
    await canvas.getByRole('button', { name: 'Choose project', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Use sandbox', exact: true }).click();
    await canvas.getByRole('button', { name: 'Choose project', exact: true }).filter({ hasText: 'Sandbox' }).waitFor();
    const replanned = page.waitForResponse(response => response.url().endsWith('/api/canvas/plan') && response.request().method() === 'POST');
    await canvas.getByRole('button', { name: 'New workflow', exact: true }).click(); await replanned;
    const sandboxPlan = required(f.posts.filter(post => post.path === '/api/canvas/plan').at(-1));
    assert.equal(sandboxPlan.body.cwd, sandbox); assert.equal(sandboxPlan.body.goal, 'Keep this exact review request.');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('workflow history dismisses outside and with Escape, restores focus and keeps the draft', async () => {
  const f = await fixture({ routes: { '/api/workflows/history': () => ({ data: [] }) } });
  try {
    const { page } = f;
    await page.getByRole('button', { name: 'Workflows', exact: true }).click();
    const canvas = page.getByRole('region', { name: 'Workflows', exact: true });
    const request = canvas.getByRole('textbox', { name: 'Workflow request', exact: true });
    await request.fill('Keep my unfinished workflow request.');
    await openBoardTools(canvas);
    const history = canvas.getByRole('button', { name: 'History', exact: true });
    await history.click(); await page.getByText('No workflows in history.', { exact: true }).waitFor();
    await request.click();
    await page.getByText('No workflows in history.', { exact: true }).waitFor({ state: 'hidden' });
    assert.equal(await request.inputValue(), 'Keep my unfinished workflow request.');
    await history.click(); await page.getByText('No workflows in history.', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByText('No workflows in history.', { exact: true }).waitFor({ state: 'hidden' });
    assert.equal(await history.evaluate(node => node === document.activeElement), true);
    assert.equal(await request.inputValue(), 'Keep my unfinished workflow request.');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

// 29 Oct, Masih: "similar to autocad design where I could press space and then pick a number and it would create my agents that
// way - space again, pick another number". The number acts at once: an empty board gets that pattern's team, a team is rewired.
test('Ctrl+A selects only the focused workflow editor or board', async () => {
  const f = await openCanvas();
  try {
    const { page, canvas } = f;
    await f.node('Quillon · Part 1').click();
    const selected = canvas.locator('.react-flow__node-agent.selected');
    assert.equal(await selected.count(), 1);
    await canvas.getByRole('button', { name: 'History', exact: true }).focus();
    await page.keyboard.press('Control+a');
    assert.equal(await selected.count(), 1, 'a toolbar control cannot select every node');
    assert.equal(await page.evaluate(() => window.getSelection()?.toString() ?? ''), '', 'toolbar focus cannot select the whole app');
    const request = canvas.getByRole('textbox', { name: 'Workflow request', exact: true });
    await request.fill('Only this input is selected.'); await request.press('Control+a');
    assert.deepEqual(await request.evaluate(input => { if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) throw Error('Input missing'); return [input.selectionStart, input.selectionEnd]; }), [0, 28]);
    assert.equal(await selected.count(), 1, 'text selection keeps board selection');
    await canvas.locator('.react-flow').focus(); await page.keyboard.press('Control+a');
    assert.equal(await selected.count(), 4, 'explicit board focus selects its four agents');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('offline workflows keep the exact request editable, block callbacks, and design after reconnecting', async () => {
  const f = await fixture({ width: 1440, height: 900, cwd: '/tmp/demo', storage: {
    'elpis-projects-v1': JSON.stringify({ projects: [{ id: 'p1', name: 'demo', cwd: '/tmp/demo' }], selectedId: 'p1' }),
  }, routes: { '/api/folders': () => ({ data: ['src'] }), '/api/canvas/plan': body => planFor(body) } });
  let releasePlan: (() => void) | undefined;
  try {
    const { page } = f;
    await page.getByRole('button', { name: 'Workflows', exact: true }).click();
    const canvas = page.getByRole('region', { name: 'Workflows', exact: true });
    const request = canvas.getByRole('textbox', { name: 'Workflow request', exact: true });
    await request.waitFor();
    await openBoardTools(canvas);
    f.emit('connection', { connected: false });
    const offline = canvas.getByRole('status').filter({ hasText: 'Reconnect to design or run workflows. Your draft stays editable.' });
    await offline.waitFor();
    for (const name of ['New workflow', 'Update current', 'Run graph']) assert.equal(await canvas.getByRole('button', { name, exact: true }).isDisabled(), true, name);
    const goal = 'Fix login — keep these exact words';
    await request.fill(goal);
    await canvas.getByRole('button', { name: 'Add agent', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.react-flow__node-agent').length === 5);
    const before = f.posts.length;
    // A form submit and the run shortcut must also be guarded, independently of disabled buttons.
    await canvas.getByRole('form', { name: 'New workflow', exact: true }).evaluate(form => { if (!(form instanceof HTMLFormElement)) throw Error('Form missing'); form.requestSubmit(); });
    await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
    await page.keyboard.press('Control+Enter');
    await page.waitForFunction(value => JSON.parse(localStorage.getItem('elpis-workflow-draft-v1') ?? 'null')?.request === value, goal);
    assert.deepEqual(f.posts.slice(before).filter(post => /^\/api\/(canvas\/plan|workflows\/run|threads)$/.test(post.path)), [], 'offline callbacks send no runtime mutations');
    assert.equal(await request.inputValue(), goal);
    f.emit('connection', { connected: true });
    await offline.waitFor({ state: 'detached' });
    await page.waitForFunction(() => (JSON.parse(localStorage.getItem('elpis-workflow-draft-v1') ?? 'null') as CanvasGraph | null)?.nodes.filter(node => node.type === 'agent').length === 5);
    const savedBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('elpis-workflow-draft-v1') ?? 'null'));
    const heldPlan = new Promise<void>(resolve => { releasePlan = resolve; });
    await page.route('**/api/canvas/plan', async route => { await heldPlan; await route.continue(); });
    const pendingPlan = page.waitForRequest(req => req.url().endsWith('/api/canvas/plan'));
    await canvas.getByRole('button', { name: 'New workflow', exact: true }).click();
    await pendingPlan;
    f.emit('connection', { connected: false }); await offline.waitFor();
    f.emit('connection', { connected: true }); await offline.waitFor({ state: 'detached' });
    required(releasePlan)();
    await canvas.getByRole('button', { name: 'New workflow', exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('elpis-workflow-draft-v1') ?? 'null')), savedBefore, 'a plan from the previous connection cannot replace an unchanged saved board');
    assert.equal(await canvas.locator('.react-flow__node-agent').count(), 5);
    assert.equal(f.posts.some(post => /^\/api\/(threads|workflows\/run)$/.test(post.path)), false);
    await page.unroute('**/api/canvas/plan');
    await canvas.getByRole('button', { name: 'New workflow', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.react-flow__node-agent').length === 1);
    const plan = required(f.posts.filter(post => post.path === '/api/canvas/plan').at(-1));
    assert.equal(plan.body.goal, goal);
    assert.deepEqual(plan.body.agents, []);
    assert.equal(await request.inputValue(), goal);
    assert.equal(f.posts.some(post => post.path === '/api/workflows/run'), false);
    assert.deepEqual(f.errors, []);
  } finally { releasePlan?.(); await f.close(); }
});

test('reconnecting during run preparation cannot submit the old run and keeps edits for an explicit retry', async () => {
  let created = 0; let releaseRepository: (() => void) | undefined;
  const graph = { name: 'Connection retry', request: 'Keep this request', nodes: ['a', 'b'].map((id, index) => ({
    id, type: 'agent', position: { x: 260, y: index * 180 }, data: { title: `Writer ${id}`, instruction: `Write evidence for ${id}`, model: null, writeScopes: ['src'], acceptanceCriteria: ['Evidence exists'] },
  })), edges: [] };
  const f = await fixture({ width: 1440, height: 900, cwd: '/tmp/demo', storage: {
    'elpis-projects-v1': JSON.stringify({ projects: [{ id: 'p1', name: 'demo', cwd: '/tmp/demo' }], selectedId: 'p1' }),
    'elpis-workflow-draft-v1': JSON.stringify(graph),
  }, routes: {
    '/api/folders': () => ({ data: ['src'] }), '/api/repository': () => ({ repository: true }),
    '/api/threads': body => body ? { thread: { ...THREADS[0], id: `created-${++created}`, cwd: '/tmp/demo' } } : { data: THREADS, nextCursor: null },
    '/api/workflows/run': () => ({ graphId: 'retried-run' }),
    '/api/workflows': () => ({ data: [{ id: 'retried-run', status: 'succeeded', tasks: [] }] }),
  } });
  try {
    const { page } = f;
    await page.getByRole('button', { name: 'Workflows', exact: true }).click();
    const canvas = page.getByRole('region', { name: 'Workflows', exact: true });
    const request = canvas.getByRole('textbox', { name: 'Workflow request', exact: true });
    await request.waitFor();
    const heldRepository = new Promise<void>(resolve => { releaseRepository = resolve; });
    await page.route('**/api/repository**', async route => { await heldRepository; await route.continue(); });
    const pendingRepository = page.waitForRequest(req => new URL(req.url()).pathname === '/api/repository');
    await canvas.getByRole('button', { name: 'Run graph', exact: true }).click();
    await pendingRepository;
    assert.equal(created, 0, 'a pending repository check must not create an empty coordinator chat');
    const offline = canvas.getByRole('status').filter({ hasText: 'Reconnect to design or run workflows. Your draft stays editable.' });
    f.emit('connection', { connected: false }); await offline.waitFor();
    const edited = 'Keep the edit made during interrupted preparation';
    await request.fill(edited);
    f.emit('connection', { connected: true }); await offline.waitFor({ state: 'detached' });
    required(releaseRepository)();
    await canvas.getByRole('button', { name: 'Run graph', exact: true }).waitFor();
    await page.waitForFunction(value => JSON.parse(localStorage.getItem('elpis-workflow-draft-v1') ?? 'null')?.request === value, edited);
    assert.equal(f.posts.some(post => post.path === '/api/workflows/run'), false, 'reconnection cannot continue the old attempt after its repository read');
    assert.equal(await canvas.locator('.react-flow__node-agent').count(), 2);
    assert.equal(await request.inputValue(), edited);
    assert.equal(await canvas.getByRole('button', { name: 'Run graph', exact: true }).isDisabled(), true,
      'reconnection cannot authorize the edited request against the previous plan');
    await request.fill(graph.request);
    await page.unroute('**/api/repository**');
    const retried = page.waitForResponse(response => new URL(response.url()).pathname === '/api/workflows/run' && response.ok());
    await canvas.getByRole('button', { name: 'Run graph', exact: true }).click();
    await retried;
    const sent = f.posts.filter(post => post.path === '/api/workflows/run');
    assert.equal(sent.length, 1);
    assert.equal(created, 1, 'only the explicit retry creates a coordinator chat');
    assert.equal(required(sent[0]).body.rootThreadId, 'created-1', 'the retry uses that single conversation');
    assert.equal(required(sent[0]).body.isolation, 'worktree');
    assert.equal(required(sent[0]).body.goal, graph.request);
    assert.equal(await request.inputValue(), graph.request);
    assert.deepEqual(f.errors, []);
  } finally { releaseRepository?.(); await f.close(); }
});

test('New workflow stays available with a closed panel, starts from empty context, and keeps current work recoverable', async () => {
  const f = await openCanvas({ desktop: true });
  const request = () => f.canvas.getByRole('textbox', { name: 'Workflow request', exact: true });
  let releasePlan: (() => void) | undefined;
  try {
    await request().waitFor();
    assert.equal(await f.canvas.getByRole('textbox', { name: 'Graph name', exact: true }).count(), 0, 'a preset is selected rather than edited as a name');
    await chooseOption(f.canvas.getByRole('combobox', { name: 'Workflow pattern', exact: true }), 'more');
    await f.canvas.getByRole('complementary', { name: 'Architectures' }).waitFor();
    await f.canvas.getByRole('button', { name: 'Side panel', exact: true }).click();
    await f.canvas.locator('.canvas-side').waitFor({ state: 'detached' });
    await f.saved();
    await f.page.reload(); await f.page.getByRole('button', { name: 'Workflows', exact: true }).click(); await request().waitFor();
    await openBoardTools(f.canvas);
    assert.equal(await f.canvas.locator('.canvas-side').count(), 0, 'the closed panel preference survives');
    for (const theme of ['light']) for (const width of [1440, 960]) {
      await f.page.setViewportSize({ width, height: 900 });
      if (await f.page.locator('html').evaluate(el => el.classList.contains('dark')) !== (theme === 'dark')) await chooseTheme(f.page, theme);
      await f.page.evaluate(() => document.fonts.ready);
      await f.fit();
      await assertUiFit(f.canvas.locator('.canvas-header'), `workflow entry fits at ${width} in ${theme}`);
      assert.equal(await request().isVisible(), true, 'the primary request does not depend on the side panel');
      assert.equal(await f.canvas.locator('.canvas-side').count(), 0, 'the entry remains available with the panel closed');
      await captureReview(f.page, `workflow-entry-closed-${width}-${theme}`);
    }
    await request().fill('Fix the login bug');
    const before = await f.saved();
    await f.page.route('**/api/canvas/plan', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Planning refused for this attempt.' }) }));
    await f.canvas.getByRole('button', { name: 'New workflow', exact: true }).click();
    await f.canvas.getByRole('alert').filter({ hasText: 'Planning refused for this attempt.' }).waitFor();
    assert.equal(await request().inputValue(), 'Fix the login bug');
    assert.deepEqual(await f.saved(), before, 'refusal keeps the saved starter and request');
    await f.page.unroute('**/api/canvas/plan');
    const heldPlan = new Promise<void>(resolve => { releasePlan = resolve; });
    await f.page.route('**/api/canvas/plan', async route => { await heldPlan; await route.continue(); });
    const asked = f.page.waitForRequest(req => req.url().endsWith('/api/canvas/plan'));
    await f.canvas.getByRole('button', { name: 'New workflow', exact: true }).click();
    await asked;
    await f.canvas.getByRole('button', { name: 'Add agent', exact: true }).click();
    await f.agentCount(5, 'the person edited the board while a plan was pending');
    await f.canvas.locator('.canvas-side').waitFor();
    await f.canvas.getByRole('button', { name: 'Side panel', exact: true }).click();
    await f.canvas.locator('.canvas-side').waitFor({ state: 'detached' });
    const edited = await f.saved();
    required(releasePlan)();
    await f.canvas.getByRole('alert').filter({ hasText: 'The current workflow changed while Elpis was designing.' }).waitFor();
    assert.deepEqual(await f.saved(), edited, 'a late plan cannot overwrite the person’s intervening work');
    await f.page.unroute('**/api/canvas/plan');
    await f.canvas.getByRole('button', { name: 'New workflow', exact: true }).click();
    await f.agentCount(1, 'the new workflow uses the assistant’s team');
    assert.deepEqual(required(f.plans.at(-1)).agents, [], 'even an unmarked saved starter supplies no team to New workflow');
    assert.equal(f.runs.length, 0, 'designing a workflow does not start it');
    const designed = await f.saved();
    await f.page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); }); await f.page.keyboard.press('Control+z');
    await f.agentCount(5, 'Undo recovers the prior board');
    await f.page.keyboard.press('Control+Shift+z'); await f.agentCount(1, 'Redo restores the new workflow');
    await f.saved();
    await f.page.reload(); await f.page.getByRole('button', { name: 'Workflows', exact: true }).click(); await request().waitFor();
    await f.agentCount(1, 'the designed team survives reload');
    assert.deepEqual((await f.saved()).nodes, designed.nodes);
    assert.equal(await f.canvas.locator('.canvas-side').count(), 0);
    await openBoardTools(f.canvas);
    await request().fill('Fix another login bug');
    await f.canvas.getByRole('button', { name: 'Update current', exact: true }).click();
    await f.agentCount(2, 'Update current keeps the saved team');
    assert.deepEqual(required(f.plans.at(-1)).agents.map(agent => agent.key), designed.nodes.filter(node => node.type === 'agent').map(node => node.id));
    assert.deepEqual(f.errors, []);
  } finally { releasePlan?.(); await f.close(); }
});

for (const colorScheme of ['light']) test(`workflow pattern explicitly chooses Auto or preserves the selected manual pattern (${colorScheme})`, async () => {
  const f = await openCanvas({ desktop: true });
  const selector = () => f.canvas.getByRole('combobox', { name: 'Workflow pattern', exact: true });
  const pick = async (label: string) => { await selector().click(); await f.page.getByRole('option', { name: label, exact: true }).click(); };
  try {
    if (colorScheme === 'dark') await chooseTheme(f.page, 'dark');
    assert.equal(await selector().getAttribute('data-value'), 'auto');
    await pick('Sequential');
    const request = f.canvas.getByRole('textbox', { name: 'Workflow request', exact: true });
    await request.fill('Review the project and report the next steps.');
    const manualPlanned = f.page.waitForResponse(response => response.url().endsWith('/api/canvas/plan') && response.request().method() === 'POST');
    await f.canvas.getByRole('button', { name: 'New workflow', exact: true }).click(); await manualPlanned;
    const selected = required(f.plans.at(-1));
    assert.ok(selected.agents.length > 1, 'manual selection supplies its team rather than an empty automatic request');
    assert.ok(selected.goal.includes('Review the project and report the next steps.'));
    assert.ok(selected.goal.includes('pattern exactly'));
    assert.equal(selected.agents.filter(agent => !agent.waitsFor.length).length, 1, 'the sequential pattern starts with one agent');
    assert.ok(selected.agents.every(agent => agent.waitsFor.length <= 1));
    let saved = await f.saved();
    assert.equal(saved.planningPattern, 'sequential');
    const byId = new Map(selected.agents.map(agent => [agent.key, agent.waitsFor]));
    for (const node of saved.nodes.filter(node => node.type === 'agent')) assert.deepEqual(saved.edges.filter(edge => edge.target === node.id && edge.source !== 'mother').map(edge => edge.source).sort(), [...required(byId.get(node.id))].sort());
    await f.page.reload(); await f.page.getByRole('button', { name: 'Workflows', exact: true }).click();
    await openBoardTools(f.canvas);
    assert.equal(await selector().getAttribute('data-value'), 'sequential', 'manual selection stays available after planning, renaming and reload');
    await f.canvas.getByRole('textbox', { name: 'Workflow request', exact: true }).fill('Keep my chosen sequence');
    const beforeRefusal = await f.saved();
    await f.page.route('**/api/canvas/plan', async route => {
      const changed = planFor(route.request().postDataJSON());
      required(changed.agents[1]).waitsFor = [];
      await route.fulfill({ json: changed });
    });
    await f.canvas.getByRole('button', { name: 'New workflow', exact: true }).click();
    await f.canvas.getByRole('alert').filter({ hasText: 'Elpis changed the selected pattern.' }).waitFor();
    assert.deepEqual(await f.saved(), beforeRefusal, 'a redesigned dependency cannot replace the chosen manual pattern');
    await f.page.unroute('**/api/canvas/plan');
    await pick('Auto · Elpis chooses');
    await f.canvas.getByRole('textbox', { name: 'Workflow request', exact: true }).fill('Fix the parser');
    const planned = f.page.waitForResponse(response => response.url().endsWith('/api/canvas/plan') && response.request().method() === 'POST');
    await f.canvas.getByRole('button', { name: 'New workflow', exact: true }).click(); await planned;
    assert.deepEqual(required(f.plans.at(-1)).agents, [], 'Auto starts from the task, without carrying over the manual team');
    saved = await f.saved(); assert.equal(saved.planningPattern, 'auto');
    assert.equal(f.runs.length, 0, 'choosing/designing never runs the team before an explicit Run');
    if (process.env.ELPIS_SHOTS) await f.page.screenshot({ path: `${process.env.ELPIS_SHOTS}/workflow-auto-manual-${colorScheme}.png` });
    await captureReview(f.page, `workflow-auto-manual-${colorScheme}`);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

// 27 Oct: scrolling in Workflows moved the whole window up, leaving an empty band at the bottom. The page itself never
// scrolls, even when something placed on it (a popover, a hint) reaches past the window's bottom.
test('scrolling over Workflows never scrolls the whole page', async () => {
  const f = await fixture({ width: 1440, height: 900 });
  try {
    const { page } = f;
    await page.getByRole('button', { name: 'Workflows', exact: true }).click();
    await openBoardTools(page);
    await page.locator('.react-flow').waitFor();
    await page.evaluate(() => { const tall = document.createElement('div'); tall.style.cssText = 'position:absolute;top:0;left:0;width:4px;height:1300px'; document.body.append(tall); });
    for (const [x, y] of [[1300, 300], [900, 500], [150, 400]] as const) { await page.mouse.move(x, y); await page.mouse.wheel(0, 900); await page.waitForTimeout(200); }
    assert.equal(await page.evaluate(() => { if (!document.scrollingElement) throw Error('Scroll root missing'); return document.scrollingElement.scrollTop; }), 0, 'the window content stays in place');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

// 28 Oct (arch-drawer, filming for Masih): "Ctrl+click on agent nodes does not multi-select, so the shared Model menu
// cannot put a team on one model." Ctrl+click adds an agent to the selection, a second Ctrl+click takes it out again,
// and the selected team shares one Model menu.
test('Ctrl+click picks several agents, and their shared Model menu puts the team on one model', async () => {
  const f = await openCanvas();
  try {
    const node = (title: string) => f.canvas.locator('.react-flow__node-agent').filter({ hasText: title }).first();
    const selected = f.canvas.locator('.react-flow__node-agent.selected');
    await node('Part 1').click(); await node('Part 2').click({ modifiers: ['Control'] }); await node('Part 3').click({ modifiers: ['Control'] });
    assert.equal(await selected.count(), 3, 'three agents picked');
    await node('Part 3').click({ modifiers: ['Control'] });
    assert.equal(await selected.count(), 2, 'a second Ctrl+click takes one out');
    const group = f.canvas.getByRole('complementary', { name: 'Selected agents', exact: true });
    await group.getByText(/^2 agents selected$/i).waitFor();
    await chooseOption(group.getByRole('combobox', { name: 'Model', exact: true }), 'openai|gpt-6.1-sol');
    await f.page.waitForTimeout(400);
    const models = (await f.saved()).nodes.filter((n): n is Extract<CanvasNode, { type: 'agent' }> => n.type === 'agent' && /Part [12]/.test(n.data.title)).map(n => n.data.model);
    assert.deepEqual(models, ['gpt-6.1-sol', 'gpt-6.1-sol']);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

// 28 Oct, Masih: Mother as a parent who does a simple request herself and splits a complex one; the planner decides in
// its one call and says why, and New workflow shows that reason. A plan with no reason adds no notice.
for (const [planned, said] of [[{ mode: 'direct', why: 'One file, one line: no team needed.' }, 'One agent does it: One file, one line: no team needed.'],
  [{ mode: 'team', why: 'Two independent parts.' }, 'A team of 2: Two independent parts.'], [{}, null]] as const) test(`New workflow ${said ? `says "${said.split(':')[0]}"` : 'adds no notice without a reason'}`, async () => {
  const f = await openCanvas({ planned, tools: false });
  try {
    await f.canvas.getByRole('textbox', { name: 'Workflow request', exact: true }).fill('Write hello.txt from scratch');
    await f.canvas.getByRole('button', { name: 'New workflow', exact: true }).click();
    await f.page.waitForFunction(() => (JSON.parse(localStorage.getItem('elpis-workflow-draft-v1') ?? 'null')?.request ?? '').includes('hello.txt'));
    await f.page.waitForTimeout(400);
    if (said) await f.canvas.getByText(said, { exact: true }).waitFor();
    else assert.equal(await f.canvas.getByText(/^(One agent does it|A team of \d+):/).count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a started workflow opens its Mother agent chat in a background tab and leaves New workflow usable', async () => {
  const saved: CanvasGraph = { name: 'Background run', request: 'Keep the board available.', workflowId: 'background-run', nodes: [
    { id: 'writer', type: 'agent', position: { x: 300, y: 0 }, data: { title: 'Writer', instruction: 'Return one short report.', model: null, provider: null, effort: null, writeScopes: [], acceptanceCriteria: ['A report is returned'] } },
  ], edges: [] };
  const f = await openCanvas({ desktop: true, graph: saved, listed: run => ({ id: run.graphId, rootThreadId: run.rootThreadId, name: run.name, status: 'running', tasks: run.tasks.map(task => ({ id: task.id, title: task.title, status: 'running', assignedThreadId: null })) }) });
  try {
    const { page, canvas } = f;
    const before: ChatTabs = await page.evaluate(() => JSON.parse(localStorage.getItem('elpis-chat-tabs-v1') ?? 'null'));
    await canvas.getByRole('button', { name: 'Run graph', exact: true }).click();
    await page.waitForFunction(() => (JSON.parse(localStorage.getItem('elpis-chat-tabs-v1') || '{"tabs":[]}') as ChatTabs).tabs.some(tab => tab.threadId === 'chat-1'));
    assert.equal(await canvas.getByRole('button', { name: 'New workflow', exact: true }).isEnabled(), true, 'the board remains ready for the next workflow');
    const after: ChatTabs = await page.evaluate(() => JSON.parse(localStorage.getItem('elpis-chat-tabs-v1') ?? 'null'));
    assert.equal(after.activeId, before.activeId, 'the running workflow does not take the board away');
    assert.equal(after.tabs.filter(tab => tab.threadId === 'chat-1').length, 1, 'the Mother agent chat gets one background tab');
    if (process.env.ELPIS_SHOTS) {
      await page.screenshot({ path: `${process.env.ELPIS_SHOTS}/workflow-run-tab-light.png` });
      await chooseTheme(page, 'dark');
      await page.screenshot({ path: `${process.env.ELPIS_SHOTS}/workflow-run-tab-dark.png` });
      await chooseTheme(page, 'light');
    }
    await canvas.getByRole('button', { name: 'Run details', exact: true }).click();
    const strip = page.getByRole('tablist', { name: 'Chat tabs', exact: true });
    await strip.getByRole('tab', { name: saved.name, exact: true }).waitFor();
    assert.equal(await strip.getByRole('tab').count(), before.tabs.length + 1, 'opening the run activates its existing tab instead of replacing or duplicating one');
    if (process.env.ELPIS_SHOTS) {
      await page.screenshot({ path: `${process.env.ELPIS_SHOTS}/workflow-run-chat-light.png` });
      await chooseTheme(page, 'dark');
      await page.screenshot({ path: `${process.env.ELPIS_SHOTS}/workflow-run-chat-dark.png` });
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('drawing Ledger work keeps the cards editable and refuses changed records at launch', async () => {
  const f = await openCanvas({ tools: false, width: 1100, height: 800 });
  const task = { area: 'Project', status: 'Open', note: 'Inspect the UI', needs: [] as string[], priority: 1 };
  const first = { ...task, id: 'BOX', title: 'Measure the draft' };
  const next = { ...task, id: 'FIT', title: 'Check the fit', needs: ['BOX'] };
  const items = [first, next, { ...task, id: 'OLD', title: 'Done', status: 'Live' }];
  try {
    await f.page.route('**/api/codebase/ledger?**', route => route.fulfill({ json: { tasks: items } }));
    const request = f.canvas.getByRole('textbox', { name: 'Workflow request' });
    await request.fill('Create a graph for finishing the items in ledger.');
    await request.press('Enter');
    await f.agentCount(2, 'one card per pending item');
    await f.wires.first().waitFor();
    assert.deepEqual(await f.titles(), ['BOX · Measure the draft', 'FIT · Check the fit']);
    const layout = await f.canvas.locator('.react-flow__node .agent-node').evaluateAll(cards => cards.map(card => {
      const row = card.querySelector('.agent-node-meta')!;
      return { height: card.clientHeight, cropped: row.scrollWidth > row.clientWidth + 1 };
    }));
    assert.equal(layout.length, 3);
    assert.ok(layout.every(card => Math.abs(card.height - layout[0]!.height) <= 1), 'one- and two-line cards share a centre line');
    assert.ok(layout.every(card => !card.cropped), 'the status beside the model is readable');
    const drawn = await f.saved();
    const [a, b] = drawn.nodes.filter(node => node.type === 'agent');
    assert.deepEqual(drawn.edges.map(edge => [edge.source, edge.target]), [[a?.id, b?.id]]);
    assert.equal(f.plans.length + f.runs.length, 0);
    await f.node('FIT · Check the fit').click();
    const panel = f.canvas.getByRole('complementary', { name: 'Selected agent' });
    await panel.getByRole('textbox', { name: 'Name', exact: true }).fill('Verify narrow widths');
    await f.node('Verify narrow widths').waitFor();
    assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await f.saved();
    await f.page.reload();
    await f.page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    await f.node('Verify narrow widths').waitFor();
    next.note = 'Changed by another session';
    await f.canvas.getByRole('button', { name: 'Run graph', exact: true }).click();
    await f.canvas.getByRole('alert').filter({ hasText: 'Ledger item FIT changed' }).waitFor();
    assert.equal(f.posts.filter(post => ['/api/workflows/run', '/api/threads'].includes(post.path)).length, 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('the Ledger shortcut handles missing and cyclic work before drawing held decisions', async () => {
  const f = await openCanvas({ tools: false });
  const task = { id: 'A', title: 'Pick a direction', area: 'Project', note: '', status: 'Decision', priority: 1, needs: [] as string[] };
  try {
    let source: unknown = { tasks: [] };
    await f.page.route('**/api/codebase/ledger?**', route => route.fulfill({ json: source }));
    const draw = f.canvas.getByRole('button', { name: 'Draw from Ledger' });
    await draw.click();
    await f.canvas.getByRole('alert').filter({ hasText: 'No unfinished items' }).waitFor();
    source = { tasks: [{ ...task, needs: ['A'] }] };
    await draw.click();
    await f.canvas.getByRole('alert').filter({ hasText: /Circular prerequisites/ }).waitFor();
    source = { tasks: [task, { ...task, id: 'B', title: 'Needs approval', status: 'Open', needs: ['A'] }] };
    await draw.click();
    await f.agentCount(2, 'decisions stay visible');
    await f.canvas.getByText(/2 on hold/).waitFor();
    assert.equal(await f.canvas.locator('.agent-node[data-muted]').count(), 2);
    assert.equal(f.plans.length + f.runs.length, 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a large Ledger fits readable columns and launches exactly the checks it drew on one Board', async () => {
  const f = await openCanvas({ tools: false, width: 1300, height: 900 });
  const tasks = Array.from({ length: 15 }, (_, i) => ({
    id: 'BOX' + i, title: 'Review view ' + i, area: 'Project', status: 'Verify', priority: 1, needs: [], note: 'Inspect the view',
  }));
  try {
    await f.page.route('**/api/codebase/ledger?**', r => r.fulfill({ json: { tasks } }));
    await f.canvas.getByRole('button', { name: 'Draw from Ledger' }).click();
    await f.agentCount(15, 'all pending items');
    await f.page.waitForFunction(() => {
      const tiles = Array.from(document.querySelectorAll('.react-flow__node-agent')).map(el => el.getBoundingClientRect());
      return tiles.length === 15 && tiles.every(tile => tile.width > 110) && new Set(tiles.map(tile => Math.round(tile.x))).size === 3;
    });
    assert.equal(f.runs.length, 0);
    const sent = f.page.waitForRequest(r => r.url().endsWith('/api/workflows/run') && r.method() === 'POST');
    await f.canvas.getByRole('button', { name: 'Run graph', exact: true }).click();
    const body = (await sent).postDataJSON() as RecordedBody;
    assert.equal(body.tasks.length, 30);
    assert.ok(body.tasks.every(task => task.writeScopes.length === 1 && required(task.writeScopes[0]).startsWith('agents/')));
    assert.equal(f.plans.length, 0);
  } finally { await f.close(); }
});
