// Pinning Matilda keeps her chat available even when replies on the board are off.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chooseOption, controlValue } = require('./controls.cts');
const { fixture, PNG } = require('./parity-fixture.cts');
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
  await presence.getByRole('button', { name: 'Chat with Matilda', exact: true }).hover();
  await page.getByRole('button', { name: 'Unpin Matilda', exact: true }).click();
  await page.getByRole('button', { name: 'Pin Matilda', exact: true }).waitFor();
  assert.deepEqual(f.errors, []);
});

function installMicrophone() {
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } });
  Object.defineProperty(window, 'MediaRecorder', { value: class {
    static isTypeSupported() { return true; }
    state = 'inactive'; ondataavailable?: (event: { data: Blob }) => void; onstop?: () => void;
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['audio']) }); this.onstop?.(); }
  } });
}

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
  await f.page.addInitScript(installMicrophone);
  await f.page.addInitScript(() => {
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

function installPlayback() {
  Object.defineProperty(window, 'Audio', { value: class {
    onended?: () => void;
    async play() {
      document.body.dataset.played = String(Number(document.body.dataset.played || 0) + 1);
      this.onended?.();
    }
    pause() {}
    removeAttribute() {}
  } });
}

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
  const spoken: string[] = [], speakers: (string | undefined)[] = [];
  await page.route('**/api/love-spot/voice/settings', async (route: import('playwright-core').Route) => {
    await settings.promise;
    const enabled = route.request().method() === 'POST' ? route.request().postDataJSON().enabled : undefined;
    await route.fulfill({ json: { muted: enabled === undefined ? muted : !enabled, enabled: false } });
  });
  await page.route('**/api/read-aloud', async (route: import('playwright-core').Route) => {
    if (route.request().method() === 'GET') {
      await reader.promise;
      return route.fulfill({ json: { available: true, pinVoiceChoice: true, chatReader: 'juniper' } });
    }
    spoken.push(route.request().postDataJSON().text);
    speakers.push(route.request().postDataJSON().speaker);
    await route.fulfill({ contentType: 'audio/wav', body: 'audio' });
  });
  await page.addInitScript(installPlayback);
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
    const picker = mini.getByRole('combobox', { name: 'Pinned voice' });
    assert.equal(await controlValue(picker), 'matilda');
    await chooseOption(picker, { label: 'ChatGPT' });
    assert.equal(await controlValue(picker), 'default', 'selecting the portaled option keeps the chat open');
  }
  await listening;
  const last = 'One more sentence.';
  f.emitLoveTalk(snapshot(`${first} ${last}`, false));
  await mini.getByText(`${first} ${last}`, { exact: true }).waitFor();
  await page.locator(`body[data-played="${muted ? 1 : 2}"]`).waitFor();
  assert.deepEqual(spoken, muted ? [last] : [first, last]);
  assert.deepEqual(speakers, muted ? ['matilda'] : ['matilda', undefined], 'a changed reader takes only the remaining words');
  assert.deepEqual(f.errors, []);
});

