// Edit an earlier message, fork from a reply and rewind, through the real chain: this renderer (out/), this bridge,
// this provider bridge (tools/elpis-claude/acp-bridge.mts) and the installed engine. Inference is local: the
// Responses fixture for the native model, the fake ACP agent for claude/sonnet. Nothing leaves the machine.
// Run: ELPIS_ENGINE_BIN=$(readlink -f ~/.local/bin/elpis-next) node --test tests/edit-fork-real.test.cts
import type { Browser, ElectronApplication, Locator, Page } from 'playwright-core';
import type { ChildProcess } from 'node:child_process';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { FileHandle } from 'node:fs/promises';
import type { DesktopClient } from '../bridge/client.mts' with { 'resolution-mode': 'import' };
const { test, before, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs/promises') = require('node:fs/promises');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { spawn }: typeof import('node:child_process') = require('node:child_process');
const { once }: typeof import('node:events') = require('node:events');
type MockProvider = { server: Server; url: string; requests: { body: { input: unknown } }[]; actions: { shift(): unknown }; start(): Promise<void>; close(): void };
const { Provider, message }: { Provider: new () => MockProvider; message(text: string): unknown } = require('../../../scripts/lib/mock-provider.cts');
const { fakeDesktop }: { fakeDesktop: import('./fake-desktop.cts').FakeDesktop } = require('./fake-desktop.cts');

type TurnRow = [string, string | undefined, string | undefined, string];
type Harness = {
  root: string; project: string; provider: MockProvider; replies: string[]; bridge: ChildProcess; log: FileHandle;
  client: DesktopClient; app: { url: string; close(): Promise<void> }; browser?: Browser; electron?: ElectronApplication;
  page: Page; errors: string[]; completed: Set<string>; turnStatus: Map<string, string>;
  prompts(): Promise<string[]>; agyPrompts(): Promise<string[]>; screenshot(file: string): Promise<void | Buffer>;
  chat(model: string, turns: [text: string, reply?: string | null, attachments?: (typeof NOTE)[]][]): Promise<string>;
  open(id: string): Promise<void>; transcript(): Promise<string>; turn(text: string): Locator;
  diagnose(name: string, run: () => Promise<void>): Promise<void>; items(id: string | null): Promise<TurnRow[]>;
};

const engine = process.env.ELPIS_ENGINE_BIN;
const skip = !engine && 'set ELPIS_ENGINE_BIN to an Elpis engine executable';
const repo = path.resolve(__dirname, '../../..');
const NOTE = { id: 'note1', name: 'note.txt', type: 'text', mimeType: 'text/plain', text: 'Attached note body 4417' };
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function until(check: () => unknown | Promise<unknown>, label: string, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; await pause(100)) if (await check()) return;
  throw new Error(`Timed out: ${label}`);
}
let h: Harness;
const rewindFaults = ['lost reply', 'refused before commit', 'reload failed after commit'] as const;
type RewindFault = { kind: typeof rewindFaults[number]; threadId: string; requestId?: string; attempts: number; committed: boolean };
let rewindFault: RewindFault | undefined;

