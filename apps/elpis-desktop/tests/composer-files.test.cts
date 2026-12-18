import type { Page } from 'playwright-core';
import type { TestContext } from 'node:test';
import type { Controls } from './controls.cts';
const { guardDesktopStore, leaveSettings, openSettings }: Controls & { leaveSettings(page: Page): Promise<void>; sidebar(page: Page): Promise<import('playwright-core').Locator>; openSettings(page: Page): Promise<void> } = require('./controls.cts');
// Real exported UI with synthetic transfer events. Never reads/writes the system clipboard.
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const http: typeof import('node:http') = require('node:http');
const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');
const { chromium }: typeof import('playwright-core') = require(process.env.ELPIS_PLAYWRIGHT_PACKAGE || 'playwright');
type Attachment = { type: string; text: string; dataUrl: string };
type Post = { path: string; body: { name: string; path: string; mimeType: string; text: string; attachments: Attachment[] } };
type View = Awaited<ReturnType<typeof fixture>>;
function required<T>(value: T | null | undefined): T { assert(value !== null && value !== undefined); return value; }
const staticOut = process.env.ELPIS_COMPOSER_TEST_OUT || path.join(__dirname, '../out');

async function eventually(check: () => unknown | Promise<unknown>) {
  const deadline = Date.now() + 4000;
  for (;;) { try { return await check(); } catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 50)); } }
}