for (const width of [320, 1000]) test(`pinned dictation leaves room to write and retry at ${width}px`,
  { timeout: 60000 }, async (t: import('node:test').TestContext) => {
  const f = await fixture({ width: 1000, height: 800, storage: {
    'elpis-preferences-v1': JSON.stringify({ interfaceFont: 'serif', chatFont: 'serif', interfaceSize: 'l', transcriptSize: 'l' }),
  }, routes: {
    '/api/love-spot/companion': () => ({ pinned: true, face: FACE_DATA_URL, threadId: 'chat-a', reason: '' }),
    '/api/love-spot/talk': () => ({ busy: false, entries: [] }),
  } });
  const page: import('playwright-core').Page = f.page;
  const fail = Promise.withResolvers<void>();
  t.after(async () => { fail.resolve(); await f.close(); });
  await page.evaluate(installMicrophone);
  let attempts = 0;
  const error = 'Transcription failed. Check your connection and try recording again.';
  await page.route('**/api/tools/transcription?*', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { available: true, backend: 'fixture', label: 'test' } });
    if (++attempts === 1) {
      await fail.promise;
      return route.fulfill({ status: 503, json: { error } });
    }
    await route.fulfill({ json: { text: 'New words.' } });
  });
  await page.setViewportSize({ width, height: 800 });
  await page.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda' });
  const field = mini.getByRole('textbox', { name: 'Message Matilda' });
  const start = mini.getByRole('button', { name: 'Dictate message' });
  const stop = mini.getByRole('button', { name: 'Stop recording and transcribe' });
  const cancel = mini.getByRole('button', { name: 'Cancel dictation' });
  const transcribing = mini.getByRole('button', { name: 'Transcribing', exact: true });
  const dismiss = mini.getByRole('button', { name: 'Dismiss dictation error' });
  const failure = mini.getByRole('status').getByText('Couldn’t transcribe. Try again.', { exact: true });
  const send = mini.getByRole('button', { name: 'Send to Matilda' });
  const checkSwitch = async (disabled: boolean) => {
    await page.getByRole('button', { name: 'Chat with Matilda', exact: true }).click({ button: 'right' });
    const item = page.getByRole('menuitem', { name: 'Open Outreach', exact: true, disabled });
    await item.waitFor();
    await page.keyboard.press('Escape');
    await item.waitFor({ state: 'hidden' });
    assert.ok(await mini.isVisible());
  };
  const timer = mini.getByRole('status').filter({ hasText: /^Recording \d+:\d{2}$/ });
  await mini.locator('button[title^="Dictate with test"]').waitFor();
  await page.evaluate(async () => { await document.fonts.ready; });
  const idle = await field.evaluate(input => input.getBoundingClientRect().width);
  const checkLayout = async (label: import('playwright-core').Locator) => {
    await label.waitFor();
    const layout = await label.evaluate(status => {
      const dialog = status.closest('[role="dialog"]')!;
      const field = dialog.querySelector('textarea')!;
      const text = field.getBoundingClientRect(), row = status.getBoundingClientRect();
      const style = getComputedStyle(field);
      const line = parseFloat(style.lineHeight) + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      const controls = [...dialog.querySelectorAll('form button')].map(button => button.getBoundingClientRect());
      const fits = (box: DOMRect) => box.width > 0 && box.left >= -1 && box.right <= innerWidth + 1 && box.top >= 0 && box.bottom <= innerHeight;
      return {
        width: text.width, font: style.fontFamily, size: style.fontSize,
        singleLine: !!field.value || field.scrollHeight <= Math.max(line, parseFloat(style.minHeight)) + 1,
        separate: row.top >= text.bottom - 1 && controls.every(button =>
          button.bottom <= row.top + 1 || button.top >= row.bottom - 1 || button.left >= row.right - 1 || button.right <= row.left + 1),
        fits: [text, row, ...controls].every(fits) && status.scrollWidth <= status.clientWidth + 1 && status.scrollHeight <= status.clientHeight + 1,
      };
    });
    assert.match(layout.font, /, serif$/);
    assert.equal(layout.size, '14.625px', 'the compact field follows the small text scale at large interface size');
    assert.ok(layout.width >= idle - 1 && layout.singleLine && layout.separate && layout.fits, JSON.stringify({ idle, layout }));
  };
  await start.click();
  await checkLayout(timer);
  await checkSwitch(true);
  if (process.env.ELPIS_SHOTS) await page.screenshot({ path: `${process.env.ELPIS_SHOTS}/matilda-recording-empty-${width}.png` });
  assert.ok(await send.isDisabled());
  await cancel.click();
  await checkSwitch(false);
  const draft = 'Keep the original message and its attached picture. '.repeat(8).trim();
  await field.fill(draft);
  await mini.getByLabel('Choose images').setInputFiles({ name: 'drawing.png', mimeType: 'image/png', buffer: PNG });
  const image = mini.getByRole('img', { name: 'drawing.png' });
  await image.waitFor();
  assert.ok(await send.isEnabled());
  await start.click();
  await checkLayout(timer);
  if (process.env.ELPIS_SHOTS) await page.screenshot({ path: `${process.env.ELPIS_SHOTS}/matilda-recording-${width}.png` });
  await stop.click();
  await transcribing.waitFor();
  assert.ok(await transcribing.isEnabled());
  assert.equal(await transcribing.getAttribute('aria-description'), 'Cancel dictation');
  assert.ok(await send.isDisabled());
  assert.equal(await mini.getByText('Transcribing…', { exact: true }).isVisible(), false);
  if (process.env.ELPIS_SHOTS) await page.screenshot({ path: `${process.env.ELPIS_SHOTS}/matilda-transcribing-${width}.png` });
  await checkSwitch(true);
  fail.resolve();
  await checkLayout(failure);
  assert.equal(await mini.getByText(error, { exact: true }).isVisible(), false);
  await checkSwitch(false);
  assert.ok(await send.isEnabled());
  if (process.env.ELPIS_SHOTS) await page.screenshot({ path: `${process.env.ELPIS_SHOTS}/matilda-dictation-error-${width}.png` });
  assert.equal(await field.inputValue(), draft);
  assert.ok(await image.isVisible());
  await dismiss.click();
  await dismiss.waitFor({ state: 'hidden' });
  await failure.waitFor({ state: 'hidden' });
  assert.equal(await field.inputValue(), draft);
  assert.ok(await image.isVisible());
  await field.press('Control+End');
  await start.click();
  await checkLayout(timer);
  await stop.click();
  await page.waitForFunction(value => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Matilda"]')?.value === value, draft + ' New words.');
  assert.ok(await image.isVisible());
  await checkSwitch(false);
  assert.equal(attempts, 2);
  assert.equal(f.posts.some((post: { path: string }) => post.path === '/api/love-spot/talk'), false);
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
  const insets = await mini.locator('.matilda-mini-composer').evaluate((form: HTMLElement) => {
    const box = form.getBoundingClientRect();
    const text = form.querySelector('textarea')!.getBoundingClientRect();
    const chip = form.querySelector('[data-slot="attachment-chip"]')!.getBoundingClientRect();
    return [chip.left - box.left - form.clientLeft, chip.top - box.top - form.clientTop,
      Math.abs(chip.left - text.left), text.top - chip.bottom].map(Math.round);
  });
  const editor = await page.locator('.composer').evaluate((box: HTMLElement) => {
    const style = getComputedStyle(box);
    return [parseFloat(style.paddingLeft), parseFloat(style.paddingTop)];
  });
  assert.deepEqual(insets, [...editor, 0, 16], 'the pinned composer shares the editor inset and image gap');
  const second = post();
  await send.click();
  const body = (await second).postDataJSON();
  assert.equal(body.text, '');
  assert.match(body.attachments[0].dataUrl, /^data:image\/png;base64,/);
  await mini.getByRole('img', { name: 'paste.png' }).waitFor({ state: 'detached' });
  assert.equal(await send.isDisabled(), true);
});

