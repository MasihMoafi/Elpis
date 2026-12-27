import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { connectAppServer } from '../app-server-connection.mts';
import { probe } from '../runtime-transport.mts';
import { siblingTools } from '../sibling-mail.mts';
import { createTestTempDir, removeTestTempDir } from './temp-root.mts';
import { verifySiblingDelivery } from './verify-sibling-delivery.mts';

type Reply = { allowed: false } | { allowed: true; senderGrant: string; recipientGrant: string };
type Client = ReturnType<typeof connectAppServer>;
type Member = { client: Client; threadId: string; turnId: string };
const request = (from: Member, to: Member) => ({ parentThreadId: 'parent', threadId: from.threadId, turnId: from.turnId,
  siblingThreadId: to.threadId, siblingTurnId: to.turnId });
const check = (client: Client, params: object) => client.call<Reply>('elpis/siblingMail/check', params);
const denied = { allowed: false };

async function until(ready: () => boolean | Promise<boolean>, label: string) {
  const deadline = Date.now() + 8000;
  while (!await ready()) { assert.ok(Date.now() < deadline, label); await pause(10); }
}

// The real bridge and private delegate engines use the desktop delegation fixture.
// Capture what crosses the engine boundary, including failed launches.
async function fixture(t: TestContext, enabled = true) {
  const root = createTestTempDir(path.join(os.tmpdir(), 'mail-auth-'));
  const socket = path.join(root, 'bridge.sock'), engine = path.join(root, 'engine.mjs');
  const script = new URL('./helper-desktop.test.mts', import.meta.url);
  fs.writeFileSync(engine, `#!${process.execPath}
import fs from 'node:fs';
if (!process.argv.some(arg => arg.startsWith('unix://'))) {
  process.stdin.pause();
  process.stdin.on('data', chunk => fs.appendFileSync('engine-input', chunk));
}
await import(${JSON.stringify(script.href)});
`, { mode: 0o755 });
  const defaults = (profile: string) => fs.writeFileSync(path.join(root, 'permission-defaults.json'),
    JSON.stringify({ approval_policy: 'on-request', default_permissions: profile }));
  defaults(':workspace');
  const env = { PATH: process.env.PATH, HOME: root, ELPIS_HOME: root, CODEX_HOME: root, CODEX_AUTH_HOME: root, XDG_RUNTIME_DIR: root, TMPDIR: root,
    ELPIS_SHARED_BRIDGE: '1', ELPIS_BRIDGE_SOCKET: socket, ELPIS_ENGINE_BIN: engine, ELPIS_NO_AGY: '1', ...(enabled && { ELPIS_SIBLING_MAIL: '1' }),
    ACP_BRIDGE_STORE: path.join(root, 'sessions.json'), ACP_BRIDGE_LOG: path.join(root, 'bridge.log') };
  const bridge = spawn(process.execPath, [fileURLToPath(new URL('../acp-bridge.mts', import.meta.url))], { env, cwd: root, detached: true, stdio: 'ignore' });
  const pid = bridge.pid;
  assert.ok(pid);
  const clients: Client[] = [];
  t.after(async () => {
    for (const client of clients) client.close();
    if (bridge.exitCode === null && bridge.signalCode === null) {
      const ended = once(bridge, 'exit');
      bridge.kill('SIGTERM');
      const timer = setTimeout(() => bridge.kill('SIGKILL'), 2000);
      await ended;
      clearTimeout(timer);
    }
    try { process.kill(-pid, 'SIGKILL'); } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error; }
    removeTestTempDir(root);
  });
  await until(async () => (await probe(socket)).ok, 'bridge did not start');
  const connect = async (name = 'elpis-agents') => {
    const client = connectAppServer({ url: `ws+unix://${socket}:/`, name });
    clients.push(client);
    await client.ready;
    return client;
  };
  const launch = async (proof?: string, overrides: object = {}) => {
    const client = await connect();
    const { thread } = await client.call('thread/start', { model: 'gpt-test', modelProvider: 'openai', cwd: root, elpisParentThreadId: 'parent',
      sandbox: 'workspace-write', approvalPolicy: 'never', ...(proof && { elpisSiblingMailPair: proof, dynamicTools: siblingTools }), ...overrides });
    const { turn } = await client.call('turn/start', { threadId: thread.id, input: [{ type: 'text', text: 'fixture' }] });
    assert.ok(turn?.id);
    return { client, threadId: thread.id, turnId: turn.id };
  };
  const pair = async () => {
    const proof = randomUUID();
    const sender = await launch(proof), recipient = await launch(proof);
    const granted = await check(sender.client, request(sender, recipient));
    assert.ok(granted.allowed);
    return { proof, sender, recipient, granted };
  };
  return { root, socket, defaults, connect, launch, pair };
}

