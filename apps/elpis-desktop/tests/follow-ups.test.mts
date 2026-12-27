// lib/follow-ups.ts: several queued messages for one chat: first in line goes first, one can be sent now (steering the
// running turn), removed, or all cleared, and clearing sends nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import './alias.mts';

const values = new Map<string, string>(), posts: { path: string; body: { text: string; expectedTurnId: string } }[] = [];
Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } } });
globalThis.fetch = async (url, init) => { if (typeof init?.body !== 'string') throw new Error('expected a JSON request body'); posts.push({ path: new URL(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url, 'http://x').pathname, body: JSON.parse(init.body) }); return new Response('{}', { status: 200 }); };
const modulePath = '../lib/' + 'follow-ups.ts';
const { clearFollowUps, queueFollowUp, queuedFollowUps, removeFollowUp, sendFollowUpNow }: {
  clearFollowUps(threadId: string): void;
  queueFollowUp(threadId: string, text: string, attachments: never[], options: object, choice: string): boolean;
  queuedFollowUps(threadId: string): { id: string; text: string }[];
  removeFollowUp(threadId: string, id: string): void;
  sendFollowUpNow(threadId: string, id: string, activeTurnId: string): Promise<void>;
} = await import(modulePath);

test('a stack of queued messages sends one now into the running turn, removes one, and Clear all sends nothing', async () => {
  for (const text of ['alpha', 'beta', 'gamma', 'delta']) assert.equal(queueFollowUp('chat-a', text, [], {}, 'queue'), true);
  const texts = () => queuedFollowUps('chat-a').map(item => item.text);
  assert.deepEqual(texts(), ['alpha', 'beta', 'gamma', 'delta'], 'first in line goes first');
  const second = queuedFollowUps('chat-a')[1]; assert.ok(second);
  await sendFollowUpNow('chat-a', second.id, 'turn-1');
  assert.deepEqual(posts.map(post => [post.path.split('/').at(-1), post.body.text, post.body.expectedTurnId]), [['steer', 'beta', 'turn-1']]);
  const next = queuedFollowUps('chat-a')[1]; assert.ok(next);
  removeFollowUp('chat-a', next.id);
  assert.deepEqual(texts(), ['alpha', 'delta']);
  const saved = values.get('elpis-follow-ups-v1'); assert.ok(saved);
  assert.deepEqual(JSON.parse(saved)['chat-a'].map((item: { text: string }) => item.text), ['alpha', 'delta'], 'the queue is saved');
  clearFollowUps('chat-a');
  assert.deepEqual(texts(), []); assert.equal(posts.length, 1, 'Clear all sends nothing');
  assert.equal(queueFollowUp('chat-a', 'steer me', [], {}, 'steer'), false, 'with Steer chosen nothing is queued');
});

const key = 'elpis-follow-ups-v1';
const complete = { threadId: 'T', turn: { id: 'previous', status: 'completed' } };
let generation = 0;
const reopen = async (): Promise<typeof import('../lib/follow-ups.ts')> => import(modulePath + '?restart=' + ++generation);

// Only committed snapshots survive a renderer restart. Both preload write methods
// enter the same ordered native store, but only saveItem returns its acknowledgement.
function desktop(beforeCommit: (raw: string) => Promise<void>) {
  posts.length = 0;
  values.set(key, JSON.stringify({ T: [{ id: 'first', text: 'first', attachments: [] }] }));
  let tail = Promise.resolve();
  const saveItem = (name: string, raw: string) => {
    const operation = tail.then(async () => {
      assert.equal(name, key);
      await beforeCommit(raw);
      values.set(key, raw);
    });
    tail = operation.catch(() => {});
    return operation;
  };
  Reflect.set(window, 'elpisDesktop', { storage: {
    getItem: window.localStorage.getItem,
    setItem: (name: string, raw: string) => { void saveItem(name, raw); },
    saveItem,
  } });
  return () => JSON.parse(values.get(key) ?? '{}').T ?? [];
}