function profileControls(page: import('playwright-core').Page) {
  const open = async (name: 'Matilda' | 'Outreach') => {
    await page.getByRole('button', { name: /^Chat with (Matilda|Outreach)$/ }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Open ' + name, exact: true }).click();
  };
  return {
    open,
    home: page.getByRole('dialog', { name: 'Small chat with Matilda' }),
    away: page.getByRole('dialog', { name: 'Small chat with Outreach' }),
  };
}

const legacyPin = () => ({ pinned: true, face: FACE_DATA_URL, threadId: 'chat-a', favorite: null, music: null, reason: '' });

test('a legacy pin opens BB and keeps separate histories, pictures and drafts when switching assistants', async (t: import('node:test').TestContext) => {
  const f = await fixture({ storage: { 'elpis-matilda-read-notices': 'notice-board' }, routes: {
    '/api/love-spot/companion': legacyPin,
    '/api/love-spot/talk': (_body: unknown, url: URL) => {
      const outreach = url.search === '?profile=outreach';
      const answer = (id: string, text: string) => ({ turnId: id, item: { id, type: 'agentMessage', text } });
      return { busy: false, entries: outreach
        ? [answer('notice-board', 'Board reminder.'), answer('old', 'Earlier outreach.'), answer('new', 'Latest outreach.')]
        : [answer('notice-board', 'Board reminder.'), answer('old', 'Earlier reflection.'), answer('new', 'Latest reflection.')] };
    },
  } });
  t.after(() => f.close());
  const page: import('playwright-core').Page = f.page;
  const { open, home, away } = profileControls(page);
  await page.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
  await home.getByText('Latest reflection.', { exact: true }).waitFor();
  assert.equal(await home.getByRole('img', { name: 'Matilda wearing sunglasses' }).count(), 0);
  assert.equal(await home.getByRole('group', { name: 'Assistant' }).count(), 0);
  assert.equal(await home.getByRole('button', { name: /^(BB|Outreach)$/ }).count(), 0);
  assert.equal(await home.getByRole('tab').count(), 0);
  await home.getByRole('button', { name: 'Show earlier messages' }).click();
  await home.getByText('Board reminder.').waitFor();
  await home.getByText('Earlier reflection.').waitFor();
  const personal = home.getByRole('textbox', { name: 'Message Matilda' });
  const work = away.getByRole('textbox', { name: 'Message Outreach' });
  await personal.fill('My unfinished reflection');
  await home.getByLabel('Choose images').setInputFiles({ name: 'personal.png', mimeType: 'image/png', buffer: PNG });
  const picture = home.getByRole('img', { name: 'personal.png' });
  await picture.waitFor();
  await open('Outreach');
  await away.getByText('Latest outreach.').waitFor();
  assert.equal(await away.getByRole('button', { name: /^(BB|Outreach)$/ }).count(), 0);
  assert.equal(await away.getByRole('tab').count(), 0);
  await page.getByRole('button', { name: 'Chat with Outreach' }).locator('.matilda-outreach-face').waitFor();
  assert.equal(await away.getByRole('log').getByRole('img').count(), 0);
  assert.equal(await home.count(), 0);
  assert.equal(await work.inputValue(), '');
  assert.equal(await away.getByRole('img', { name: 'personal.png' }).count(), 0);
  await away.getByRole('button', { name: 'Show earlier messages' }).click();
  await away.getByText('Earlier outreach.').waitFor();
  assert.doesNotMatch(await away.innerText(), /reflection|Board reminder/);
  await work.fill('An unfinished introduction');
  await open('Matilda');
  await picture.waitFor();
  assert.equal(await personal.inputValue(), 'My unfinished reflection');
  assert.doesNotMatch(await home.innerText(), /Earlier outreach|Latest outreach/);
  await open('Outreach');
  assert.equal(await work.inputValue(), 'An unfinished introduction');
  await page.evaluate(() => sessionStorage.setItem('elpis-matilda-profile', 'outreach'));
  await page.reload();
  await page.locator('.startup-splash').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
  assert.equal(await personal.inputValue(), 'My unfinished reflection');
  await open('Outreach');
  await away.getByText('Latest outreach.').waitFor();
  assert.equal(await work.inputValue(), 'An unfinished introduction');
  await page.keyboard.press('Escape');
  await away.waitFor({ state: 'hidden' });
  await open('Matilda');
  assert.equal(await personal.inputValue(), 'My unfinished reflection');
  assert.equal(f.posts.some((post: { path: string }) => post.path === '/api/love-spot/talk'), false);
  assert.deepEqual(f.errors, []);
});

test('a late BB send cannot replace or read over an Outreach conversation', { timeout: 60000 }, async (t: import('node:test').TestContext) => {
  const release = Promise.withResolvers<void>();
  const spoken: { text: string; speaker: string }[] = [];
  const sent: { query: string; text: string; persona?: string; portrait?: string }[] = [];
  const histories = new Map<string, { turnId: string; item: object }[]>();
  const f = await fixture({ storage: { 'elpis-matilda-persona': 'Private reflection instructions.', 'elpis-pin-reader': 'default' }, routes: {
    '/api/love-spot/companion': legacyPin,
    '/api/love-spot/voice/settings': () => ({ muted: false, enabled: false }),
    '/api/read-aloud': (body: { text: string; speaker: string } | null) => {
      if (!body) return { available: true, pinVoiceChoice: true, chatReader: 'juniper' };
      spoken.push(body);
      return { __asset: { mimeType: 'audio/wav', bytes: Buffer.from('audio') } };
    },
    '/api/love-spot/talk': async (body: { text: string } | null, url: URL) => {
      if (body) {
        sent.push({ query: url.search, ...body });
        if (!url.search) await release.promise;
        histories.set(url.search, [
          { turnId: 'same-turn', item: { id: 'question', type: 'userMessage', content: [{ type: 'text', text: body.text }] } },
          { turnId: 'same-turn', item: { id: 'answer', type: 'agentMessage', text: url.search ? 'Introduction ready.' : 'Reflection ready.' } },
        ]);
      }
      return { busy: false, entries: histories.get(url.search) ?? [] };
    },
  } });
  t.after(async () => { release.resolve(); await f.close(); });
  const page: import('playwright-core').Page = f.page;
  await page.evaluate(installPlayback);
  const { open, home, away } = profileControls(page);
  await page.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
  assert.equal(await controlValue(home.getByRole('combobox', { name: 'Pinned voice' })), 'default');
  await home.getByRole('textbox').fill('Review the reflection');
  const sentBB = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/api/love-spot/talk'));
  await home.getByRole('button', { name: 'Send to Matilda' }).click();
  await sentBB;
  const stream = page.waitForRequest(request => request.url().endsWith('/api/love-spot/talk/events?profile=outreach'));
  await open('Outreach');
  await stream;
  assert.equal(await controlValue(away.getByRole('combobox', { name: 'Pinned voice' })), 'matilda');
  await away.getByRole('textbox').fill('Review the introduction');
  await away.getByRole('button', { name: 'Send to Outreach' }).click();
  await away.getByText('Introduction ready.').waitFor();
  await page.locator('body[data-played="1"]').waitFor();
  const late = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/api/love-spot/talk'));
  release.resolve();
  await (await late).finished();
  await away.getByRole('textbox').fill('Next introduction');
  assert.equal(await away.getByText('Introduction ready.').count(), 1);
  assert.doesNotMatch(await away.innerText(), /reflection/i);
  assert.deepEqual(sent.map(({ query, text }) => [query, text]), [['', 'Review the reflection'], ['?profile=outreach', 'Review the introduction']]);
  assert.equal(sent[0]?.persona, 'Private reflection instructions.');
  assert.equal(sent[1]?.persona, undefined);
  assert.equal(sent[1]?.portrait, undefined);
  await open('Matilda');
  await home.getByText('Reflection ready.').waitFor();
  assert.doesNotMatch(await home.innerText(), /introduction/i);
  assert.deepEqual(spoken.map(({ text, speaker }) => [text, speaker]), [['Introduction ready.', 'matilda']]);
  assert.deepEqual(f.errors, []);
});

test('both pinned assistants keep the chat controls reachable with and without a sidebar', { timeout: 60000 }, async (t: import('node:test').TestContext) => {
  const f = await fixture({ width: 1200, height: 800, routes: {
    '/api/love-spot/companion': legacyPin,
    '/api/love-spot/talk': () => ({ busy: false, entries: [] }),
    '/api/love-spot/voice/settings': () => ({ muted: true, enabled: false }),
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  const page: import('playwright-core').Page = f.page;
  const { open, home, away } = profileControls(page);
  const pin = page.getByRole('region', { name: 'Pinned Matilda' });
  const picker = pin.getByRole('button', { name: 'Character', exact: true });
  const send = page.getByRole('button', { name: 'Send message', exact: true });
  await f.composer.fill('Unsent main chat draft');
  const checkClear = async (open: boolean) => {
    await send.click({ trial: true });
    const problems = await page.evaluate(open => {
      const visible = (el: Element) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
      const controls = [...document.querySelectorAll('.composer-controls, .composer-meta button')].filter(visible);
      const issues: string[] = [];
      if (!controls.some(el => el.matches('.composer-controls'))) issues.push('no main controls');
      if (!controls.some(el => el.matches('.composer-meta button'))) issues.push('no footer buttons');
      for (const selector of open ? ['.matilda-face', '.matilda-mini-popup'] : ['.matilda-face']) {
        const panel = document.querySelector(selector)!.getBoundingClientRect();
        if (panel.left < -1 || panel.right > innerWidth + 1 || panel.top < -1 || panel.bottom > innerHeight + 1) issues.push(selector + ' clipped');
        for (const element of controls) {
          const box = element.getBoundingClientRect();
          if (Math.min(box.right, panel.right) - Math.max(box.left, panel.left) > 0.5 &&
              Math.min(box.bottom, panel.bottom) - Math.max(box.top, panel.top) > 0.5)
            issues.push(selector + ' overlaps ' + (element.getAttribute('aria-label') || element.className));
        }
      }
      for (const button of document.querySelectorAll('.composer-controls button, .composer-meta button')) {
        if (!visible(button)) continue;
        const box = button.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        if (hit?.closest('.matilda-float')) issues.push('pin covers ' + button.getAttribute('aria-label'));
      }
      return issues;
    }, open);
    assert.deepEqual(problems, [], JSON.stringify({ viewport: page.viewportSize(), open, problems }));
  };
  await pin.waitFor();
  const restingPlace = await pin.boundingBox();
  assert.ok(restingPlace);
  // The sidebar can leave less room at 1000px than a collapsed layout has at 700px.
  for (const viewport of [{ width: 1000, height: 800 }, { width: 800, height: 720 },
    { width: 545, height: 436 }, { width: 360, height: 700 }]) {
    await page.setViewportSize(viewport);
    for (const [name, dialog] of [['Matilda', home], ['Outreach', away]] as const) {
      const portrait = pin.getByRole('button', { name: 'Chat with ' + name, exact: true });
      if (name === 'Outreach') {
        await open('Outreach');
        await away.waitFor();
        await portrait.click();
        await away.waitFor({ state: 'hidden' });
      }
      await portrait.click({ trial: true });
      await checkClear(false);
      await portrait.click();
      await dialog.waitFor();
      assert.equal(await portrait.getAttribute('aria-expanded'), 'true');
      assert.equal(await picker.count(), name === 'Matilda' ? 1 : 0);
      const draft = name + ' draft at ' + viewport.width;
      const field = dialog.getByRole('textbox', { name: 'Message ' + name });
      await field.fill(draft);
      await dialog.getByRole('button', { name: 'Send to ' + name }).click({ trial: true });
      await checkClear(true);
      if (process.env.ELPIS_SHOTS) await page.screenshot({ path: `${process.env.ELPIS_SHOTS}/pin-${name}-${viewport.width}.png` });
      if (name === 'Outreach') {
        await page.setViewportSize({ width: 1200, height: 800 });
        await portrait.click({ trial: true });
        assert.equal(await portrait.getAttribute('aria-expanded'), 'true');
        await checkClear(true);
        assert.equal(await field.inputValue(), draft);
        await open('Matilda');
        assert.equal(await home.getByRole('textbox').inputValue(), 'Matilda draft at ' + viewport.width);
        await page.keyboard.press('Escape');
        await home.waitFor({ state: 'hidden' });
        assert.deepEqual(await pin.boundingBox(), restingPlace, 'closing the phone restores the saved portrait position');
      }
    }
  }
  assert.equal(await f.composer.inputValue(), 'Unsent main chat draft');
  assert.equal(f.posts.some((post: { path: string }) => ['/api/love-spot/talk', '/api/threads/chat-a/turns'].includes(post.path)), false);
  assert.deepEqual(f.errors, []);
});

test('double-clicking the pin opens one phone-sized chat that keeps its draft while the window changes', async (t: import('node:test').TestContext) => {
  const f = await fixture({ width: 1440, height: 1100, routes: {
    '/api/love-spot/companion': legacyPin,
    '/api/love-spot/talk': () => ({ busy: false, entries: [] }),
  } });
  t.after(() => f.close());
  const page: import('playwright-core').Page = f.page;
  await f.open('chat-a');
  const face = page.getByRole('button', { name: 'Chat with Matilda', exact: true });
  await face.dblclick();
  const panel = page.locator('.matilda-mini-popup');
  const size = () => panel.evaluate(node => [node.getBoundingClientRect().width, node.getBoundingClientRect().height]);
  const start = await size();
  assert.deepEqual(start, [320, 658]);
  const corner = () => panel.evaluate(n => {
    const frame = n.getBoundingClientRect();
    const avatar = document.querySelector('.matilda-face')!.getBoundingClientRect();
    return [avatar.left - frame.right, avatar.bottom - frame.bottom].map(Math.round);
  });
  assert.deepEqual(await corner(), [12, 0]);
  await panel.locator('textarea').fill('A draft\nwith three\nlines');
  for (const [x, y] of [[720, 550], [70, 120], [1370, 1000], [1180, 380]] as const) {
    const rect = (await face.boundingBox())!;
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 8 });
    await page.waitForFunction(() => document.documentElement.classList.contains('matilda-dragging'));
    assert.deepEqual(await size(), start, 'the phone keeps its dimensions throughout the drag');
    assert.deepEqual(await corner(), [12, 0], 'the portrait stays at the same lower corner during a drag');
    await page.mouse.up();
    assert.deepEqual(await size(), start, 'dropping the pin does not resize its chat');
    assert.deepEqual(await corner(), [12, 0], 'the portrait remains aligned on release');
    const box = (await panel.boundingBox())!;
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 1440 && box.y + box.height <= 1100);
  }
  assert.deepEqual(await size(), start);
  assert.equal(await panel.getByRole('button', { name: 'Resize chat' }).count(), 0);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await face.click();
  assert.deepEqual(await size(), start);
  assert.deepEqual(await corner(), [12, 0], 'reopening restores the same portrait corner');
  await page.setViewportSize({ width: 360, height: 600 });
  await page.waitForFunction(() => {
    const box = document.querySelector('.matilda-mini-popup')!.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
  });
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.waitForFunction(() => document.querySelector('.matilda-mini-popup')!.getBoundingClientRect().width === 320);
  assert.deepEqual(await size(), start);
  assert.equal(await panel.locator('textarea').inputValue(), 'A draft\nwith three\nlines');
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  const point = (await face.boundingBox())!;
  await page.mouse.move(point.x + point.width / 2, point.y + point.height / 2);
  await page.mouse.down();
  await page.mouse.move(110, 150, { steps: 8 });
  await page.mouse.up();
  await face.dblclick();
  assert.deepEqual(await size(), start, 'fitting the phone below the title bar must not lose the second click');
  assert.equal(await panel.locator('textarea').inputValue(), 'A draft\nwith three\nlines');
});

test('a growing pinned draft keeps the last line visible without taking over a scrolled conversation', async (t: import('node:test').TestContext) => {
  const f = await fixture({ width: 1200, height: 900, routes: {
    '/api/love-spot/companion': legacyPin,
    '/api/love-spot/talk': () => ({ busy: false, entries: [
      { turnId: 'one', item: { id: 'a', type: 'agentMessage', text: 'Here is one long reply. '.repeat(130) + 'Last line.' } },
    ] }),
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  const page: import('playwright-core').Page = f.page;
  await page.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
  const panel = page.locator('.matilda-mini-popup');
  const field = panel.getByRole('textbox');
  const log = panel.getByRole('log');
  await log.getByText(/Last line\./).waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const settled = () => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const endGap = () => log.evaluate(n => n.scrollHeight - n.scrollTop - n.clientHeight);
  const text = 'One\nTwo\nThree\nFour\nFive\nSix\nSeven\nEight\nNine';
  await field.fill(text);
  await field.press('Control+End');
  await settled();
  assert.ok(await endGap() <= 2, 'latest reply stays above the growing draft');
  const geometry = await field.evaluate(input => {
    const box = input.closest('form')!.getBoundingClientRect(), rect = input.getBoundingClientRect();
    const lines = input.clientHeight / parseFloat(getComputedStyle(input).lineHeight);
    return { lines, insets: [rect.left - box.left, box.right - rect.right].map(Math.round) };
  });
  assert.ok(Math.abs(geometry.lines - Math.round(geometry.lines)) < .06, JSON.stringify(geometry));
  assert.equal(geometry.insets[0], geometry.insets[1]);
  await field.fill('Hi');
  const place = await log.evaluate(n => n.scrollTop = Math.floor(n.scrollHeight / 3));
  await settled();
  await field.fill(text);
  await settled();
  assert.ok(Math.abs(await log.evaluate(n => n.scrollTop) - place) <= 1, 'earlier reading position stays put');
  assert.equal(await field.inputValue(), text);
});

test('Matilda fits short replies, wraps long messages and leaves an empty draft one line tall', async (t: import('node:test').TestContext) => {
  const long = 'Review the overnight checks and keep an eye on internet use. '.repeat(3);
  const f = await fixture({ width: 1200, height: 900, storage: {
    'elpis-preferences-v1': JSON.stringify({
      interfaceFont: 'serif', chatFont: 'serif', interfaceSize: 'l', transcriptSize: 'l', cornerStyle: 'rounded',
    }),
  }, routes: {
    '/api/love-spot/companion': legacyPin,
    '/api/love-spot/talk': () => ({ busy: false, entries: [
      { turnId: 'one', item: { id: 'q', type: 'userMessage', content: [{ type: 'text', text: long }] } },
      { turnId: 'one', item: { id: 'a', type: 'agentMessage', text: 'چشم!' } },
    ] }),
  } });
  t.after(() => f.close());
  const page: import('playwright-core').Page = f.page;
  await f.open('chat-a');
  await page.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
  const panel = page.locator('.matilda-mini-popup');
  await panel.getByText('چشم!', { exact: true }).waitFor();
  const field = panel.getByRole('textbox', { name: 'Message Matilda' });
  await page.getByRole('button', { name: 'Chat with Matilda', exact: true }).hover();
  const strip = page.locator('.matilda-float-controls');
  const rounded = () => strip.evaluate(el => [el, ...el.querySelectorAll('button')]
    .every(node => parseFloat(getComputedStyle(node).borderTopLeftRadius) > 0));
  assert.ok(await rounded(), 'hover shows a rounded toolbar with rounded controls');
  const unpin = strip.getByRole('button', { name: 'Unpin Matilda' });
  await field.focus();
  const face = (await page.locator('.matilda-face').boundingBox())!;
  const end = (await unpin.boundingBox())!;
  const x = end.x + end.width / 2, y = end.y + end.height / 2;
  const cornerX = x < face.x + face.width / 2 ? face.x + 2 : face.x + face.width - 2;
  const cornerY = y < face.y + face.height / 2 ? face.y + 2 : face.y + face.height - 2;
  await page.mouse.move(cornerX, cornerY, { steps: 10 });
  await page.mouse.move(x, y, { steps: 12 });
  assert.equal(await unpin.evaluate(el => el.matches(':hover')), true, 'the end button remains reachable over the corner');
  await unpin.focus();
  assert.ok(await rounded(), 'keyboard focus preserves the toolbar corners');
  await field.focus();
  const mainSize = await page.locator('.composer textarea').first().evaluate(e => parseFloat(getComputedStyle(e).fontSize));
  const size = await field.evaluate(e => parseFloat(getComputedStyle(e).fontSize));
  assert.ok(size < mainSize);
  const log = panel.getByRole('log');
  const width = await log.evaluate(e => e.clientWidth);
  const measure = (speaker: string) => log.locator('[data-speaker="' + speaker + '"] .markdown').evaluate(e => {
    const rect = e.parentElement!.getBoundingClientRect();
    return { width: rect.width, size: parseFloat(getComputedStyle(e).fontSize), overflow: e.scrollWidth - e.clientWidth };
  });
  const outgoing = await measure('you'), reply = await measure('matilda');
  assert.ok(outgoing.width > width * 0.7 && outgoing.width <= width * 0.8 + 1);
  assert.ok(reply.width < width / 2);
  assert.deepEqual([outgoing.size, reply.size, outgoing.overflow, reply.overflow], [size, size, 0, 0]);
  await page.setViewportSize({ width: 304, height: 720 });
  await page.waitForFunction(() => document.querySelector('.matilda-mini-popup')!.getBoundingClientRect().right <= innerWidth);
  await page.evaluate(async () => { await document.fonts.ready; });
  assert.ok(await field.evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'no horizontal scrollbar for the empty hint');
  const height = () => field.evaluate(e => e.clientHeight);
  const empty = await height();
  await field.fill('Hi');
  assert.equal(await height(), empty);
  const draft = 'سلام\n' + long;
  await field.fill(draft);
  assert.equal(await field.inputValue(), draft);
  assert.ok(await height() > empty);
  assert.equal(await log.evaluate(e => e.scrollWidth - e.clientWidth), 0);
  assert.deepEqual(f.errors, []);
});