before(async () => {
  if (skip) return;
  const root = process.env.ELPIS_UPGRADE_FIXTURE ?? await fs.mkdtemp(path.join(os.tmpdir(), 'edit-fork-'));
  if (process.env.ELPIS_UPGRADE_FIXTURE) {
    assert.equal(path.dirname(root), os.tmpdir());
    assert.match(path.basename(root), /^upgrade-rehearsal-[a-zA-Z0-9]+$/);
    assert.equal(await fs.realpath(root), root);
  }
  const home = path.join(root, 'home'), project = path.join(root, 'project');
  await fs.mkdir(home, { recursive: true }); await fs.mkdir(project, { recursive: true });
  const provider = new Provider(); await provider.start();
  const providerRequest = provider.server.listeners('request')[0] as ((req: IncomingMessage, res: ServerResponse) => void) | undefined; assert.ok(providerRequest);
  provider.server.removeListener('request', providerRequest);
  provider.server.on('request', (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'gpt-5.5', name: 'GPT-5.5' }] })); }
    else providerRequest(req, res);
  });
  // Every native request is answered with the next queued reply, or "reply N".
  const replies: string[] = []; let n = 0;
  provider.actions = { shift: () => message(replies.shift() ?? `reply ${++n}`) };
  const catalog: { models: { slug: string }[] } = require(path.join(repo, 'codex-rs/models-manager/models.json'));
  await fs.writeFile(path.join(home, 'models.json'), JSON.stringify({ models: catalog.models.filter(model => model.slug === 'gpt-5.5') }));
  await fs.writeFile(path.join(home, 'config.toml'), `model="gpt-5.5"\nmodel_provider="fixture"\nmodel_catalog_json=${JSON.stringify(path.join(home, 'models.json'))}\napproval_policy="never"\nsandbox_mode="workspace-write"\n[features]\ncode_mode=false\n[model_providers.fixture]\nname="Edit test"\nbase_url=${JSON.stringify(provider.url)}\nwire_api="responses"\nrequires_openai_auth=false\n[projects.${JSON.stringify(project)}]\ntrust_level="trusted"\n`);
  const socketPath = path.join(root, process.env.ELPIS_UPGRADE_PHASE === 'resume' ? 'after.sock' : 'b.sock'), acpLog = path.join(root, 'acp.jsonl'), agyLog = path.join(root, 'agy.jsonl');
  const agy = path.join(root, 'fake-agy');
  await fs.copyFile(path.join(repo, 'tools/elpis-claude/test/fake-agy.cts'), agy); await fs.chmod(agy, 0o755);
  const log = await fs.open(path.join(root, 'bridge.log'), 'a');
  const env = { PATH: process.env.PATH, HOME: root, ELPIS_HOME: home, CODEX_HOME: home, CODEX_AUTH_HOME: home, CODEX_SQLITE_HOME: home,
    XDG_CONFIG_HOME: path.join(root, '.config'), XDG_RUNTIME_DIR: root, TMPDIR: root, LANG: 'C.UTF-8', ELPIS_SHARED_BRIDGE: '1', ELPIS_BRIDGE_SOCKET: socketPath,
    ELPIS_ENGINE_BIN: engine, ACP_ADAPTER: path.join(repo, 'tools/elpis-claude/test/fake-acp-agent.mts'),
    ACP_BRIDGE_STORE: path.join(root, 'sessions.json'), ACP_BRIDGE_LOG: path.join(root, 'adapter.log'), ACP_BRIDGE_NO_AGENTS: '1',
    FAKE_ACP_LOG: acpLog, FAKE_ACP_NAME: 'Claude', FAKE_ACP_MODELS: 'sonnet', FAKE_ACP_RELEASE: path.join(root, 'claude-release'), AGY_BIN: agy, FAKE_AGY_LOG: agyLog, FAKE_AGY_RELEASE: path.join(root, 'agy-release') };
  const bridge = spawn(process.execPath, [path.join(repo, 'tools/elpis-claude/acp-bridge.mts')], { env, cwd: project, detached: true, stdio: ['ignore', log.fd, log.fd] });
  await until(async () => { if (bridge.exitCode !== null) throw new Error(`provider bridge exited; see ${root}/bridge.log`); return fs.stat(socketPath).then(() => true, () => false); }, 'provider bridge socket');
  const { DesktopClient } = await import('../bridge/client.mts');
  const { startDesktopServer } = await import('../bridge/server.mts');
  class EditClient extends DesktopClient {
    constructor(...args: ConstructorParameters<typeof DesktopClient>) {
      const [peer, options] = args;
      if (!('send' in peer)) throw new Error('Expected the engine socket');
      const { EventEmitter }: typeof import('node:events') = require('node:events');
      const socket = Object.assign(new EventEmitter(), {
        close: () => peer.close(),
        terminate: () => peer.terminate?.(),
        send(raw: string) {
          if (rewindFault) {
            const request = JSON.parse(raw);
            if (request.method === 'thread/revert' && request.params.threadId === rewindFault.threadId) {
              rewindFault.attempts++;
              rewindFault.requestId = request.id;
              if (rewindFault.kind === 'refused before commit') {
                socket.emit('message', JSON.stringify({ id: request.id, error: { code: -32602, message: 'Rewind refused' } }));
                return;
              }
            }
          }
          peer.send(raw);
        },
      });
      peer.on('close', (...args) => socket.emit('close', ...args));
      peer.on('error', error => socket.emit('error', error));
      peer.on('message', raw => {
        if (rewindFault?.requestId) {
          const reply = JSON.parse(String(raw));
          // Drop or replace only the engine's successful reply, after its real write.
          if (reply.id === rewindFault.requestId && reply.result) {
            rewindFault.committed = true;
            if (rewindFault.kind === 'lost reply') return;
            socket.emit('message', JSON.stringify({ id: reply.id, error: { code: -32603, message: 'error reloading thread after revert' } }));
            return;
          }
        }
        socket.emit('message', raw);
      });
      super(socket, options);
    }
  }
  const client = await EditClient.connect({ socketPath, appHome: root, home });
  await client.models();
  const app = await startDesktopServer({ client, elpisHome: home, trashFile: path.join(home, 'trash.json'), loveSpot: { directory: path.join(root, 'drawing') } });
  const { chromium, _electron }: typeof import('playwright-core') = require(process.env.ELPIS_PLAYWRIGHT_PACKAGE || 'playwright');
  const setup: Partial<Harness> = { root, project, provider, replies, bridge, log, client, app };
  h = setup as Harness;
  let browser: Browser, electron: ElectronApplication | undefined, page: Page;
  if (process.env.ELPIS_TEST_PACKAGE) {
    electron = await _electron.launch({ executablePath: path.join(process.env.ELPIS_TEST_PACKAGE, 'runtime/electron/electron'),
      args: ['--no-sandbox', '--ozone-platform=x11', path.join(process.env.ELPIS_TEST_PACKAGE, 'app')],
      env: Object.fromEntries(Object.entries({ ...env, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '', ELPIS_APP_BRIDGE_SOCKET: socketPath,
        ELPIS_DESKTOP_PROFILE: path.join(root, 'desktop-profile'), ELPIS_NODE_BIN: process.execPath }).filter((entry): entry is [string, string] => entry[1] !== undefined)) });
    h.electron = electron;
    page = await electron.firstWindow();
  } else {
    browser = await chromium.launch({ ...(process.env.ELPIS_CHROMIUM ? { executablePath: process.env.ELPIS_CHROMIUM } : {}), headless: true });
    h.browser = browser;
    page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.addInitScript(fakeDesktop);
  }
  page.setDefaultTimeout(20000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const completed = new Set<string>(), turnStatus = new Map<string, string>();
  client.on('event', event => { if (event.type === 'message' && event.data?.method === 'turn/completed') { const turn = event.data.params.turn, id = turn?.id ?? event.data.params.turnId; completed.add(id); if (turn?.status) turnStatus.set(id, turn.status); } });
  const prompts = async () => (await fs.readFile(acpLog, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line) as { method: string; params: { prompt: unknown } }).filter(row => row.method === 'session/prompt').map(row => JSON.stringify(row.params.prompt));
  const agyPrompts = async () => (await fs.readFile(agyLog, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line) as { text: string }).map(row => row.text);
  Object.assign(h, { page, errors, completed, turnStatus, prompts, agyPrompts });
  h.screenshot = async file => {
    if (!electron) return page.screenshot({ path: file });
    const png = await electron.evaluate(async ({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; if (!window) throw Error('Desktop window missing'); return (await window.webContents.capturePage()).toPNG().toString('base64'); });
    await fs.writeFile(file, Buffer.from(png, 'base64'));
  };
  /** Setup only: a chat with these turns, sent through the bridge as the composer would send them. */
  h.chat = async (model, turns) => {
    const { thread } = await client.createThread({ cwd: project, model, permissions: 'full' });
    for (const [text, reply, attachments] of turns) {
      if (reply) replies.push(reply);
      const sent = await client.send(thread.id, { text, ...(attachments ? { attachments } : {}) }); assert.ok('turn' in sent); const { turn } = sent;
      await until(() => completed.has(turn.id), `turn "${text}" completed`);
    }
    return thread.id;
  };
  let onboardingHandled = false;
  h.open = async id => {
    if (!electron) await page.goto(app.url);
    const link = page.locator(`.thread-row[data-thread-id="${id}"] .thread-link`).first();
    await link.waitFor(); await page.locator('.startup-splash').waitFor({ state: 'detached' });
    if (electron && !onboardingHandled) { await page.getByRole('button', { name: 'Not now', exact: true }).click(); onboardingHandled = true; }
    try { await link.click(); }
    catch (error) {
      if (electron && process.env.ELPIS_APP_SHOTS) { await fs.mkdir(process.env.ELPIS_APP_SHOTS, { recursive: true }); await h.screenshot(path.join(process.env.ELPIS_APP_SHOTS, 'desktop-blocked.png')); }
      throw error;
    }
    await page.locator('.chat-content .user-turn').first().waitFor();
  };
  h.transcript = () => page.locator('.chat-content').innerText();
  h.turn = text => page.locator('.user-turn').filter({ has: page.locator('.message.user', { hasText: text }) });
  /** On failure: what the page shows and says, kept under the run's folder. */
  h.diagnose = async (name, run) => {
    try { await run(); } catch (error) {
      await page.screenshot({ path: path.join(root, `${name}.png`) }).catch(() => {});
      const banners = await page.locator('.error-banner, [role=alert]').allInnerTexts().catch(() => []);
      const note = `\nbanners: ${JSON.stringify(banners)}\nevidence: ${root}`; if (error instanceof Error) { error.message += note; error.stack = `${error.stack}${note}`; }
      throw error;
    }
  };
  h.items = async id => (await client.readThread(id, {})).data.map(entry => [entry.turnId, entry.item.type, entry.item.id, entry.item.text ?? JSON.stringify(entry.item.content ?? null)]);
});