async function fixture(t: TestContext, options: { textOnly?: boolean } = {}) {
  const streams = new Set<import('node:http').ServerResponse>(), posts: Post[] = [], errors: string[] = [];
  const control: { fail: boolean; hold: boolean; release: (() => void) | null; pdfFail: boolean; partialFork: boolean; mediaDataUrl: string } = { fail: false, hold: false, release: null, pdfFail: false, partialFork: false, mediaDataUrl: '' };
  const threads = new Map(['a', 'b', 'agent', 'fork'].map(id => [id, { id, name: id === 'agent' ? 'Parent-owned agent' : `Chat ${id.toUpperCase()}`, cwd: '/tmp/composer-fixture', model: 'sol', modelProvider: 'openai', status: { type: 'idle' }, ...(id === 'agent' ? { parentThreadId: 'a', desktopAccess: { mode: 'continue' } } : {}) }]));
  const emit = (method: string, params: object) => { for (const stream of streams) stream.write(`event: message\ndata: ${JSON.stringify({ method, params })}\n\n`); };
  const settings = { version: 'fixture-v1', main: { model: 'sol', provider: 'openai' }, providers: [{ id: 'openai', displayName: 'OpenAI' }], write: { available: true }, background: { model: 'sol', provider: 'openai' }, memory: { generate: true, use: true, extractionModel: 'sol', consolidationModel: null }, smartPrune: { enabled: true, explicitOverride: { available: false } } };
  const server = http.createServer((req, res) => { void (async () => {
    const url = new URL(req.url ?? '/', 'http://fixture'), pathname = url.pathname;
    const json = (data: unknown) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (pathname === '/api/events') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': connected\n\n'); streams.add(res); req.on('close', () => streams.delete(res)); return; }
    if (req.method === 'POST') {
      let raw = ''; for await (const chunk of req) raw += chunk; const body = raw ? JSON.parse(raw) : {}; posts.push({ path: pathname, body });
      if (pathname === '/api/attachments/extract') { if (control.pdfFail) { res.writeHead(422, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'This PDF has no extractable text.' })); } return json({ attachment: { id: 'pdf-snapshot', name: body.name, type: 'text', mimeType: 'text/plain', text: 'Extracted PDF text' } }); }
      if (pathname === '/api/threads') { const original = threads.get('a'); assert(original); const thread = { ...original, id: 'fresh', name: 'New chat' }; threads.set(thread.id, thread); return json({ thread }); }
      const action = /^\/api\/threads\/([^/]+)\/(resume|turns|steer)$/.exec(pathname);
      if (action) {
        const threadId = action[1]; assert(threadId); const thread = threads.get(threadId);
        if (action[2] === 'resume') return json({ thread, activeTurnId: null });
        if (control.hold) await new Promise<void>(resolve => { control.release = resolve; });
        if (control.fail) { res.writeHead(503, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'Synthetic send failed' })); }
        if (control.partialFork && action[1] === 'agent') return json({ thread: threads.get('fork'), continuedFrom: 'agent', sendError: 'The follow-up chat was created, but sending failed.' });
        const turn = { id: `turn-${posts.length}` }; json({ turn }); setTimeout(() => emit('turn/completed', { threadId: action[1], turn: { ...turn, status: 'completed' } }), 20); return;
      }
      return json({});
    }
    if (pathname === '/api/health') return json({ connected: true, cwd: '/tmp/composer-fixture' });
    if (pathname === '/api/threads') return json({ data: [...threads.values()], nextCursor: null });
    if (pathname === '/api/models') return json({ data: [{ id: 'sol', model: 'sol', displayName: 'Sol', inputModalities: options.textOnly ? ['text'] : ['text', 'image'] }], nextCursor: null });
    if (pathname === '/api/settings') return json(settings);
    if (pathname === '/api/providers') return json({ openai: { auth: { state: 'signedIn', method: 'ChatGPT', email: 'fixture@example.invalid' }, usage: [], usageError: null }, claude: { state: 'notConnected', models: [], usage: [] }, gemini: { state: 'notConnected', models: [], usage: [] }, openrouter: [], local: [] });
    if (pathname === '/api/providers/settings') return json({ version: 'fixture-v1', write: { available: false }, managed: {}, providers: [] });
    if (pathname === '/api/mcp') return json({ version: 'fixture-v1', write: { available: false }, servers: [] });
    if (pathname === '/api/tools/transcription') return json({ available: false, reason: 'Dictation is not configured.' });
    const read = /^\/api\/threads\/([^/]+)$/.exec(pathname);
    if (read) {
      const contents = 'Recorded text snapshot.\nمتن ذخیره‌شده', name = 'recorded-notes.md';
      const content = [{ type: 'text', text: `File: ${name}\n${contents}`, textElements: [{ byteRange: { start: 0, end: Buffer.byteLength(`File: ${name}\n${contents}`) }, placeholder: `Attachment: ${name}` }] }, { type: 'image', url: control.mediaDataUrl }, { type: 'localImage', path: '/fixture/recorded-page.png' }, { type: 'localAudio', path: '/fixture/recorded-voice.wav' }, { type: 'image', url: 'https://media.example.invalid/recorded.png' }];
      const id = read[1]; assert(id); return json({ thread: threads.get(id), data: control.mediaDataUrl ? [{ turnId: 'recorded-turn', item: { id: 'recorded-user', type: 'userMessage', content } }] : [], nextCursor: null });
    }
    if (/\/media\/[0-9]+$/.test(pathname)) {
      const audio = pathname.endsWith('/3');
      const bytes = audio ? Buffer.alloc(46) : Buffer.from(required(control.mediaDataUrl.split(',')[1]), 'base64');
      if (audio) { bytes.write('RIFF', 0); bytes.writeUInt32LE(38, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(2, 40); }
      res.writeHead(200, { 'Content-Type': audio ? 'audio/wav' : 'image/png' }); return res.end(bytes);
    }
    if (pathname.startsWith('/api/')) return json({});
    const file = path.join(staticOut, pathname === '/' ? 'index.html' : pathname);
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    const types: Record<string, string> = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }; res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream'); res.end(fs.readFileSync(file));
  })().catch(error => { res.destroy(error); }); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const browserReady = chromium.launch({ headless: true, ...(process.env.ELPIS_CHROMIUM ? { executablePath: process.env.ELPIS_CHROMIUM } : {}) });
  t.after(async () => { control.release?.(); await browserReady.then(browser => browser.close(), () => {}); for (const stream of streams) stream.end(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const browser = await browserReady;
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(4000); page.on('pageerror', error => errors.push(error.message));
  await guardDesktopStore(page);
  await page.addInitScript(() => { Object.assign(window, { elpisDesktop: { storage: { getItem: (key: string) => localStorage.getItem(key), setItem: (key: string, value: string) => localStorage.setItem(key, value), removeItem: (key: string) => localStorage.removeItem(key), onError: () => () => {} } } }); });
  const address = server.address(); assert(address && typeof address !== 'string');
  await page.goto(`http://127.0.0.1:${address.port}/`);
  // Draft editing starts before hydration; count navigation only after the app loads its chats.
  await page.locator('.thread-link').filter({ hasText: 'Chat A' }).waitFor();
  const input = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
  await eventually(async () => assert.equal(await input.isEnabled(), true));
  const initialUrl = page.url(), navigationUrls: string[] = [];
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigationUrls.push(frame.url()); });
  return { page, input, initialUrl, control, get navigations() { return navigationUrls.length; }, navigationUrls, posts, errors };
}

