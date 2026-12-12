// The chat view's basics, end to end: the packaged app, its own bridge and the real engine in a throwaway home, with a
// local stand-in model (no account). Long chats are fixtures shaped like real rollouts (tests/seed-chats.cts).
// ELPIS_TEST_APP=/abs/packaged-app ELPIS_TEST_ENGINE=/abs/elpis-next ELPIS_PLAYWRIGHT_PACKAGE=/abs/playwright \
//   [ELPIS_TEST_PORT=9481] [ELPIS_TEST_SHOTS=/abs/dir] node --test tests/chat-basics.runtime.mts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { Page } from 'playwright-core';

type RunningApp = { page: Page; home: string; browser: { close(): Promise<void> } };
type Sample = { hasFirst: boolean; users: string[]; loading: boolean };
type TestWindow = typeof window & { switchSamples: Sample[]; sampleSwitch: boolean };
const require = createRequire(import.meta.url);
const { startApp, stopApp, skipFirstRun }: { startApp(options: { app: string; port: string; seed: string; engine: string }): Promise<RunningApp>; stopApp(app: RunningApp): Promise<void>; skipFirstRun(page: Page): Promise<void> } = require('./real-app.cts');
const { seedChats, seedLongChat }: { seedChats(home: string, chats: { key: string; name: string; text: string; minutesAgo: number }[]): Record<string, string>; seedLongChat(home: string, options: { name: string; turns: number; tools: number; minutesAgo: number }): string } = require('./seed-chats.cts');
const ready = !!(process.env.ELPIS_TEST_APP && process.env.ELPIS_TEST_ENGINE);
const port = process.env.ELPIS_TEST_PORT || '9481';

/** A Responses endpoint: "SLOW" in the message holds the reply until release(); every other message is answered at once. */
function mockModel() {
  const requests: string[] = [], held: (() => void)[] = [];
  const server = http.createServer((request, response) => {
    let body = ''; request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      if (request.method === 'GET') { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ data: [], models: [] })); return; }
      const req: { input?: { role?: string; content?: { text?: string }[] }[] } = JSON.parse(body || '{}'), users = (req.input ?? []).filter(item => item?.role === 'user').flatMap(item => (item.content ?? []).map(part => part.text ?? ''));
      const lastUser = users.at(-1) ?? '', n = requests.length + 1; requests.push(lastUser);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      const finish = () => {
        send('response.created', { response: { id: `resp_${n}` } });
        send('response.output_item.done', { item: { type: 'message', role: 'assistant', id: `msg_${n}`, content: [{ type: 'output_text', text: `reply to ${lastUser}` }] } });
        send('response.completed', { response: { id: `resp_${n}`, usage: { input_tokens: 10, input_tokens_details: null, output_tokens: 2, output_tokens_details: null, total_tokens: 12 } } });
        response.end();
      };
      if (/SLOW/.test(lastUser)) held.push(finish); else finish();
    });
  });
  const release = () => { while (held.length) { const finish = held.shift(); if (finish) finish(); } };
  return new Promise<{ server: http.Server; requests: string[]; release(): void; port: number }>(resolve => server.listen(0, '127.0.0.1', () => { const address = server.address(); assert.ok(address && typeof address !== 'string'); resolve({ server, requests, release, port: address.port }); }));
}

