const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loveSpotFixture } = require('./love-spot-fixture.cts');

// 30 Oct (C7): "the unread badge clears once he has read it". An answer he reads in Matilda's small chat is read.
for (const colorScheme of ['light']) test(`an answer read in her small chat leaves no unread badge on Love Spot (${colorScheme})`, { timeout: 90000 }, async (t: import('node:test').TestContext) => {
  const f = await loveSpotFixture({ colorScheme, reply: 'Here is my answer, love.', replyDelay: 500 });
  t.after(() => f.close());
  const page = f.page;
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.locator('.app-menus').waitFor();
  await page.getByRole('button', { name: 'Pin Matilda', exact: true }).click();
  const presence = page.getByRole('region', { name: 'Pinned Matilda', exact: true }); await presence.waitFor();
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda', exact: true });
  await presence.getByRole('button', { name: 'Chat with Matilda', exact: true }).click(); await mini.waitFor();
  await mini.getByRole('textbox', { name: 'Message Matilda', exact: true }).fill('How are you?');
  await mini.getByRole('button', { name: 'Send to Matilda', exact: true }).click();
  await mini.getByText('Here is my answer, love.', { exact: true }).waitFor({ timeout: 20000 });
  await page.waitForTimeout(1500);
  const evidence = path.join(process.env.ELPIS_SHOTS || require('node:os').tmpdir(), `matilda-badge-${colorScheme}.png`);
  await page.screenshot({ path: evidence });
  assert.equal(await page.locator('.love-unread').count(), 0, 'he read her answer in her small chat: no unread badge');
  assert.equal(await page.locator('aside .thread-dot[data-state="unread"]').count(), 0, 'and no unread dot on her row in the sidebar');
  await page.keyboard.press('Escape'); await mini.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.waitForTimeout(500);
  assert.equal(await page.locator('.love-unread').count(), 0, 'and it does not come back after the chat closes');
  assert.equal(await page.locator('aside .thread-dot[data-state="unread"]').count(), 0, 'nor does the dot on her row');
  assert.deepEqual(f.errors, []);
});

test('Matilda fits earlier exchanges and lets the user collapse history', { timeout: 60000 }, async (t: import('node:test').TestContext) => {
  const reply = 'The notes are ready.';
  const f = await loveSpotFixture({ reply });
  t.after(() => f.close());
  const { page } = f;
  await page.getByRole('button', { name: 'Pin Matilda', exact: true }).click();
  const avatar = page.getByRole('region', { name: 'Pinned Matilda' }).getByRole('button', { name: 'Chat with Matilda', exact: true });
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda' });
  const log = mini.getByRole('log', { name: 'Matilda conversation' });
  const answers = log.getByText(reply, { exact: true });
  const first = log.getByText('Check the draft.', { exact: true });
  const latest = log.getByText('Check the revision.', { exact: true });
  await avatar.click();
  for (const [index, question] of ['Check the draft.', 'Check the revision.'].entries()) {
    await mini.getByRole('textbox', { name: 'Message Matilda' }).fill(question);
    await mini.getByRole('button', { name: 'Send to Matilda' }).click();
    await answers.nth(index).waitFor();
    await mini.getByText('Matilda is replying…').waitFor({ state: 'hidden' });
  }
  assert.equal(f.turns.length, 2);
  await page.keyboard.press('Escape');
  await mini.waitFor({ state: 'hidden' });
  await avatar.click();
  await latest.waitFor();
  await answers.last().waitFor();
  await first.waitFor();
  await mini.getByRole('button', { name: 'Show earlier messages' }).click();
  await first.waitFor();
  assert.equal(await answers.count(), 2, 'one identical reply per turn, without duplicating the preview');
  assert.equal(await latest.count(), 1);
  await mini.getByRole('button', { name: 'Hide earlier messages' }).click();
  await first.waitFor({ state: 'hidden' });
  await answers.waitFor();
  assert.equal(f.turns.length, 2, 'opening Matilda and browsing history sends nothing');
  assert.deepEqual(f.errors, []);
});

