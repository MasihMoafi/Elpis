// Run with Node from the trial directory. Electron uses this same file as its main script.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { createRequire } = require('node:module');
const desktop = createRequire(path.resolve(__dirname, '../elpis-desktop/package.json'));

if (process.versions.electron) {
  const { app, BrowserWindow } = require('electron');
  app.setPath('userData', process.env.TRIAL_PROFILE);
  let window;
  app.whenReady().then(() => {
    window = new BrowserWindow({ width: 1100, height: 760, useContentSize: true, frame: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    window.webContents.session.webRequest.onBeforeRequest(({ url }, done) => {
      const target = new URL(url);
      done({ cancel: ['http:', 'https:', 'ws:', 'wss:'].includes(target.protocol) && target.hostname !== '127.0.0.1' });
    });
    return window.loadURL('about:blank');
  });
  app.on('window-all-closed', () => app.quit());
} else {
  run().catch(error => { console.error(error); process.exitCode = 1; });
}

async function run() {
  const chats = JSON.parse(fs.readFileSync('trial.json', 'utf8'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'elpis-trial-'));
  const { _electron } = desktop('playwright-core');
  // parity-fixture takes a Playwright package name. Supply its browser contract
  // here so its bridge and initialization scripts drive just one Electron window.
  module.exports.chromium = { launch: async () => {
    const app = await _electron.launch({
      executablePath: desktop('electron'),
      args: ['--no-sandbox', '--ozone-platform=x11', __filename],
      env: { PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY,
        HOME: root, TRIAL_PROFILE: root, XDG_SESSION_TYPE: 'x11' },
    });
    return { newPage: () => app.firstWindow(), close: () => app.close() };
  } };
  process.env.ELPIS_PLAYWRIGHT_PACKAGE = __filename;
  const { fixture, THREADS } = desktop('./tests/parity-fixture.cts');
  const storage = {}, routes = {};
  const threads = chats.map(({ id, title, draft, busy, messages }) => {
    const thread = { ...THREADS[0], id, name: title, preview: title, status: { type: busy ? 'active' : 'idle' } };
    if (draft) storage['elpis-draft-v1:' + id] = draft;
    let turn = 0;
    const data = messages.map(({ role, text }, index) => {
      if (role === 'user') turn++;
      const item = role === 'user' ? { type: 'userMessage', content: [{ type: 'text', text }] }
        : { type: 'agentMessage', text };
      return { turnId: id + '-' + turn, item: { ...item, id: id + '-item-' + index } };
    });
    const base = '/api/threads/' + encodeURIComponent(id);
    routes[base] = () => ({ thread, data: [...data].reverse(), nextCursor: null });
    routes[base + '/prompts'] = () => ({ data: data.filter(e => e.item.type === 'userMessage')
      .map(e => ({ turnId: e.turnId, text: e.item.content[0].text })) });
    routes[base + '/resume'] = () => ({ thread, activeTurnId: busy ? id + '-' + turn : null });
    return thread;
  });
  let session;
  try {
    const first = chats[0];
    session = await fixture({ threads, routes, storage, readyThreadId: first.id, chat: [], width: 1100, height: 760 });
    await session.open(first.id);
    if (first.messages.length) await session.page.locator('.message.user, .message.agent').last().waitFor();
    await session.composer.click();
    if (!await session.composer.isEditable()) throw Error('Composer is not editable');
    if (session.errors.length) throw Error(session.errors.join('\n'));
    console.log('READY');
    for await (const _ of process.stdin) { /* EOF ends the sample. */ }
  } finally {
    try { await session?.close(); }
    finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
  }
}
