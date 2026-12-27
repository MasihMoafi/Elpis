// context-agent.mts with the real ACP adapter and Agent SDK, and a `claude` that records how it
// was started: every session start loads only the MCP servers it is given, and a worker that
// ends, or an adapter that shuts down, leaves no process behind.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createTestTempDir, removeTestTempDir } from './temp-root.mts';

const AGENT = fileURLToPath(new URL('../context-agent.mts', import.meta.url));
// Started as a session's worker with FAKE_TREE, it starts sleeps the way MCP servers hang below
// Claude Code: a child, a grandchild, and one that outlives SIGTERM and writes when it came.
// Then it exits or stays.
const FAKE_CLAUDE = `#!/bin/sh
dir=$(dirname "$0")
printf '%s\\n' "$*" >> "$dir/argv.log"
case "$*" in *--input-format*) ;; *) exit 1 ;; esac
if [ -z "$FAKE_TREE" ]; then
  IFS= read -r init && printf '%s\\n' "$init" >> "$dir/initialize.jsonl"
  exit 1
fi
sleep 300 & child=$!
sh -c 'sleep 300 & echo $! > "$0/grandchild"; wait' "$dir" & parent=$!
node -e '
  const fs = require("node:fs"), dir = process.argv[1];
  let first = true;
  process.on("SIGTERM", () => {
    if (!first) return;
    first = false;
    fs.writeFileSync(dir + "/term", String(process.hrtime.bigint()));
  });
  fs.writeFileSync(dir + "/trapped", "");
  setInterval(() => {}, 300000);
' "$dir" & survivor=$!
until [ -s "$dir/grandchild" ] && [ -e "$dir/trapped" ]; do sleep 0.02; done
echo "$$ $(cut -d' ' -f5 /proc/$$/stat) $child $parent $(cat "$dir/grandchild") $survivor" > "$dir/tree"
[ "$FAKE_TREE" = stay ] && wait
exit 1
`;

// A process's state and group, or null once it is gone (a zombie is gone).
function stat(pid: string | number) {
  try {
    const text = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const [state, , pgrp] = text.slice(text.lastIndexOf(')') + 2).split(' ');
    return state === 'Z' ? null : { pgrp: Number(pgrp) };
  } catch { return null; }
}
const members = (pgid: number) => fs.readdirSync('/proc').filter(name => /^\d+$/.test(name) && stat(name)?.pgrp === pgid);

type Response = { id: number; method?: string; result?: unknown; error?: unknown };

async function startAgent(t: TestContext, env: NodeJS.ProcessEnv = {}, args = [AGENT]) {
  const root = createTestTempDir(path.join(os.tmpdir(), 'elpis-worker-'));
  const claude = path.join(root, 'claude'), home = path.join(root, 'home');
  fs.writeFileSync(claude, FAKE_CLAUDE, { mode: 0o755 });
  fs.mkdirSync(home);
  const child = spawn(process.execPath, args, { cwd: root, stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: home, TMPDIR: root, CLAUDE_CODE_EXECUTABLE: claude, ...env } });
  let stderr = '';
  child.stderr.on('data', data => { stderr += data; });
  const replies = new Map<number, PromiseWithResolvers<Response>>();
  let stopped: Error | undefined;
  const stop = (error: Error) => {
    stopped = error;
    for (const reply of replies.values()) reply.reject(error);
    replies.clear();
  };
  child.once('error', stop);
  child.once('close', (code, signal) => stop(new Error(`Adapter exited (${signal ?? code}): ${stderr}`)));
  let nextId = 1;
  readline.createInterface({ input: child.stdout }).on('line', line => {
    const msg: Response = JSON.parse(line);
    if (msg.method) return;
    replies.get(msg.id)?.resolve(msg);
    replies.delete(msg.id);
  });
  const call = (method: string, params: object) => {
    if (stopped) return Promise.reject<Response>(stopped);
    const id = nextId++;
    const reply = Promise.withResolvers<Response>();
    replies.set(id, reply);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return reply.promise;
  };
  t.after(async () => {
    // A failed run must not leave its sleeps either.
    const [worker, pgid, ...pids] = fs.existsSync(path.join(root, 'tree')) ? fs.readFileSync(path.join(root, 'tree'), 'utf8').trim().split(' ').map(Number) : [];
    for (const pid of [worker, ...pids, ...(worker !== undefined && worker > 0 && pgid === worker ? [-worker] : [])]) if (pid) try { process.kill(pid, 'SIGKILL'); } catch {}
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); }
    removeTestTempDir(root);
  });
  const init = await call('initialize', { protocolVersion: 1, clientCapabilities: {} });
  assert.ok(init.result, `initialize: ${JSON.stringify(init.error)} ${stderr}`);
  return { root, child, call, stderr: () => stderr };
}