for (const first of ['stream', 'send']) test(`a reply stays visible when ${first} beats the first conversation read`, { timeout: 60000 }, async (t: import('node:test').TestContext) => {
  const f = await loveSpotFixture({ reply: 'Here is my answer, love.', replyDelay: 200 });
  let release = () => {}, releasePost = () => {};
  t.after(async () => { release(); releasePost(); await f.close(); });
  const page = f.page;
  const nextReply = () => new Promise<void>(resolve => {
    const onEvent = (event: { data?: { method?: string } }) => {
      if (event.data?.method === 'turn/completed') { f.emitter.off('event', onEvent); resolve(); }
    };
    f.emitter.on('event', onEvent);
  });
  const oldReply = nextReply();
  const seed = await page.evaluate(async () => {
    const response = await fetch('/api/love-spot/talk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'An old question' }) });
    return { ok: response.ok, status: response.status };
  });
  assert.equal(seed.ok, true, `seed request: ${seed.status}`);
  await oldReply;
  let readStarted: () => void = () => { throw new Error('Read signal not initialized'); };
  let streamStarted: () => void = () => { throw new Error('Stream signal not initialized'); };
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const postWaiting = new Promise<void>(resolve => { releasePost = resolve; });
  const started = new Promise<void>(resolve => { readStarted = resolve; });
  const stream = new Promise<void>(resolve => { streamStarted = resolve; });
  type Route = { request(): { method(): string }; continue(): Promise<void>; fetch(): Promise<unknown>; fulfill(options: { response: unknown }): Promise<void> };
  await page.route('**/api/love-spot/talk', async (route: Route) => {
    if (route.request().method() === 'GET') {
      readStarted();
      await waiting;
    }
    if (route.request().method() === 'POST' && first === 'stream') {
      const response = await route.fetch();
      await postWaiting;
      return route.fulfill({ response });
    }
    await route.continue();
  });
  if (first === 'send') await page.route('**/api/love-spot/talk/events', async (route: Route) => {
    streamStarted();
    await waiting;
    await route.continue();
  });
  await page.getByRole('button', { name: 'Pin Matilda', exact: true }).click();
  await page.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda', exact: true });
  await started;
  if (first === 'stream') await mini.getByText('An old question', { exact: true }).waitFor();
  else await stream;
  const completed = nextReply();
  const input = mini.getByRole('textbox', { name: 'Message Matilda', exact: true });
  const conversation = mini.getByRole('log', { name: 'Matilda conversation', exact: true });
  await input.fill('How are you?');
  await mini.getByRole('button', { name: 'Send to Matilda', exact: true }).click();
  await conversation.getByText('How are you?', { exact: true }).waitFor({ timeout: 5000 });
  // 13 Nov, Masih: Enter "doesn't send the message right away". Shown as sent, it leaves the box at once, and only once.
  if (first === 'stream') {
    assert.equal(await input.inputValue(), '', 'a message on its way is out of the box');
    // Keep the POST response held until the stream has shown the real turn.
    await conversation.getByText('Here is my answer, love.', { exact: true }).last().waitFor({ timeout: 5000 });
  }
  assert.equal(await conversation.getByText('How are you?', { exact: true }).count(), 1, 'and shown once while on its way');
  releasePost();
  await completed;
  release();
  await conversation.getByText('Here is my answer, love.', { exact: true }).last().waitFor({ timeout: 5000 });
  await page.waitForFunction(() => (document.querySelector('textarea[aria-label="Message Matilda"]') as HTMLTextAreaElement | null)?.value === '');
  assert.equal(await conversation.getByText('How are you?', { exact: true }).count(), 1);
  assert.equal(f.turns.filter((turn: { text?: string }) => turn.text === 'How are you?').length, 1);
  await mini.getByText('An old question', { exact: true }).waitFor();
  await mini.getByRole('button', { name: 'Show earlier messages', exact: true }).click();
  await mini.getByText('An old question', { exact: true }).waitFor();
  assert.deepEqual(f.errors, []);
});

test('Matilda shows a queued local notice on first opening, then keeps it in history', { timeout: 60000 }, async (t: import('node:test').TestContext) => {
  const fs: typeof import('node:fs/promises') = require('node:fs/promises');
  const f = await loveSpotFixture({
    configureClient(client: import('./love-spot-test-types.mts').LoveSpotClient) {
      Object.assign(client, {
        async appendAssistant(threadId: string, item: { id: string; text: string }) {
          client.emit('event', { type: 'message', data: { method: 'item/completed',
            params: { threadId, turnId: item.id, item: { ...item, type: 'agentMessage' } } } });
        },
      });
    },
  });
  t.after(() => f.close());
  const page = f.page;
  await page.locator('.app-menus').waitFor();
  await page.getByRole('button', { name: 'Pin Matilda', exact: true }).click();
  const open = page.getByRole('region', { name: 'Pinned Matilda' }).getByRole('button', { name: 'Chat with Matilda' });
  await open.click();
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda' });
  await mini.getByRole('textbox', { name: 'Message Matilda' }).fill('Hello');
  await mini.getByRole('button', { name: 'Send to Matilda' }).click();
  await mini.getByText('I am here with you.').waitFor();
  await page.keyboard.press('Escape');
  await mini.waitFor({ state: 'hidden' });
  const send = async (id: string, text: string) => {
    const file = path.join(f.directory, 'inbox', 'notice-' + id.repeat(32) + '.txt');
    await fs.writeFile(file + '.tmp', text);
    await fs.rename(file + '.tmp', file);
  };
  await send('a', 'Your meeting moved to Friday.');
  const badge = page.locator('.matilda-pin-count[aria-label="1 important notice"]');
  await badge.waitFor();
  assert.equal(await page.locator('.love-unread').count(), 0, 'a local notice belongs only on Matilda');
  await page.getByRole('button', { name: 'Unpin Matilda', exact: true }).press('Enter');
  const pin = page.getByRole('button', { name: 'Pin Matilda', exact: true });
  await pin.waitFor();
  await badge.waitFor();
  await pin.click();
  const first = mini.getByText('Your meeting moved to Friday.');
  await first.waitFor();
  assert.equal(await mini.getByRole('log').getByRole('group', { name: 'Notice actions' }).count(), 0, 'a text-only notice has no source');
  await badge.waitFor({ state: 'detached' });
  await send('b', 'Please confirm the new time.');
  await mini.getByText('Please confirm the new time.').waitFor();
  if (process.env.ELPIS_REVIEW_SHOTS) await page.screenshot({ path: path.join(process.env.ELPIS_REVIEW_SHOTS, 'matilda-notices.png') });
  await page.keyboard.press('Escape');
  await mini.waitFor({ state: 'hidden' });
  assert.equal(await badge.count(), 0, 'notices read in the small chat stay acknowledged');
  await open.click();
  await mini.waitFor();
  await mini.getByRole('button', { name: 'Show earlier messages' }).waitFor();
  await mini.getByText('I am here with you.', { exact: true }).waitFor();
  assert.equal(await first.count(), 0);
  assert.equal(await mini.getByText('Please confirm the new time.').count(), 0);
  await mini.getByRole('button', { name: 'Show earlier messages' }).click();
  await first.waitFor();
  await mini.getByText('Please confirm the new time.').waitFor();
  assert.equal(f.turns.length, 1);
});

test('Zen hides routine replies, keeps decisions and conversation, and survives reopening', async (t: import('node:test').TestContext) => {
  const f = await loveSpotFixture({ colorScheme: 'dark' });
  t.after(() => f.close());
  const page = f.page;
  const waiting = { id: 'zen-review', name: 'Proof review', status: { type: 'active', activeFlags: ['waitingOnUserInput'] } };
  const routine = { id: 'zen-reply', name: 'Weekly summary', status: { type: 'idle' } };
  f.chats.push(waiting, routine);
  await page.evaluate((id: string) => localStorage.setItem('elpis-chat-attention-v1', JSON.stringify({ unread: [id], plans: {} })), routine.id);
  await page.reload();
  await page.getByRole('button', { name: 'Pin Matilda', exact: true }).click();
  const face = page.getByRole('region', { name: 'Pinned Matilda' });
  await face.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda' });
  const toggle = mini.getByRole('switch', { name: 'Zen mode' });
  const inbox = mini.getByRole('region', { name: 'Zen inbox' });
  const replies = inbox.getByRole('button', { name: '1 chat with new replies' });
  const composer = mini.getByRole('textbox', { name: 'Message Matilda' });
  await replies.click();
  await inbox.getByText('Weekly summary').waitFor();
  await inbox.getByText('Proof review').waitFor();
  await composer.fill('Keep this draft.');
  await toggle.click();
  await replies.waitFor({ state: 'hidden' });
  assert.equal(await inbox.getByText('Weekly summary').count(), 0);
  assert.equal(await composer.inputValue(), 'Keep this draft.');
  await composer.fill('');
  const checkLayout = async (state: string) => {
    const layout = await mini.evaluate((dialog: HTMLElement) => {
      const rect = (selector: string) => {
        const element = document.querySelector(selector);
        if (!element) throw Error(`Missing ${selector}`);
        return element.getBoundingClientRect();
      };
      const panel = rect('.matilda-mini-popup'), avatar = rect('.matilda-face');
      const header = rect('.matilda-mini-bar'), heading = rect('[aria-label="Zen inbox"] p');
      const digest = rect('[aria-label="Zen inbox"]'), composer = rect('.matilda-mini-composer');
      const last = dialog.querySelector('[aria-label="Zen inbox"] button:last-child');
      const controls = [...dialog.querySelectorAll('.matilda-mini-bar > button, .matilda-mini-composer button, [aria-label="Zen inbox"] button')]
        .map(button => button.getBoundingClientRect());
      return {
        aligned: header.left === heading.left && heading.left === composer.left && header.right === composer.right,
        inset: Math.min(header.left - panel.left, panel.right - header.right, header.top - panel.top),
        above: heading.top - header.bottom,
        below: digest.bottom - (last?.getBoundingClientRect().bottom ?? heading.bottom),
        afterDivider: composer.top - digest.bottom,
        clearance: Math.max(avatar.top - panel.bottom, panel.top - avatar.bottom, avatar.left - panel.right, panel.left - avatar.right),
        smallest: Math.min(...controls.map(button => Math.min(button.width, button.height))),
        fits: panel.left >= 0 && panel.right <= innerWidth && panel.top >= rect('.title-bar').bottom &&
          panel.bottom <= innerHeight && composer.bottom <= panel.bottom && dialog.scrollWidth <= dialog.clientWidth,
      };
    });
    const details = JSON.stringify({ state, ...layout });
    assert.ok(layout.aligned && layout.inset >= 12 && layout.clearance >= 12, details);
    assert.ok(layout.above >= 12 && layout.below >= 12 && layout.afterDivider >= 8, details);
    assert.ok(layout.smallest >= 28 && layout.fits, details);
    if (process.env.ELPIS_REVIEW_SHOTS) await page.screenshot({ path: path.join(process.env.ELPIS_REVIEW_SHOTS, `matilda-zen-${state}.png`) });
  };
  await inbox.getByText('Needs input').waitFor();
  await checkLayout('decision');
  await page.setViewportSize({ width: 320, height: 360 });
  await page.waitForFunction(() => (document.querySelector('.matilda-mini-popup')?.getBoundingClientRect().right ?? Infinity) <= innerWidth);
  await checkLayout('small');
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.reload();
  await face.getByRole('button', { name: 'Chat with Matilda' }).click();
  await inbox.getByText('Proof review').waitFor();
  // Starting Matilda's chat refreshes the thread list. Its snapshot must agree with the live event.
  waiting.status = { type: 'idle', activeFlags: [] };
  f.emitter.emit('event', { type: 'message', data: { method: 'thread/status/changed', params: { threadId: waiting.id, status: waiting.status } } });
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');
  assert.equal(await replies.count(), 0);
  await inbox.waitFor({ state: 'hidden' });
  await composer.fill('Can we still chat?');
  await mini.getByRole('button', { name: 'Send to Matilda' }).click();
  const answer = mini.getByRole('log', { name: 'Matilda conversation' }).getByText('I am here with you.', { exact: true });
  await answer.waitFor();
  if (process.env.ELPIS_REVIEW_SHOTS) await page.screenshot({ path: path.join(process.env.ELPIS_REVIEW_SHOTS, 'matilda-zen-quiet.png') });
  await toggle.click();
  await replies.click();
  await inbox.getByText('Weekly summary').waitFor();
  assert.equal(await inbox.getByText('Proof review').count(), 0);
  await answer.waitFor();
  assert.deepEqual(f.errors, []);
});

test('Matilda opens the exact decision chat and keeps the unsent follow-up private', async (t: import('node:test').TestContext) => {
  const f = await loveSpotFixture({});
  t.after(() => f.close());
  const { page } = f;
  const decision = {
    id: 'decision-source', name: 'بازبینی Release', preview: 'private review prompt',
    status: { type: 'active', activeFlags: ['waitingOnUserInput'] },
  };
  f.chats.push({ id: 'same-name', name: decision.name }, decision);
  await page.reload();
  await page.getByRole('button', { name: 'Pin Matilda', exact: true }).click();
  const open = page.getByRole('region', { name: 'Pinned Matilda' }).getByRole('button', { name: 'Chat with Matilda' });
  await open.click();
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda' });
  const draft = mini.getByRole('textbox', { name: 'Message Matilda' });
  await page.evaluate(() => {
    const store = window.elpisDesktop?.storage ?? sessionStorage;
    store.setItem('elpis-draft-v1:decision-source', 'Unsent source draft');
  });
  await draft.fill('Keep this in the pin.');
  const source = mini.getByRole('button', { name: /Open source chat.*بازبینی Release.*Needs input/ });
  await source.waitFor();
  assert.doesNotMatch(await mini.innerText(), /private review prompt/);
  await source.press('Enter');
  await mini.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => localStorage.getItem('elpis-last-chat') === 'decision-source');
  await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Elpis"]')?.value === 'Unsent source draft');
  await open.click();
  await draft.waitFor();
  assert.equal(await draft.inputValue(), 'Keep this in the pin.');
  assert.equal(f.turns.length, 0);
  assert.deepEqual(f.errors, []);
});