after(async () => {
  if (!h) return;
  await h.electron?.close(); await h.browser?.close(); await h.app?.close(); h.client?.close();
  if (h.bridge.exitCode === null) { const ended = once(h.bridge, 'exit'); h.bridge.kill('SIGTERM'); await Promise.race([ended, pause(5000)]); }
  try { if (h.bridge.pid !== undefined) process.kill(-h.bridge.pid, 'SIGKILL'); } catch { /* already gone */ }
  await h.log.close(); h.provider.close();
});

for (const [provider, model] of [['Claude', 'claude/sonnet'], ['Antigravity', 'agy/gemini-3.8-flash-medium']] as const) test(`a stopped ${provider} turn with two follow-ups can be rewound and edited`, { skip, timeout: 60000 }, async () => {
  const { page, client, project } = h;
  const prompts = provider === 'Claude' ? h.prompts : h.agyPrompts;
  const { thread } = await client.createThread({ cwd: project, model, permissions: 'full' });
  const sent = await client.send(thread.id, { text: '[wait] original long turn' }); assert.ok('turn' in sent); const { turn } = sent;
  await until(async () => (await prompts()).some(prompt => prompt.includes('original long turn')), 'the long turn starts');
  await h.open(thread.id);
  const composer = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
  for (const text of ['first follow-up', 'second follow-up']) {
    await composer.fill(text); await composer.press('Enter');
    await h.turn(text).waitFor();
  }
  await until(async () => (await h.items(thread.id)).filter(row => row[1] === 'userMessage').length === 3, 'both follow-ups are recorded');
  await page.getByRole('button', { name: 'Stop response', exact: true }).click();
  await until(() => h.completed.has(turn.id), 'the turn stops');
  await page.getByRole('button', { name: 'Stop response', exact: true }).waitFor({ state: 'hidden' });
  const first = h.turn('original long turn');
  await first.locator('.message.user').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rewind to here', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByLabel('Restore', { exact: true }).waitFor();
  await dialog.getByLabel('Restore', { exact: true }).press('Enter');
  await page.getByRole('option', { name: 'Conversation only', exact: true }).click();
  await dialog.getByRole('button', { name: 'Rewind', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await h.turn('first follow-up').waitFor({ state: 'hidden' });
  await h.turn('second follow-up').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Undo rewind', exact: true }).click();
  await h.turn('second follow-up').waitFor();
  await first.getByRole('button', { name: 'Edit message', exact: true }).click();
  const edit = page.getByRole('textbox', { name: 'Edited message', exact: true });
  assert.equal(await edit.inputValue(), '[wait] original long turn');
  if (process.env.ELPIS_APP_SHOTS) {
    await fs.mkdir(process.env.ELPIS_APP_SHOTS, { recursive: true });
    for (const scheme of ['light', 'dark']) {
      if (scheme === 'dark') {
        await page.getByRole('button', { name: 'Use dark theme', exact: true }).click();
        await page.getByRole('button', { name: 'Use light theme', exact: true }).waitFor();
        await page.waitForFunction(() => {
          const element = document.querySelector('[aria-label="Edited message"]');
          return element && (getComputedStyle(element).color.match(/\d+/g) ?? []).slice(0, 3).every(value => Number(value) >= 160);
        });
        await page.waitForTimeout(350);
      }
      await h.screenshot(path.join(process.env.ELPIS_APP_SHOTS, `${provider.toLowerCase()}-rewind-${scheme}.png`));
    }
  }
  await edit.fill('replacement after stop');
  await page.getByRole('form', { name: 'Edit message', exact: true }).getByRole('button', { name: 'Send', exact: true }).click();
  await until(async () => (await prompts()).some(prompt => prompt.includes('replacement after stop')), 'the replacement reaches the provider');
  await page.locator('.message.agent', { hasText: 'replacement after stop' }).waitFor();
  await h.turn('replacement after stop').waitFor();
  await h.turn('first follow-up').waitFor({ state: 'hidden', timeout: 5000 });
  await h.turn('second follow-up').waitFor({ state: 'hidden', timeout: 5000 });
  const shown = await h.transcript();
  assert.ok(!shown.includes('first follow-up') && !shown.includes('second follow-up'));
  assert.deepEqual(h.errors, []);
});

test('Antigravity answers in-flight messages and never replays stopped follow-ups', { skip, timeout: 60000 }, async () => {
  const { page, client, project } = h;
  const begin = async (original: string, followups: string[]) => {
    const { thread } = await client.createThread({ cwd: project, model: 'agy/gemini-3.8-flash-medium', permissions: 'full' });
    const sent = await client.send(thread.id, { text: original }); assert.ok('turn' in sent); const { turn } = sent;
    await until(async () => (await h.agyPrompts()).some(prompt => prompt.includes(original)), 'the provider starts');
    await h.open(thread.id);
    const composer = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
    for (const text of followups) { await composer.fill(text); await composer.press('Enter'); await h.turn(text).waitFor(); }
    await until(async () => (await h.items(thread.id)).filter(row => row[1] === 'userMessage').length === 3, 'both follow-ups are recorded');
    return { thread, turn, composer };
  };
  const stopped = await begin('[wait] stopped original', ['stopped follow-up one', 'stopped follow-up two']);
  await page.getByRole('button', { name: 'Stop response', exact: true }).click();
  await until(() => h.completed.has(stopped.turn.id), 'the first turn stops');
  await page.getByRole('button', { name: 'Stop response', exact: true }).waitFor({ state: 'hidden' });
  await stopped.composer.fill('new message after stop'); await stopped.composer.press('Enter');
  await page.locator('.message.agent', { hasText: 'new message after stop' }).waitFor();
  const sent = (await h.agyPrompts()).filter(prompt => !prompt.includes('\nUser prompt:\n'));
  assert.ok(sent.some(prompt => prompt.includes('new message after stop')));
  assert.ok(!sent.some(prompt => /stopped follow-up (one|two)/.test(prompt)), 'stopped follow-ups are not sent later');
  const continued = await begin('[wait] continued original', ['answered follow-up one', 'answered follow-up two']);
  await fs.writeFile(path.join(h.root, 'agy-release'), '');
  await until(() => h.completed.has(continued.turn.id), 'the turn answers the follow-ups');
  for (const text of ['answered follow-up one', 'answered follow-up two']) await page.locator('.message.agent', { hasText: text }).waitFor();
  assert.deepEqual(h.errors, []);
});

test('the model picker switches an existing chat across subscriptions', { skip, timeout: 60000 }, async () => {
  const { page, client } = h;
  // The preceding follow-up test releases its fake provider; this test needs a fresh Stop gate.
  await fs.rename(path.join(h.root, 'agy-release'), path.join(h.root, 'previous-agy-release')).catch(error => { if (error.code !== 'ENOENT') throw error; });
  const id = await h.chat('gpt-5.5', [['native start', 'native answer']]);
  await h.open(id);
  const picker = page.getByRole('combobox', { name: 'Model', exact: true });
  const choose = async (connection: string, name: string, model: string) => {
    await picker.click();
    await page.getByRole('tab', { name: connection, exact: true }).click();
    if (process.env.ELPIS_APP_SHOTS && model === 'agy/gemini-3.8-flash-medium' && !(await page.getByRole('button', { name: 'Use light theme', exact: true }).count())) {
      await fs.mkdir(process.env.ELPIS_APP_SHOTS, { recursive: true });
      await h.screenshot(path.join(process.env.ELPIS_APP_SHOTS, 'model-light.png'));
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Use dark theme', exact: true }).click();
      await page.getByRole('button', { name: 'Use light theme', exact: true }).waitFor(); await page.waitForTimeout(350);
      await picker.click(); await page.getByRole('tab', { name: connection, exact: true }).click();
      await h.screenshot(path.join(process.env.ELPIS_APP_SHOTS, 'model-dark.png'));
    }
    await page.getByRole('option').filter({ hasText: name }).click();
    assert.equal(await picker.getAttribute('data-value'), model);
    const title = await picker.getAttribute('title'); assert.ok(title); assert.match(title, new RegExp(connection));
  };
  const send = async (text: string, check: () => unknown | Promise<unknown>) => {
    const composer = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
    await composer.fill(text); await composer.press('Enter');
    await until(check, `${text} reaches its provider`);
    await page.getByRole('button', { name: 'Stop response', exact: true }).waitFor({ state: 'hidden' });
  };
  await choose('Antigravity', 'Gemini Flash', 'agy/gemini-3.8-flash-medium');
  await send('Gemini from OpenAI', async () => (await h.agyPrompts()).some(prompt => prompt.includes('Gemini from OpenAI')));
  await choose('Antigravity', 'Gemini Pro', 'agy/gemini-3.8-pro');
  await send('Gemini model changed', async () => (await h.agyPrompts()).some(prompt => prompt.includes('Gemini model changed')));
  await choose('Anthropic', 'sonnet', 'claude/sonnet');
  await send('Claude from Gemini', async () => (await h.prompts()).some(prompt => prompt.includes('Claude from Gemini')));
  await choose('Edit test', 'GPT-5.5', 'gpt-5.5');
  await send('OpenAI from Claude', () => h.provider.requests.some(request => JSON.stringify(request.body.input).includes('OpenAI from Claude')));
  await choose('Antigravity', 'Gemini Flash', 'agy/gemini-3.8-flash-medium');
  const composer = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
  await composer.fill('[wait] stop before switch'); await composer.press('Enter');
  await until(async () => (await h.agyPrompts()).some(prompt => prompt.includes('[wait] stop before switch') && !prompt.includes('\nUser prompt:\n')), 'Gemini starts before Stop');
  const { activeTurnId } = await client.resume(id, {});
  assert.ok(activeTurnId && !h.completed.has(activeTurnId), 'the Gemini turn is running before Stop');
  await page.getByRole('button', { name: 'Stop response', exact: true }).click();
  await until(() => h.completed.has(activeTurnId), 'Stop completes the Gemini turn');
  assert.equal(h.turnStatus.get(activeTurnId), 'interrupted');
  await page.getByRole('button', { name: 'Stop response', exact: true }).waitFor({ state: 'hidden' });
  await fs.writeFile(path.join(h.root, 'claude-release'), '');
  await choose('Anthropic', 'sonnet', 'claude/sonnet');
  await send('Claude after stop', async () => (await h.prompts()).some(prompt => prompt.includes('Claude after stop')));
  await choose('Antigravity', 'Gemini Flash', 'agy/gemini-3.8-flash-medium');
  await send('[fail] Gemini before switch', async () => (await h.agyPrompts()).some(prompt => prompt.includes('Gemini before switch')));
  await page.getByText('Turn failed', { exact: true }).waitFor();
  await choose('Edit test', 'GPT-5.5', 'gpt-5.5');
  await send('OpenAI after failure', () => h.provider.requests.some(request => JSON.stringify(request.body.input).includes('OpenAI after failure')));
  assert.equal((await client.readThread(id)).thread.id, id);
  assert.deepEqual(h.errors, []);
});

test('editing an earlier message continues from the edit, keeps its attachment, and the earlier version stays reachable', { skip, timeout: 180000 }, () => h.diagnose('edit', async () => {
  const { page } = h;
  const key = path.join(h.root, 'seed-id');
  const id = process.env.ELPIS_UPGRADE_PHASE === 'resume'
    ? await fs.readFile(key, 'utf8')
    : await h.chat('gpt-5.5', [['first question', 'Answer one'], ['second question', 'Answer two', [NOTE]], ['third question', 'Answer three']]);
  if (process.env.ELPIS_UPGRADE_PHASE === 'seed') {
    await h.open(id);
    await page.getByText('Answer three', { exact: true }).waitFor();
    await fs.writeFile(key, id, { flag: 'wx' });
    console.log('Three original exchanges saved before upgrade.');
    return;
  }
  await h.open(id); await page.getByText('Answer three', { exact: true }).waitFor();
  const second = h.turn('second question');
  await second.getByRole('button', { name: 'Edit message', exact: true }).click();
  const box = page.getByRole('textbox', { name: 'Edited message', exact: true });
  assert.equal(await box.inputValue(), 'second question', 'only the typed text is edited; the attachment stays with the message');
  await box.fill('second question EDITED');
  h.replies.push('Answer two edited');
  await page.getByRole('form', { name: 'Edit message', exact: true }).getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('Answer two edited', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Stop response', exact: true }).waitFor({ state: 'hidden' });
  const shown = await h.transcript();
  for (const kept of ['first question', 'Answer one', 'second question EDITED', 'Answer two edited']) assert.ok(shown.includes(kept), `${kept} is shown`);
  for (const gone of ['Answer two\n', 'third question', 'Answer three']) assert.ok(!`${shown}\n`.includes(gone), `${gone.trim()} is replaced`);
  assert.ok(await h.turn('second question EDITED').getByText('note.txt').count(), 'the attachment is still on the edited message');
  const request = h.provider.requests.at(-1); assert.ok(request); const asked = JSON.stringify(request.body.input);
  assert.match(asked, /second question EDITED/); assert.match(asked, /Attached note body 4417/); assert.match(asked, /Answer one/);
  assert.doesNotMatch(asked, /third question|Answer three|Answer two"/);
  const composer = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
  h.replies.push('Edited follow-up reply');
  await composer.fill('Continue the edited question');
  await composer.press('Enter');
  await page.getByText('Edited follow-up reply', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Stop response', exact: true }).waitFor({ state: 'hidden' });
  // ChatGPT's ‹ 2/2 ›: the earlier version is one click away, and back.
  const edited = h.turn('second question EDITED');
  await edited.getByText('2 / 2', { exact: true }).waitFor();
  await edited.getByRole('button', { name: 'Previous version', exact: true }).click();
  await page.getByText('Answer three', { exact: true }).waitFor();
  const old = await h.transcript();
  for (const back of ['first question', 'Answer one', 'second question', 'Answer two', 'third question', 'Answer three']) assert.ok(old.includes(back), `${back} is back in the earlier version`);
  assert.doesNotMatch(old, /second question EDITED|Continue the edited question|Edited follow-up reply/);
  await h.turn('second question').getByText('1 / 2', { exact: true }).waitFor();
  await h.turn('second question').getByRole('button', { name: 'Next version', exact: true }).click();
  await page.getByText('Answer two edited', { exact: true }).waitFor();
  await page.getByText('Edited follow-up reply', { exact: true }).waitFor();
  assert.equal(await h.turn('Continue the edited question').count(), 1);
  assert.ok(!(await h.transcript()).includes('third question'));
  assert.deepEqual(h.errors, []);
}));

test('fork from a reply in a Claude chat opens a new chat with the history through that reply', { skip, timeout: 180000 }, () => h.diagnose('fork', async () => {
  const { page } = h;
  const id = await h.chat('claude/sonnet', [['alpha'], ['beta'], ['gamma']]);
  const before = await h.items(id);
  await h.open(id); await page.getByText('Claude(sonnet) answered: gamma', { exact: true }).waitFor();
  const reply = page.locator('.message.agent', { hasText: 'Claude(sonnet) answered: alpha' });
  await reply.hover(); await reply.getByRole('button', { name: 'More message actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Fork chat from here', exact: true }).click();
  const active = () => page.locator('.thread-row.active').getAttribute('data-thread-id', { timeout: 1000 }).catch(() => null);
  await until(async () => ![null, id].includes(await active()), 'the fork opens');
  await page.getByText('Claude(sonnet) answered: alpha', { exact: true }).waitFor();
  const forkId = await page.locator('.thread-row.active').getAttribute('data-thread-id');
  assert.equal(await page.locator('.error-banner').filter({ hasText: /fork/i }).count(), 0);
  const forked = await h.transcript();
  assert.ok(forked.includes('alpha')); assert.ok(!forked.includes('beta') && !forked.includes('gamma'), 'the fork stops at the chosen reply');
  const composer = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
  await composer.fill('delta'); await composer.press('Enter');
  // A fork starts a fresh Claude session, seeded with the history through the chosen reply (the fake agent echoes it).
  await until(async () => (await h.prompts()).at(-1)?.includes('delta'), 'Claude gets the follow-up in the fork');
  const seeded = (await h.prompts()).at(-1); assert.ok(seeded);
  assert.match(seeded, /alpha/); assert.doesNotMatch(seeded, /beta|gamma/);
  await page.locator('.message.agent', { hasText: /answered:[\s\S]*delta/ }).waitFor();
  assert.deepEqual(await h.items(id), before, 'the source chat is unchanged');
  assert.ok((await h.items(forkId)).some(row => row[3].includes('Claude(sonnet) answered: alpha')));
  assert.deepEqual(h.errors, []);
}));

test('editing a Claude message and rewinding change only that chat: its unedited messages and the other chat stay as they were', { skip, timeout: 180000 }, () => h.diagnose('negative', async () => {
  const { page } = h;
  const other = await h.chat('gpt-5.5', [['other chat question', 'Other chat answer']]);
  const id = await h.chat('claude/sonnet', [['alpha'], ['beta', null, [NOTE]], ['gamma']]);
  const otherBefore = await h.items(other), mine = await h.items(id);
  const alpha = mine.find(r => r[3].includes('"alpha"')); assert.ok(alpha);
  const alphaRows = (rows: TurnRow[]) => rows.filter(row => row[0] === alpha[0]);
  await h.open(id); await page.getByText('Claude(sonnet) answered: gamma', { exact: true }).waitFor();
  await h.turn('beta').getByRole('button', { name: 'Edit message', exact: true }).click();
  await page.getByRole('textbox', { name: 'Edited message', exact: true }).fill('beta EDITED');
  await page.getByRole('form', { name: 'Edit message', exact: true }).getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText(/Claude\(sonnet\) answered: beta EDITED/).waitFor();
  await page.getByRole('button', { name: 'Stop response', exact: true }).waitFor({ state: 'hidden' });
  const latestPrompt = (await h.prompts()).at(-1); assert.ok(latestPrompt); assert.match(latestPrompt, /beta EDITED/); assert.match(latestPrompt, /Attached note body 4417/);
  assert.ok(!(await h.transcript()).includes('gamma'));
  assert.deepEqual(alphaRows(await h.items(id)), alphaRows(mine), 'the unedited first turn keeps its messages');
  // Rewind to the edited message: the chat goes back to before it, and its text returns to the message box.
  await h.turn('beta EDITED').locator('.message.user').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rewind to here', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('button', { name: 'Rewind', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
  await page.getByText(/answered: beta EDITED/).waitFor({ state: 'hidden' });
  assert.ok((await h.transcript()).includes('Claude(sonnet) answered: alpha'));
  assert.equal(await page.getByRole('textbox', { name: 'Message Elpis', exact: true }).inputValue(), 'beta EDITED');
  await page.getByRole('button', { name: 'Undo rewind', exact: true }).click();
  await page.getByText(/answered: beta EDITED/).waitFor();
  assert.deepEqual(await h.items(other), otherBefore, 'the other chat is unchanged');
  await page.locator(`.thread-row[data-thread-id="${other}"] .thread-link`).first().click();
  await page.getByText('Other chat answer', { exact: true }).waitFor();
  assert.ok(!(await h.transcript()).includes('beta'));
  assert.deepEqual(h.errors, []);
}));

for (const fault of rewindFaults) {
  test(`edit recovery with a native rewind: ${fault}`, {
    skip: skip || (process.env.ELPIS_TEST_PACKAGE ? 'requires the browser fixture’s injectable bridge connection' : false),
    timeout: 90000,
  }, () => h.diagnose(`edit-recovery-${fault}`, async () => {
    const { page, client, provider } = h;
    const id = await h.chat('gpt-5.5', [['Keep this', 'Earlier answer'], ['Original question', 'Original answer'], ['Later question', 'Later answer']]);
    const requests = provider.requests.length, timeout = client.timeoutMs;
    rewindFault = { kind: fault, threadId: id, attempts: 0, committed: false };
    try {
      await h.open(id);
      await page.getByText('Later answer', { exact: true }).waitFor();
      const composer = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
      await composer.fill('Unrelated draft');
      await h.turn('Original question').getByRole('button', { name: 'Edit message', exact: true }).click();
      const edit = page.getByRole('textbox', { name: 'Edited message', exact: true });
      await edit.fill('Unsent revision');
      if (fault === 'lost reply') client.timeoutMs = 5000;
      await edit.press('Enter');
      const undo = page.getByRole('button', { name: 'Undo rewind', exact: true });
      if (fault === 'refused before commit') {
        await page.getByRole('form', { name: 'Edit message' }).getByRole('alert').filter({ hasText: 'Rewind refused' }).waitFor();
        assert.equal(await edit.inputValue(), 'Unsent revision');
        assert.equal(await undo.count(), 0);
        await edit.press('Escape');
      } else {
        await undo.waitFor();
        await h.turn('Original question').waitFor({ state: 'hidden' });
        await h.turn('Later question').waitFor({ state: 'hidden' });
        await page.getByText('Recover unsent message', { exact: true }).click();
        await page.getByText('Unsent revision', { exact: true }).waitFor();
        assert.equal(await composer.inputValue(), 'Unrelated draft');
        await undo.click();
      }
      await h.turn('Original question').waitFor();
      await page.getByText('Original answer', { exact: true }).waitFor();
      await page.getByText('Later answer', { exact: true }).waitFor();
      assert.equal(await composer.inputValue(), 'Unrelated draft');
      assert.equal(rewindFault.committed, fault !== 'refused before commit');
      assert.equal(rewindFault.attempts, 1);
      assert.equal(provider.requests.length, requests);
      assert.deepEqual(h.errors, []);
    } finally {
      client.timeoutMs = timeout;
      rewindFault = undefined;
    }
  }));
}