async function transfer(view: View, kind: 'paste' | 'drop', { text = '', file, target = 'input' }: { text?: string; file?: 'image' | 'document'; target?: 'input' | 'composer' } = {}) {
  await view.input.focus();
  const result = await view.page.evaluate(async ({ kind, text, file, target }) => {
    const input = document.querySelector('textarea[aria-label="Message Elpis"]'), data = new DataTransfer();
    if (!(input instanceof HTMLTextAreaElement)) throw Error('Composer missing');
    const eventTarget = target === 'composer' ? input.closest('.composer') : input;
    if (!eventTarget) throw Error('Composer target missing');
    input.setSelectionRange(input.value.length, input.value.length);
    if (text) data.setData('text/plain', text);
    if (file === 'image') {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 64; const context = canvas.getContext('2d'); if (!context) throw Error('Canvas missing'); context.fillStyle = '#7450d7'; context.fillRect(0, 0, 64, 64); context.fillStyle = 'white'; context.font = '15px sans-serif'; context.fillText('Book', 13, 37);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png')); if (!blob) throw Error('Image missing');
      data.items.add(new File([blob], 'pasted-image.png', { type: 'image/png' }));
    } else if (file === 'document') data.items.add(new File(['synthetic fixture contents'], 'brief.pdf', { type: 'application/pdf' }));
    let dragOverPrevented = false;
    if (kind === 'drop') { const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }); eventTarget.dispatchEvent(over); dragOverPrevented = over.defaultPrevented; }
    const event = kind === 'paste' ? new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }) : new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data });
    eventTarget.dispatchEvent(event);
    return { prevented: event.defaultPrevented, dragOverPrevented, text: data.getData('text/plain'), files: [...data.files].map(item => ({ name: item.name, type: item.type })) };
  }, { kind, text, file, target });
  // Untrusted transfer events do not perform default editing. Apply that editing explicitly,
  // after proving the app left the text event alone; this never touches an OS clipboard.
  if (!result.prevented && result.text && (kind === 'paste' || !file)) await view.page.keyboard.insertText(result.text);
  return result;
}

const attachments = (view: View) => view.page.locator('.composer').getByRole('list', { name: 'Message attachments', exact: true });
const sends = (view: View) => view.posts.filter(post => /\/(turns|steer)$/.test(post.path));
async function openChat(view: View, name: string) { await leaveSettings(view.page); await view.page.locator('.thread-row .thread-link').filter({ hasText: name }).click(); await eventually(async () => assert.equal(await view.input.isEnabled(), true)); }
async function visibleFile(view: View, name: string) { try { await eventually(async () => assert.equal(await attachments(view).getByRole('button', { name: `Remove ${name}`, exact: true }).count(), 1)); } catch (error) { console.error('Attachment fixture diagnostic', await view.page.evaluate(() => ({ lastChat: localStorage.getItem('elpis-last-chat'), storage: Object.fromEntries(Object.keys(sessionStorage).map(key => [key, sessionStorage.getItem(key)?.slice(0, 400)])), body: document.body.innerText.slice(-1800) }))); throw error; } }
async function noSend(view: View) { assert.equal(sends(view).length, 0); assert.deepEqual(view.errors, []); }