test('Matilda keeps one local blocker per source and opens the owner without sending anything', async (t: import('node:test').TestContext) => {
  const f = await loveSpotFixture({
    configureClient(client: import('./love-spot-test-types.mts').LoveSpotClient) {
      Object.assign(client, { workflowHistory: async () => ({ data: [{
        id: 'run', rootThreadId: 'source', status: 'running', chatHosted: true, tasks: [
          { id: 'a', title: 'Build', status: 'failed', assignedThreadId: 'worker',
            failureReason: 'private log', routing: { attempts: [{ reason: 'private response' }] }, evidence: ['private screenshot'] },
          { id: 'b', status: 'blocked', dependsOn: ['a'] },
          { id: 'c', status: 'blocked', dependsOn: ['a'] },
        ],
      }] }) });
    },
  });
  t.after(() => f.close());
  const { page } = f;
  f.chats.push({ id: 'source', name: 'Release' }, { id: 'worker', name: 'Build owner' });
  await page.reload();
  await page.getByRole('button', { name: 'Pin Matilda', exact: true }).click();
  await page.getByRole('region', { name: 'Pinned Matilda' }).getByRole('button', { name: 'Chat with Matilda' }).click();
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda' });
  const inbox = mini.getByRole('region', { name: 'Zen inbox' });
  await mini.getByRole('switch', { name: 'Zen mode' }).click();
  const owner = inbox.getByRole('button', { name: /Build owner/ });
  await owner.waitFor();
  assert.match(await owner.innerText(), /1 attempt · 1 evidence item/);
  const goal = (status: string) => f.emitter.emit('event', { type: 'message', data: {
    method: 'thread/goal/updated', params: { threadId: 'source', goal: { status, objective: 'private objective' } },
  } });
  goal('blocked');
  goal('blocked');
  await inbox.getByText('Goal blocked', { exact: true }).waitFor();
  assert.equal(await inbox.getByRole('button').count(), 2);
  assert.doesNotMatch(await mini.innerText(), /private/);
  if (process.env.ELPIS_REVIEW_SHOTS) await page.screenshot({ path: path.join(process.env.ELPIS_REVIEW_SHOTS, 'matilda-blockers.png') });
  await inbox.getByRole('button', { name: /Release.*Goal blocked/ }).click();
  await mini.waitFor({ state: 'hidden' });
  goal('blocked');
  await page.getByRole('region', { name: 'Pinned Matilda' }).getByRole('button', { name: 'Chat with Matilda' }).click();
  await inbox.getByText('Blocked work · 2').waitFor();
  if (process.env.ELPIS_REVIEW_SHOTS) await page.screenshot({ path: path.join(process.env.ELPIS_REVIEW_SHOTS, 'matilda-seen.png') });
  assert.equal(await inbox.getByText(/Needs your attention/).count(), 0);
  goal('active');
  await inbox.getByText('Goal blocked', { exact: true }).waitFor({ state: 'hidden' });
  goal('blocked');
  await inbox.getByText('Needs your attention · 1').waitFor();
  goal('active');
  await inbox.getByText('Goal blocked', { exact: true }).waitFor({ state: 'hidden' });
  await owner.click();
  await mini.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => localStorage.getItem('elpis-last-chat') === 'worker');
  assert.equal(f.turns.length, 0);
  assert.deepEqual(f.errors, []);
});

