import type { Page } from 'playwright-core';
import type { fixture as Fixture } from './parity-fixture.cts';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture }: { fixture: typeof Fixture } = require('./parity-fixture.cts');

const path = '/api/threads/chat-a/interrupt';
function held() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

async function setup(interrupt: () => Promise<object>) {
  const f = await fixture({ running: true, routes: { [path]: interrupt },
    storage: { 'elpis-preferences-v1': JSON.stringify({ composerControlLabels: JSON.stringify({ stop: false }) }) } });
  const page = f.page as unknown as Page;
  const button = page.getByRole('button', { name: 'Stop response', exact: true });
  const composer = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
  const live = page.locator('.composer-working .turn-working');
  const stopping = live.getByText('Stopping…', { exact: true });
  const stopped = page.getByRole('status').filter({ hasText: 'Stopped.' });
  const requests = () => f.posts.filter(post => post.path.endsWith('/interrupt')).map(post => post.body);
  const event = (method: string, value: object) => f.emit('message', { method, params: { threadId: 'chat-a', ...value } });
  const finish = (id: string) => event('turn/completed', { turn: { id, status: 'interrupted' } });
  const start = (id: string) => event('turn/started', { turn: { id, status: 'inProgress' } });
  return { ...f, page, button, composer, live, stopping, stopped, requests, event, finish, start };
}

test('Stop responds before confirmation and stays pending through replay, streaming and acknowledgement', async t => {
  const gate = held();
  const f = await setup(async () => { await gate.wait; return {}; });
  t.after(async () => { gate.release(); await f.close(); });
  await f.open('chat-a');
  await f.button.waitFor();
  const response = f.page.waitForResponse('**' + path);
  await f.button.click();
  await f.stopping.waitFor({ timeout: 800 });
  assert.equal(await f.button.isDisabled(), true);
  await f.composer.and(f.page.locator(':focus')).waitFor();
  f.start('t4');
  f.event('item/started', { turnId: 't4', item: { id: 'tail', type: 'agentMessage', status: 'inProgress', text: 'Finishing' } });
  f.event('item/agentMessage/delta', { turnId: 't4', itemId: 'tail', delta: ' the current line.' });
  await f.page.getByText('Finishing the current line.', { exact: true }).waitFor();
  await f.page.keyboard.press('Escape');
  assert.equal(await f.stopping.isVisible(), true);
  assert.equal(await f.button.isDisabled(), true);
  gate.release();
  await (await response).finished();
  await f.composer.fill('Keep this next question');
  await f.page.keyboard.press('Escape');
  assert.equal(await f.stopped.count(), 0);
  assert.equal(await f.stopping.isVisible(), true);
  assert.deepEqual(f.requests(), [{ turnId: 't4' }]);
  f.finish('t4');
  await f.stopped.waitFor();
  assert.equal(await f.button.count(), 0);
  assert.equal(await f.composer.inputValue(), 'Keep this next question');
  assert.deepEqual(f.errors, []);
});

test('refusal follows the original chat after a switch and a retry clears only that error', async t => {
  const gate = held();
  let calls = 0;
  const f = await setup(async () => {
    if (++calls > 1) return {};
    await gate.wait;
    return { __http: 503, error: 'The current turn refused Stop.' };
  });
  t.after(async () => { gate.release(); await f.close(); });
  const refused = f.page.getByRole('alert').filter({ hasText: 'The current turn refused Stop.' });
  await f.open('chat-a');
  const reply = f.page.waitForResponse('**' + path);
  await f.button.click();
  await f.stopping.waitFor();
  await f.open('chat-b');
  await f.composer.fill('Other draft');
  assert.equal(await f.stopping.count(), 0);
  gate.release();
  await (await reply).finished();
  await f.page.keyboard.type(' here');
  assert.equal(await refused.count(), 0);
  assert.equal(await f.composer.inputValue(), 'Other draft here');
  await f.open('chat-a');
  await refused.waitFor();
  assert.equal(await f.button.isEnabled(), true);
  await f.live.getByText('Working', { exact: true }).waitFor();
  const retry = f.page.waitForResponse('**' + path);
  await f.button.click();
  await (await retry).finished();
  await f.stopping.waitFor();
  assert.equal(await refused.count(), 0);
  assert.deepEqual(f.requests(), [{ turnId: 't4' }, { turnId: 't4' }]);
  await f.open('chat-b');
  assert.equal(await f.composer.inputValue(), 'Other draft here');
  await f.open('chat-a');
  await f.stopping.waitFor();
  f.finish('t4');
  await f.stopped.waitFor();
  assert.deepEqual(f.errors, []);
});

test('a late Stop refusal cannot interrupt a newer turn or remove its pending state', async t => {
  const gate = held();
  let calls = 0;
  const f = await setup(async () => {
    if (++calls > 1) return {};
    await gate.wait;
    return { __http: 409, error: 'Old request expired.' };
  });
  t.after(async () => { gate.release(); await f.close(); });
  await f.open('chat-a');
  const old = f.page.waitForResponse(response => response.url().endsWith(path) && response.status() === 409);
  const sent = f.page.waitForRequest('**' + path);
  await f.button.click();
  await sent;
  f.finish('t4');
  await f.stopped.waitFor();
  f.start('next');
  await f.live.getByText('Working', { exact: true }).waitFor();
  const accepted = f.page.waitForResponse('**' + path);
  await f.button.click();
  await (await accepted).finished();
  gate.release();
  await (await old).finished();
  f.start('t4');
  await f.composer.fill('Keep this while stopping');
  assert.equal(await f.page.getByText('Old request expired.').count(), 0);
  assert.equal(await f.stopping.isVisible(), true);
  assert.equal(await f.button.isDisabled(), true);
  assert.deepEqual(f.requests(), [{ turnId: 't4' }, { turnId: 'next' }]);
  f.finish('next');
  await f.stopped.waitFor();
  assert.deepEqual(f.errors, []);
});

test('a folded draft keeps Stop available and restores typing after confirmation', async t => {
  const f = await setup(async () => ({}));
  t.after(() => f.close());
  await f.open('chat-a');
  await f.composer.fill('Keep this draft');
  const box = f.page.locator('form.composer');
  const height = (await box.boundingBox())!.height;
  await f.page.getByRole('button', { name: 'Hide chat box' }).click();
  assert.equal(await f.composer.isVisible(), false);
  assert.ok((await box.boundingBox())!.height < height / 2);
  await f.button.click();
  await f.stopping.waitFor();
  f.finish('t4');
  await f.stopped.waitFor();
  await f.page.getByRole('button', { name: 'Show chat box' }).press('Enter');
  await f.composer.and(f.page.locator(':focus')).waitFor();
  assert.equal(await f.composer.inputValue(), 'Keep this draft');
  assert.deepEqual(f.errors, []);
});