type PendingScreenshot = Window & { releaseScreenshot?: () => void };
async function holdScreenshot(view: View, fail = false) {
  await view.page.evaluate(fail => {
    const original = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      const file = this;
      return new Promise<ArrayBuffer>((resolve, reject) => {
        (window as PendingScreenshot).releaseScreenshot = () => {
          if (fail) reject(new Error('Screenshot could not be read'));
          else original.call(file).then(resolve, reject);
        };
      });
    };
  }, fail);
  await transfer(view, 'paste', { file: 'image' });
  await view.page.waitForFunction(() => !!(window as PendingScreenshot).releaseScreenshot);
}
const releaseScreenshot = (view: View) => view.page.evaluate(() => (window as PendingScreenshot).releaseScreenshot!());

test('Enter during screenshot reading sends once when ready, even if pressed twice', async t => {
  const view = await fixture(t);
  await holdScreenshot(view);
  await view.input.press('Enter'); await view.input.press('Enter');
  await noSend(view);
  await releaseScreenshot(view);
  await eventually(async () => assert.equal(sends(view).length, 1));
  assert.equal(required(sends(view)[0]).body.attachments.length, 1);
  assert.match(required(required(sends(view)[0]).body.attachments[0]).dataUrl, /^data:image\/png;base64,/);
  await eventually(async () => assert.equal(await attachments(view).count(), 0));
});

test('a pending screenshot send is cancelled by switching chats and keeps the original draft', async t => {
  const view = await fixture(t); await openChat(view, 'Chat A');
  await holdScreenshot(view); await view.input.press('Enter');
  await openChat(view, 'Chat B'); await releaseScreenshot(view);
  await view.page.getByText('Reading files…', { exact: true }).waitFor({ state: 'hidden' });
  await noSend(view);
  await openChat(view, 'Chat A'); await visibleFile(view, 'pasted-image.png');
  await noSend(view);
});

test('a failed screenshot read cancels the pending send without sending text alone', async t => {
  const view = await fixture(t); await view.input.fill('Explain this screenshot');
  await holdScreenshot(view, true); await view.input.press('Enter');
  await releaseScreenshot(view);
  await view.page.getByText('Screenshot could not be read', { exact: false }).waitFor();
  assert.equal(await view.input.inputValue(), 'Explain this screenshot');
  await noSend(view);
});

test('ordinary text paste and drop remain uncancelled and editable without attachments', async t => {
  const view = await fixture(t); await view.input.fill('Draft');
  const pasted = await transfer(view, 'paste', { text: ' plus pasted text' });
  assert.equal(pasted.prevented, false); await eventually(async () => assert.equal(await view.input.inputValue(), 'Draft plus pasted text'));
  await view.input.fill('Draft'); const dropped = await transfer(view, 'drop', { text: ' plus dropped text' });
  assert.equal(dropped.prevented, false); assert.equal(dropped.dragOverPrevented, false);
  await eventually(async () => assert.equal(await view.input.inputValue(), 'Draft plus dropped text'));
  assert.equal(await attachments(view).count(), 0); await noSend(view);
});

