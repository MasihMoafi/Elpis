// Linux only. A separate Electron instance, shared bridge and real engine per sample.
// Count their complete process trees, excluding the test driver and virtual display.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { setTimeout as pause } from 'node:timers/promises';
import { _electron } from 'playwright-core';

function measure(root: number) {
  const children = new Map<number, number[]>();
  for (const pid of fs.readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
    try {
      const row = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const parent = Number(row.slice(row.lastIndexOf(') ') + 2).split(' ')[1]);
      children.set(parent, [...(children.get(parent) ?? []), Number(pid)]);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  const tree = (pid: number): number[] => [pid, ...(children.get(pid) ?? []).flatMap(tree)];
  const pids = tree(root);
  const byProcessKiB: Record<string, number> = {};
  const helpers: Record<string, number> = {};
  let kib = 0;
  for (const pid of pids) {
    try {
      const rollup = fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8');
      const args = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
      const kind = /(?:^| )--type=([a-z-]+)/.exec(args.join(' '))?.[1];
      const label = kind ?? path.basename(args.find(arg => arg.endsWith('.mts')) ?? args[0]!).split(' ')[0]!;
      const size = Number(/^Pss:\s+(\d+)/m.exec(rollup)![1]);
      kib += size;
      byProcessKiB[label] = (byProcessKiB[label] ?? 0) + size;
      if (label === 'browser-mcp.mts' || label === 'schedule-mcp.mts') {
        const key = path.basename(fs.readlinkSync(`/proc/${pid}/exe`)) + '/' + label;
        helpers[key] = (helpers[key] ?? 0) + 1;
      }
    } catch (error) { if (!['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error; }
  }
  return { mib: Math.round(kib / 1024), count: pids.length, byProcessKiB, helpers };
}

const binary = path.resolve(process.argv[2]!);
const bridge = path.resolve('../../tools/elpis-claude/acp-bridge.mts');
// Simulate a provider waiting for a reply without making a paid request.
const provider = `
  import { CreditTools } from '../../tools/elpis-claude/openai-credits-tools.mts';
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
const modes = ['node', 'rust', 'rust', 'node', 'node', 'rust'];
const results = new Map<string, number[]>();
for (const mode of modes) {
  if (mode === 'node') fs.renameSync(native, native + '.disabled');
  const home = fs.mkdtempSync('/tmp/elpis-mem-');
  const socket = path.join(home, 'bridge.sock');
  const env = { PATH: process.env.PATH!, DISPLAY: process.env.DISPLAY!, XAUTHORITY: process.env.XAUTHORITY!, HOME: home, LANG: 'C.UTF-8',
    ELPIS_HOME: home, CODEX_HOME: home, ELPIS_ENGINE_BIN: binary, ELPIS_NODE_BIN: process.execPath,
    XDG_RUNTIME_DIR: home, XDG_CONFIG_HOME: path.join(home, 'cfg'), TMPDIR: home };
  fs.writeFileSync(path.join(home, 'config.toml'), 'thread_unload_delay_secs = 15\n');
  // Exercise a populated store without copying any user's history.
  const store = path.join(home, 'sessions.json');
  fs.writeFileSync(store, JSON.stringify(Object.fromEntries(Array.from({ length: 120 }, (_, i) => [
    `saved-${i}`, { turns: [{ items: [{ type: 'agentMessage', text: `${i}:` + 'history '.repeat(12500) }] }] },
  ]))));
  const service = spawn(process.execPath, ['--optimize-for-size', bridge], { cwd: home, stdio: 'inherit', env: {
    ...env, ACP_BRIDGE_STORE: store, ELPIS_SHARED_BRIDGE: '1', ELPIS_BRIDGE_SOCKET: socket,
  } });
  const credit = spawn(process.execPath, ['--input-type=module', '-e', provider], {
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
    const sample = (phase: string) => {
      const desktop = measure(app!.process().pid!), backend = measure(service.pid!);
      assert.ok(backend.count >= 2 && desktop.count >= 3);
      if (phase === 'five-chats') {
        const executable = path.basename(mode === 'rust' ? native : process.execPath);
        const browser = backend.helpers[executable + '/browser-mcp.mts'] ?? 0;
        const schedule = backend.helpers[executable + '/schedule-mcp.mts'] ?? 0;
        assert.ok(browser >= chats && schedule >= chats && Object.keys(backend.helpers).length === 2, JSON.stringify(backend));
        // Count any additional helpers consistently across both transports.
        baseline ??= { browser, schedule };
        assert.deepEqual({ browser, schedule }, baseline, JSON.stringify(backend));
      }
      const tools = phase === 'idle' ? { mib: 0, count: 0 } : measure(credit.pid!);
      assert.equal(tools.count, phase === 'idle' ? 0 : 1);
      const total = desktop.mib + backend.mib + tools.mib;
      const key = `${mode} ${phase}`;
      results.set(key, [...(results.get(key) ?? []), total]);
      console.log('memory', mode, phase, JSON.stringify({ total, desktop, backend, tools }));
    };
    await pause(2000);
    sample('startup');
    for (let n = 0; n < chats; n++) {
      await page.evaluate(async ({home, n}) => {
        async function request(route: string, body?: object) {
          const response = await fetch('/api/threads' + route, body ? { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) } : {});
          if (!response.ok) throw Error(`${route} ${response.status} ${await response.text()}`);
          return response.json();
        }
        const { thread } = await request('', {name: `Memory ${n}`, cwd: home, permissions: 'ask'});
        await request(`/${thread.id}/shell`, { command: `seq 1 10000; printf 'complete-${n}\\n'` });
        for (let k = 0; k < 80; k++) {
          await new Promise(resolve => setTimeout(resolve, 100));
          const page = await request(`/${thread.id}?limit=100`);
          if (page.data.some((row: {item: {aggregatedOutput?: string}}) => row.item.aggregatedOutput?.includes(`complete-${n}`))) return;
        }
        throw Error('Command output missing');
      }, {home,n});
      if (!n) sample('one-chat');
    }
    sample('five-chats');
    await pause(18000);
    sample('settled');
    const closed = once(credit, 'exit', { signal: AbortSignal.timeout(10000) });
    credit.send('close');
    await closed;
    await pause(3000);
    sample('idle');
  } finally {
    if (mode === 'node') fs.renameSync(native + '.disabled', native);
    if (credit.connected) credit.send('close');
    await app?.close();
    if (credit.exitCode === null) credit.kill();
    if (service.exitCode === null && service.signalCode === null) {
      const exited = once(service, 'exit', { signal: AbortSignal.timeout(10000) });
      service.kill();
      await exited;
    }
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}
for (const [key, samples] of results) {
  assert.equal(samples.length, 3);
  console.log('median MiB', key, samples.sort((a, b) => a - b)[1]);
}
