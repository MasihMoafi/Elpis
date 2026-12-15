import type { BrowserType, Page } from 'playwright-core';
import type { LoveSpotClient, LoveSpotOptions, Scene, Turn } from './love-spot-test-types.mts';

type AgentNode = { name: string; prompt: string };
type Options = LoveSpotOptions & { threadId?: (index: number) => string; reply?: string; agentEnv?: (node: AgentNode) => Record<string, string>; prepareScreenshots?: (directory: string) => Promise<void>; newBoard?: boolean; automations?: boolean };
type Entry = { threadId: string; turnId: string; item: object };
const { createTestTempDir, removeTestTempDir }: typeof import('./temp-root.cts') = require('./temp-root.cts');
const fs: typeof import('node:fs/promises') = require('node:fs/promises');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { EventEmitter }: typeof import('node:events') = require('node:events');
const { chromium }: { chromium: BrowserType } = require(process.env.ELPIS_PLAYWRIGHT_PACKAGE || 'playwright');
const { fakeDesktop }: { fakeDesktop(options?: object): void } = require('./fake-desktop.cts');
const { guardDesktopStore }: { guardDesktopStore(page: Page): Promise<void> } = require('./controls.cts');

// Love Spot cards run as ACP agent processes; here each is the scripted SDK agent, which logs what reaches it.
// Retained tests live in a scratch checkout whose bridge links to the candidate.
const FAKE_ACP_AGENT = path.resolve(path.dirname(require.resolve('../bridge/server.mts')), '../../../tools/elpis-claude/test/fake-acp-agent.mts');