test('image-only paste previews a real attachment and sends its exact bytes without message text', async t => {
  const view = await fixture(t); const pasted = await transfer(view, 'paste', { file: 'image' });
  await visibleFile(view, 'pasted-image.png'); assert.equal(required(pasted.files[0]).type, 'image/png');
  assert.equal(await view.input.inputValue(), ''); await noSend(view);
  const image = attachments(view).getByRole('img', { name: 'pasted-image.png', exact: true });
  const dataUrl = await image.getAttribute('src'); assert(dataUrl); assert.match(dataUrl, /^data:image\/png;base64,/);
  if (process.env.ELPIS_COMPOSER_SHOTS) {
    await view.page.emulateMedia({ colorScheme: 'light' });
    await view.page.screenshot({ path: path.join(process.env.ELPIS_COMPOSER_SHOTS, 'attachments-light-wide.png') });
    await view.page.setViewportSize({ width: 390, height: 900 });
    await view.page.screenshot({ path: path.join(process.env.ELPIS_COMPOSER_SHOTS, 'attachments-light-narrow.png') });
    await view.page.emulateMedia({ colorScheme: 'dark' });
    await eventually(async () => assert.equal(await view.page.evaluate(() => document.documentElement.classList.contains('dark')), true));
    await view.page.screenshot({ path: path.join(process.env.ELPIS_COMPOSER_SHOTS, 'attachments-dark-narrow.png') });
    assert.equal(await view.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await view.page.setViewportSize({ width: 1280, height: 900 });
  }
  await view.page.setViewportSize({ width: 390, height: 900 });
  const composerBox = await view.page.locator('.composer').boundingBox(), imageBox = await image.boundingBox();
  assert.ok(composerBox && imageBox, 'the composer and attached image stay visible in the narrow Files layout');
  assert.ok(imageBox.x >= composerBox.x && imageBox.x + imageBox.width <= composerBox.x + composerBox.width, 'the attachment preview stays inside the composer');
  assert.equal(await view.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'the taller composer does not create horizontal overflow');
  await view.page.setViewportSize({ width: 1280, height: 900 });
  await view.page.getByRole('button', { name: 'Send message', exact: true }).click();
  await eventually(async () => assert.equal(sends(view).length, 1));
  assert.equal(required(sends(view)[0]).body.text, ''); assert.equal(required(required(sends(view)[0]).body.attachments[0]).dataUrl, dataUrl);
  await eventually(async () => assert.equal(await attachments(view).count(), 0)); assert.deepEqual(view.errors, []);
});

test('PDF drop on the composer cancels navigation and attaches only the extracted text snapshot', async t => {
  const view = await fixture(t); await view.input.fill('Keep this document question');
  const dropped = await transfer(view, 'drop', { file: 'document', text: 'File metadata must not replace draft', target: 'composer' });
  assert.equal(dropped.prevented, true); assert.equal(dropped.dragOverPrevented, true);
  await visibleFile(view, 'brief.pdf'); assert.equal(await view.input.inputValue(), 'Keep this document question'); await noSend(view);
  assert.equal(view.page.url(), view.initialUrl); assert.equal(view.navigations, 0, JSON.stringify(view.navigationUrls));
  assert.equal(required(view.posts.find(post => post.path === '/api/attachments/extract')).body.mimeType, 'application/pdf');
  await view.page.getByRole('button', { name: 'Send message', exact: true }).click();
  await eventually(async () => assert.equal(sends(view).length, 1));
  assert.equal(required(required(sends(view)[0]).body.attachments[0]).text, 'Extracted PDF text'); assert.equal(required(required(sends(view)[0]).body.attachments[0]).type, 'text');
});

test('mixed clipboard text and image keeps ordinary text insertion and adds the image', async t => {
  const view = await fixture(t); await view.input.fill('Draft');
  const pasted = await transfer(view, 'paste', { text: ' plus clipboard text', file: 'image' });
  assert.equal(pasted.prevented, false); await visibleFile(view, 'pasted-image.png');
  await eventually(async () => assert.equal(await view.input.inputValue(), 'Draft plus clipboard text')); await noSend(view);
});

test('attachment drafts survive settings, chat switches, reload and failed send; acknowledgement clears only that chat', async t => {
  const view = await fixture(t);
  let remoteRequests = 0; await view.page.route('https://media.example.invalid/**', route => { remoteRequests++; return route.abort(); });
  view.control.mediaDataUrl = await view.page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 100; const context = canvas.getContext('2d'); if (!context) throw Error('Canvas missing'); context.fillStyle = '#355e91'; context.fillRect(0, 0, 160, 100); context.fillStyle = 'white'; context.font = '18px sans-serif'; context.fillText('Book page', 30, 55); return canvas.toDataURL('image/png'); });
  await openChat(view, 'Chat A');
  await view.page.getByLabel('Choose files', { exact: true }).setInputFiles({ name: 'notes-a.md', mimeType: 'text/markdown', buffer: Buffer.from('Exact first line\nمتن فارسی') });
  await visibleFile(view, 'notes-a.md'); await openSettings(view.page);
  await openChat(view, 'Chat B'); assert.equal(await attachments(view).count(), 0);
  await view.page.getByLabel('Choose files', { exact: true }).setInputFiles({ name: 'notes-b.txt', mimeType: 'text/plain', buffer: Buffer.from('B private draft') });
  await visibleFile(view, 'notes-b.txt'); await openChat(view, 'Chat A'); await visibleFile(view, 'notes-a.md');
  await view.page.reload(); await visibleFile(view, 'notes-a.md');
  const ownedImage = view.page.locator('img[src="/api/threads/a/turns/recorded-turn/items/recorded-user/media/2"]');
  await eventually(async () => assert.equal(await ownedImage.evaluate(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth === 160), true));
  const audio = view.page.locator('audio'); assert.equal(await audio.getAttribute('preload'), 'none'); assert.equal(await audio.getAttribute('autoplay'), null);
  await view.page.getByText('recorded-notes.md', { exact: true }).click();
  assert.equal(await view.page.getByRole('link', { name: /Open image/i }).count(), 1); assert.equal(remoteRequests, 0);
  if (process.env.ELPIS_COMPOSER_SHOTS) {
    await view.page.emulateMedia({ colorScheme: 'light' });
    await view.page.screenshot({ path: path.join(process.env.ELPIS_COMPOSER_SHOTS, 'attachments-history-light.png') });
    await view.page.setViewportSize({ width: 390, height: 900 }); await view.page.emulateMedia({ colorScheme: 'dark' });
    await eventually(async () => assert.equal(await view.page.evaluate(() => document.documentElement.classList.contains('dark')), true));
    await view.page.screenshot({ path: path.join(process.env.ELPIS_COMPOSER_SHOTS, 'attachments-history-dark-narrow.png') });
    assert.equal(await view.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await view.page.setViewportSize({ width: 1280, height: 900 });
  }
  view.control.fail = true; await view.page.getByRole('button', { name: 'Send message', exact: true }).click();
  await eventually(async () => assert.equal(await view.page.getByRole('alert').filter({ hasText: 'Synthetic send failed' }).count(), 1)); await visibleFile(view, 'notes-a.md');
  view.control.fail = false; await view.page.getByRole('button', { name: 'Send message', exact: true }).click();
  await eventually(async () => assert.equal(await attachments(view).count(), 0));
  assert.equal(required(required(sends(view)[0]).body.attachments[0]).text, 'Exact first line\nمتن فارسی');
  await openChat(view, 'Chat B'); await visibleFile(view, 'notes-b.txt'); assert.deepEqual(view.errors, []);
});