test('the real delegate server exchanges notes through the bridge without steering or starting extra turns', { timeout: 40000 }, async t => {
  const { root, socket } = await fixture(t);
  await verifySiblingDelivery(t, root, socket);
});

test('sibling mail refuses a paired launch and checks by default', { timeout: 20000 }, async t => {
  const { connect, launch } = await fixture(t, false);
  await assert.rejects(launch(randomUUID()), { message: /Sibling mailbox unavailable/ });
  assert.deepEqual(await check(await connect(), {}), denied);
});

test('only the two new delegate owners receive grants for their live native turns', { timeout: 40000 }, async t => {
  const { root, defaults, connect, launch, pair } = await fixture(t);
  const { proof, sender, recipient, granted } = await pair();
  const ordinary = await launch(), unrelated = await launch(randomUUID());
  const desktop = await connect('permission-menu');
  assert.ok(granted.senderGrant && granted.recipientGrant);
  assert.notEqual(granted.senderGrant, granted.recipientGrant);
  assert.deepEqual(await check(recipient.client, request(recipient, sender)), {
    allowed: true, senderGrant: granted.recipientGrant, recipientGrant: granted.senderGrant,
  });
  const valid = request(sender, recipient);
  for (const other of [desktop, recipient.client, ordinary.client, unrelated.client, await connect()]) {
    assert.deepEqual(await check(other, valid), denied);
  }
  for (const invalid of [request(sender, ordinary), request(sender, unrelated), request(sender, sender),
    { ...valid, siblingTurnId: sender.turnId }, { ...valid, turnId: 'expired' }, { ...valid, parentThreadId: 'other' },
    { ...valid, threadId: 1 }, { ...valid, sender: 'forged' }]) {
    assert.deepEqual(await check(sender.client, invalid), denied);
  }
  await assert.rejects(launch(proof), { message: /Sibling mailbox unavailable/ });
  await assert.rejects(launch(randomUUID(), { sandbox: 'read-only' }), { message: /Sibling mailbox unavailable/ });
  await assert.rejects(launch(randomUUID(), { sandbox: 'danger-full-access' }), { message: /Sibling mailbox unavailable/ });
  defaults(':danger-full-access');
  await assert.rejects(launch(randomUUID()), { message: /Sibling mailbox unavailable/ });
  defaults(':workspace');
  assert.deepEqual(await check(sender.client, valid), granted);
  for (const file of ['engine-input', 'sessions.json', 'bridge.log']) {
    const data = fs.readFileSync(path.join(root, file), 'utf8');
    assert.ok(!data.includes(proof) && !data.includes(granted.senderGrant) && !data.includes(granted.recipientGrant), file);
    if (file === 'engine-input') assert.match(data, /session_inbox/);
  }
  recipient.client.close();
  await until(() => recipient.client.closed, 'recipient did not close');
  assert.deepEqual(await check(sender.client, valid), denied);
  assert.deepEqual(await check(await connect(), request(recipient, sender)), denied);
});

