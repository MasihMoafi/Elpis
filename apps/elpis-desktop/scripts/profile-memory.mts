// Linux only. A separate Electron instance, shared bridge and real engine per sample.
// Count their complete process trees, excluding the test driver and virtual display.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as pause } from 'node:timers/promises';
import { _electron } from 'playwright-core';
import { processPssKiB, measure, reportMemory, wholeAppMiB } from './memory-samples.mts';

const baselineEngine = path.resolve(process.argv[2]!);
const candidateEngine = process.env.ELPIS_MEMORY_CANDIDATE_ENGINE;
const bridge = path.resolve('../../tools/elpis-claude/acp-bridge.mts');
// Simulate a provider waiting for a reply without making a paid request.
const provider = `
  const { CreditTools } = await import(process.argv[1]);
  const tools = new CreditTools();
  const servers = [['elpis_browser', 'browser'], ['elpis_automations', 'schedule']].map(([name, file]) => ({
    name,
    command: process.execPath, args: [process.cwd() + '/bridge/' + file + '-mcp.mts'], env: [],
  }));
  await tools.connect(servers, process.cwd(), AbortSignal.timeout(15000));
  process.on('message', async () => { await tools.close(); process.disconnect(); });
  process.send(tools.definitions.length);
`;
const native = path.resolve('bridge/resources/elpis-desktop-tool');
const chats = 5;
let baseline: { browser: number; schedule: number } | undefined;
// Rotate each arm through each position to distribute warm-up and runner drift.
const reference = process.env.ELPIS_MEMORY_REFERENCE_BRIDGE;
const referenceRenderer = process.env.ELPIS_MEMORY_REFERENCE_OUT;
if (referenceRenderer) {
  assert.equal(process.env.CI, 'true', 'Only use the disposable comparison checkout');
  assert.ok(path.isAbsolute(referenceRenderer));
  assert.ok(fs.existsSync(path.join(referenceRenderer, 'index.html')));
}
const screens = process.env.ELPIS_MEMORY_SHOTS;
const compiled = process.env.ELPIS_MEMORY_COMPILED_BRIDGE;
if (screens) {
  assert.equal(process.env.CI, 'true');
  assert.ok(path.isAbsolute(screens));
  fs.mkdirSync(screens, { recursive: true });
}
if (compiled) {
  assert.equal(process.env.CI, 'true');
  assert.equal(candidateEngine, baselineEngine, 'Use the same verified engine for the bridge comparison');
  assert.ok(!reference && !referenceRenderer && path.isAbsolute(compiled), 'Change only the bridge format');
}
const experiment = reference || referenceRenderer || candidateEngine ? 'candidate' : 'rust-trim';
const replica = process.env.ELPIS_MEMORY_REPLICA;
if (replica) assert.ok(compiled && ['1', '2'].includes(replica));
const modes = replica
  ? Array.from({ length: 12 }, (_, i) => (i + Number(replica)) % 2 ? ['rust', experiment] : [experiment, 'rust']).flat()
  : ['node', 'rust', experiment, 'rust', experiment, 'node', experiment, 'node', 'rust'];
// Only the disposable app roots receive this override. Leave the driver and launcher defaults alone.
const tuning = 'glibc.malloc.arena_max=2:glibc.malloc.trim_threshold=65536';
// Follow one engine throughout a trial. Never combine a restarted process with earlier readings.
function sessionEngine(home: string, bridgePid: number, binary: string) {
  const engines = fs.globSync('engine-*/engine.json', { cwd: home });
  assert.equal(engines.length, 1);
  const engine = JSON.parse(fs.readFileSync(path.join(home, engines[0]!), 'utf8'));
  assert.equal(engine.bridgePid, bridgePid);
  assert.ok(Number.isSafeInteger(engine.pid) && engine.pid > 0);
  assert.equal(fs.realpathSync(`/proc/${engine.pid}/exe`), fs.realpathSync(binary));
  assert.ok(fs.readFileSync(`/proc/${engine.pid}/maps`, 'utf8').includes('/libc.so.6'), 'Expected a glibc engine');
  return { pid: Number(engine.pid), token: String(engine.token) };
}

function verifyAllocator(engine: { pid: number }, bridgePid: number, desktopPid: number, providerPid: number, expected?: string) {
  for (const pid of [desktopPid, bridgePid, providerPid, engine.pid]) {
    const entries = fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
    assert.deepEqual(entries.filter(entry => entry.startsWith('GLIBC_TUNABLES=')),
      expected ? [`GLIBC_TUNABLES=${expected}`] : []);
  }
}