test('pending acknowledgement keeps later attachment additions and unrelated chat drafts', async t => {
  const view = await fixture(t); await openChat(view, 'Chat A'); await transfer(view, 'paste', { file: 'image' }); await visibleFile(view, 'pasted-image.png');
  view.control.hold = true; await view.page.getByRole('button', { name: 'Send message', exact: true }).click();
  await eventually(() => assert.equal(sends(view).length, 1));
  await view.page.getByLabel('Choose files', { exact: true }).setInputFiles({ name: 'later.txt', mimeType: 'text/plain', buffer: Buffer.from('Later unsent addition') }); await visibleFile(view, 'later.txt');
  await openChat(view, 'Chat B'); await view.input.fill('B text stays'); required(view.control.release)();
  await eventually(async () => assert.equal(await view.input.inputValue(), 'B text stays')); await openChat(view, 'Chat A'); await visibleFile(view, 'later.txt');
  assert.equal(await attachments(view).getByRole('button', { name: 'Remove pasted-image.png' }).count(), 0); assert.deepEqual(view.errors, []);
});

test('known text-only model blocks images without discarding them; unsupported files and failed PDFs show errors', async t => {
  const view = await fixture(t, { textOnly: true }); await transfer(view, 'paste', { file: 'image' }); await visibleFile(view, 'pasted-image.png');
  assert.equal(await view.page.getByRole('button', { name: 'Send message', exact: true }).isDisabled(), true);
  assert.match(await view.page.locator('.composer [role="alert"]').innerText(), /text only/i); await noSend(view);
  // Every notice about files is one element in one style: this one, a file that is not supported, a failed PDF.
  const alertLook = () => view.page.locator('.composer [role="alert"]').evaluate(node => ({ tag: node.tagName, cls: node.className, margin: getComputedStyle(node).margin, padding: getComputedStyle(node).padding, color: getComputedStyle(node).color, size: getComputedStyle(node).fontSize }));
  const textOnlyLook = await alertLook();
  await attachments(view).getByRole('button', { name: 'Remove pasted-image.png' }).click();
  await view.input.fill('Keep draft'); await view.page.getByLabel('Choose files', { exact: true }).setInputFiles({ name: 'archive.7z', mimeType: 'application/x-7z-compressed', buffer: Buffer.from('binary') });
  await eventually(async () => assert.match(await view.page.locator('.composer [role="alert"]').innerText(), /choose.*text file/i));
  assert.deepEqual(await alertLook(), textOnlyLook, 'a text-only model\'s notice looks like a file notice');
  view.control.pdfFail = true; await transfer(view, 'drop', { file: 'document' });
  await eventually(async () => assert.match(await view.page.locator('.composer [role="alert"]').innerText(), /no extractable text/i));
  assert.equal(await view.input.inputValue(), 'Keep draft'); assert.equal(await attachments(view).count(), 0); await noSend(view);
});

