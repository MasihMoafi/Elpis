// Pinning Matilda keeps her chat available even when replies on the board are off.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { FACE_DATA_URL } = require('../bridge/matilda-face.cts');

test('the pinned chat restores the latest exchange while board replies are off', { timeout: 60000 }, async (t: import('node:test').TestContext) => {
  let pinned = false, settings = { replies: false, model: null, provider: null };
  const old = { turnId: 'old', item: { id: 'old-q', type: 'userMessage', content: [{ type: 'text', text: 'An old question' }] } };
  const oldReply = { turnId: 'old', item: { id: 'old-a', type: 'agentMessage', text: 'An old answer.' } };
  let entries = [old, oldReply];
  const f = await fixture({ width: 1000, height: 800, routes: {
    '/api/love-spot/companion': (body: { action?: string } | null) => {
      if (body?.action === 'pin') pinned = true;
      if (body?.action === 'unpin') pinned = false;
      return { pinned, face: FACE_DATA_URL, threadId: 'chat-a', favorite: null, music: null, reason: '' };
    },
    '/api/love-spot/matilda': (body: Partial<typeof settings> | null) => { if (body) settings = { ...settings, ...body }; return body ? { matilda: settings } : settings; },
    '/api/love-spot/talk': (body: { text: string } | null) => {
      if (body) entries = [...entries, { turnId: 'new', item: { id: 'new-q', type: 'userMessage', content: [{ type: 'text', text: body.text }] } }, { turnId: 'new', item: { id: 'new-a', type: 'agentMessage', text: 'Here now.' } }];
      return { entries, busy: false };
    },
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  const page = f.page;
  await page.getByRole('button', { name: 'Pin Matilda', exact: true }).click();
  const presence = page.getByRole('region', { name: 'Pinned Matilda', exact: true }); await presence.waitFor();
  assert.equal(settings.replies, false, 'pinning leaves her board on/off alone');

  await presence.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda', exact: true }); await mini.waitFor();
  const field = mini.getByRole('textbox', { name: 'Message Matilda', exact: true });
  assert.equal(await field.isEnabled(), true, 'her message field works once pinned');
  const history = mini.getByRole('button', { name: 'Show earlier messages', exact: true });
  await mini.getByText('An old answer.', { exact: true }).waitFor();
  assert.equal(await mini.getByText('An old question', { exact: true }).count(), 1);
  assert.equal(await history.count(), 0, 'the only available exchange is already visible');
  await field.fill('Hello'); await mini.getByRole('button', { name: 'Send to Matilda', exact: true }).click();
  await mini.getByText('Here now.', { exact: true }).waitFor();
  assert.equal(f.posts.filter((post: { path: string }) => post.path === '/api/love-spot/talk').at(-1).body.pinned, true, 'sent as her pinned chat, which works while she is off');
  assert.equal(await mini.getByText('An old answer.', { exact: true }).count(), 0, 'what is said now shows; earlier stays hidden');
  await history.click();
  await mini.getByText('An old question', { exact: true }).waitFor();
  assert.equal(await mini.getByRole('button', { name: 'Hide earlier messages', exact: true }).getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape'); await mini.waitFor({ state: 'hidden' });
  await presence.getByRole('button', { name: 'Chat with Matilda', exact: true }).click(); await mini.waitFor();
  await mini.getByText('Here now.', { exact: true }).waitFor();
  assert.equal(await mini.getByText('An old question', { exact: true }).count(), 0, 'history closes on reopening');
  await page.keyboard.press('Escape'); await mini.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Unpin Matilda', exact: true }).click();
  await page.getByRole('button', { name: 'Pin Matilda', exact: true }).waitFor();
  assert.deepEqual(f.errors, []);
});

test('small chat dictates into the draft and remembers whether to speak new replies', { timeout: 60000 }, async (t: import('node:test').TestContext) => {
  let pinned = false, turn = 0, busy = false;
  let entries: { turnId: string; item: object }[] = [];
  const voiced: string[] = [];
  let muted = false;
  const voice = () => ({ muted, available: false, enabled: false });
  const f = await fixture({ routes: {
    '/api/love-spot/voice/settings': (body: { enabled: boolean } | null) => {
      if (body) muted = !body.enabled;
      return voice();
    },
    '/api/love-spot/companion': (body: { action?: string } | null) => {
      if (body?.action === 'pin') pinned = true;
      return { pinned, face: FACE_DATA_URL, threadId: 'chat-a', favorite: null, music: null, reason: '' };
    },
    '/api/love-spot/talk': (body: { text: string } | null) => {
      if (body) { turn++; busy = turn === 1; entries = [...entries, { turnId: String(turn), item: { id: `q${turn}`, type: 'userMessage', content: [{ type: 'text', text: body.text }] } }, { turnId: String(turn), item: { id: `a${turn}`, type: 'agentMessage', text: turn === 1 ? '**Hello** there.' : 'Voice is off.' } }]; }
      return { entries, busy, voice: voice() };
    },
  } });
  t.after(() => f.close());
  await f.page.addInitScript(() => {
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } });
    Object.defineProperty(window, 'MediaRecorder', { value: class {
      static isTypeSupported() { return true; }
      state = 'inactive'; ondataavailable?: (event: { data: Blob }) => void; onstop?: () => void;
      start() { this.state = 'recording'; }
      stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['audio']) }); this.onstop?.(); }
    } });
    Object.defineProperty(window, 'Audio', { value: class {
      onended: (() => void) | null = null; onerror: (() => void) | null = null; src = '';
      play() { document.body.dataset.matildaPlaying = 'yes'; return Promise.resolve(); }
      pause() { document.body.dataset.matildaPaused = 'yes'; }
      removeAttribute() {}
    } });
  });
  await f.page.route('**/api/tools/transcription?*', (route: { request(): { method(): string }; fulfill(options: object): Promise<unknown> }) => route.fulfill({ json: route.request().method() === 'POST' ? { text: 'Dictated words' } : { available: true, backend: 'fixture', label: 'test' } }));
  await f.page.route('**/api/read-aloud', (route: { request(): { method(): string; postData(): string }; fulfill(options: object): Promise<unknown> }) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { available: true } });
    voiced.push(JSON.parse(route.request().postData()).text);
    return route.fulfill({ contentType: 'audio/wav', body: 'audio' });
  });
  await f.page.reload(); await f.page.locator('.startup-splash').waitFor({ state: 'detached' });
  await f.page.getByRole('button', { name: 'Pin Matilda', exact: true }).click();
  await f.page.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
  const mini = f.page.getByRole('dialog', { name: 'Small chat with Matilda' });
  const field = mini.getByRole('textbox', { name: 'Message Matilda' });
  await f.page.waitForFunction(() => document.querySelector('[aria-label="Dictate message"]')?.getAttribute('title')?.includes('Dictate with test'));
  await mini.getByRole('button', { name: 'Dictate message' }).click();
  await mini.getByRole('button', { name: 'Stop recording and transcribe' }).click();
  await f.page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Matilda"]')?.value === 'Dictated words');
  await mini.getByRole('button', { name: 'Send to Matilda' }).click();
  await f.page.waitForFunction(() => document.body.dataset.matildaPlaying === 'yes');
  assert.deepEqual(voiced, ['Hello there.']);
  await mini.getByText('Matilda is replying…').waitFor();
  await field.fill('Another message');
  assert.equal(await f.page.locator('body').getAttribute('data-matilda-paused'), 'yes');
  busy = false;
  entries = [...entries.slice(0, -1), { turnId: '1', item: { id: 'a1', type: 'agentMessage', text: 'Hello there. The rest stays silent.' } }];
  f.emitLoveTalk({ entries, busy });
  await mini.getByText('Hello there. The rest stays silent.', { exact: true }).waitFor();
  await mini.getByRole('button', { name: "Speak Matilda's replies" }).click();
  await mini.getByRole('button', { name: 'Send to Matilda' }).click();
  await mini.getByText('Voice is off.', { exact: true }).waitFor();
  assert.deepEqual(voiced, ['Hello there.']);
  await f.page.keyboard.press('Escape');
  await f.page.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
  const toggle = mini.getByRole('button', { name: "Speak Matilda's replies" });
  await mini.locator('button[aria-pressed="false"]:enabled[aria-label^="Speak Matilda"]').waitFor();
  assert.equal(muted, true, 'the bridge owns the mute even without a live voice connection');
  muted = false;
  f.emitLove({ type: 'matilda', voice: voice() });
  await mini.locator('button[aria-pressed="true"][aria-label^="Speak Matilda"]').waitFor();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(voiced, ['Hello there.'], 'another window unmuting never replays history');
});

