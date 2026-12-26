// Linux only. A separate Electron instance, shared bridge and real engine per sample.
// Count their complete process trees, excluding the test driver and virtual display.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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
  let kib = 0;
  for (const pid of pids) {
    try {
      const rollup = fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8');
      kib += Number(/^Pss:\s+(\d+)/m.exec(rollup)![1]);
    } catch (error) { if (!['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error; }
  }
  return { mib: Math.round(kib / 1024), count: pids.length };
}

const binary = path.resolve(process.argv[2]!);
const bridge = path.resolve('../../tools/elpis-claude/acp-bridge.mts');
for (const mode of ['default', 'bounded', 'bounded', 'default', 'default', 'bounded']) {
  const home = fs.mkdtempSync('/tmp/elpis-mem-');
  const socket = path.join(home, 'bridge.sock');
  const env = { PATH: process.env.PATH!, DISPLAY: process.env.DISPLAY!, XAUTHORITY: process.env.XAUTHORITY!, HOME: home, LANG: 'C.UTF-8',
    ELPIS_HOME: home, CODEX_HOME: home, ELPIS_ENGINE_BIN: binary, ELPIS_NODE_BIN: process.execPath,
    XDG_RUNTIME_DIR: home, XDG_CONFIG_HOME: path.join(home, 'cfg'), TMPDIR: home };
  fs.writeFileSync(path.join(home, 'config.toml'), 'thread_unload_delay_secs = 15\n');
  const service = spawn(process.execPath, [bridge], { cwd: home, stdio: 'inherit', env: {
    ...env, ELPIS_SHARED_BRIDGE: '1', ELPIS_BRIDGE_SOCKET: socket,
    ...(mode === 'default' ? { MALLOC_ARENA_MAX: '0' } : {}),
  } });
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    for (let n = 0; n < 200 && !fs.existsSync(socket); n++) await pause(50);
    assert.ok(fs.existsSync(socket));
    app = await _electron.launch({ executablePath: path.resolve('node_modules/electron/dist/electron'),
      args: [process.cwd(), '--no-sandbox', '--disable-gpu', '--ozone-platform=x11'],
      env: { ...env, ELPIS_APP_BRIDGE_SOCKET: socket } });
    const page = await app.firstWindow();
    await page.getByRole('textbox', { name: 'Message Elpis', exact: true }).waitFor({timeout: 15000});
    await page.locator('.startup-splash').waitFor({state:'detached'});
    const sample = (phase: string) => {
      const desktop = measure(app!.process().pid!), backend = measure(service.pid!);
      assert.ok(backend.count >= 2 && desktop.count >= 3);
      console.log('memory', mode, phase, { total: desktop.mib + backend.mib, desktop, backend });
    };
    await pause(2000);
    sample('startup');
    for (let n = 0; n < 5; n++) {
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
  } finally {
    await app?.close();
    service.kill();
    fs.rmSync(home, { recursive: true, force: true });
  }
}