test('a live reviewer change closes only its pair, even while pending or after refusal', { timeout: 40000 }, async t => {
  const { root, connect, pair, launch } = await fixture(t);
  const a = await pair(), b = await pair(), other = await launch();
  const desktop = await connect('permission-menu');
  const changeReviewer = ({ threadId, turnId }: Member) =>
    desktop.call('turn/settings/update', { threadId, turnId, approvalsReviewer: 'auto_review' });
  const verifyClosed = async ({ sender, recipient }: typeof a) => {
    assert.deepEqual(await check(sender.client, request(sender, recipient)), denied);
    assert.deepEqual(await check(recipient.client, request(recipient, sender)), denied);
  };
  assert.deepEqual(await changeReviewer(other), { status: 'applied' });
  assert.deepEqual(await check(a.sender.client, request(a.sender, a.recipient)), a.granted);
  assert.deepEqual(await check(b.sender.client, request(b.sender, b.recipient)), b.granted);
  fs.writeFileSync(path.join(root, 'hold-reviewer-' + a.recipient.threadId), '1');
  const refused = assert.rejects(changeReviewer(a.recipient), { message: /fixture refuses live reviewer/ });
  try {
    await until(() => fs.existsSync(path.join(root, 'reviewer-held')), 'engine did not receive the live change');
    await verifyClosed(a);
    assert.deepEqual(await check(b.sender.client, request(b.sender, b.recipient)), b.granted);
  } finally {
    fs.writeFileSync(path.join(root, 'release-reviewer'), '1');
    await refused;
  }
  await verifyClosed(a);
  assert.deepEqual(await check(b.sender.client, request(b.sender, b.recipient)), b.granted);
  assert.deepEqual(await changeReviewer(b.sender), { status: 'applied' });
  await verifyClosed(b);
});

test('quoted feature edits revoke mail when Subagents changes', { timeout: 30000 }, async t => {
  const { connect, pair } = await fixture(t);
  const { sender, recipient, granted } = await pair();
  const desktop = await connect('settings');
  const disable = (key: string) => desktop.call('config/batchWrite', {
    edits: [{ keyPath: 'features.' + JSON.stringify(key), value: false, mergeStrategy: 'replace' }],
  });
  await disable('shell_tool');
  assert.deepEqual(await check(sender.client, request(sender, recipient)), granted);
  await disable('multi_agent');
  assert.deepEqual(await check(sender.client, request(sender, recipient)), denied);
  assert.deepEqual(await check(recipient.client, request(recipient, sender)), denied);
});

test('a pending or refused permission change revokes only the affected pair before confirmation', { timeout: 40000 }, async t => {
  const { root, connect, pair } = await fixture(t);
  const a = await pair(), b = await pair();
  const desktop = await connect('permission-menu');
  const mark = (name: string) => fs.writeFileSync(path.join(root, name), '1');
  const held = () => fs.existsSync(path.join(root, 'profile-held'));
  mark('hold-profile');
  mark('reject-profile');
  const change = assert.rejects(desktop.call('thread/settings/update', { threadId: a.recipient.threadId, permissions: ':read-only' }),
    { message: /fixture refuses restriction/ });
  await until(held, 'engine did not hold the change');
  assert.deepEqual(await check(a.sender.client, request(a.sender, a.recipient)), denied);
  assert.deepEqual(await check(a.recipient.client, request(a.recipient, a.sender)), denied);
  assert.deepEqual(await check(b.sender.client, request(b.sender, b.recipient)), b.granted);
  mark('release-profile');
  await change;
  assert.deepEqual(await check(a.sender.client, request(a.sender, a.recipient)), denied);
  mark('hold-mail-default');
  const global = assert.rejects(desktop.call('config/batchWrite', {
    edits: [{ keyPath: 'default_permissions', value: ':danger-full-access', mergeStrategy: 'replace' }],
  }), { message: /fixture refuses default/ });
  await until(() => fs.existsSync(path.join(root, 'mail-default-held')), 'engine did not hold the default change');
  // No helper profile was touched. Old engine confirmations are still valid
  // for tools but must already be unusable for either direction of mail.
  assert.deepEqual(await check(b.sender.client, request(b.sender, b.recipient)), denied);
  assert.deepEqual(await check(b.recipient.client, request(b.recipient, b.sender)), denied);
  mark('release-mail-default');
  await global;
  assert.deepEqual(await check(b.sender.client, request(b.sender, b.recipient)), denied);
});