test('Zen keeps the chat resizable and the draft intact without offering full screen', async (t: import('node:test').TestContext) => {
  const f = await loveSpotFixture({ reply: 'Ready' });
  t.after(() => f.close());
  const { page } = f;
  await page.getByRole('button', { name: 'Pin Matilda', exact: true }).click();
  const pin = page.getByRole('region', { name: 'Pinned Matilda' });
  await pin.getByRole('button', { name: 'Chat with Matilda' }).click();
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda' });
  const toggle = mini.getByRole('switch', { name: 'Zen mode' });
  const input = mini.getByRole('textbox', { name: 'Message Matilda' });
  await input.fill('Still typing');
  for (const expected of ['true', 'false']) {
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-checked'), expected);
    assert.equal(await mini.getByRole('button', { name: /full screen/i }).count(), 0);
    assert.equal(await input.inputValue(), 'Still typing');
    const grip = pin.getByRole('button', { name: 'Resize chat', exact: true });
    const panel = pin.locator('.matilda-mini-popup');
    const before = (await panel.boundingBox())!;
    await grip.press('ArrowLeft');
    assert.equal((await panel.boundingBox())!.width, before.width + 16);
    assert.equal(await input.inputValue(), 'Still typing');
  }
  assert.equal(f.turns.length, 0);
  assert.deepEqual(f.errors, []);
});
