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
const effortProbe = process.argv.includes('--effort-roundtrip');
const ledgerProbe = process.argv.includes('--ledger-roundtrip');
const nativeLedger = process.argv.includes('--native-ledger');
const activeLedger = process.argv.includes('--active-ledger');
const slowEffortExpected = process.argv.includes('--expect-blocked');
let takeEffortReply = false;
const effortsSent: string[] = [];
const lateEffortSnapshot = process.argv.includes('--late-snapshots');
const rejectEffort = process.argv.includes('--reject-effort');
const supersededRejection = process.argv.includes('--superseded-rejection');
const dropEffort = process.argv.includes('--disconnect-effort');
let terminateSettingsConnection: (() => void) | undefined;
let holdEffortSnapshots = false;
const snapshots: Array<() => void> = [];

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
  throw Error(`Timed out: ${label}; evidence ${root}`);
}
const type = (text: string, target = 'test') => tmux('send-keys', '-t', target, '-l', text);
const key = (name: string, target = 'test') => tmux('send-keys', '-t', target, name);
function pass(label: string) { checks.push(label); console.log(`PASS ${label}`); }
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
  type(draft); await pause(250);
  if (queueBinding) {
    await screenWhen(s => s.includes('CONTEXT LEDGER') && s.toLowerCase().includes(queueBinding + ' to queue'), 'queue-with-ledger');
  }
  for (const [open, close] of [['C-x', 'M-c'], ['M-c', 'C-x'], ['Tab', 'Tab']] as const) {
    key(open);
    await screenWhen(s => s.includes('CONTEXT LEDGER') && s.includes('Space/Enter'), `${label}-${open}-focused`);
    key(close);
    await screenWhen(s => !s.includes('CONTEXT LEDGER') && s.includes(draft), `${label}-${close}-closed`);
  }
  assert.equal(provider.requests.length, requests, 'Ledger shortcuts must not submit the draft');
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
  const isolatedEnv = { ...process.env, HOME: userHome, CODEX_HOME: home, ELPIS_HOME: home, CODEX_AUTH_HOME: home,
    ELPIS_SHARED_BRIDGE: '', ELPIS_BRIDGE_SOCKET: '', TERM: 'xterm-256color' };
  if (ledgerProbe) {
    fs.writeFileSync(path.join(cwd,'AGENTS.md'), 'SYNTHETIC_LEDGER_NOTE_80782');
    const config=path.join(home,'config.toml');
    if(!nativeLedger) fs.writeFileSync(config,fs.readFileSync(config,'utf8').replace('[tui]','[tui]\nfullscreen_transcript=true\nalternate_screen="always"'));
  }
  let remote = useLauncher ? null : await startAppServer(isolatedEnv);
  if (delayedRecall || effortProbe) {
    assert.ok(typeof remote === 'string' && remote.startsWith('ws://'), 'Delayed recall requires the private websocket fixture');
    const WebSocket: SocketApi = require('../tools/elpis-claude/node_modules/ws');
    const upstreamAddress = remote;
    recallProxy = new WebSocket.WebSocketServer({ host: '127.0.0.1', port: 0 });
    const proxy = recallProxy;
    await new Promise<void>(resolve => proxy.once('listening', () => resolve()));
    const address = proxy.address(); assert(address && typeof address !== 'string');
    remote = `ws://127.0.0.1:${address.port}`;
    recallProxy.on('connection', (downstream: Socket) => {
      terminateSettingsConnection = () => downstream.terminate();
      const upstream = new WebSocket(upstreamAddress);
      const queued: string[] = [];
      const recallIds = new Set<number | string>();
      upstream.on('open', () => { for (const data of queued) upstream.send(data); });
      downstream.on('message', (raw: { toString(): string }) => {
        const data = raw.toString();
        const message: RecallReply = JSON.parse(data);
        if (message.method === 'turn/steer' || message.method === 'turn/start') proxiedSubmissions++;
        if (effortProbe && message.method === 'thread/settings/update') {
          const value = JSON.parse(data).params.effort;
          if (value) effortsSent.push(value);
          if (takeEffortReply) {
            takeEffortReply = false;
            if (rejectEffort || supersededRejection) {
              releaseRecallReply = () => downstream.send(JSON.stringify({id:message.id,error:{code:-32603,message:'Synthetic save failure'}}));
              return;
            }
            recallIds.add(message.id);
          }
        }
        if (message.method === 'turn/steer/cancel') recallIds.add(message.id);
        if (upstream.readyState === WebSocket.OPEN) upstream.send(data); else queued.push(data);
      });
      upstream.on('message', (raw: { toString(): string }) => {
        const data = raw.toString();
        const message: RecallReply = JSON.parse(data);
        if (holdEffortSnapshots && message.method === 'thread/settings/updated') {
          snapshots.push(() => downstream.send(data));
          return;
        }
        if (recallIds.delete(message.id) && !delayedRecallReply) {
          delayedRecallReply = message;
          releaseRecallReply = () => downstream.send(data);
        } else if (downstream.readyState === WebSocket.OPEN) downstream.send(data);
      });
      upstream.on('error', (error: Error) => { appServerError = error; downstream.close(); });
      downstream.on('close', () => upstream.terminate());
    });
  }
  const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
  const command = (directory: string, selectedModel?: string) => ['env', `HOME=${userHome}`, `CODEX_HOME=${home}`, `ELPIS_HOME=${home}`, `CODEX_AUTH_HOME=${home}`, 'ELPIS_SHARED_BRIDGE=', 'ELPIS_BRIDGE_SOCKET=', 'TERM=xterm-256color', ...(useLauncher ? [`ELPIS_ENGINE_BIN=${binary}`, 'ELPIS_NO_AGY=1', 'PERMISSION_FIXTURE_ADAPTER=1', `ACP_ADAPTER=${path.resolve(__dirname, 'permissions-bridge.test.cts')}`, process.env.ELPIS_LAUNCHER ?? path.resolve(__dirname, '../tools/elpis-claude/elpis-claude')] : [binary]), ...(reference || useLauncher ? [] : ['--remote', remote as string]), ...(ledgerProbe && !nativeLedger ? [] : ['--no-alt-screen']), '-C', directory, ...(selectedModel ? ['--model', selectedModel] : [])].map(quote).join(' ');
  tmux('new-session', '-d', '-s', 'test', '-x', '80', '-y', '32', command(cwd, queueClaude ? 'claude/haiku' : undefined));
  await screenWhen(s => {
    if (s.includes('Hooks need review')) { key('Escape'); return false; }
    return s.includes(reference ? 'Codex' : 'Elpis') && (queueClaude ? /haiku/i.test(s) : nativeCodeMode ? /gpt-6-astra/i.test(s) : /gpt-5[.]5/i.test(s));
  }, 'startup');
  if (effortProbe) {
    const frameDir=process.env.EFFORT_FRAMES;
    if (frameDir) {
      const term=spawn('xterm',['-class','EffortReview','-geometry','112x42','-fa','DejaVu Sans Mono','-fs','11','-fg','#e5e5e5','-bg','#181818','-e','tmux','-S',socket,'attach-session','-t','test'],{stdio:'ignore'});term.unref();
      await screenWhen(()=>!!tmux('list-clients','-F','#{client_name}').trim(),'visible-terminal');
    }
    const frame=async (name:string)=>{
      if(!frameDir)return;await pause(130);fs.mkdirSync(frameDir,{recursive:true});
      const win=execFileSync('xdotool',['search','--onlyvisible','--class','EffortReview'],{encoding:'utf8'}).trim().split('\n')[0];assert(win);
      execFileSync('import',['-window',win,path.join(frameDir,name+'.png')]);
    };
    holdEffortSnapshots = lateEffortSnapshot;
    takeEffortReply = true;
    key('S-Up');
    await screenWhen(() => Boolean(releaseRecallReply), 'effort-ack-held');
    if (!rejectEffort && !dropEffort) key('S-Down');
    type('draft while saving');
    await pause(650);
    const responsive = capture().includes('draft while saving');
    console.log(JSON.stringify({editableBeforeReply:responsive,effortsWhileHeld:effortsSent.slice()}));
    assert.equal(responsive,!slowEffortExpected);
    if(!slowEffortExpected) {
      if(!rejectEffort && !dropEffort) assert.deepEqual(effortsSent.slice(-2),['high','medium']);
      await frame(rejectEffort?'waiting-rejected':lateEffortSnapshot?'waiting-late':'editing-while-saving');
    }
    if(lateEffortSnapshot) {
      await screenWhen(()=>snapshots.length>=2,'two-authoritative-snapshots');
      snapshots.shift()!(); await pause(150);
      key('S-Down');
      await screenWhen(()=>effortsSent.at(-1)==='low','new-key-uses-visible-choice');
      holdEffortSnapshots=false;
      for(const deliver of snapshots.splice(0))deliver();
    }
    if(dropEffort) {
      // Disconnect while the write is unconfirmed; never resubmit a user message.
      assert(terminateSettingsConnection);terminateSettingsConnection();
      await screenWhen(s=>s.includes('Reconnecting') || s.includes('Connection lost') || s.includes('Reconnected'),'connection-interrupted');
      await screenWhen(s=>!s.includes('Reconnecting') && s.includes('draft while saving'),'connection-restored');
      assert(!capture().includes('thread/settings/update failed in TUI'));
      assert((capture().match(/Connection lost before Elpis could confirm/g) ?? []).length <= 1);
      assert.equal(provider.requests.length,0);await frame('restored-draft');
      provider.actions.push(message('RECONNECTED_EFFORT'));
      key('Enter');await screenWhen(s=>s.includes('RECONNECTED_EFFORT'),'send-after-reconnect');
      assert.equal(provider.requests.length,1);pass('connection loss keeps the draft and never replays a paid request');return;
    }
    if(!slowEffortExpected && !rejectEffort) {
      provider.actions.push(message('EFFORT_RECEIVED'));
      key('Enter');
      await screenWhen(s=>s.includes('EFFORT_RECEIVED'),'sent-before-save-reply');
    }
    releaseRecallReply!();
    if(rejectEffort) {
      await screenWhen(s=>s.includes('Synthetic save failure') && s.includes('draft while saving'),'failed-save-preserves-draft');
      await frame('reported-failure');
      key('S-Down');
    }
    if(supersededRejection){ await pause(200);assert(!capture().includes('Could not save reasoning effort')); }
    if(slowEffortExpected || rejectEffort) {
      await screenWhen(s=>s.includes('draft while saving') && effortsSent.at(-1)==='medium','last-effort-wins');
      provider.actions.push(message('EFFORT_RECEIVED'));
      key('Enter'); await screenWhen(s=>s.includes('EFFORT_RECEIVED'),'effort-reply');
    }
    const chosen = (provider.requests.at(-1)?.body.reasoning as {effort?:string})?.effort;
    assert.equal(provider.requests.length,1);
    assert.equal(chosen,lateEffortSnapshot?'low':'medium');
    pass('typing and submit use the newest effort; recorded '+chosen+' on exactly one turn'); return;
  }
  if (ledgerProbe) {
    tmux('resize-window','-t','test','-x','160','-y','65');
    const ledgerFrames=nativeLedger && process.argv.includes('--check-native-capture') ? process.env.EFFORT_FRAMES : undefined;
    if(ledgerFrames) {
      const term=spawn('xterm',['-class','LedgerReview','-geometry','160x65','-fa','DejaVu Sans Mono','-fs','10','-fg','#e5e5e5','-bg','#181818','-e','tmux','-S',socket,'attach-session','-t','test'],{stdio:'ignore'});term.unref();
      await screenWhen(()=>!!tmux('list-clients','-F','#{client_name}').trim(),'visible-ledger-terminal');
    }
    const toggleCount = async (count:number) => {
      // Toggle the actual source row with its mouse hit target.
      if (!capture().includes('Space/Enter')) key('M-c');
      const screen=await screenWhen(s=>s.includes('Space/Enter') && s.includes('Project AGENTS.md'),'focused-source-visible');
      if(nativeLedger && process.argv.includes('--check-native-capture')) {
        const flags=tmux('display-message','-p','-t','test','#{mouse_any_flag} #{mouse_standard_flag} #{mouse_button_flag}').trim();
        assert(/1/.test(flags),'open Ledger must enable real mouse reporting: '+flags);
      }
      let last=screen;
      for(let i=0;i<count;i++){
        const rows=last.split('\n');const y=rows.findIndex(s=>s.includes('Project AGENTS.md'));
        const x=rows[y]!.indexOf('Project AGENTS.md')+2;const wasOn=rows[y]!.includes('[x]');
        type(`\x1b[<0;${x};${y+1}M\x1b[<0;${x};${y+1}m`);
        last=await screenWhen(s=>s.split('\n').some(r=>r.includes('Project AGENTS.md') && r.includes(wasOn ? '[ ]' : '[x]')),'checkbox-after-click');
        console.log('Project rule selected:',!wasOn);
        if(ledgerFrames) {
          fs.mkdirSync(ledgerFrames,{recursive:true});
          const target=path.join(ledgerFrames,wasOn?'ledger-excluded.png':'ledger-included.png');
          if(!fs.existsSync(target)){
            await pause(120);
            const win=execFileSync('xdotool',['search','--onlyvisible','--class','LedgerReview'],{encoding:'utf8'}).trim().split('\n')[0];assert(win);
            execFileSync('import',['-window',win,target]);
          }
        }
      }
      key('M-c');await screenWhen(s=>!s.includes('Space/Enter'),'ledger-focus-closed');
      if(nativeLedger && process.argv.includes('--check-native-capture')) {
        const flags=tmux('display-message','-p','-t','test','#{mouse_any_flag} #{mouse_standard_flag} #{mouse_button_flag}').trim();
        assert(!/1/.test(flags),'close must restore native terminal selection: '+flags);
      }
    };
    const turn=async (i:number) => {
      const answer='RESULT_LEDGER_'+i;
      provider.actions.push(message(answer));
      type('ordinary note '+i);await pause(200);key('Enter');
      await screenWhen(s=>s.includes(answer),'ledger-answer-'+i);await pause(250);
    };
    if(activeLedger) {
      // These assertions use provider requests and the local fixture's admission file.
      const admission = () => fs.readdirSync(home,{recursive:true}).map(String).filter(n=>path.basename(n)==='admission.toml').sort().map(n=>fs.readFileSync(path.join(home,n),'utf8'));
      await turn(1);
      for (const [i,changes] of [[2,2],[4,1]] as const) {
        const before=admission();const prior=provider.requests.length;
        provider.actions.push({hang:true});type('hold ordinary note '+i);await pause(180);key('Enter');
        await screenWhen(()=>provider.requests.length===prior+1,'held-turn-'+i);
        await toggleCount(changes);
        assert.equal(provider.requests.length,prior+1);
        assert.deepEqual(admission(),before,'active clicks cannot change persisted admission');
        provider.finishHeld('RESULT_HELD_'+i);
        await screenWhen(s=>s.includes('RESULT_HELD_'+i),'finished-'+i);await pause(300);
        await turn(i+1);
      }
      const counts=provider.requests.map(r=>JSON.stringify(r.body).split('SYNTHETIC_LEDGER_NOTE_80782').length-1);
      console.log(JSON.stringify({activeTurnSourceCopies:counts}));
      assert.deepEqual(counts,[1,1,1,1,0]);assert.equal(admission().length,1);
      pass('undo while answering cancels the queued change; a retained withdrawal first applies on the next turn');return;
    }
    await turn(1); await toggleCount(2); await turn(2);
    await toggleCount(1); await turn(3); await toggleCount(1); await turn(4);
    await toggleCount(1); await turn(5);
    await toggleCount(2); await turn(6);
    const bodies=provider.requests.map(r=>r.body);
    const counts=bodies.map(b=>JSON.stringify(b).split('SYNTHETIC_LEDGER_NOTE_80782').length-1);
    const inputs=bodies.map(b=>b.input as unknown[]);
    const prefix=inputs[0]!.every((v,i)=>JSON.stringify(v)===JSON.stringify(inputs[1]![i]));
    const offPrefix=inputs[4]!.every((v,i)=>JSON.stringify(v)===JSON.stringify(inputs[5]![i]));
    const sharedKey=typeof bodies[0]!.prompt_cache_key==='string' && bodies.every(b=>b.prompt_cache_key===bodies[0]!.prompt_cache_key);
    console.log(JSON.stringify({sourceCopies:counts,roundTripUnchangedInputPrefix:prefix,offOnOffUnchangedInputPrefix:offPrefix,sharedKey,firstInputItems:inputs[0]!.length,unchangedSettings:['instructions','tools','model'].every(k=>JSON.stringify(bodies[0]![k])===JSON.stringify(bodies[1]![k]))}));
    assert.deepEqual(counts,[1,1,0,1,0,0]);assert.equal(prefix,true);assert.equal(offPrefix,true);assert.equal(sharedKey,true);
    pass('toggling twice keeps the request prefix; withdrawal removes the source and readmission restores one copy');return;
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
    key('Escape');
    pass('generated conversation name appears in the agents view before any manual rename');
  }
  if (process.argv.includes('--automatic-name')) return;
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
  screen = await screenWhen(s => s.includes('Agent command center') && (reference ? s.includes('Visible') : s.includes('GPT-5.5')), 'agents-40');
  assert(screen.includes('Visible'), 'the task title stays visible beside its model');
  pass(reference ? 'task name remains visible at 40 columns' : 'model and task name remain visible at 40 columns');
  tmux('resize-window', '-t', 'test', '-x', '80', '-y', '32');
  key('?');
  screen = await screenWhen(s => s.includes('Rename') && s.includes('Delete'), 'agents-help');
  pass('native agents help exposes rename and delete shortcuts');
  key('Escape'); key('BSpace');
  await screenWhen(s => s.includes('Permanently delete'), 'delete-confirmation');
  key('Escape');
  await screenWhen(s => s.includes(firstTitlePrefix), 'delete-cancelled');
  assert(threadSettings().some(thread => thread.id === savedPermission.id && thread.name === 'Visible session sentinel'));
  pass('cancelling task deletion preserves the fixture session');
  if (!reference) {
    // Exercise the actual /resume picker, not the separate Left-arrow agents view.
    const disposable = threadSettings().find(thread => thread.name === 'Second folder sentinel');
    assert(disposable, 'isolated second session exists before deletion');
    tmux('kill-session', '-t', 'second');
    key('Escape');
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