test('queued delivery waits for the saved claim and a restart during removal cannot replay an accepted turn', async () => {
  const claimed = Promise.withResolvers<void>(), accepted = Promise.withResolvers<void>();
  const claim = Promise.withResolvers<void>(), removal = Promise.withResolvers<void>();
  const persisted = desktop(async raw => {
    const row = JSON.parse(raw).T?.[0];
    if (row?.unconfirmed) { claimed.resolve(); await claim.promise; }
    if (!row) { accepted.resolve(); await removal.promise; }
  });
  const queue = await reopen();
  const original = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    await original(...args);
    return Response.json({ turn: { id: 'new' } });
  };
  try {
    const sending = queue.sendQueuedFollowUp('turn/completed', complete);
    await claimed.promise;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(posts.length, 0);
    claim.resolve();
    await accepted.promise;
    assert.equal(persisted()[0].unconfirmed, true);
    const restarted = await reopen();
    await restarted.sendQueuedFollowUp('turn/completed', { threadId: 'T', turn: { id: 'new', status: 'completed' } });
    assert.deepEqual(posts.map(post => post.body.text), ['first']);
    removal.resolve();
    await sending;
    assert.deepEqual(persisted(), []);
  } finally {
    globalThis.fetch = original;
  }
});

test('queued steering refuses a failed claim, keeps the row and permits a deliberate retry', async () => {
  let failed = false;
  const persisted = desktop(async () => {
    if (!failed) { failed = true; throw Error('disk full'); }
  });
  const queue = await reopen();
  await assert.rejects(queue.sendFollowUpNow('T', 'first', 'active'), /not sent.*try again/i);
  assert.equal(posts.length, 0);
  assert.equal(queue.queuedFollowUps('T')[0]?.id, 'first');
  assert.ok(!queue.queuedFollowUps('T')[0]?.unconfirmed);
  await queue.sendFollowUpNow('T', 'first', 'active');
  assert.deepEqual(posts.map(post => post.body.expectedTurnId), ['active']);
  assert.deepEqual(persisted(), []);
});

test('stopping Send all during a claim preserves later arrivals without posting', async () => {
  const started = Promise.withResolvers<void>(), claim = Promise.withResolvers<void>();
  const persisted = desktop(async () => { started.resolve(); await claim.promise; });
  const queue = await reopen();
  const sending = queue.sendAllFollowUps('T', 'active');
  await started.promise;
  queue.queueFollowUp('T', 'later', [], {}, 'queue');
  queue.stopQueuedDelivery('T', 'active');
  claim.resolve();
  await sending;
  assert.equal(posts.length, 0);
  assert.deepEqual(persisted().map((row: { text: string }) => row.text), ['first', 'later']);
  assert.ok(!persisted()[0].unconfirmed);
});

test('a failed queued image keeps its slot through retry, removal and restart', async () => {
  Reflect.deleteProperty(window, 'elpisDesktop');
  posts.length = 0;
  values.clear();
  const queue = await reopen();
  queue.reserveQueuedImages('T', 'photo', 'caption', [], [new File(['bytes'], 'photo.png')], []);
  queue.queueFollowUp('T', 'later', [], {}, 'queue');
  queue.finishQueuedImages('T', 'photo', null);
  const restarted = await reopen();
  await restarted.sendQueuedFollowUp('turn/completed', complete);
  await restarted.sendAllFollowUps('T', 'active');
  await restarted.sendFollowUpNow('T', 'photo', 'active');
  assert.equal(posts.length, 0);
  assert.deepEqual(restarted.queuedFollowUps('T')[0]?.imageRead, { names: ['photo.png'], state: 'interrupted' });
  assert.equal(restarted.takeFollowUp('T', 'photo')?.text, 'caption');
  assert.equal(restarted.finishQueuedImages('T', 'photo', []), false, 'a removed item cannot return');
  assert.deepEqual(restarted.queuedFollowUps('T').map(row => row.text), ['later']);
  const image = { id: 'img', name: 'photo.png', type: 'image' as const, mimeType: 'image/png', dataUrl: 'data:image/png;base64,QQ==' };
  assert.equal(queue.finishQueuedImages('T', 'photo', [image]), true);
  assert.deepEqual(queue.queuedFollowUps('T').map(row => row.text), ['caption', 'later']);
  assert.deepEqual(queue.queuedFollowUps('T')[0]?.attachments, [image]);
});
