'use strict';
import type { ProviderApi } from './lib/mock-provider.cts';
import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import type { EventEmitter as NodeEventEmitter } from 'node:events';
type CatalogModel = { slug: string; display_name: string; experimental_supported_tools?: string[] };
type ThreadRow = { id: string; name: string | null; cwd: string; model: string; sandbox_policy: string; approval_mode: string; rollout_path: string };
type Socket = NodeEventEmitter & { readyState: number; send(data: string): void; terminate(): void; close(): void };
type SocketServer = NodeEventEmitter & { clients: Set<Socket>; address(): { port: number } | string | null; close(callback: () => void): void };
type SocketApi = { new (address: string): Socket; WebSocketServer: new (options: { host: string; port: number }) => SocketServer; OPEN: number };
type RecallReply = { id: number | string; method?: string; result: { cancelledClientUserMessageIds: string[] } };
type InputItem = { type?: string; role?: string; content?: unknown; call_id?: string; output?: string };

// Remote TUI and a private websocket app-server, with an isolated home and local Responses fixture.
// Usage: node scripts/terminal-input.test.cts /absolute/path/to/elpis [--bridge | --launcher | --codex-reference]
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { DatabaseSync }: typeof import('node:sqlite') = require('node:sqlite');
const { execFileSync, spawn }: typeof import('node:child_process') = require('node:child_process');
const { Provider, message, call }: ProviderApi = require('./lib/mock-provider.cts');
const binaryArg = process.argv[2];
const checkQueue = process.argv.includes('--queue-shortcut');
const queueClaudeDelivery = process.argv.includes('--queue-claude-delivery');
const queueCodeModeDelivery = process.argv.includes('--queue-code-mode-delivery');
const queueEmptyEnter = process.argv.includes('--queue-empty-enter');
const nativeCodeMode = queueCodeModeDelivery || queueEmptyEnter;
const queueClaude = process.argv.includes('--queue-claude-recall') || queueClaudeDelivery;
const effortCase = process.argv.find(arg => arg.startsWith('--effort-case='))?.split('=')[1];
const effortFullscreen = effortCase && process.argv.includes('--fullscreen');
const providerCase = process.argv.find(arg => arg.startsWith('--provider-case='))?.split('=')[1];
const math = process.argv.includes('--math');
const creditErrors = process.argv.includes('--credit-errors');
const documents = process.argv.includes('--documents');
const upgrade = process.argv.includes('--upgrade-astra');
const delayedRecall = process.argv.includes('--queue-delayed-recall');
const useBridge = process.argv.includes('--bridge') || queueClaude;
const useLauncher = process.argv.includes('--launcher');
const reference = process.argv.includes('--codex-reference');
assert([useBridge, useLauncher, reference].filter(Boolean).length <= 1, 'choose one connection mode');
assert(binaryArg && path.isAbsolute(binaryArg), 'provide the engine binary');
const binary: string = binaryArg;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'elpis-terminal-input-'));
const userHome = path.join(root, 'home');
const home = path.join(userHome, reference ? '.codex' : '.elpis-next');
const cwd = path.join(userHome, 'long-project-directory-for-title-visibility');
const otherCwd = path.join(userHome, 'second-project');
fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(cwd); fs.mkdirSync(otherCwd);
if (!reference) {
  const codexHome = path.join(userHome, '.codex');
  fs.mkdirSync(codexHome);
  fs.writeFileSync(path.join(codexHome, 'config.toml'), 'model="codex-user-sentinel"\n[otel]\nexporter="none"\n');
}
const socket = path.join(root, 'tmux.sock');
const provider = new Provider();
const checks: string[] = [];
let savedPermissions: ThreadRow[] | undefined, releaseTool: string | undefined;
let appServer: ChildProcessByStdio<null, Readable, Readable> | undefined, appServerExit: Promise<{ code: number | null; signal: NodeJS.Signals | null }> | undefined, appServerError: Error | undefined;
let recallProxy: SocketServer | undefined, delayedRecallReply: RecallReply | undefined, releaseRecallReply: (() => void) | undefined;
let proxiedSubmissions = 0;
let testingSelection = false;
let defaultWrites = 0;
let catalogReads = 0;
let appServerLog = '';
const tmux = (...args: string[]) => execFileSync('tmux', ['-S', socket, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const capture = (target = 'test') => tmux('capture-pane', '-p', '-t', target);
const composer = (screen: string) => screen.slice(screen.lastIndexOf('\n› '));
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function screenWhen(predicate: (screen: string) => unknown, label: string, target = 'test') {
  const deadline = Date.now() + 20000;
  let screen = '';
  while (Date.now() < deadline) {
    screen = capture(target);
    if (predicate(screen)) { fs.writeFileSync(path.join(root, `${label}.txt`), screen); fs.writeFileSync(path.join(root, `${label}.ansi`), tmux('capture-pane', '-p', '-e', '-t', target)); return screen; }
    await pause(100);
  }
  fs.writeFileSync(path.join(root, `${label}.txt`), screen);
  if (/^(idle|while-running|during-tool|agents|resume)-/.test(label)) {
    console.error(screen.split('\n').filter(line => line.trim()).join('\n'), 'provider requests', provider.requests.length);
  }
  throw Error(`Timed out: ${label}; evidence ${root}`);
}
const type = (text: string, target = 'test') => tmux('send-keys', '-t', target, '-l', text);
const key = (name: string, target = 'test') => tmux('send-keys', '-t', target, name);
function pass(label: string) { checks.push(label); console.log(`PASS ${label}`); }
async function closeAgentCenter(label: string) {
  const requests = provider.requests.length;
  // An immediate next character can turn a standalone Escape into an Alt shortcut.
  key('Escape');
  await screenWhen(s => !s.includes('Agent command center')
    && composer(s).includes('› Ask Elpis to do anything'), label);
  assert.equal(provider.requests.length, requests, 'Returning to the composer must not submit a message');
}
async function checkLedgerShortcuts(draft: string, label: string, queueBinding?: string) {
  const requests = provider.requests.length;
  // Give the focused Ledger enough rows to expose its controls and selected source.
  tmux('resize-window', '-t', 'test', '-x', '150', '-y', '90');
  if (queueBinding !== undefined) {
    key('?');
    const help = await screenWhen(s => s.includes('Keyboard shortcuts') && s.includes('Tab shows or hides'), 'queue-help');
    const queueLine = help.split('\n').find(line => line.includes('Queue message'));
    if (queueBinding) assert.ok(queueLine?.toLowerCase().includes(queueBinding), 'help shows the active key');
    else assert.equal(queueLine, undefined);
    key('?');
    await screenWhen(s => !s.includes('Keyboard shortcuts'), 'queue-help-closed');
  }
  type(draft);
  await screenWhen(s => composer(s).includes(draft), `${label}-draft-ready`);
  if (queueBinding) {
    await screenWhen(s => s.includes('CONTEXT LEDGER') && s.toLowerCase().includes(queueBinding + ' to queue'), 'queue-with-ledger');
  }
  for (const [open, close] of [['C-x', 'C-x'], ['C-x', 'M-c'], ['M-c', 'C-x'], ['Tab', 'Tab']] as const) {
    key(open);
    await screenWhen(s => s.includes('CONTEXT LEDGER') && s.includes('Space/Enter'), `${label}-${open}-${close}-focused`);
    key(close);
    const closed = await screenWhen(s => !s.includes('CONTEXT LEDGER') && composer(s).includes(draft), `${label}-${open}-${close}-closed`);
    assert.equal(composer(closed).trimStart().split('\n')[0], `› ${draft}`, 'Ledger preserves the exact draft');
    assert.equal(provider.requests.length, requests, `${open} must not submit the draft`);
  }
  tmux('resize-window', '-t', 'test', '-x', '80', '-y', '32');
  pass(`Tab, Ctrl+X and Alt+C open and close the Ledger ${label}, preserving the draft`);
}
function threadSettings() {
  const filename = fs.readdirSync(home).find(name => /^state_\d+\.sqlite$/.test(name));
  if (!filename) return [];
  const db = new DatabaseSync(path.join(home, filename), { readOnly: true });
  try { return db.prepare('SELECT id, name, cwd, model, sandbox_policy, approval_mode, rollout_path FROM threads').all() as ThreadRow[]; }
  finally { db.close(); }
}
async function startAppServer(env: NodeJS.ProcessEnv) {
  const bridgeLog = path.join(root, 'bridge.log');
  const child = useBridge
    ? spawn(process.execPath, [process.env.ELPIS_BRIDGE_ENTRY ?? path.resolve(__dirname, '../tools/elpis-claude/acp-bridge.mts')], {
      cwd, env: { ...env, PORT: '0', ELPIS_ENGINE_BIN: binary, ELPIS_NO_AGY: '1', ACP_BRIDGE_LOG: bridgeLog,
        ACP_ADAPTER: path.resolve(__dirname, queueClaude ? 'queue-steer-cancel.test.cts' : 'permissions-bridge.test.cts'),
        PERMISSION_FIXTURE_ADAPTER: '1', ...(queueClaude ? { QUEUE_STEER_FIXTURE_ADAPTER: '1',
          QUEUE_STEER_FIXTURE_ROOT: root, QUEUE_STEER_FIXTURE_AUTO_FINISH: queueClaudeDelivery ? '0' : '1' } : {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    : spawn(process.env.PROBE_ENGINE ?? binary, ['app-server', '--listen', reference ? 'unix://' : 'ws://127.0.0.1:0'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  appServer = child;
  appServerExit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  child.on('error', error => { appServerError = error; });
  const log = (chunk: Buffer) => {
    appServerLog += chunk;
    fs.appendFileSync(path.join(root, 'app-server.log'), chunk);
  };
  child.stdout.on('data', log);
  child.stderr.on('data', log);
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (appServerError) throw appServerError;
    if (child.exitCode !== null || child.signalCode !== null) throw Error(`App-server exited before startup; evidence ${root}`);
    const bridgePort = useBridge && fs.existsSync(bridgeLog)
      ? fs.readFileSync(bridgeLog, 'utf8').match(/LISTENING (\d+)/)?.[1] : null;
    const address = bridgePort ? `ws://127.0.0.1:${bridgePort}` : appServerLog.match(/ws:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (reference && fs.existsSync(path.join(home, 'app-server-control', 'app-server-control.sock'))) return 'unix://';
    if (address) return address;
    await pause(100);
  }
  throw Error(`Timed out: app-server startup; evidence ${root}`);
}
async function stopAppServer() {
  if (recallProxy) {
    for (const client of recallProxy.clients) client.terminate();
    const proxy = recallProxy; await new Promise<void>(resolve => proxy.close(resolve));
  }
  if (!appServer || appServerError) return;
  if (appServer.exitCode === null && appServer.signalCode === null) appServer.kill('SIGTERM');
  if (!await Promise.race([appServerExit, pause(5000).then(() => false)])) {
    appServer.kill('SIGKILL');
    await appServerExit;
  }
}
(async () => {
  await provider.start();
  if (process.argv.includes('--automatic-name')) {
    const serve = provider.server.listeners('request')[0] as ((req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void) | undefined; assert(serve);
    provider.server.removeAllListeners('request');
    provider.server.on('request', (req, res) => {
      if (req.url?.includes('/unavailable-background/')) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Fixture background provider is unavailable' } }));
      } else {
        serve(req, res);
      }
    });
  }
  const catalog: { models: CatalogModel[] } = require('../codex-rs/models-manager/models.json');
  const model = catalog.models.find((model: { slug: string }) => model.slug === (nativeCodeMode ? 'gpt-6-astra' : 'gpt-5.5'));
  const otherModel = catalog.models.find((model: { slug: string }) => model.slug === 'gpt-6.1-sol');
  assert(model && otherModel, 'fixture models must exist');
  model.experimental_supported_tools = [...(model.experimental_supported_tools ?? []), 'request_user_input_async'];
  const catalogPath = path.join(home, 'models.json');
  fs.writeFileSync(catalogPath, JSON.stringify({ models: [model, otherModel] }));
  fs.writeFileSync(path.join(home, 'config.toml'), `model="gpt-5.5"\nmodel_provider="fixture"\nmodel_reasoning_effort="medium"\nmodel_catalog_json=${JSON.stringify(catalogPath)}\napproval_policy="on-request"\nsandbox_mode="workspace-write"\n[features]\ncode_mode=false\n[model_providers.fixture]\nname="Terminal fixture"\nbase_url=${JSON.stringify(provider.url)}\nwire_api="responses"\nrequires_openai_auth=false\n[tui]\nanimations=false\n[projects.${JSON.stringify(cwd)}]\ntrust_level="trusted"\n`);
  fs.appendFileSync(path.join(home, 'config.toml'), `[projects.${JSON.stringify(otherCwd)}]\ntrust_level="trusted"\n`);
  fs.appendFileSync(path.join(home, 'config.toml'), `[projects.${JSON.stringify(userHome)}]\ntrust_level="trusted"\n`);
  if (checkQueue && (process.argv.includes('--remap-queue') || process.argv.includes('--disable-queue'))) {
    const queue = process.argv.includes('--disable-queue') ? '[]' : '"alt-y"';
    fs.appendFileSync(path.join(home, 'config.toml'), `[tui.keymap.composer]\nqueue=${queue}\n`);
  }
  if (nativeCodeMode) {
    const configPath = path.join(home, 'config.toml');
    fs.writeFileSync(configPath, fs.readFileSync(configPath, 'utf8').replace('model="gpt-5.5"', 'model="gpt-6-astra"').replace('code_mode=false', queueCodeModeDelivery ? 'code_mode=true' : 'code_mode=false'));
  }
  if (process.argv.includes('--automatic-name')) {
    const configPath = path.join(home, 'config.toml');
    fs.writeFileSync(configPath, 'background_model="fixture-background"\nbackground_provider="unavailable-background"\n'
      + fs.readFileSync(configPath, 'utf8')
      + '\n[model_providers.unavailable-background]\nname="Unavailable local background fixture"\nbase_url='
      + JSON.stringify(provider.url + '/unavailable-background')
      + '\nwire_api="responses"\nrequires_openai_auth=false\n');
  }
  if (providerCase || documents || creditErrors || math) {
    const file = path.join(home, 'config.toml');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('[tui]', '[tui]\nfullscreen_transcript=true\nalternate_screen="always"'));
  }
  if (providerCase) {
    const serve = provider.server.listeners('request')[0] as import('node:http').RequestListener;
    provider.server.removeAllListeners('request');
    provider.server.on('request', (req, res) => {
      if (req.url !== '/v1/models') return serve(req, res);
      catalogReads++;
      const data = Array.from({ length: 500 }, (_, n) => ({
        id: 'vendor/option-' + n, name: 'Router choice ' + n, supported_parameters: ['tools', 'reasoning'],
        supported_reasoning_efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
      }));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data }));
    });
    fs.appendFileSync(path.join(home, 'config.toml'), '\n[model_providers.routerfixture]\nname="Router fixture"\nwire_api="chat"\nbase_url=' + JSON.stringify(provider.url) + '\n');
  }
  if (documents) {
    fs.writeFileSync(path.join(cwd, 'note.md'), '# Markdown sample\n\n**Preview ready**');
    fs.writeFileSync(path.join(cwd, 'plain.txt'), '**Literal text**');
    fs.writeFileSync(path.join(cwd, 'binary.txt'), 'BLOCKED_BINARY\0');
    fs.writeFileSync(path.join(cwd, 'page.html'), '<h1>HTML sample</h1>');
    fs.writeFileSync(path.join(otherCwd, 'outside.txt'), 'BLOCKED_OUTSIDE');
    fs.symlinkSync(path.join(otherCwd, 'outside.txt'), path.join(cwd, 'outside.txt'));
    const browser = path.join(root, 'test-browser');
    fs.writeFileSync(browser, '#!/bin/sh\nprintf "%s" "$1" > "' + root + '/opened"\n', { mode: 0o700 });
    process.env.BROWSER = browser;
  }
  if (upgrade) fs.writeFileSync(path.join(home, '.env'), 'ELPIS_ASTRA_63=1\n');
  if (effortFullscreen) {
    const file = path.join(home, 'config.toml');
    const config = fs.readFileSync(file, 'utf8')
      .replace('[tui]', '[tui]\nfullscreen_transcript=true\nalternate_screen="always"')
      .replace('model="gpt-5.5"', 'model="gpt-6.3-astra"');
    fs.writeFileSync(file, config);
    const models = ['gpt-6.2-astra', 'gpt-6.3-astra'].map(slug => ({ ...model, slug, display_name: slug }));
    fs.writeFileSync(catalogPath, JSON.stringify({ models }));
  }
  const isolatedEnv = { ...process.env, HOME: userHome, CODEX_HOME: home, ELPIS_HOME: home, CODEX_AUTH_HOME: home,
    ELPIS_SHARED_BRIDGE: '', ELPIS_BRIDGE_SOCKET: '', TERM: 'xterm-256color' };
  let remote = useLauncher || documents ? null : await startAppServer(isolatedEnv);
  if (delayedRecall || effortCase || providerCase) {
    assert.ok(typeof remote === 'string' && remote.startsWith('ws://'), 'Delayed recall requires the private websocket fixture');
    const WebSocket: SocketApi = require('../tools/elpis-claude/node_modules/ws');
    const upstreamAddress = remote;
    recallProxy = new WebSocket.WebSocketServer({ host: '127.0.0.1', port: 0 });
    const proxy = recallProxy;
    await new Promise<void>(resolve => proxy.once('listening', () => resolve()));
    const address = proxy.address(); assert(address && typeof address !== 'string');
    remote = `ws://127.0.0.1:${address.port}`;
    recallProxy.on('connection', (downstream: Socket) => {
      const upstream = new WebSocket(upstreamAddress);
      const queued: string[] = [];
      const recallIds = new Set<number | string>();
      upstream.on('open', () => { for (const data of queued) upstream.send(data); });
      downstream.on('message', (raw: { toString(): string }) => {
        const data = raw.toString();
        const message: RecallReply = JSON.parse(data);
        if (message.method === 'turn/steer' || message.method === 'turn/start') {
          proxiedSubmissions++;
          if (providerCase) console.log('Submission', message.method, proxiedSubmissions);
        }
        if (providerCase && message.method === 'thread/fork') recallIds.add(message.id);
        if (testingSelection && message.method === 'config/batchWrite') defaultWrites++;
        if (testingSelection && effortCase && message.method === (effortCase === 'default'
          ? 'config/batchWrite' : 'thread/settings/update')) {
          recallIds.add(message.id);
        }
        if (message.method === 'turn/steer/cancel') recallIds.add(message.id);
        if (upstream.readyState === WebSocket.OPEN) upstream.send(data); else queued.push(data);
      });
      upstream.on('message', (raw: { toString(): string }) => {
        const data = raw.toString();
        const message: RecallReply = JSON.parse(data);
        if (recallIds.delete(message.id) && !delayedRecallReply) {
          delayedRecallReply = message;
          releaseRecallReply = () => downstream.send(providerCase === 'reject'
            ? JSON.stringify({ id: message.id, error: { code: -32000, message: 'Fixture declined switch' } }) : data);
        } else if (downstream.readyState === WebSocket.OPEN) downstream.send(data);
      });
      upstream.on('error', (error: Error) => { appServerError = error; downstream.close(); });
      downstream.on('close', () => upstream.terminate());
    });
  }
  const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
  const command = (directory: string, selectedModel?: string) => ['env', `HOME=${userHome}`, `CODEX_HOME=${home}`, `ELPIS_HOME=${home}`, `CODEX_AUTH_HOME=${home}`, 'ELPIS_SHARED_BRIDGE=', 'ELPIS_BRIDGE_SOCKET=', 'TERM=xterm-256color', ...(useLauncher ? [`ELPIS_ENGINE_BIN=${binary}`, 'ELPIS_NO_AGY=1', 'PERMISSION_FIXTURE_ADAPTER=1', `ACP_ADAPTER=${path.resolve(__dirname, 'permissions-bridge.test.cts')}`, process.env.ELPIS_LAUNCHER ?? path.resolve(__dirname, '../tools/elpis-claude/elpis-claude')] : [binary]), ...(documents ? ['--no-daemon'] : reference || useLauncher ? [] : ['--remote', remote as string]), ...(effortFullscreen || providerCase || documents || creditErrors || math ? [] : ['--no-alt-screen']), '-C', directory, ...(selectedModel ? ['--model', selectedModel] : [])].map(quote).join(' ');
  tmux('new-session', '-d', '-s', 'test', '-x', '80', '-y', '32', command(cwd, effortFullscreen ? 'gpt-6.2-astra' : queueClaude ? 'claude/haiku' : undefined));
  await screenWhen(s => {
    if (s.includes('Hooks need review')) { key('Escape'); return false; }
    // The footer can show the launch override before the thread accepts shortcuts.
    if (effortFullscreen) return (upgrade ? /6[.]3[- ]astra/i : /6[.]2[- ]astra/i).test(s) && s.includes('/init - create');
    return s.includes(reference ? 'Codex' : 'Elpis') && (queueClaude ? /haiku/i.test(s) : nativeCodeMode ? /gpt-6-astra/i.test(s) : /gpt-5[.]5/i.test(s));
  }, 'startup');
  if (effortCase || documents || providerCase || creditErrors || math) {
    const frames = process.env.EFFORT_FRAMES;
    if (frames) {
      const term = spawn('xterm', ['-class', 'EffortReview', '-geometry', math ? '140x36' : '100x35', '-fa', 'DejaVu Sans Mono', '-fs', '11', '-fg', '#e5e5e5', '-bg', '#181818', '-e', 'tmux', '-S', socket, 'attach-session', '-t', 'test'], { stdio: 'ignore' });
      term.unref();
      await screenWhen(() => tmux('list-clients', '-F', '#{client_name}').trim(), 'visible-terminal');
    }
    const frame = async (label: string) => {
      if (!frames) return;
      await pause(150);
      fs.mkdirSync(frames, { recursive: true });
      const win = execFileSync('xdotool', ['search', '--onlyvisible', '--class', 'EffortReview'], { encoding: 'utf8' }).trim().split('\n')[0];
      assert(win);
      execFileSync('import', ['-window', win, path.join(frames, label + '.png')]);
    };
    const click = (screen: string, label: string) => {
      const rows = screen.split('\n');
      const y = rows.findIndex(row => row.includes(label));
      assert(y >= 0, label);
      const point = (rows[y]!.indexOf(label) + 2) + ';' + (y + 1);
      type('\x1b[<0;' + point + 'M\x1b[<0;' + point + 'm');
    };
    if (math) {
      tmux('resize-window', '-t', 'test', '-x', '140', '-y', '36');
      const proof = String.raw`We define

\[
C=\{n\in\mathbb N\mid n\geq2,\ n\text{ cannot be expressed as a product of primes}\}
\]

We assume \(C\neq\varnothing\).

For a prime \(p\mid n\) and \(q\nmid n\).

Literal: ` + '`\\mid`';
      const checkProof = async (label: string) => {
        const screen = await screenWhen(s => s.includes('Literal:') && s.includes('∅'), label);
        assert(screen.includes('C={n∈ℕ ∣ n≥2, n cannot be expressed as a product of primes}'), screen);
        assert(screen.includes('C≠∅') && screen.includes('p ∣ n') && screen.includes('q ∤ n'), screen);
        assert(screen.includes('Literal: \\mid') && !screen.includes('\\mathbb'), screen);
        await frame(label);
      };
      provider.actions.push(message(proof));
      type('Show the counterexample set'); await pause(250); key('Enter');
      await checkProof('streamed-proof');
      const row = threadSettings().find(r => r.model === 'gpt-5.5');
      assert(row);
      tmux('respawn-pane', '-k', '-t', 'test', command(cwd) + ' resume ' + quote(row.id));
      await checkProof('reopened-proof');
      assert.equal(provider.requests.length, 1);
      pass('Set builder, divisibility and literal code survive a streamed turn and replay');
      return;
    }
    if (creditErrors) {
      const prefix = 'provider `openrouter` returned 402 Payment Required: ';
      provider.actions.push(
        { httpStatus: 402, httpError: prefix + 'This request would exceed your available credits given your current in-flight requests.' },
        { httpStatus: 402, httpError: prefix + 'Insufficient credits' },
        message('MANUAL_RETRY_OK'),
      );
      type('Pending request'); await pause(250); key('Enter');
      const screen = await screenWhen(s => s.includes('OpenRouter reserved credits'), 'reservation');
      assert(!screen.includes('127.0.0.1') && !screen.includes('unexpected status'), screen);
      await frame('reservation');
      assert.equal(provider.requests.length, 1);
      type('Try again'); await pause(250); key('Enter');
      await screenWhen(s => s.split('\n').map(line => line.split('┃')[0]!.trim()).join(' ').includes('Insufficient credits'), 'insufficient');
      assert.equal(provider.requests.length, 2);
      type('Manual retry'); await pause(250); key('Enter');
      await screenWhen(s => s.includes('MANUAL_RETRY_OK'), 'retry');
      assert.equal(provider.requests.length, 3);
      pass('Credit reservations and balance errors stay distinct and only manual retries send requests');
      return;
    }
    if (documents) {
      const files = ['note.md', 'plain.txt', 'page.html', 'binary.txt', 'outside.txt'];
      provider.actions.push(message(files.map(file => '[view](./' + file + ')').join('\n\n')));
      type('Show the reports'); await pause(250); key('Enter');
      await screenWhen(s => s.includes('outside.txt'), 'file-targets');
      await pause(400);
      await frame('links');
      for (const [file, content] of [['note.md', 'Preview ready'], ['plain.txt', '**Literal text**']] as const) {
        click(capture(), file);
        await screenWhen(s => s.includes(content), 'read-' + file);
        await frame(file);
        key('Escape'); await screenWhen(s => s.includes('outside.txt'), 'close-' + file);
      }
      click(capture(), 'page.html');
      const opened = path.join(root, 'opened');
      await screenWhen(() => fs.existsSync(opened), 'html-in-browser');
      assert.equal(fs.readFileSync(opened, 'utf8'), 'file://' + path.join(cwd, 'page.html'));
      for (const file of ['binary.txt', 'outside.txt']) {
        click(capture(), file);
        const screen = await screenWhen(s => s.includes('Could not open ' + file), 'refused-' + file);
        assert(!screen.includes('BLOCKED_'));
      }
      assert.equal(provider.requests.length, 1);
      pass('Markdown and plain text open, HTML goes to a browser, binary and outside files stay closed');
      return;
    }
    testingSelection = true;
    if (providerCase) {
      provider.actions.push(message('ROUTER_ORIGINAL'));
      type('First message'); await pause(250); key('Enter');
      await screenWhen(s => s.includes('ROUTER_ORIGINAL'), 'original-chat');
      await pause(300);
      type('/model'); await pause(250); key('Enter');
      await screenWhen(s => s.includes('Choose a provider'), 'provider-picker');
      type('Router fixture');
      await screenWhen(s => s.includes('Router fixture'), 'router-fixture');
      await pause(300);
      key('Enter');
      await screenWhen(s => s.includes('Router choice 0'), 'router-catalog');
      type('choice 499');
      const filtered = await screenWhen(s => s.includes('Router choice 499'), 'filtered-model');
      await frame('filtered');
      const selectedAt = Date.now();
      click(filtered, 'Router choice 499');
      await screenWhen(() => !!releaseRecallReply, 'provider-switch-held');
      const beforeSwitch = proxiedSubmissions;
      assert.equal(provider.requests.length, 1);
      type('draft during provider change');
      await screenWhen(s => s.includes('draft during provider change'), 'editable-while-switching');
      console.log({ providerDraftVisibleMs: Date.now() - selectedAt });
      key('Enter');
      await frame('switch-pending');
      assert.equal(proxiedSubmissions, beforeSwitch);
      assert.equal(provider.requests.length, 1);
      releaseRecallReply!();
      if (providerCase === 'reject') {
        await screenWhen(s => s.includes('Could not switch') && s.includes('draft during provider change'), 'switch-rejected');
      } else {
        const levels = await screenWhen(s => s.includes('Select Reasoning Level'), 'switch-complete');
        assert(levels.includes('Minimal') && levels.includes('Extra high') && levels.includes('Max'), levels);
        await frame('router-efforts');
        click(levels, 'Extra high');
        await screenWhen(s => s.includes('draft during provider change'), 'carried-draft');
      }
      await frame('switch-result');
      assert.equal(defaultWrites, 0);
      assert.equal(fs.readFileSync(path.join(home, 'config.toml'), 'utf8').match(/^model_provider\s*=\s*"([^"]+)"/m)?.[1], 'fixture');
      console.log({ catalogReads, defaultWrites });
      assert.equal(proxiedSubmissions, beforeSwitch);
      assert.equal(provider.requests.length, 1);
      if (providerCase === 'switch') {
        key('C-u');
        await screenWhen(s => !composer(s).includes('draft during provider change'), 'cleared-draft');
        type('/new'); await pause(250); key('Enter');
        await screenWhen(s => /gpt-5[.]5 medium/i.test(s) && !s.includes('ROUTER_ORIGINAL'), 'original-default');
        provider.actions.push(message('NEW_CHAT_OK'));
        type('Check the new chat'); await pause(250); key('Enter');
        await screenWhen(s => s.includes('NEW_CHAT_OK'), 'new-chat');
        const request = provider.requests[1]!.body;
        assert.equal(request.model, 'gpt-5.5');
        assert.equal((request.reasoning as { effort?: string })?.effort, 'medium');
        assert.equal(defaultWrites, 0);
        await frame('new-chat');
      }
      pass('500-model gateway catalog and delayed provider switch: ' + providerCase);
      return;
    }
    const saved = effortCase === 'default';
    const draft = 'typing during save';
    let selectedAt = 0;
    if (effortCase === 'menu' || effortCase === 'session' || saved) {
      type('/effort'); await pause(250); key('Enter');
      const screen = await screenWhen(s => s.includes('Select Reasoning Level') && s.includes('High'), 'choose-effort');
      await frame('effort-menu');
      selectedAt = Date.now();
      if (effortCase === 'session' || saved) {
        key('Down'); key(saved ? 'd' : 's');
      } else {
        click(screen, 'High');
      }
    } else if (effortCase === 'inline') {
      type('/effort high'); await pause(250); selectedAt = Date.now(); key('Enter');
    } else {
      assert.equal(effortCase, 'shortcut');
      selectedAt = Date.now();
      key('S-Up');
    }
    type(draft);
    const before = await screenWhen(s => s.includes(draft) && !s.includes('Select Reasoning Level'), 'editable');
    console.log({ effortCase, draftVisibleMs: Date.now() - selectedAt });
    await screenWhen(() => Boolean(releaseRecallReply), 'held-save');
    await frame('chat-during-save');
    const responsive = before.includes(draft) && !before.includes('Select Reasoning Level');
    console.log(JSON.stringify({ effortCase, responsive }));
    releaseRecallReply!();
    await screenWhen(s => s.includes(draft), 'draft-still-visible');
    provider.actions.push(message('EFFORT_RECEIVED'));
    key('Enter');
    await screenWhen(s => s.includes('EFFORT_RECEIVED'), 'effort-applied');
    await frame('high-applied');
    assert.equal(provider.requests.length, 1);
    const request = provider.requests[0].body;
    assert.equal(request.model, effortFullscreen ? (upgrade ? 'gpt-6.3-astra' : 'gpt-6.2-astra') : 'gpt-5.5');
    assert.equal((request.reasoning as { effort?: string })?.effort, 'high');
    const config = fs.readFileSync(path.join(home, 'config.toml'), 'utf8');
    if (effortFullscreen) {
      const defaultModel = config.match(/^model\s*=\s*"([^"]+)"/m)?.[1];
      console.log(JSON.stringify({ effortCase, activeModel: request.model, originalDefault: 'gpt-6.3-astra', defaultModel }));
      assert.equal(defaultModel, 'gpt-6.3-astra');
    }
    assert.equal(config.match(/model_reasoning_effort\s*=\s*"([^"]+)"/)?.[1], saved ? 'high' : 'medium');
    assert.equal(defaultWrites, saved ? 1 : 0);
    assert(responsive);
    if (process.argv.includes('--resume-astra')) {
      const row = threadSettings().find(r => r.model === 'gpt-6.2-astra');
      assert(row, 'a persisted older chat is required');
      fs.writeFileSync(path.join(home, '.env'), 'ELPIS_ASTRA_63=1\n');
      tmux('respawn-pane', '-k', '-t', 'test', command(cwd) + ' resume ' + quote(row.id));
      await screenWhen(s => s.includes('EFFORT_RECEIVED') && /6[.]3[- ]astra high/i.test(s), 'upgraded-resume');
      await frame('upgraded-resume');
      provider.actions.push(message('RESUME_RECEIVED'));
      type('Continue the same chat'); await pause(250); key('Enter');
      await screenWhen(s => s.includes('RESUME_RECEIVED'), 'resumed-reply');
      assert.equal(provider.requests.length, 2);
      assert.equal(provider.requests[1]!.body.model, 'gpt-6.3-astra');
      assert.equal((provider.requests[1]!.body.reasoning as { effort?: string })?.effort, 'high');
      pass('Resumed the original Astra 6.2 thread on 6.3 and kept High');
    }
    pass('Verified the active model, draft and saved settings for ' + effortCase);
    return;
  }
  if (checkQueue) {
    const remap = process.argv.includes('--remap-queue');
    const unbound = process.argv.includes('--disable-queue');
    const first = 'Wait for the report.';
    const next = 'Review the next report.';
    const pending = 'Unsent notes';
    provider.actions.push({ hang: true }, message('REVIEW_COMPLETE'));
    type(first); await pause(250); key('Enter');
    await screenWhen(() => provider.hanging.size === 1, 'turn-held');
    const label = unbound ? '' : remap ? 'alt+y' : 'alt+n';
    await checkLedgerShortcuts(next, 'while-running', label);
    const draft = await screenWhen(s => composer(s).includes(next), 'waiting-draft');
    if (unbound) {
      assert.doesNotMatch(draft, /to queue/);
      key('M-n');
      await pause(250);
      assert(!capture().includes('Queued follow-up inputs'));
      assert.equal(provider.requests.length, 1);
      pass('An unbound queue key has no hint and does not enqueue a draft');
      return;
    }
    const hint = await screenWhen(s => s.toLowerCase().includes(label + ' to queue'), 'queue-hint');
    assert.doesNotMatch(hint, /tab to queue/i);
    if (remap) assert.doesNotMatch(hint, /alt\+n to queue/i);
    key(remap ? 'M-y' : 'M-n');
    await screenWhen(s => s.includes('Queued follow-up inputs') && s.includes(next) && !composer(s).includes(next), 'queued');
    assert.equal(provider.requests.length, 1, 'queued input must wait for the first answer');
    type(pending); await pause(250);
    provider.finishHeld('FIRST_COMPLETE');
    await screenWhen(s => s.includes('REVIEW_COMPLETE') && !s.includes('esc to interrupt') && !s.includes('Queued follow-up inputs'), 'queue-delivered');
    assert.equal(provider.requests.length, 2, 'one new turn');
    const sent = provider.requests.map(({ body }) => JSON.stringify(body.input));
    assert(!sent[0]?.includes(next));
    const answer = sent[1]?.indexOf('FIRST_COMPLETE') ?? -1;
    assert(answer >= 0 && answer < (sent[1]?.indexOf(next) ?? -1), 'the previous answer precedes the queued turn');
    assert.equal(sent[1]?.split(next).length, 2, 'the queued draft appears exactly once');
    assert(!sent[1]?.includes(pending));
    assert(composer(capture()).includes(pending), 'a later draft remains in the composer');
    assert.doesNotMatch(capture(), /to queue message/i, 'after completion the next draft is idle');
    assert(!provider.error);
    pass(label + ' queues a draft for the next turn and keeps newer typing local');
    return;
  }
  provider.actions.push(message('PERMISSION_FIXTURE_READY'));
  type('Create this isolated fixture thread.'); await pause(250); key('Enter');
  await screenWhen(s => {
    const threads = threadSettings();
    if (queueClaude) return s.includes('PERMISSION_FIXTURE_READY') && !s.includes('esc to interrupt');
    if (threads.length !== 1 || s.includes('esc to interrupt')) return false;
    // The ledger can push a short completed reply above a 32-row viewport.
    const thread = threads[0]; assert(thread);
    return fs.readFileSync(thread.rollout_path, 'utf8').trim().split('\n')
      .some(line => { const item = JSON.parse(line); return item.type === 'event_msg' && item.payload?.type === 'task_complete'; });
  }, 'permissions-initial-thread');
  await screenWhen(() => threadSettings().some(thread => thread.name === 'Editor test session'), 'automatic-title-saved');
  if (!queueClaude) assert.equal(provider.titleRequests.length, 1, 'first task should generate one session name');
  assert(tmux('display-message', '-p', '-t', 'test', '#{pane_title}').includes('Editor test session'), 'generated name must reach the terminal title');
  if (!reference) {
    await screenWhen(s => s.includes('Editor test session'), 'automatic-title-visible-80');
    pass('automatic session name is saved and visible at 80 columns beside a long project path');
  }
  const initialPermissions = threadSettings();
  if (!reference) {
    key('Left');
    await screenWhen(s => s.includes('Agent command center') && s.includes('Editor test session'), 'automatic-title-agents');
    await closeAgentCenter('idle-return-to-composer');
    pass('generated conversation name appears in the agents view before any manual rename');
  }
  if (process.argv.includes('--automatic-name')) return;
  if (useLauncher) {
    const requests = provider.requests.length;
    for (const width of [80, 40]) {
      tmux('resize-window', '-t', 'test', '-x', String(width), '-y', '32');
      type('/compact ');
      const menu = await screenWhen(s => ['200k', '250k', 'cancel', '30%'].every(value => s.includes(value)),
        'idle-compact-options-' + width);
      console.log('Compact menu', width, menu.split('\n').filter(row => /200k|250k|cancel|30%|\/compact /.test(row)));
      key('Tab');
      await screenWhen(s => s.includes('/compact 200k') && !s.includes('250k'), 'idle-compact-tab-' + width);
      key('Enter');
      await screenWhen(s => s.includes('once at 200k') && composer(s).includes('› Ask Elpis'), 'idle-compact-armed-' + width);
      type('/compact ca');
      await screenWhen(s => composer(s).includes('/compact ca') && s.includes('cancel'), 'idle-compact-prefix-' + width);
      key('Tab');
      await screenWhen(s => composer(s).includes('/compact cancel'), 'idle-compact-cancel-' + width);
      key('Enter');
      await screenWhen(s => s.includes('Context threshold cancelled.') && composer(s).includes('› Ask Elpis'),
        'idle-compact-cleared-' + width);
      assert.equal(provider.requests.length, requests, 'arming or cancelling must not send a request');
    }
    tmux('resize-window', '-t', 'test', '-x', '80', '-y', '32');
    pass('compact suggestions, completion and cancellation work at 80 and 40 columns without sending');
  }
  assert.equal(initialPermissions.length, 1);
  const initialPermission = initialPermissions[0]; assert(initialPermission);
  if (!queueClaude) assert.equal(initialPermission.model, nativeCodeMode ? 'gpt-6-astra' : 'gpt-5.5', 'separate Codex user config must not override the model');
  assert(!tmux('capture-pane', '-p', '-S', '-', '-t', 'test').includes('Ignored unsupported project-local config keys'), 'Codex user config must not cause project warnings');
  assert.equal(initialPermission.approval_mode, 'on-request');
  assert.notEqual(JSON.parse(initialPermission.sandbox_policy).type, 'disabled');
  fs.writeFileSync(path.join(root, 'initial-permissions.json'), JSON.stringify(initialPermissions, null, 2));
  if (queueEmptyEnter) {
    let delivered: string[] | undefined;
    const ready = path.join(cwd, 'empty-enter-tool-ready');
    const release = path.join(cwd, 'empty-enter-tool-release');
    releaseTool = release;
    provider.actions.push(call('empty_enter_tool', 'exec_command', {
      cmd: `touch '${ready}'; while [ ! -f '${release}' ]; do sleep 0.05; done`, yield_time_ms: 30000,
    }), request => {
      assert(Array.isArray(request.input));
      delivered = (request.input as InputItem[]).filter(item => item.role === 'user').map(item => JSON.stringify(item.content));
      return message('EMPTY_ENTER_SENT_ONCE');
    });
    type('Hold this native tool.'); await pause(250); key('Enter');
    await screenWhen(() => fs.existsSync(ready), 'empty-enter-held-native-tool');
    type('EMPTY_ENTER_PENDING_93f'); await pause(250); key('Enter');
    await screenWhen(s => s.includes('Messages to be submitted after next tool call')
      && s.includes('EMPTY_ENTER_PENDING_93f') && !composer(s).includes('EMPTY_ENTER_PENDING_93f'), 'empty-enter-original-waiting');
    const requests = provider.requests.length;
    await pause(1000);
    assert.equal(provider.requests.length, requests, 'Steer remains waiting while the tool is held');
    assert(capture().includes('Messages to be submitted after next tool call'), 'Pending steer remains visible before empty Enter');
    if (process.argv.includes('--queue-escape-control')) key('Escape');
    else { key('Enter'); key('Enter'); }
    await screenWhen(s => s.includes('EMPTY_ENTER_SENT_ONCE')
      && !s.includes('Messages to be submitted after next tool call'), 'empty-enter-interrupts-and-delivers');
    assert.equal(provider.requests.length, requests + 1, 'Repeated empty Enter starts exactly one replacement turn');
    const deliveredMessages = delivered as string[] | undefined; assert(deliveredMessages);
    assert.equal(deliveredMessages.filter(item => item.includes('EMPTY_ENTER_PENDING_93f')).length, 1, 'Waiting input reaches inference exactly once');
    assert(!provider.error, (provider.error as Error | undefined)?.message);
    pass(`${process.argv.includes('--queue-escape-control') ? 'Escape control' : 'Repeated empty Enter'} interrupts a held GPT-6-Astra native tool and delivers its waiting input exactly once`);
    return;
  }
  if (process.argv.includes('--queue-recall') || process.argv.includes('--queue-enter-recall') || queueClaude || queueCodeModeDelivery) {
    const queueWithEnter = process.argv.includes('--queue-enter-recall') || queueClaude || queueCodeModeDelivery;
    const queueKey = reference ? 'Tab' : 'M-n';
    const waitingHeader = queueWithEnter
      ? 'Messages to be submitted after next tool call' : 'Queued follow-up inputs';
    const ready = queueClaude ? path.join(root, 'ready') : path.join(cwd, 'queue-tool-ready');
    const release = queueClaude ? path.join(root, 'release') : path.join(cwd, 'queue-tool-release');
    releaseTool = release;
    let delivered: string[] | undefined;
    const requestsBeforeRecall = provider.requests.length;
    key('Up');
    await screenWhen(s => composer(s).includes('Create this isolated fixture thread.'), 'queue-empty-history-recall');
    assert.equal(provider.requests.length, requestsBeforeRecall, 'Up without waiting inputs must not submit a message');
    key('C-u');
    const heldCommand = { cmd: `touch '${ready}'; while [ ! -f '${release}' ]; do sleep 0.05; done`, yield_time_ms: 30000 };
    if (!queueClaude) provider.actions.push(
      queueCodeModeDelivery ? { type: 'custom_tool_call', call_id: 'queue_tool', name: 'exec',
        input: `// @exec: {"yield_time_ms": 30000}\ntext(await tools.exec_command(${JSON.stringify(heldCommand)}));` } : call('queue_tool', 'exec_command', heldCommand),
      request => {
        assert(Array.isArray(request.input));
      delivered = (request.input as InputItem[]).filter(item => item.role === 'user').map(item => JSON.stringify(item.content));
        return message('QUEUE_SENT_ONCE');
      },
    );
    type('Keep this turn running.'); await pause(250); key('Enter');
    await screenWhen(() => fs.existsSync(ready), 'queue-running');
    const originalMessages = queueCodeModeDelivery ? ['QUEUE_FIRST_28c'] : ['QUEUE_FIRST_28c', 'QUEUE_SECOND_91b'];
    for (const text of originalMessages) {
      type(text); await pause(250); key(queueWithEnter ? 'Enter' : queueKey);
      await screenWhen(s => s.includes(text) && s.includes(waitingHeader), 'queue-added-' + text);
    }
    type('CURRENT_DRAFT_62a'); await pause(250);
    if (queueCodeModeDelivery) {
      fs.writeFileSync(release, 'done');
      await screenWhen(s => s.includes('QUEUE_SENT_ONCE') && !s.includes('esc to interrupt'), 'ordinary-code-mode-enter-turn-completed');
      assert(delivered, 'Native inference must receive the original Enter messages');
      for (const text of originalMessages)
        assert.equal(delivered.filter(item => item.includes(text)).length, 1, `Original message consumed once: ${text}`);
      assert(delivered.every(item => !item.includes('CURRENT_DRAFT_62a')), 'Unsent composer draft must stay local');
      await screenWhen(s => !s.includes(waitingHeader) && composer(s).includes('CURRENT_DRAFT_62a'), 'ordinary-code-mode-enter-preview-cleared');
      assert(provider.requests.some(request => Array.isArray(request.body.input) && (request.body.input as InputItem[]).some(item => item.type === 'custom_tool_call_output'
        && item.call_id === 'queue_tool' && typeof item.output === 'string' && /Script running with cell ID/.test(item.output))), 'Real native code-mode execution must produce a cell receipt');
      pass('GPT-6-Astra code-mode Enter reaches the next native inference and clears its pending preview without recalling or submitting the draft');
      return;
    }
    if (queueClaudeDelivery) {
      fs.writeFileSync(release, 'done');
      const steeringPrompts = () => fs.readFileSync(path.join(root, 'provider-inputs.jsonl'), 'utf8').trim().split('\n')
        .map((line: string) => JSON.parse(line)).filter((row: { method: string }) => row.method === '_session/steering').map((row: { params: { prompt: unknown } }) => JSON.stringify(row.params.prompt));
      const deadline = Date.now() + 20_000;
      while (steeringPrompts().length < 2 && Date.now() < deadline) await pause(100);
      const prompts = steeringPrompts();
      assert.equal(prompts.length, 2, `Both original Enter messages must reach ACP; evidence ${root}`);
      assert.equal(prompts.filter(text => text.includes('QUEUE_FIRST_28c')).length, 1);
      assert.equal(prompts.filter(text => text.includes('QUEUE_SECOND_91b')).length, 1);
      assert(prompts.every(text => !text.includes('CURRENT_DRAFT_62a')), 'Unsent composer draft must stay local');
      await screenWhen(s => !s.includes(waitingHeader) && !s.includes('Queued follow-up inputs')
        && composer(s).includes('CURRENT_DRAFT_62a'), 'ordinary-enter-delivered-preview-cleared');
      fs.writeFileSync(path.join(root, 'finish'), 'done');
      await screenWhen(s => s.includes('QUEUE_FIXTURE_COMPLETE') && !s.includes('esc to interrupt'), 'ordinary-enter-turn-completed');
      pass('Ordinary Enter delivers both original Claude steers and clears their pending preview without recalling or submitting the draft');
      return;
    }
    key('Up');
    const editedDraft = delayedRecall ? 'CURRENT_DRAFT_62a_WHILE_ACK_PENDING_EDITED' : 'CURRENT_DRAFT_62a_EDITED';
    if (delayedRecall) {
      const deadline = Date.now() + 20000;
      while (!delayedRecallReply && Date.now() < deadline) await pause(100);
      assert.ok(delayedRecallReply, 'Cancellation acknowledgment reached the isolated proxy');
      assert.equal(delayedRecallReply.result.cancelledClientUserMessageIds.length, 2, 'Both pending inputs canceled before delayed acknowledgment');
      type('_WHILE_ACK_PENDING'); await pause(250);
      await screenWhen(s => composer(s).includes('CURRENT_DRAFT_62a_WHILE_ACK_PENDING') && !composer(s).includes('QUEUE_FIRST_28c'), 'queue-draft-edited-before-ack');
      const submissionsBeforeEarlyEnter = proxiedSubmissions;
      key('Enter'); key(queueKey);
      await screenWhen(s => s.includes('Recalling waiting messages')
        && composer(s).includes('CURRENT_DRAFT_62a_WHILE_ACK_PENDING'), 'queue-early-enter-preserves-draft');
      assert.equal(proxiedSubmissions, submissionsBeforeEarlyEnter, 'Send and queue before recall acknowledgment must not submit separately');
      const releaseReply = releaseRecallReply as (() => void) | undefined; assert(releaseReply); releaseReply();
    }
    await screenWhen(s => !s.includes('Queued follow-up inputs') && !s.includes(waitingHeader)
      && ['QUEUE_FIRST_28c', 'QUEUE_SECOND_91b', 'CURRENT_DRAFT_62a'].every(text => composer(s).includes(text)), 'queue-recalled-together');
    key('End'); type('_EDITED'); await pause(250);
    if (!queueWithEnter) {
      key(queueKey);
      const screen = await screenWhen(s => s.includes('Queued follow-up inputs')
        && s.includes(editedDraft), 'queue-replaced');
      for (const text of ['QUEUE_FIRST_28c', 'QUEUE_SECOND_91b']) {
        assert.equal(screen.split(text).length - 1, 1, 'requeue must not retain original: ' + text);
      }
      key('Up');
    }
    key('Enter'); await pause(400);
    fs.writeFileSync(release, 'done');
    await screenWhen(s => s.includes('QUEUE_SENT_ONCE') && !s.includes('esc to interrupt'), 'queue-delivered');
    if (queueClaude) {
      delivered = fs.readFileSync(path.join(root, 'provider-inputs.jsonl'), 'utf8').trim().split('\n')
        .map((line: string) => JSON.parse(line)).filter((row: { method: string }) => row.method === '_session/steering')
        .map((row: { params: { prompt: unknown } }) => JSON.stringify(row.params.prompt));
      assert.equal(delivered.length, 1, 'Claude must receive exactly one edited steering prompt');
    }
    const deliveredMessages = delivered as string[] | undefined; assert(deliveredMessages);
    for (const text of ['QUEUE_FIRST_28c', 'QUEUE_SECOND_91b', editedDraft]) {
      assert.equal(deliveredMessages.join('\n').split(text).length - 1, 1, 'model must receive each edited part exactly once');
    }
    assert(deliveredMessages.some(text => text.includes('QUEUE_FIRST_28c') && text.includes('QUEUE_SECOND_91b')
      && text.includes(editedDraft)), 'model must receive one combined edited message');
    pass('Up moves all queued inputs and the draft into one editable message without duplicates');
    return;
  }
  if (!reference) {
    await checkLedgerShortcuts('LEDGER_IDLE_DRAFT_x7', 'idle');
    key('C-u');
  }
  if (reference) { type('/permissions'); await pause(250); key('Enter'); }
  else { key('BTab'); }
  let permissionsScreen = await screenWhen(s => s.includes('Update Model Permissions') && s.includes('Full Access'), 'permissions-picker');
  if (reference) {
    for (let move = 0; move < 5 && !permissionsScreen.split('\n').some(line => /^\s*›.*Full Access/.test(line)); move++) {
      key('Down'); await pause(150); permissionsScreen = capture();
    }
    assert(permissionsScreen.split('\n').some(line => /^\s*›.*Full Access/.test(line)), permissionsScreen);
    key('Enter');
  } else {
    key('Escape');
    await screenWhen(s => !s.includes('Update Model Permissions'), 'permissions-picker-cancelled');
    key('BTab');
    await screenWhen(s => s.includes('Permissions updated to Approve for me'), 'shift-tab-auto-review');
    key('BTab');
    await screenWhen(s => s.includes('Enable full access?'), 'shift-tab-full-access-cancel');
    key('Escape');
    await screenWhen(s => !s.includes('Enable full access?'), 'shift-tab-confirmation-cancelled');
    const cancelled = threadSettings()[0]; assert(cancelled);
    assert.equal(cancelled.approval_mode, 'on-request', 'cancelling Full Access must preserve approval');
    assert.notEqual(JSON.parse(cancelled.sandbox_policy).type, 'disabled', 'cancelling Full Access must preserve the sandbox');
    key('BTab');
    pass('Shift+Tab visibly cycles permissions; cancelling Full Access preserves restrictions and releases the shortcut');
  }
  let confirmation = await screenWhen(s => s.includes('Enable full access?') && s.includes('Yes, continue anyway'), 'full-access-confirmation');
  for (let move = 0; move < 3 && !confirmation.split('\n').some(line => /^\s*›.*Yes, continue anyway/.test(line)); move++) {
    key('Down'); await pause(150); confirmation = capture();
  }
  assert(confirmation.split('\n').some(line => /^\s*›.*Yes, continue anyway/.test(line)), confirmation);
  key('Enter');
  await screenWhen(s => {
    savedPermissions = threadSettings();
    const current = savedPermissions[0];
    return savedPermissions.length === 1 && current?.approval_mode === 'never' && JSON.parse(current.sandbox_policy).type === 'disabled'
      && (reference || s.includes('Permissions updated to Full Access'));
  }, 'full-access-applied');
  const permissionRows = savedPermissions as ThreadRow[] | undefined; assert(permissionRows);
  const savedPermission = permissionRows[0]; assert(savedPermission);
  fs.writeFileSync(path.join(root, 'saved-permissions.json'), JSON.stringify(savedPermissions, null, 2));
  pass(`${reference ? '/permissions' : 'Shift+Tab'} Full Access saves disabled sandbox and never approval in the engine thread`);
  const ready = path.join(cwd, 'tool-ready'), release = path.join(cwd, 'tool-release');
  releaseTool = release;
  const protectedDir = path.join(cwd, '.git');
  fs.mkdirSync(protectedDir);
  const protectedSentinel = path.join(protectedDir, 'full-access-sentinel');
  const steering = 'STEER_BOUNDARY_d128';
  let deliveredAtBoundary;
  provider.actions.push(
    call('running_tool_fixture', 'exec_command', { cmd: `printf 'full-access' > '${protectedSentinel}'; touch '${ready}'; while [ ! -f '${release}' ]; do sleep 0.05; done`, ...(reference ? {} : { sandbox_permissions: 'require_escalated', justification: 'Fixture checks the selected Full Access mode.' }), yield_time_ms: 10000 }),
    request => {
      assert(Array.isArray(request.input));
      deliveredAtBoundary = (request.input as InputItem[]).some(item => item.role === 'user' && JSON.stringify(item.content).includes(steering));
      return call('question_fixture', 'request_user_input_async', { questions: [{ title: 'Choose a fixture color', options: ['Amber', 'Blue'] }] });
    },
    { hang: true },
  );
  type('Ask the fixture question.'); await pause(250); key('Enter');
  await screenWhen(() => fs.existsSync(ready), 'running-tool');
  assert.equal(fs.readFileSync(protectedSentinel, 'utf8'), 'full-access');
  const rollout = fs.readFileSync(savedPermission.rollout_path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const turnContext = rollout.findLast(item => item.type === 'turn_context')?.payload;
  assert.equal(turnContext?.approval_policy, 'never', 'the actual tool turn must use never approval');
  assert.equal(turnContext?.sandbox_policy?.type, 'danger-full-access', 'the actual tool turn must use Full Access');
  assert(!capture().includes('Would you like to run'), 'redundant escalation under Full Access must not show an approval popup');
  pass('Full Access reaches the actual tool turn and writes protected workspace metadata without approval');
  if (!reference) await checkLedgerShortcuts(steering, 'during-tool');
  else { type(steering); await pause(250); }
  key('Enter'); await pause(400);
  fs.writeFileSync(path.join(root, 'steering-during-tool.txt'), capture());
  fs.writeFileSync(release, 'continue');
  let screen = await screenWhen(s => s.includes('to answer'), 'collapsed-question');
  assert.equal(deliveredAtBoundary, true, 'Enter must reach the next inference request after the tool finishes');
  await screenWhen(s => !s.includes('Messages to be submitted after next tool call')
    && s.split(steering).length - 1 === 1 && !composer(s).includes(steering), 'ordinary-enter-native-preview-cleared');
  pass('Enter delivers steering at the next tool boundary');
  assert(screen.includes('shift+← to answer'), screen);
  key('S-Left');
  screen = await screenWhen(s => s.includes('main prompt') && s.includes('Choose a fixture color'), 'expanded-question');
  pass('Codex Shift+Left opens the question');
  key('S-Right'); key('Escape');
  await screenWhen(s => !s.includes('esc to interrupt'), 'interrupted');
  type('/rename Visible session sentinel'); await pause(250); key('Enter');
  await screenWhen(s => threadSettings().some(thread => thread.name === 'Visible session sentinel')
    && !s.includes('/rename Visible session sentinel'), 'renamed-title-80');
  await screenWhen(() => fs.readFileSync(savedPermission.rollout_path, 'utf8').split('\n').slice(0, -1)
    .some(line => { const item = JSON.parse(line); return item.type === 'event_msg' && item.payload?.type === 'turn_aborted'; }), 'first-turn-aborted');
  // Interrupt may precede the follow-up inference request. Discard responses reserved for that turn.
  provider.actions.length = 0;
  // A later session in another folder proves grouping, ordering, and per-row models.
  provider.actions.push(message('SECOND_FOLDER_READY'));
  tmux('new-session', '-d', '-s', 'second', '-x', '80', '-y', '32', command(otherCwd, otherModel.slug));
  await screenWhen(s => {
    if (s.includes('Hooks need review')) { key('Escape', 'second'); return false; }
    return s.includes(otherModel.display_name);
  }, 'second-startup', 'second');
  type('Create the second folder fixture.', 'second'); await pause(250); key('Enter', 'second');
  await screenWhen(s => s.includes('SECOND_FOLDER_READY') && !s.includes('esc to interrupt'), 'second-complete', 'second');
  type('/rename Second folder sentinel', 'second'); await pause(250); key('Enter', 'second');
  await screenWhen(s => threadSettings().some(thread => thread.name === 'Second folder sentinel')
    && !s.includes('/rename Second folder sentinel'), 'second-renamed', 'second');
  key('Left');
  const firstTitlePrefix = 'Visible session';
  screen = await screenWhen(s => s.includes('Agent command center') && s.includes(firstTitlePrefix) && s.includes('Second folder sentinel'), 'agents-80');
  assert(screen.includes('Group: Project'), screen);
  const lines = screen.split('\n');
  const secondGroup = lines.findIndex(line => line.includes('second-project'));
  const firstGroup = lines.findIndex(line => line.includes(path.basename(cwd)));
  const secondTask = lines.findIndex(line => line.includes('Second folder sentinel'));
  const firstTask = lines.findIndex(line => line.includes(firstTitlePrefix));
  assert(firstGroup >= 0 && firstGroup < firstTask && firstTask < secondGroup && secondGroup < secondTask, screen);
  if (!reference) {
    const firstLine = lines[firstTask], secondLine = lines[secondTask]; assert(firstLine !== undefined && secondLine !== undefined);
    assert(firstLine.includes('GPT-5.5'), screen);
    assert(secondLine.includes(otherModel.display_name), screen);
  }
  pass('Left lists tasks beneath their folders, in Codex project order');
  if (!reference) pass('each task retains its own selected model');
  tmux('resize-window', '-t', 'test', '-x', '40', '-y', '32');
  screen = await screenWhen(s => reference
    ? s.includes('Agent command center') && s.includes('Visible')
    : s.includes('Command Center  by Project') && s.includes('GPT-5.5'), 'agents-40');
  assert(screen.includes('Visible'), 'the task title stays visible beside its model');
  if (!reference) assert(screen.split('\n').some(line => /^\s*›.*\bVisible\b.*\bGPT-5\.5\b/.test(line)), screen);
  pass(reference ? 'task name remains visible at 40 columns' : 'model and task name remain visible at 40 columns');
  tmux('resize-window', '-t', 'test', '-x', '80', '-y', '32');
  key('?');
  screen = await screenWhen(s => s.includes('Rename') && s.includes('Delete'), 'agents-help');
  pass('native agents help exposes rename and delete shortcuts');
  key('Escape');
  await screenWhen(s => s.includes('Agent command center') && !s.includes('Rename'), 'agents-help-closed');
  key('BSpace');
  await screenWhen(s => s.includes('Permanently delete'), 'delete-confirmation');
  key('Escape');
  await screenWhen(s => s.includes('Agent command center') && s.includes(firstTitlePrefix)
    && !s.includes('Permanently delete'), 'delete-cancelled');
  assert(threadSettings().some(thread => thread.id === savedPermission.id && thread.name === 'Visible session sentinel'));
  pass('cancelling task deletion preserves the fixture session');
  if (!reference) {
    // Exercise the actual /resume picker, not the separate Left-arrow agents view.
    const disposable = threadSettings().find(thread => thread.name === 'Second folder sentinel');
    assert(disposable, 'isolated second session exists before deletion');
    tmux('kill-session', '-t', 'second');
    await closeAgentCenter('agents-return-before-resume');
    type('/resume'); await pause(250); key('Enter');
    await screenWhen(s => s.includes('Resume') && s.includes('Visible session sentinel'), 'resume-picker');
    key('Right'); // Filter toolbar starts focused; toggle Cwd to All.
    await screenWhen(s => s.includes('Second folder sentinel'), 'resume-all-folders');
    type('Second folder sentinel'); await pause(400);
    await screenWhen(s => s.includes('Second folder sentinel') && !s.includes('Visible session sentinel'), 'resume-search');
    key('BSpace'); await pause(250);
    assert(!capture().includes('Delete session?'), 'Backspace must edit a nonempty search');
    tmux('send-keys', '-t', 'test', '-N', String('Second folder sentinel'.length - 1), 'BSpace');
    await pause(400);
    await screenWhen(s => s.includes('Second folder sentinel') && s.includes('Visible session sentinel'), 'resume-search-cleared');
    // Native updated-at ordering may change while a fixture closes. Select by title.
    for (let move = 0; move < 3 && !capture().split('\n').some(line => /^\s*›.*Second folder sentinel/.test(line)); move++) {
      key('Down'); await pause(150);
    }
    assert(capture().split('\n').some(line => /^\s*›.*Second folder sentinel/.test(line)), capture());
    const requests = provider.requests.length;
    key('BSpace');
    await screenWhen(s => s.includes('Delete session?') && s.includes('Second folder sentinel'), 'resume-delete-confirmation');
    key('Escape');
    await screenWhen(s => !s.includes('Delete session?') && s.includes('Second folder sentinel'), 'resume-delete-cancelled');
    assert(threadSettings().some(thread => thread.id === disposable.id), 'cancel preserves saved chat');
    assert(fs.existsSync(disposable.rollout_path), 'cancel preserves saved history');
    pass('/resume Backspace edits search; empty-search delete confirmation can be cancelled');
    key('BSpace');
    await screenWhen(s => s.includes('Delete session?'), 'resume-delete-confirm-again');
    key('y');
    await screenWhen(s => !s.includes('Delete session?') && !s.includes('Second folder sentinel')
      && s.includes('Visible session sentinel'), 'resume-delete-complete');
    assert(!threadSettings().some(thread => thread.id === disposable.id), 'confirmed delete removes only target index row');
    assert(!fs.existsSync(disposable.rollout_path), 'confirmed delete removes target saved history');
    assert(threadSettings().some(thread => thread.id === savedPermission.id), 'other session survives');
    assert.equal(provider.requests.length, requests, 'picker deletion makes no inference requests');
    pass('/resume confirmed deletion removes isolated saved chat and preserves the other session');
  }
  assert(!provider.error, (provider.error as Error | undefined)?.message);
})().catch((error: Error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (releaseTool) fs.writeFileSync(releaseTool, 'cleanup');
  try { tmux('kill-server'); } catch {}
  await stopAppServer();
  if (useLauncher) {
    const { runtimeDir, startToken } = await import('../tools/elpis-claude/shared-runtime.mts');
    const stateFile = runtimeDir(home).state;
    if (fs.existsSync(stateFile)) {
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (startToken(state.pid) === state.token) process.kill(state.pid, 'SIGTERM');
    }
  }
  provider.close();
  fs.writeFileSync(path.join(root, 'evidence.json'), JSON.stringify({ useBridge, reference, checks, savedPermissions, requests: provider.requests, titleRequests: provider.titleRequests, appServerExit: appServer && !appServerError ? await appServerExit : null }, null, 2));
  console.log(`Evidence: ${root}`);
});