test('failed parent-owned follow-up moves exact attachments into acknowledged fork and keeps existing fork draft separate', async t => {
  const view = await fixture(t); await openChat(view, 'Chat FORK');
  await view.page.getByLabel('Choose files', { exact: true }).setInputFiles({ name: 'fork-draft.txt', mimeType: 'text/plain', buffer: Buffer.from('Existing fork draft') }); await visibleFile(view, 'fork-draft.txt');
  await openChat(view, 'Chat A'); await view.page.getByRole('button', { name: 'Observability', exact: true }).click();
  await view.page.getByRole('button', { name: 'Expand agents in Chat A', exact: true }).click();
  await view.page.locator('.thread-row[data-thread-id="agent"] .thread-link').click(); // the row also names its agent mark and model (SPEC, d832d5067)
  await eventually(async () => assert.match(required(await view.input.getAttribute('placeholder')), /Parent-owned agent/));
  await transfer(view, 'paste', { file: 'image' }); await visibleFile(view, 'pasted-image.png'); view.control.partialFork = true;
  await view.page.getByRole('button', { name: 'Send message', exact: true }).click();
  await eventually(async () => assert.equal(await view.page.getByText('Recover unsent message', { exact: true }).count(), 1));
  await visibleFile(view, 'fork-draft.txt'); await view.page.getByText('Recover unsent message', { exact: true }).click();
  assert.match(await view.page.locator('.error-banner').filter({ hasText: 'Recover unsent message' }).innerText(), /pasted-image.png/);
  assert.equal(await view.page.getByRole('button', { name: 'Use in composer', exact: true }).isDisabled(), true);
  await attachments(view).getByRole('button', { name: 'Remove fork-draft.txt' }).click();
  await view.page.getByRole('button', { name: 'Use in composer', exact: true }).click(); await visibleFile(view, 'pasted-image.png');
  assert.equal(await view.page.getByText('Recover unsent message', { exact: true }).count(), 0); assert.deepEqual(view.errors, []);
});
