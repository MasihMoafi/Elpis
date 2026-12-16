// The agents canvas's test fixture: a synthetic Elpis bridge over HTTP serving the built app (out/), a project open
// at /tmp/demo with its folders, two OpenAI models, and helpers to find agents and wires and read the saved graph.
import type { BrowserType, Locator, Page } from 'playwright-core';
import type { CanvasGraph } from '../lib/canvas.ts';

type PlanAgent = { key: string; title: string; prompt: string; folders: string[]; doneWhen: string[]; waitsFor: string[] };
type Plan = { goal: string; agents: PlanAgent[] };
type Stage = { status: string; threadId?: string; graphId?: string; reported?: boolean; error?: string };
type RunSeed = { name: string; tasks: { id: string; title: string; instruction: string }[]; rootThreadId: string };
type Run = RunSeed & { graphId: string; looks: number; next?: RunSeed; stage?: Stage; ended?: string };
type ListedGraph = { id: string; name: string; status: string; tasks: { id: string; status: string; assignedThreadId: string | null }[]; next?: Stage };
type Options = { tools?: boolean; width?: number; height?: number; repository?: boolean; graph?: CanvasGraph | null; listed?: ((run: Run, looks: number) => ListedGraph) | null; agentOutput?: object | ((ids: { runId: string; taskId: string }) => unknown) | null; settings?: Record<string, unknown>; providerModels?: Record<string, unknown[] | (() => unknown[] | Promise<unknown[]>)>; desktop?: boolean; autoLayout?: boolean; folders?: string[]; refuseReport?: string; files?: Record<string, string[]>; texts?: Record<string, string>; extraModels?: unknown[]; models?: unknown[] | null; planned?: object };
export type CanvasFixture = Awaited<ReturnType<typeof openCanvas>>;
export type CanvasOptions = Options;
export type CanvasHelpers = { openCanvas: typeof openCanvas; planFor: typeof planFor };
const http: typeof import('node:http') = require('node:http');
const fs: typeof import('node:fs/promises') = require('node:fs/promises');
const path: typeof import('node:path') = require('node:path');
const { chromium }: { chromium: BrowserType } = require(process.env.ELPIS_PLAYWRIGHT_PACKAGE || 'playwright');
const { openBoardTools, guardDesktopStore }: { openBoardTools(scope: Locator): Promise<void>; guardDesktopStore(page: Page): Promise<void> } = require('./controls.cts');
const { fakeDesktop }: { fakeDesktop(options?: object): void } = require('./fake-desktop.cts');

/** A stand-in for Elpis's planner (POST /api/canvas/plan): a goal "from scratch" designs a two-agent team; one starting
 * with "Fix" adds an agent doing it; otherwise it fills each agent's empty prompt, and its empty folders with `fill`. */
function planFor(body: Plan, fill = ['src']) {
  if (/from scratch/i.test(body.goal)) return { name: 'Dark theme', agents: [
    { key: 'a', title: 'Build the theme', prompt: 'Add the dark theme tokens.', folders: ['src'], doneWhen: ['The tokens exist'], waitsFor: [] },
    { key: 'b', title: 'Use the theme', prompt: 'Use the tokens on every page.', folders: ['src/lib'], doneWhen: ['Every page uses them'], waitsFor: ['a'] }] };
  const kept = body.agents.map(item => ({ ...item, prompt: item.prompt || `Do ${item.title}`, folders: item.folders.length ? item.folders : fill }));
  return { name: '', agents: /^fix/i.test(body.goal) ? [...kept, { key: 'new', title: body.goal, prompt: body.goal, folders: ['src'], doneWhen: ['It works'], waitsFor: [] }] : kept };
}

/** `refuseReport`: the bridge could not deliver the Father's report, for this reason. `folders` are the project's
 * folders (none: a flat project); `repository` is whether the project folder is a git
 * repository (GET /api/repository); `graph` is a board saved on the
 * device before the page opens; `listed(run, looks)` answers a look at the run (workGraph/list) instead of the default,
 * which runs for one look and then succeeds. */