// `threadId(n)` names the n-th chat it makes; live voice needs real (UUID) chat IDs.
async function loveSpotFixture({ threadId, colorScheme = 'light', reply = 'I am here with you.', replyDelay = 80, configureClient, prepareDirectory, agentEnv, prepareScreenshots, newBoard = false, automations = false }: Options = {}) {
  const base = path.join(os.homedir(), '.cache/elpis-tests'); await fs.mkdir(base, { recursive: true });
  const root = createTestTempDir(path.join(base, 'love-spot-ui-'));
  // These board journeys script their own chats; the independent Elpis router stays off in this fixture's home.
  await fs.mkdir(path.join(root, 'router'));
  await fs.writeFile(path.join(root, 'router/mother.json'), JSON.stringify({ enabled: false }));
  // The renderer gate installs only desktop dependencies. Run the shared SDK
  // agent beside those dependencies instead of the tools package's node_modules.
  const fakeAgent = path.join(root, 'fake-acp-agent.mts');
  await fs.copyFile(FAKE_ACP_AGENT, fakeAgent);
  await fs.symlink(path.resolve(__dirname, '../node_modules'), path.join(root, 'node_modules'));
  const directory = path.join(root, 'drawing'), screenshots = path.join(root, 'Screenshots');
  await fs.mkdir(directory); await fs.mkdir(screenshots);
  if (prepareScreenshots) await prepareScreenshots(screenshots);
  if (!newBoard) await fs.writeFile(path.join(directory, 'scene.excalidraw'), JSON.stringify({ type: 'excalidraw', version: 2, elements: [], files: {}, appState: {} }));
  if (prepareDirectory) await prepareDirectory(directory);
  const { startDesktopServer } = await import('../bridge/server.mts');
  const emitter = new EventEmitter() as import('node:events').EventEmitter & LoveSpotClient;
  const chats: { id: string }[] = [], turns: Turn[] = [], entries: Entry[] = [];
  const models = [
    { id: 'sol', model: 'sol', displayName: 'GPT-6.1-Sol', inputModalities: ['text', 'image'], supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] },
    { id: 'luna', model: 'luna', displayName: 'GPT-6-Luna', inputModalities: ['text', 'image'] },
    { id: 'text-only', model: 'text-only', displayName: 'Text only', inputModalities: ['text'] },
  ];
  Object.assign(emitter, { connected: true, pendingApprovals: [], close() {},
    settings: async () => ({ main: { model: 'sol', provider: 'openai' }, background: {}, smartPrune: { enabled: false, explicitOverride: {} }, memory: {}, write: { available: false, reason: '' }, agents: { graph: 256, atOnce: 4, source: 'agents.max_threads' }, providers: [{ id: 'openai', displayName: 'OpenAI' }] }),
    providerSettings: async () => ({ providers: [], version: null, write: { available: false } }),
    listThreads: async () => ({ data: chats, nextCursor: null }), models: async () => ({ data: models, nextCursor: null }),
    createThread: async (body: Record<string, unknown>) => {
      const thread = { id: threadId ? threadId(chats.length) : chats.length ? `love-chat-${chats.length + 1}` : 'love-chat', ...body, modelProvider: 'openai', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct', reason: null } }; chats.push(thread);
      emitter.emit('event', { type: 'message', data: { method: 'thread/started', params: { thread } } });
      return { thread };
    },
    readThread: async (id: string) => {
      const thread = chats.find(chat => chat.id === id);
      if (!thread) throw new Error(`thread not loaded: ${id}`);
      return { thread, data: entries.filter(entry => entry.threadId === id).reverse(), nextCursor: null };
    },
    resume: async (id: string) => ({ thread: chats.find(chat => chat.id === id), activeTurnId: null }),
    send: async (id: string, body: Omit<Turn, 'id'>) => {
      const turn = { id: `turn-${turns.length + 1}` }; turns.push({ id, ...body });
      const prompt = { threadId: id, turnId: turn.id, item: { id: `user-${turn.id}`, type: 'userMessage', content: [{ type: 'text', text: body.text }] } }; entries.push(prompt);
      emitter.emit('event', { type: 'message', data: { method: 'turn/started', params: { threadId: id, turn } } });
      // `replyDelay` may be a function of the turn and those before it: a provider whose wait depends on what the chat carries.
      setTimeout(() => {
        const item = { id: `agent-${turn.id}`, type: 'agentMessage', text: reply };
        if (reply) { entries.push({ threadId: id, turnId: turn.id, item }); emitter.emit('event', { type: 'message', data: { method: 'item/completed', params: { threadId: id, turnId: turn.id, item } } }); }
        emitter.emit('event', { type: 'message', data: { method: 'turn/completed', params: { threadId: id, turn: { ...turn, status: reply ? 'completed' : 'failed', items: reply ? [item] : [], ...(!reply ? { error: { message: 'Test provider failed' } } : {}) } } } });
      }, typeof replyDelay === 'function' ? replyDelay(turns) : replyDelay);
      return { turn };
    } });
  configureClient?.(emitter);
  const client = new Proxy(emitter, { get(target, key) { return key in target ? Reflect.get(target, key) : async () => ({}); } });
  const acpLog = path.join(root, 'acp.jsonl');
  const nodeSpec = (node: AgentNode) => ({ name: node.name, command: process.execPath, args: [fakeAgent], env: { FAKE_ACP_LOG: acpLog, FAKE_ACP_NAME: node.name,
    ...(node.prompt.includes('LOVE_INTERVIEW') ? { FAKE_ACP_ANSWER: JSON.stringify({ question: 'What should I help you with?' }) } : {}), ...agentEnv?.(node) }, instructions: node.prompt });
  const acp = async () => { try { return (await fs.readFile(acpLog, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; } };
  // Kokoro (read aloud) depends on this computer's files; tests run without it unless they say otherwise.
  const kokoro = { available: () => false, warm() {}, speak: async () => { throw new Error('Read aloud is off in tests.'); }, close() {} };
  const server = await startDesktopServer({ kokoro, client, elpisHome: root, staticDir: process.env.LOVE_SPOT_TEST_STATIC_DIR, loveSpot: { directory, screenshots }, trashFile: path.join(root, 'trash.json'), loveAgents: { nodeSpec },
    // Automations only where a test asks for them, in its own folder.
    ...(automations ? { automationsFile: path.join(root, 'automations.json') } : {}) });
  const browser = await chromium.launch({ ...(process.env.ELPIS_CHROMIUM ? { executablePath: process.env.ELPIS_CHROMIUM } : {}), headless: process.env.ELPIS_UI_HEADFUL !== '1' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, colorScheme });
  const errors: string[] = [], requests: string[] = [], responses: { url: string; status: number }[] = [];
  const newPage = async (url = server.url) => {
    const page = await context.newPage(); page.setDefaultTimeout(10000);
    await guardDesktopStore(page); await page.addInitScript(fakeDesktop);
    await page.addInitScript(() => {
      if (window.top !== window) return;
      if (!localStorage.getItem('elpis-workflows-view-v1')) localStorage.setItem('elpis-workflows-view-v1', 'board');
    });
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => requests.push(r.url()));
    page.on('response', r => responses.push({ url: r.url(), status: r.status() }));
    await page.goto(url); await page.locator('.startup-splash').waitFor({ state: 'detached' });
    await page.locator('.nav-list').getByRole('button', { name: 'Love Spot', exact: true }).waitFor();
    return page;
  };
  let page;
  try { page = await newPage(); } catch (e) { await browser.close(); await server.close(); removeTestTempDir(root); throw e; }
  const scene = async (): Promise<Scene> => { try { return JSON.parse(await fs.readFile(path.join(directory, 'scene.excalidraw'), 'utf8')); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { elements: [], files: {} }; throw e; } };
  const waitFor = async (check: (scene: Scene) => unknown | Promise<unknown>, message: string, timeout = 5000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { const drawing = await scene(); if (await check(drawing)) return drawing; await new Promise(resolve => setTimeout(resolve, 30)); }
    throw new Error(message);
  };
  const open = async (target: Page) => {
    try { await target.locator('.nav-list').getByRole('button', { name: 'Love Spot', exact: true }).click(); await target.locator('.excalidraw canvas').first().waitFor(); await target.evaluate(() => document.fonts.load('20px Excalifont')); await target.locator('.nav-list').getByRole('button', { name: 'Love Spot', exact: true }).blur(); }
    catch (e) { await target.screenshot({ path: path.join(root, 'failure.png') }); throw new Error(`${e instanceof Error ? e.message : String(e)}; browser errors: ${JSON.stringify(errors)}; page: ${(await target.locator('body').innerText()).slice(0, 300)}`); }
  };
  const draw = async (target: Page, offset = 0) => {
    await target.keyboard.press('Escape');
    const bounds = await target.locator('.excalidraw').boundingBox();
    if (!bounds) throw Error('Drawing bounds unavailable');
    await target.mouse.click(bounds.x + 450, bounds.y + 220);
    await target.keyboard.press('r');
    await target.mouse.move(bounds.x + 450 + offset, bounds.y + 220 + offset);
    await target.mouse.down(); await target.mouse.move(bounds.x + 550 + offset, bounds.y + 300 + offset, { steps: 8 }); await target.mouse.up();
    await target.keyboard.press('Escape');
  };
  return { page, url: server.url, automationAccess: server.automationAccess, newPage, open, draw,
    root, directory, screenshots, scene, waitFor, errors, requests, responses, chats, turns, emitter, acp,
    async close() { await browser.close(); await server.close(); removeTestTempDir(root); } };
}
module.exports = { loveSpotFixture };