for (const muted of [false, true]) test(
  `opening the pin mid-reply while speech loads respects saved ${muted ? 'mute' : 'playback'}`,
  { timeout: 60000 }, async (t: import('node:test').TestContext) => {
  const snapshot = (text: string, busy: boolean) => ({ busy, entries: [
    { turnId: 'old', item: { id: 'old-answer', type: 'agentMessage', text: 'A finished exchange.' } },
    { turnId: 'live', item: { id: 'answer', type: 'agentMessage', text } },
  ] });
  const first = 'An early sentence.';
  const f = await fixture({ routes: {
    '/api/love-spot/companion': () => ({ pinned: true, face: FACE_DATA_URL, threadId: 'chat-a', reason: '' }),
    '/api/love-spot/talk': () => snapshot(first, true),
  } });
  const page = f.page;
  const settings = Promise.withResolvers<void>(), reader = Promise.withResolvers<void>();
  t.after(async () => { settings.resolve(); reader.resolve(); await f.close(); });
  const spoken: string[] = [];
  await page.route('**/api/love-spot/voice/settings', async (route: import('playwright-core').Route) => {
    await settings.promise;
    const enabled = route.request().method() === 'POST' ? route.request().postDataJSON().enabled : undefined;
    await route.fulfill({ json: { muted: enabled === undefined ? muted : !enabled, enabled: false } });
  });
  await page.route('**/api/read-aloud', async (route: import('playwright-core').Route) => {
    if (route.request().method() === 'GET') {
      await reader.promise;
      return route.fulfill({ json: { available: true } });
    }
    spoken.push(route.request().postDataJSON().text);
    await route.fulfill({ contentType: 'audio/wav', body: 'audio' });
  });
  await page.addInitScript(() => {
    Object.defineProperty(window, 'Audio', { value: class {
      onended?: () => void;
      async play() {
        document.body.dataset.played = String(Number(document.body.dataset.played || 0) + 1);
        this.onended?.();
      }
      pause() {}
      removeAttribute() {}
    } });
  });
  const listening = page.waitForResponse('**/api/love-spot/talk/events');
  await page.reload();
  await page.locator('.startup-splash').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda' });
  const toggle = mini.getByRole('button', { name: "Speak Matilda's replies" });
  await mini.getByText(first, { exact: true }).waitFor();
  assert.equal(await toggle.isDisabled(), true);
  settings.resolve();
  await mini.locator(`button[aria-label^="Speak Matilda"]:enabled[aria-pressed="${!muted}"]`).waitFor();
  assert.deepEqual(spoken, []);
  reader.resolve();
  if (muted) {
    await toggle.click();
    await mini.locator('button[aria-label^="Speak Matilda"]:enabled[aria-pressed="true"]').waitFor();
  } else {
    await page.locator('body[data-played="1"]').waitFor();
    assert.deepEqual(spoken, [first], 'the first sentence plays before the turn finishes');
  }
  await listening;
  const last = 'One more sentence.';
  f.emitLoveTalk(snapshot(`${first} ${last}`, false));
  await mini.getByText(`${first} ${last}`, { exact: true }).waitFor();
  await page.locator(`body[data-played="${muted ? 1 : 2}"]`).waitFor();
  assert.deepEqual(spoken, muted ? [last] : [first, last]);
  assert.deepEqual(f.errors, []);
});