const observedTrim = new Set<string>();
const ticksPerSecond = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }));
assert.ok(Number.isSafeInteger(ticksPerSecond) && ticksPerSecond > 0);
function startTicks(dir: string) {
  const stat = fs.readFileSync(path.join(dir, 'stat'), 'utf8');
  const ticks = Number(stat.slice(stat.lastIndexOf(') ') + 2).split(' ')[19]);
  assert.ok(Number.isSafeInteger(ticks) && ticks > 0);
  return ticks;
}

// Observe the existing glibc worker's first scheduled wakeup, without triggering a trim.
// Keep these diagnostics out of the matched totals and timed workload.
async function observeTrim(pid: number, token: string, binary: string) {
  const root = `/proc/${pid}`;
  const worker = fs.readdirSync(root + '/task').map(id => root + '/task/' + id).find(dir => {
    try { return fs.readFileSync(dir + '/comm', 'utf8').trim() === 'malloc-trim'; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  });
  assert.ok(worker, 'No engine malloc-trim worker');
  const born = startTicks(worker) / ticksPerSecond;
  const age = () => Number(fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0]) - born;
  for (const target of [58, 62]) {
    await pause(Math.max(0, (target - age()) * 1000));
    const seconds = age();
    assert.ok(target === 58 ? seconds < 60 : seconds >= 60, 'Missed first engine trim window');
    assert.equal(String(startTicks(root)), token);
    const status = fs.readFileSync(worker + '/status', 'utf8');
    const switches = Number(/^voluntary_ctxt_switches:\s+(\d+)/m.exec(status)?.[1]);
    assert.ok(Number.isSafeInteger(switches));
    const pssKiB = processPssKiB(fs.readFileSync(root + '/smaps_rollup', 'utf8'));
    console.log('engine-trim', JSON.stringify({ binary, seconds, switches, pssKiB }));
  }
}