test('a long saved chat opens with its messages and loads ten earlier on scroll', { skip: !ready, timeout: 600000 }, async t => {
  const appPath = process.env.ELPIS_TEST_APP, engine = process.env.ELPIS_TEST_ENGINE; assert.ok(appPath && engine);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-basics-')), seed = path.join(root, 'seed');
  const shots = process.env.ELPIS_TEST_SHOTS || path.join(root, 'shots'); await fs.mkdir(shots, { recursive: true });
  const mock = await mockModel();
  await fs.mkdir(seed, { recursive: true });
  await fs.writeFile(path.join(seed, 'config.toml'), ['model = "gpt-5.5"', 'model_provider = "mock"', 'approvals_reviewer = "user"', 'default_permissions = ":danger-full-access"', '',
    '[model_providers.mock]', 'name = "Mock"', `base_url = "http://127.0.0.1:${mock.port}/v1"`, 'wire_api = "responses"', ''].join('\n'));
  const long = seedLongChat(seed, { name: 'Long chat', turns: 45, tools: 3, minutesAgo: 1 });
  const ids = seedChats(seed, ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map((name, index) => ({ key: name, name, text: `${name} question`, minutesAgo: 100 + index * 10 })));
  const one = ids.One; assert.ok(one);
  const app = await startApp({ app: path.resolve(appPath), port, seed, engine });
  t.after(async () => { await stopApp(app); mock.server.close(); });
  const { page } = app; page.setDefaultTimeout(20000);
  await page.locator('.startup-splash').waitFor({ state: 'detached', timeout: 60000 }); await skipFirstRun(page);
  const row = (id: string) => page.locator(`.thread-row[data-thread-id="${id}"]`);
  /** The question numbers the transcript shows (not the sidebar or tab titles). */
  const questions = () => page.locator('.chat-content').evaluate(content => { const found = [], walk = document.createTreeWalker(content, NodeFilter.SHOW_TEXT); while (walk.nextNode()) { const match = /^Question (\d+)$/.exec((walk.currentNode as Text).data.trim()); if (match) found.push(Number(match[1])); } return found; });
  const earlier = page.locator('.load-earlier-messages');
  const toTop = async () => {
    const scroller = page.locator('.chat-scroll');
    await scroller.hover();
    const height = await scroller.evaluate(element => element.scrollHeight);
    await page.mouse.wheel(0, -height);
  };


  await t.test('a cached partial history stays visible without a spinner during a slow refresh', async () => {
    await row(long).locator('.thread-link').click();
    await page.getByText('Answer 45', { exact: true }).waitFor();
    await earlier.waitFor({ state: 'attached' });
    await page.waitForTimeout(300);
    const before = await questions();
    assert.ok(Math.min(...before) > 1, 'the fixture still has earlier pages to load');
    await row(one).locator('.thread-link').click();
    await page.getByText('One question', { exact: true }).first().waitFor();
    let release: (() => void) | undefined;
    const held = new Promise<void>(resolve => { release = resolve; });
    const routePattern = `**/api/threads/${long}?*`;
    await page.route(routePattern, async route => { await held; await route.continue().catch(() => {}); });
    try {
      await row(long).locator('.thread-link').click();
      await page.getByText('Answer 45', { exact: true }).waitFor();
      assert.deepEqual(await questions(), before, 'the cached page appears before the refresh returns');
      assert.equal(await page.locator('.chat-loading, .load-earlier-messages[data-loading]').count(), 0, 'the cached page has no loading indicator');
    } finally {
      const resume = release as (() => void) | undefined; assert.ok(resume); resume();
      await page.unroute(routePattern);
    }
  });

  await t.test('load earlier: scrolling to the top brings about ten earlier messages, reading position kept, nothing left to load at the start', async () => {
    await row(long).locator('.thread-link').click();
    await page.getByText('Answer 45', { exact: true }).waitFor();
    const first = await questions();
    assert.ok(first.includes(45), `the last question shows: ${first}`);
    assert.ok(Math.min(...first) > 1, 'a long chat does not open with every message');
    await earlier.waitFor({ state: 'attached', timeout: 5000 });
    let shown = first;
    for (let press = 0; press < 10 && await earlier.count(); press++) {
      const top = Math.min(...shown);
      const anchor = page.locator('.chat-content').getByText(`Question ${top}`, { exact: true }).first();
      await toTop();
      await page.locator('.chat-content').getByText(`Question ${top - 1}`, { exact: true }).first().waitFor({ state: 'attached' });
      await page.waitForTimeout(300);
      const now = await questions(), added = Math.min(...shown) - Math.min(...now);
      assert.ok(added >= Math.min(9, top - 1) && added <= 12, `press ${press + 1} adds about ten earlier messages (added ${added}, from ${top})`);
      // Messages outside the viewport may still be placeholders. The anchor must be readable.
      await anchor.waitFor();
      const [after, view] = await Promise.all([anchor.boundingBox(), page.locator('.chat-scroll').boundingBox()]);
      assert.ok(after && view);
      console.log('After loading above question', top, 'top of question and viewport', after.y, view.y);
      assert.ok(after.y >= view.y && after.y < view.y + view.height, `the reading position stays: the message he was at is still in view (${after.y} in ${view.y}..${view.y + view.height})`);
      shown = now;
    }
    assert.equal(Math.min(...shown), 1, 'the chat start is reached'); assert.equal(await earlier.count(), 0, 'nothing is left to load at the start');
    await toTop();
    const firstQuestion = page.locator('.chat-content').getByText('Question 1', { exact: true }).first();
    await page.waitForFunction(() => document.querySelector('.chat-scroll')?.scrollTop === 0, undefined, {timeout: 3000});
    await firstQuestion.waitFor();
    assert.ok(await firstQuestion.evaluate(element => {
      const area = element.closest('.chat-scroll')!.getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      return rect.top >= area.top && rect.bottom <= area.bottom;
    }), 'the reader can reach the first question');
    await page.screenshot({ path: path.join(shots, 'load-earlier.png') });
  });

  await t.test('switching back keeps the loaded history and reading position while it refreshes', async () => {
    const scroller = page.locator('.chat-scroll');
    for (let attempt = 0; attempt < 10 && await earlier.count(); attempt++) {
      const first = Math.min(...await questions());
      await toTop();
      await page.getByText(`Question ${first - 1}`, { exact: true }).first().waitFor({ state: 'attached' });
      await page.waitForTimeout(300);
    }
    await scroller.hover();
    await page.mouse.wheel(0, 900);
    await page.waitForTimeout(250);
    const reading = () => scroller.evaluate(element => {
      const area = element.getBoundingClientRect();
      const items = [...element.querySelectorAll('.message.user')].filter(row => {
        const rect = row.getBoundingClientRect();
        return rect.top >= area.top && rect.bottom <= area.bottom;
      });
      return { prompt: items[0]?.textContent?.trim(), offset: (items[0]?.getBoundingClientRect().top || 0) - area.top, scroll: element.scrollTop };
    });
    const checkpoint = await reading();
    assert.ok(checkpoint.prompt && checkpoint.scroll > 0, 'a visible prompt away from the top');
    const before = await questions();
    assert.equal(Math.min(...before), 1, 'the complete loaded history is the precondition');
    await row(one).locator('.thread-link').click();
    await page.getByText('One question', { exact: true }).first().waitFor();
    await page.evaluate(() => {
      (window as TestWindow).switchSamples = [];
      (window as TestWindow).sampleSwitch = true;
      const sample = () => {
        if (!(window as TestWindow).sampleSwitch) return;
        const content = document.querySelector('.chat-content');
        if (content?.textContent?.includes('Question 45')) (window as TestWindow).switchSamples.push({
          hasFirst: [...content.querySelectorAll('.message.user')].some(message => (message.textContent as string).trim() === 'Question 1'),
          users: [...content.querySelectorAll('.message.user')].map(message => (message.textContent as string).trim()),
          loading: !!document.querySelector('.chat-loading, .load-earlier-messages[data-loading]'),
        });
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await row(long).locator('.thread-link').click();
    await page.getByText('Answer 45', { exact: true }).waitFor();
    await page.waitForTimeout(1000);
    const samples = await page.evaluate(() => { (window as TestWindow).sampleSwitch = false; return (window as TestWindow).switchSamples; });
    assert.ok(samples.length, 'the reopened transcript was painted');
    assert.ok(samples.every(sample => sample.hasFirst), `the loaded first turn never disappears during refresh: ${JSON.stringify(samples.filter((sample, index) => !index || sample.hasFirst !== samples[index - 1]?.hasFirst).map(sample => ({ first: sample.users[0], count: sample.users.length, loading: sample.loading })))}`);
    assert.ok(samples.every(sample => !sample.loading), 'a cached transcript does not show a loading indicator');
    assert.deepEqual(await questions(), before, 'the refresh retains all loaded turns');
    const returned = await reading();
    console.log('Reading position before and after the switch', checkpoint, returned);
    assert.equal(returned.prompt, checkpoint.prompt, 'the same question is still readable');
    assert.ok(Math.abs(returned.offset - checkpoint.offset) < 5, 'the reading position is restored');
    await page.screenshot({ path: path.join(shots, 'chat-switch-restored.png') });
  });
});