test('pinned chat accepts text and images during a reply', async (t: import('node:test').TestContext) => {
  const f = await fixture({ routes: {
    '/api/love-spot/companion': () => ({ pinned: true, face: FACE_DATA_URL, threadId: 'chat-a', favorite: null, music: null, reason: '' }),
    '/api/love-spot/talk': () => ({ busy: true, entries: [] }),
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  const page = f.page;
  page.setDefaultTimeout(6000);
  await page.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda' });
  await mini.getByText('Matilda is replying…').waitFor();
  const field = mini.getByRole('textbox');
  const send = mini.getByRole('button', { name: 'Send to Matilda' });
  const post = () => page.waitForRequest((req: import('playwright-core').Request) =>
    req.url().endsWith('/api/love-spot/talk') && req.method() === 'POST');
  await field.fill('Change direction');
  assert.equal(await send.isEnabled(), true);
  const first = post();
  await field.press('Enter');
  assert.equal((await first).postDataJSON().text, 'Change direction');
  await field.evaluate((element: HTMLElement) => {
    const transfer = new DataTransfer();
    const canvas = document.createElement('canvas');
    const data = atob(canvas.toDataURL().split(',')[1]!);
    transfer.items.add(new File([Uint8Array.from(data, c => c.charCodeAt(0))], 'paste.png', { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  });
  await mini.getByRole('img', { name: 'paste.png' }).waitFor();
  const second = post();
  await send.click();
  const body = (await second).postDataJSON();
  assert.equal(body.text, '');
  assert.match(body.attachments[0].dataUrl, /^data:image\/png;base64,/);
  await mini.getByRole('img', { name: 'paste.png' }).waitFor({ state: 'detached' });
  assert.equal(await send.isDisabled(), true);
});