const results = new Map<string, number[]>();
for (const mode of modes) {
  const binary = candidateEngine && mode === experiment ? candidateEngine : baselineEngine;
  if (mode === 'node') fs.renameSync(native, native + '.disabled');
  const home = fs.mkdtempSync('/tmp/elpis-mem-');
  const socket = path.join(home, 'bridge.sock');
  const env = {
    ...(mode === 'rust-trim' ? { GLIBC_TUNABLES: tuning } : {}),
    PATH: process.env.PATH!, DISPLAY: process.env.DISPLAY!, XAUTHORITY: process.env.XAUTHORITY!, HOME: home, LANG: 'C.UTF-8',
    ELPIS_HOME: home, CODEX_HOME: home, ELPIS_ENGINE_BIN: binary, ELPIS_NODE_BIN: process.execPath,
    XDG_RUNTIME_DIR: home, XDG_CONFIG_HOME: path.join(home, 'cfg'), TMPDIR: home };
  fs.writeFileSync(path.join(home, 'config.toml'), 'thread_unload_delay_secs = 15\nopenai_base_url = "http://127.0.0.1:9/v1"\n');
  // Exercise a populated store without copying any user's history.
  const store = path.join(home, 'sessions.json');
  fs.writeFileSync(store, JSON.stringify(Object.fromEntries(Array.from({ length: 120 }, (_, i) => [
    `saved-${i}`, { turns: [{ items: [{ type: 'agentMessage', text: `${i}:` + 'history '.repeat(12500) }] }] },
  ]))));
  const compareRenderer = referenceRenderer && mode !== experiment;
  if (compareRenderer) {
    fs.renameSync('out', 'out-candidate');
    fs.symlinkSync(referenceRenderer, 'out', 'dir');
  }
  const started = performance.now();
  const entry = mode === experiment ? compiled || bridge : reference || bridge;
  const service = spawn(process.execPath, ['--optimize-for-size', entry], { cwd: home, stdio: 'inherit', env: {
    ...env, ACP_BRIDGE_STORE: store, ELPIS_SHARED_BRIDGE: '1', ELPIS_BRIDGE_SOCKET: socket,
  } });
  const creditModule = pathToFileURL(path.join(path.dirname(entry), 'openai-credits-tools.mts'));
  const credit = spawn(process.execPath, ['--input-type=module', '-e', provider, creditModule.href], {
    env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    const [definitions] = await once(credit, 'message', { signal: AbortSignal.timeout(20000) });
    assert.ok(definitions > 0);
    for (let n = 0; n < 200 && !fs.existsSync(socket); n++) await pause(50);
    assert.ok(fs.existsSync(socket));
    app = await _electron.launch({ executablePath: path.resolve('node_modules/electron/dist/electron'),
      args: [process.cwd(), '--no-sandbox', '--disable-gpu', '--ozone-platform=x11', '--js-flags=--optimize-for-size'],
      env: { ...env, ELPIS_APP_BRIDGE_SOCKET: socket } });
    const page = await app.firstWindow();
    await page.getByRole('textbox', { name: 'Message Elpis', exact: true }).waitFor({timeout: 15000});
    await page.locator('.startup-splash').waitFor({state:'detached'});
    const readyMs = performance.now() - started;
    await pause(2000);
    const scriptBytes = await page.evaluate(() => performance.getEntriesByType('resource')
      .map(row => row as PerformanceResourceTiming)
      .filter(row => row.initiatorType === 'script')
      .reduce((sum, row) => sum + row.decodedBodySize, 0));
    const engine = sessionEngine(home, service.pid!, binary);
    const sample = (phase: string) => {
      assert.equal(String(startTicks(`/proc/${engine.pid}`)), engine.token);
      let pssKiB: ReturnType<typeof processPssKiB> | undefined;
      const agents: string[] = [];
      const desktop = measure(app!.process().pid!), backend = measure(service.pid!, '/proc', (pid, pages) => {
        if (pid === engine.pid) pssKiB = pages;
        if (compiled && phase === 'five-chats') {
          const args = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\0');
          agents.push(...args.filter(arg => arg.endsWith('/elpis-agents-mcp.mts')));
        }
      });
      assert.ok(pssKiB, 'Selected engine missing from bridge tree');
      console.log('engine-memory', mode, phase, JSON.stringify({ binary, pssKiB }));
      assert.ok(backend.count >= 2 && desktop.count >= 3);
      if (phase === 'five-chats') {
        if (compiled) {
          const expected = path.join(path.dirname(entry), 'elpis-agents-mcp.mts');
          assert.ok(agents.length && agents.every(agent => agent === expected), JSON.stringify(agents));
          for (const script of [entry, creditModule, expected]) {
            assert.equal(fs.realpathSync(script).endsWith('.elpis.mjs'), mode === experiment);
          }
          console.log('verified modules', mode, entry, creditModule.href, expected);
        }
        const executable = path.basename(mode === 'node' ? process.execPath : native);
        const browser = backend.helpers[executable + '/browser-mcp.mts'] ?? 0;
        const schedule = backend.helpers[executable + '/schedule-mcp.mts'] ?? 0;
        assert.ok(browser >= chats && schedule >= chats && Object.keys(backend.helpers).length === 2, JSON.stringify(backend));
        // Count any additional helpers consistently across both transports.
        baseline ??= { browser, schedule };
        assert.deepEqual({ browser, schedule }, baseline, JSON.stringify(backend));
      }
      const tools = phase === 'idle' ? { mib: 0, count: 0 } : measure(credit.pid!);
      const total = wholeAppMiB(phase, binary, desktop, backend, tools);
      const key = `${mode} ${phase}`;
      results.set(key, [...(results.get(key) ?? []), total]);
      console.log('memory', mode, phase, JSON.stringify({ total, desktop, backend, tools }));
    };
    sample('startup');
    const threadIds = new Set<string>();
    // One replica retains the original polling path. The other observes the desktop's
    // completion stream as well, without changing the calls or their polling cadence.
    const events = replica === '2' ? await page.evaluateHandle(async () => {
      const stream = new EventSource('/api/events');
      const completed = new Map<string, number>();
      stream.onmessage = event => {
        const { method, params } = JSON.parse(event.data);
        if (method === 'item/completed' && params?.item?.type === 'commandExecution') {
          completed.set(params.threadId, performance.now());
        }
      };
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Missing desktop event stream')), 5000);
        stream.addEventListener('connection', () => { clearTimeout(timer); resolve(); }, { once: true });
      });
      return completed;
    }) : null;
    const stages = [];
    let commandsMs = 0;
    for (let n = 0; n < chats; n++) {
      const commandStart = performance.now();
      const result = await page.evaluate(async ({home, n, events}) => {
        async function request(route: string, body?: object) {
          const response = await fetch('/api/threads' + route, body ? { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) } : {});
          if (!response.ok) throw Error(`${route} ${response.status} ${await response.text()}`);
          return response.json();
        }
        const start = performance.now();
        const { thread } = await request('', {name: `Memory ${n}`, cwd: home, permissions: 'ask'});
        if (typeof thread.id !== 'string' || !thread.id) throw Error('Missing thread identifier');
        const created = performance.now();
        await request(`/${thread.id}/shell`, { command: `seq 1 10000; printf 'complete-${n}\\n'` });
        const accepted = performance.now();
        for (let k = 0; k < 80; k++) {
          await new Promise(resolve => setTimeout(resolve, 100));
          const page = await request(`/${thread.id}?limit=100`);
          if (page.data.some((row: {item: {aggregatedOutput?: string}}) => row.item.aggregatedOutput?.includes(`complete-${n}`))) {
            const end = performance.now(), event = events?.get(thread.id);
            return { id: thread.id, createMs: created - start, acceptMs: accepted - created,
              eventMs: event === undefined ? null : event - created, pollMs: end - accepted, polls: k + 1 };
          }
        }
        throw Error('Command output missing');
      }, {home, n, events});
      commandsMs += performance.now() - commandStart;
      const { id, ...timing } = result;
      threadIds.add(id);
      if (replica) stages.push(timing);
      if (!n) sample('one-chat');
    }
    assert.equal(threadIds.size, chats);
    sample('five-chats');
    verifyAllocator(engine, service.pid!, app.process().pid!, credit.pid!, env.GLIBC_TUNABLES);
    console.log('workload', mode, JSON.stringify({ readyMs, commandsMs, scriptBytes, chats: threadIds.size, glibc: env.GLIBC_TUNABLES }));
    if (replica) console.log('paired', mode, JSON.stringify({ readyMs, commandsMs, scriptBytes, stages }));
    else {
      await pause(18000);
      sample('settled');
    }
    const closed = once(credit, 'exit', { signal: AbortSignal.timeout(10000) });
    credit.send('close');
    await closed;
    if (replica) continue;
    await pause(3000);
    sample('idle');
    if (mode !== 'node' && !observedTrim.has(binary)) {
      await observeTrim(engine.pid, engine.token, binary);
      observedTrim.add(binary);
    }
    // Keep UI interaction and screenshots after all timed samples.
    if (screens && mode !== 'node') {
      const field = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      const later = button('Not now');
      if (await later.isVisible()) await later.click();
      const draft = 'Check diagram spacing · متن';
      await field.fill(draft);
      for (const [open, back] of [['Settings', 'Back to app'], ['Workflows', 'Back to chat']] as const) {
        await button(open).click({ timeout: 5000 });
        await button(back).click({ timeout: 5000 });
        assert.equal(await field.inputValue(), draft);
      }
      const round = results.get(`${mode} five-chats`)!.length;
      // Electron's 110% zoom makes the CSS clip rectangle smaller than the physical surface.
      await page.evaluate(async () => {
        await document.fonts.ready;
        const effects = document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity);
        await Promise.race([Promise.allSettled(effects.map(a => a.finished)), new Promise(resolve => setTimeout(resolve, 1200))]);
      });
      const size = await button('Send message').evaluate(send => {
        const rect = send.getBoundingClientRect();
        const y = rect.top + rect.height / 2;
        return { width: innerWidth * devicePixelRatio, height: innerHeight * devicePixelRatio,
          reachable: [rect.left + 5, rect.right - 5].every(x => send.contains(document.elementFromPoint(x, y))) };
      });
      assert.ok(size.reachable, 'Send must be clickable at both edges');
      const session = await page.context().newCDPSession(page);
      try {
        const { data } = await session.send('Page.captureScreenshot', { format: 'png' });
        const frame = Buffer.from(data, 'base64');
        assert.ok(Math.abs(frame.readUInt32BE(16) - size.width) <= 1 && Math.abs(frame.readUInt32BE(20) - size.height) <= 1,
          'Screenshot does not include the full desktop window');
        fs.writeFileSync(path.join(screens, `${mode}-${round}.png`), frame);
      } finally { await session.detach(); }
      console.log('draft preserved', mode, round);
    }
  } finally {
    if (mode === 'node') fs.renameSync(native + '.disabled', native);
    if (credit.connected) credit.send('close');
    await app?.close();
    if (compareRenderer) {
      assert.equal(fs.readlinkSync('out'), referenceRenderer);
      fs.unlinkSync('out');
      fs.renameSync('out-candidate', 'out');
    }
    if (credit.exitCode === null) credit.kill();
    if (service.exitCode === null && service.signalCode === null) {
      const exited = once(service, 'exit', { signal: AbortSignal.timeout(10000) });
      service.kill();
      await exited;
    }
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}
if (replica) {
  for (const mode of ['rust', experiment]) assert.equal(results.get(mode + ' five-chats')?.length, 12);
} else reportMemory(results, experiment);