const ENDED = new Set(['succeeded', 'completed', 'failed', 'cancelled']);
async function openCanvas({ tools = true, width = 1440, height = 900, repository = false, graph = null, listed = null, agentOutput = null, settings = {}, providerModels = {}, desktop = false, autoLayout, folders = ['docs', 'src', 'src/lib', 'tests'], refuseReport = '', files = {}, texts = {}, extraModels = [], models = null, planned = {} }: Options = {}) {
  const posts: { path: string; body: unknown }[] = [], plans: Plan[] = [], runs: Run[] = [];
  const server = http.createServer((req, res) => { void (async () => {
    const url = new URL(req.url ?? '/', 'http://local'); let raw = ''; for await (const chunk of req) raw += chunk;
    const json = (value: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
    if (req.method === 'POST' && url.pathname !== '/api/session') posts.push({ path: url.pathname, body: raw ? JSON.parse(raw) : null });
    if (url.pathname === '/api/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('event: connection\ndata: {"connected":true}\n\n'); return; }
    if (url.pathname === '/api/health') return json({ connected: true });
    if (url.pathname === '/api/models' && providerModels[String(url.searchParams.get('provider'))]) {
      const offered = providerModels[String(url.searchParams.get('provider'))];
      return json({ data: typeof offered === 'function' ? await offered() : offered, nextCursor: null });
    }
    // `models`: the engine's whole list instead of the two OpenAI models; `extraModels` come before them.
    if (url.pathname === '/api/models') return json({ data: models ?? [...extraModels, { id: 'luna', model: 'gpt-6-luna', displayName: 'Luna 6' }, { id: 'sol', model: 'gpt-6.1-sol', displayName: 'Sol 6.1', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }], defaultReasoningEffort: 'low' }], nextCursor: null });
    if (url.pathname === '/api/settings') return json({ main: { model: 'gpt-6.1-sol', provider: 'openai' }, background: {}, smartPrune: { enabled: false, explicitOverride: {} }, memory: {}, write: { available: false, reason: '' }, agents: { graph: 256, atOnce: 4, source: 'agents.max_threads' }, ...settings });
    if (url.pathname === '/api/folders') return json({ data: folders });
    // `files`: a folder's file names, as the Files pane lists them, by `dir` or by `cwd|dir`; `texts`: a file's text, by its path.
    if (url.pathname === '/api/files/dir') { const names = files[`${url.searchParams.get('cwd')}|${url.searchParams.get('dir')}`] ?? files[String(url.searchParams.get('dir'))]; if (!names) { res.statusCode = 404; return json({ error: 'No such folder' }); } return json({ data: names.map(name => ({ name, dir: false })) }); }
    if (url.pathname === '/api/file') { const path = url.searchParams.get('path'), content = texts[String(path)]; if (content === undefined) { res.statusCode = 404; return json({ error: 'No such file' }); } return json({ path, content, size: content.length }); }
    if (url.pathname === '/api/repository') return json({ repository });
    if (url.pathname === '/api/canvas/plan') { const body = JSON.parse(raw); plans.push(body); return json({ ...planFor(body, folders.length ? ['src'] : []), ...planned }); }
    // Runs: each chat started gets an id; a graph run on it finishes after its first look.
    if (url.pathname === '/api/threads' && req.method === 'POST') { const id = `chat-${posts.filter(post => post.path === '/api/threads').length}`; return json({ thread: { id, name: JSON.parse(raw).name, cwd: '/tmp/demo', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } } }); }
    if (url.pathname === '/api/threads') return json({ data: [], nextCursor: null });
    if (req.method === 'GET' && /^\/api\/threads\/[^/]+$/.test(url.pathname)) {
      const id = decodeURIComponent(url.pathname.split('/').at(-1) as string), run = runs.find(item => item.rootThreadId === id);
      return json({ thread: { id, name: run?.name || 'Workflow', cwd: '/tmp/demo', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } }, data: [], nextCursor: null });
    }
    if (url.pathname === '/api/workflows/run') { const body = JSON.parse(raw); runs.push({ ...body, graphId: `graph-${runs.length + 1}`, looks: 0 }); return json({ graphId: `graph-${runs.length}`, threadId: body.rootThreadId, turnId: 't' }); }
    const output = url.pathname.match(/^\/api\/workflows\/([^/]+)\/nodes\/([^/]+)\/output$/);
    if (output) return json(typeof agentOutput === 'function' ? await agentOutput({ runId: output[1] as string, taskId: output[2] as string }) : agentOutput ?? { did: null, report: null, outputs: [], check: null });
    if (url.pathname === '/api/workflows') {
      const mine = runs.filter(item => item.rootThreadId === url.searchParams.get('threadId'));
      return json({ data: mine.map(item => {
        const looks = item.looks++, status = looks ? 'succeeded' : 'running';
        const graph = listed?.(item, looks) ?? { id: item.graphId, name: item.name, status, tasks: item.tasks.map(task => ({ id: task.id, status, assignedThreadId: null })) };
        // As the bridge does with a run's next stage (bridge/client.mts #workflowEnded): once her part has succeeded his
        // starts in his own chat (`chat-father`), and when his ends his report counts as delivered (`refuseReport` says why not).
        if (item.next) {
          if (!item.stage && ENDED.has(graph.status)) {
            if (graph.status !== 'succeeded') item.stage = { status: 'cancelled' };
            else { const his = { ...item.next, rootThreadId: 'chat-father', graphId: `graph-${runs.length + 1}`, looks: 0 }; runs.push(his); item.stage = { threadId: his.rootThreadId, graphId: his.graphId, status: 'running' }; }
          }
          const stage = item.stage;
          const his = stage?.graphId ? runs.find(run => run.graphId === stage.graphId) : undefined;
          if (his?.ended && stage && !stage.reported) item.stage = { ...stage, status: his.ended, ...(refuseReport ? { error: `Father agent report not delivered: ${refuseReport}` } : { reported: true }) };
          graph.next = { ...(item.stage ?? { status: 'waiting' }) };
        }
        if (ENDED.has(graph.status)) item.ended = graph.status;
        return graph;
      }) });
    }
    if (url.pathname === '/api/sessions-map') return json({ nodes: [], edges: [] });
    if (url.pathname.startsWith('/api/')) return json({});
    const relative = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    try { const content = await fs.readFile(path.join(__dirname, '../out', relative)); res.setHeader('content-type', relative.endsWith('.js') ? 'text/javascript' : relative.endsWith('.css') ? 'text/css' : relative.endsWith('.svg') ? 'image/svg+xml' : 'text/html'); res.end(content); }
    catch { res.statusCode = 404; res.end(); }
  })().catch(error => { res.destroy(error); }); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ ...(process.env.ELPIS_CHROMIUM ? { executablePath: process.env.ELPIS_CHROMIUM } : {}), headless: true });
  const page = await browser.newPage({ viewport: { width, height } }); page.setDefaultTimeout(6000);
  // `desktop`: the page runs inside the app, whose store refuses keys it does not know (desktop/state.cts).
  if (desktop) { await guardDesktopStore(page); await page.addInitScript(fakeDesktop); }
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(saved => {
    if (!localStorage.getItem('elpis-projects-v1')) localStorage.setItem('elpis-projects-v1', JSON.stringify({ projects: [{ id: 'p1', name: 'demo', cwd: '/tmp/demo' }], selectedId: 'p1' }));
    if (saved && !localStorage.getItem('elpis-workflow-draft-v1')) localStorage.setItem('elpis-workflow-draft-v1', JSON.stringify(saved));
    if (!localStorage.getItem('elpis-workflows-view-v1')) localStorage.setItem('elpis-workflows-view-v1', 'board');
  }, graph);
  if (autoLayout !== undefined) await page.addInitScript(on => localStorage.setItem('elpis-canvas-auto', on ? 'on' : 'off'), autoLayout);
  const address = server.address(); if (!address || typeof address === 'string') throw Error('Fixture server unavailable'); await page.goto(`http://127.0.0.1:${address.port}`);
  const canvas = page.getByRole('region', { name: 'Workflows', exact: true });
  const close = async () => { await browser.close(); server.close(); };
  try {
    await page.getByRole('button', { name: 'Workflows', exact: true }).click();
    await canvas.waitFor();
    // Editor cases use the manual tools. Entry cases leave the Board exactly as it opens.
    if (tools) await openBoardTools(canvas);
  } catch (error) { await close(); throw error; }
  const node = (title: string) => canvas.locator('.react-flow__node').filter({ hasText: title });
  return {
    page, canvas, posts, plans, runs, errors, node,
    agents: canvas.locator('.react-flow__node-agent'),
    wires: canvas.locator('.react-flow__edge:not(.canvas-edge-mother)'),
    /** The graph as saved on this device, after the save's short wait. */
    saved: async (): Promise<CanvasGraph> => { await page.waitForTimeout(400); return page.evaluate(() => JSON.parse(localStorage.getItem('elpis-workflow-draft-v1') as string)); },
    titles: () => canvas.locator('.react-flow__node-agent .agent-node-title').allInnerTexts(),
    /** Waits for the board to hold `count` agents, naming the step on failure. */
    agentCount: async (count: number, label: string) => { try { await page.waitForFunction(n => document.querySelectorAll('.react-flow__node-agent').length === n, count); } catch (error) { throw Error(`${label}: expected ${count} agents, ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`); } },
    fit: async () => { await canvas.getByRole('button', { name: /fit view/i }).click(); await page.waitForTimeout(400); },
    close,
  };
}

module.exports = { openCanvas, planFor };