async function readTree(root: string) {
  const file = path.join(root, 'tree');
  for (const deadline = Date.now() + 15000; !fs.existsSync(file) || !fs.readFileSync(file, 'utf8').endsWith('\n'); await pause(20)) {
    if (Date.now() > deadline) throw new Error('the fake worker never started its tree');
  }
  const [worker, pgid, ...pids] = fs.readFileSync(file, 'utf8').trim().split(' ').map(Number);
  const survivor = pids.at(-1);
  assert.ok(worker !== undefined && pgid !== undefined && survivor !== undefined);
  return { root, worker, pgid, pids, survivor };
}

// Every process of the tree gets SIGTERM; the one that outlives it is killed 2 s later; none remains.
async function assertEnded({ root, worker, pgid, pids, survivor }: Awaited<ReturnType<typeof readTree>>) {
  assert.equal(pgid, worker, 'the worker leads its own process group');
  let survivorGone = null;
  for (const deadline = Date.now() + 8000; Date.now() < deadline; await pause(25)) {
    if (stat(survivor)) continue;
    survivorGone ??= process.hrtime.bigint();
    if (!members(pgid).length && !pids.some(stat)) break;
  }
  assert.deepEqual(members(pgid), [], 'no process is left in the worker group');
  assert.deepEqual(pids.filter(stat), [], 'no process of the tree is left');
  const term = BigInt(fs.readFileSync(path.join(root, 'term'), 'utf8'));
  assert.ok(term > 0n, 'the survivor recorded SIGTERM');
  assert.ok(survivorGone !== null);
  const elapsedMs = Number(survivorGone - term) / 1e6;
  assert.ok(elapsedMs >= 1500, `the SIGTERM survivor lived ${elapsedMs} ms after SIGTERM: SIGKILL waits 2 s`);
}

test('an adapter that exits before initialize reports its startup error', { timeout: 5000 }, async t => {
  await assert.rejects(startAgent(t, {}, ['-e', 'console.error("adapter failed to load"); process.exit(1)']), /adapter failed to load/);
});

test('every session start loads only the MCP servers it is given', { timeout: 60000 }, async t => {
  for (const [label, env, strict] of [['by default', {}, true], ['with ELPIS_WORKER_USER_MCP=1', { ELPIS_WORKER_USER_MCP: '1' }, false]] as const) {
    const agent = await startAgent(t, env);
    const mcpServers = [{ name: 'elpis-agents', command: process.execPath, args: ['elpis-agents-mcp.mts'], env: [] }];
    const _meta = { claudeCode: { options: { disallowedTools: ['Task'] } } };
    await agent.call('session/new', { cwd: agent.root, mcpServers, _meta });
    await agent.call('session/load', { sessionId: randomUUID(), cwd: agent.root, mcpServers, _meta });
    const runs = fs.readFileSync(path.join(agent.root, 'argv.log'), 'utf8').trim().split('\n').filter(argv => argv.includes('--input-format stream-json'));
    assert.equal(runs.length, 2, `${label}: session/new and session/load each start Claude Code\n${agent.stderr()}`);
    const requests = fs.readFileSync(path.join(agent.root, 'initialize.jsonl'), 'utf8').trim().split('\n');
    assert.equal(requests.length, runs.length, `${label}: each worker receives its server configuration`);
    for (const line of requests) {
      const { request } = JSON.parse(line);
      assert.equal(request.subtype, 'initialize');
      assert.deepEqual(Object.keys(request.mcpServers), ['elpis-agents']);
      assert.equal(request.mcpServers['elpis-agents'].command, process.execPath);
      assert.deepEqual(request.mcpServers['elpis-agents'].args, ['elpis-agents-mcp.mts']);
    }
    for (const argv of runs) {
      assert.equal(argv.split(' ').includes('--strict-mcp-config'), strict, `${label}: strict MCP config ${strict ? 'on' : 'off'}`);
      // The Claude Agent SDK writes it as `--disallowedTools Task` or, since the ACP adapter update (31424f98f), `--disallowedTools=Task,…`.
      assert.match(argv, /--disallowedTools[ =]\S*Task/, `${label}: the caller's own options still arrive`);
    }
  }
});

test('a worker that exits takes every process below it along', { timeout: 60000 }, async t => {
  const agent = await startAgent(t, { FAKE_TREE: 'exit' });
  const reply = agent.call('session/new', { cwd: agent.root, mcpServers: [] });
  await assertEnded(await readTree(agent.root));
  assert.ok((await reply).error, 'the session reports its worker ended');
  assert.equal(agent.child.exitCode, null, 'the adapter keeps serving');
});

test('an adapter that shuts down ends its workers and every process below them', { timeout: 60000 }, async t => {
  const agent = await startAgent(t, { FAKE_TREE: 'stay' });
  const pending = agent.call('session/new', { cwd: agent.root, mcpServers: [] }).catch(error => error);
  const tree = await readTree(agent.root);
  const exited = once(agent.child, 'exit');
  agent.child.kill('SIGTERM'); // as the bridge stops an adapter
  await assertEnded(tree);
  assert.deepEqual(await exited, [0, null], 'the adapter exits once its workers are gone');
  await pending;
});
