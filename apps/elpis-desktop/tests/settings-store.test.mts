// lib/settings-store.ts: a saved default posts only its own options with the version it read and adopts the bridge's
// answer; reopening re-reads what another client saved.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import './alias.mts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const { reloadSettings, saveOptions, saveSettings, useElpisSettings } = await import('../lib/settings-store.ts');

type SaveBody = { version: string; options: { reasoningEffort: string } };
const snapshot = (version: string, reasoningEffort: string | null, model: string | null = null) => ({ version, main: { model }, background: {}, smartPrune: {}, memory: {}, options: { reasoningEffort }, write: { available: true, reason: '' } });
function bridge(t: TestContext, answer: (body: SaveBody | undefined) => ReturnType<typeof snapshot>) {
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  const posts: { url: string; body: SaveBody }[] = []; globalThis.fetch = async (url, init) => { const input = init?.body; if (input != null && typeof input !== 'string') throw new Error('Expected a JSON string'); const body = input ? JSON.parse(input) as SaveBody : undefined; if (body) posts.push({ url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url, body }); return Response.json(answer(body)); };
  return posts;
}

test('saving the default reasoning effort posts only that option with the version read, and adopts the saved snapshot', async t => {
  const posts = bridge(t, body => body ? snapshot('v2', body.options.reasoningEffort) : snapshot('v1', 'medium'));
  const read = await reloadSettings();
  const saved = await saveOptions(read, { reasoningEffort: 'high' });
  assert.deepEqual(posts.map(post => post.body), [{ version: 'v1', options: { reasoningEffort: 'high' } }]);
  assert.ok(posts[0]); assert.match(posts[0].url, /\/settings$/);
  assert.equal(saved.version, 'v2'); assert.equal(saved.options?.reasoningEffort, 'high');
});

test('reopening re-reads a default another client saved, without writing anything', async t => {
  let current = snapshot('v1', null);
  const posts = bridge(t, () => current);
  assert.equal((await reloadSettings()).main.model, null, 'an unset default stays unset');
  current = snapshot('v2', null, 'sol');
  assert.equal((await reloadSettings()).main.model, 'sol');
  assert.deepEqual(posts, []);
});

test('a save based on a stale version reports the bridge\'s conflict instead of overwriting', async t => {
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (url, init) => init?.body
    ? Response.json({ error: 'Settings changed elsewhere. Reload to see the current values.' }, { status: 409 })
    : Response.json(snapshot('v1', 'medium'));
  const read = await reloadSettings();
  await assert.rejects(saveOptions(read, { reasoningEffort: 'high' }), /Settings changed elsewhere/);
});

function selection() {
  function Selection() {
    const { data, preview } = useElpisSettings();
    return [preview?.main.model, preview?.options?.reasoningEffort, data?.main.model].join('/');
  }
  return renderToStaticMarkup(createElement(Selection));
}

function deferredBridge(t: TestContext) {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const first = Promise.withResolvers<Response>();
  const second = Promise.withResolvers<Response>();
  const replies = [first, second];
  globalThis.fetch = async (_, init) => {
    if (!init?.body) return Response.json(snapshot('v1', 'medium', 'original'));
    const reply = replies.shift();
    assert.ok(reply);
    return reply.promise;
  };
  return { first, second };
}

test('a slow model save stays visible across reloads while new chats use the confirmed model', async t => {
  const { first } = deferredBridge(t);
  const read = await reloadSettings();
  const saving = saveSettings('/settings', { version: read.version, main: { model: 'chosen' } });
  assert.equal(selection(), 'chosen/medium/original');
  await reloadSettings();
  assert.equal(selection(), 'chosen/medium/original');
  first.resolve(Response.json(snapshot('v2', 'medium', 'chosen')));
  await saving;
  assert.equal(selection(), 'chosen/medium/chosen');
});

test('a rejected model save rolls back only its own preview and reports the conflict', async t => {
  const { first, second } = deferredBridge(t);
  const read = await reloadSettings();
  const saving = saveSettings('/settings', { version: read.version, main: { model: 'chosen' } });
  const effort = saveOptions(read, { reasoningEffort: 'high' });
  assert.equal(selection(), 'chosen/high/original');
  first.resolve(Response.json({ error: 'Settings changed elsewhere' }, { status: 409 }));
  await assert.rejects(saving, /Settings changed elsewhere/);
  assert.equal(selection(), 'original/high/original');
  second.resolve(Response.json(snapshot('v2', 'high', 'original')));
  await effort;
  assert.equal(selection(), 'original/high/original');
});

test('a late successful save cannot restore a superseded model, even briefly', async t => {
  const { first, second } = deferredBridge(t);
  const { version } = await reloadSettings();
  const older = saveSettings('/settings', { version, main: { model: 'first' } });
  const newer = saveSettings('/settings', { version, main: { model: 'second' } });
  assert.equal(selection(), 'second/medium/original');
  second.resolve(Response.json(snapshot('v3', 'medium', 'second')));
  await newer;
  assert.equal(selection(), 'second/medium/second');
  first.resolve(Response.json(snapshot('v2', 'medium', 'first')));
  await older;
  assert.equal(selection(), 'second/medium/second');
});

test('a late pruning response cannot roll the chat model back to its earlier snapshot', async t => {
  const { first, second } = deferredBridge(t);
  const { version } = await reloadSettings();
  const pruning = saveSettings('/pruner', { version: 'p1', model: 'prune', provider: 'lab', reasoningEffort: null });
  const main = saveSettings('/settings', { version, main: { model: 'chosen' } });
  function Models() {
    const { preview } = useElpisSettings();
    return [preview?.main.model, preview?.smartPrune.explicitOverride?.model].join('/');
  }
  second.resolve(Response.json(snapshot('v2', 'medium', 'chosen')));
  await main;
  assert.equal(renderToStaticMarkup(createElement(Models)), 'chosen/prune');
  first.resolve(Response.json({
    ...snapshot('v1', 'medium', 'original'),
    smartPrune: { explicitOverride: { version: 'p2', model: 'prune' } },
  }));
  await pruning;
  assert.equal(renderToStaticMarkup(createElement(Models)), 'chosen/prune');
  assert.equal(selection(), 'chosen/medium/chosen');
});
