// File paths in replies and the Files pane, as Claude's desktop app has them: a path in a reply is a button that opens the
// file in the side panel's Files tab at its lines and shows it in the project tree; the tab is a real tree (folders open
// and close, a filter finds by name, "?" searches the contents), open files are tabs, and a file can be edited in place and
// saved. "Open in" starts an editor (never VS Code) or the system's default app. The exported UI against the real bridge
// file functions (bridge/files.mts) on a temporary project at /tmp/parity-fixture, in a fake desktop (tests/parity-fixture.cts).
// Screenshots go to $ELPIS_SHOTS when it is set.
import type { Page } from 'playwright-core';
type Editor = { id: string; name: string };
type FileWindow = typeof window & { __opened: string[]; __edited: { target: string; editor: string; line?: number | undefined }[]; __folder: string; markdownExecuted?: boolean; elpisDesktop: NonNullable<Window['elpisDesktop']> };
type Body = { cwd: string; path: string; content: string; mtimeMs: number };
type Route = (body: Body | null, url: URL) => unknown;
type Options = { cwd?: string; chat?: string[][]; width?: number; height?: number; staticDir?: string; colorScheme?: string; routes?: Record<string, Route> };
type ParityFixture = { page: Page; posts: { path: string; body: Body }[]; errors: string[]; open(id: string): Promise<void>; close(): Promise<void> };
type FileView = Awaited<ReturnType<typeof open>>;
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs/promises') = require('node:fs/promises');
const path: typeof import('node:path') = require('node:path');
const os: typeof import('node:os') = require('node:os');
const { promisify }: typeof import('node:util') = require('node:util');
const { execFile: execFileCallback }: typeof import('node:child_process') = require('node:child_process');
const execFile = promisify(execFileCallback);
const { fixture }: { fixture(options: Options): Promise<ParityFixture> } = require('./parity-fixture.cts');
const { widenSidePanel }: { widenSidePanel(page: Page, width: number): Promise<void> } = require('./controls.cts');
const CWD = path.join(os.homedir(), '.cache', `elpis-file-previews-${process.pid}`);
const trashProject = async () => { if (await fs.stat(CWD).catch(() => null)) await execFile('gio', ['trash', CWD]); };
/** Retries `check` until it stops throwing: a folder is read by the bridge after the click that opens it. */
async function eventually(check: () => unknown | Promise<unknown>, ms = 5000) {
  const deadline = Date.now() + ms;
  for (;;) { try { return await check(); } catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 60)); } }
}

const PROJECT = {
  'README.md': `# Parser\nA tiny parser.\nUsage below. ${'https://rag-web-deployment-preview-0123456789abcdef.vercel.app/'.repeat(4)}\n`,
  'package.json': '{\n  "name": "parser"\n}\n',
  'docs/guide.md': 'Guide\nSee the parser section.\nEnd of guide.\n',
  'src/app.ts': 'import { parse } from "./lib/parser";\nparse();\n',
  'src/lib/parser.ts': 'export function parse(tokens: string[]) {\n  const tree = [];\n  for (const token of tokens) tree.push(token);\n  return tree;\n}\n',
  'src/lib/lexer.ts': 'export const lex = (s: string) => s.split(" ");\nexport const done = true;\n',
  'docs/report.html': '<h1>Report</h1>',
};
async function writeProject() {
  await trashProject();
  for (const [file, content] of Object.entries(PROJECT)) { await fs.mkdir(path.dirname(path.join(CWD, file)), { recursive: true }); await fs.writeFile(path.join(CWD, file), content); }
}
/** The bridge's own file functions answering the fixture's routes; a refusal is its 4xx status and message. */
async function routes() {
  const files = await import('../bridge/files.mts');
  const answer = async (run: () => unknown | Promise<unknown>) => { try { return await run(); } catch (error) { const caught = error instanceof Error ? error : new Error(String(error)); return { __http: 'status' in caught && typeof caught.status === 'number' ? caught.status : 500, error: caught.message }; } };
  let backend: Promise<Awaited<ReturnType<typeof import('../bridge/server.mts').startDesktopServer>> & { origin: string; cookie: string }> | undefined;
  const assetServer = () => backend ??= (async () => {
    const { startDesktopServer } = await import('../bridge/server.mts');
    const app = await startDesktopServer({ client: { on() {}, off() {}, close() {}, connected: true, pendingApprovals: [], ragEnvironment: async () => ({}) }, staticDir: CWD, elpisHome: path.join(CWD, '.elpis-test-home'), loveSpot: { directory: path.join(CWD, '.love-spot'), screenshots: path.join(CWD, '.screenshots') } });
    const launch = new URL(app.url);
    const auth = await fetch(`${launch.origin}/api/session`, { method: 'POST', headers: { Origin: launch.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: new URLSearchParams(launch.hash.slice(1)).get('token') }) });
    const cookie = auth.headers.get('set-cookie')?.split(';')[0]; assert(cookie);
    return { ...app, origin: launch.origin, cookie };
  })();
  return {
    close: async () => { if (backend) await (await backend).close(); },
    '/api/files/dir': (_body: Body | null, url: URL) => answer(() => files.listDirectory(url.searchParams.get('cwd'), url.searchParams.get('dir') ?? '', url.searchParams.get('hidden') === '1')),
    '/api/file': (body: Body | null, url: URL) => answer(() => body ? files.writeFile(body.cwd, body.path, body.content, body.mtimeMs) : files.readFile(url.searchParams.get('cwd'), url.searchParams.get('path'), {
      ...(url.searchParams.has('page') ? { page: Number(url.searchParams.get('page')) } : {}),
      ...(url.searchParams.has('line') ? { line: Number(url.searchParams.get('line')) } : {}),
      ...(url.searchParams.has('mtimeMs') ? { mtimeMs: Number(url.searchParams.get('mtimeMs')) } : {}),
    })),
    '/api/file/asset': (_body: Body | null, url: URL) => answer(async () => {
      const app = await assetServer(), response = await fetch(`${app.origin}${url.pathname}${url.search}`, { headers: { Cookie: app.cookie } });
      if (!response.ok) return { __http: response.status, error: (await response.json()).error };
      return { __asset: { bytes: Buffer.from(await response.arrayBuffer()), mimeType: response.headers.get('content-type'), headers: Object.fromEntries(['content-security-policy', 'x-frame-options', 'cache-control', 'x-content-type-options'].map(name => [name, response.headers.get(name)])) } };
    }),
    '/api/files/search': (_body: Body | null, url: URL) => answer(() => files.searchFiles(url.searchParams.get('cwd'), url.searchParams.get('q'))),
    '/api/dev-servers/page': (body: Body | null) => { assert(body); return { url: `http://127.0.0.1:4999/${'a'.repeat(32)}/${body.path}`, asked: body }; },
  };
}
const REPLY = [
  'The parser is in `src/lib/parser.ts:2-3`; `lexer.ts` is a separate file.',
  `See [the lexer](src/lib/lexer.ts#L1-L2), [the app](file://${CWD}/src/app.ts#L1) and ${CWD}/docs/guide.md:2 in the guide.`,
  'Run `npm run build`. Outside the project: `/etc/hosts.conf:3`. The page: `docs/report.html`.',
].join('\n\n');
const TURNS = [['t1', 'Where is the parser?', REPLY], ['t2', 'Run them.', 'All green.']];

test('quit safety reads every project document, keeps refused saves dirty, and clears only after save or revert', async () => {
  const second = '/tmp/second-file-project', original = 'export const exact = 1;\n', changed = 'export const exact = 821; // متن فارسی\n';
  const disk = new Map([[`${CWD}/src/a.ts`, original], [`${second}/src/b.ts`, original]]); let failSave = false, version = 1, pauseSave = false, releaseSave: (() => void) | undefined, saveStarted: (() => void) | undefined;
  const pendingSave = new Promise<void>(resolve => saveStarted = resolve);
  const threads = [['chat-a', CWD], ['chat-b', second]].map(([id, cwd]) => ({ id, cwd, name: id, model: 'sol', modelProvider: 'openai', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } }));
  const f = await fixture({ cwd: CWD, chat: [['file-guard', 'Show the file', '`src/a.ts`'], ['file-guard-tail', 'Ready', 'All green.']], routes: {
    '/api/threads': (_body, url) => ({ data: url.searchParams.get('archived') === 'true' || url.searchParams.has('ancestorThreadId') ? [] : threads, nextCursor: null }),
    '/api/threads/chat-b': () => ({ thread: threads[1], data: [{ turnId: 'second-file', item: { id: 'second-file', type: 'agentMessage', text: '`src/b.ts`' } }], nextCursor: null }),
    '/api/threads/chat-b/resume': () => ({ thread: threads[1], activeTurnId: null }),
    '/api/files/dir': (_body, url) => ({ data: url.searchParams.get('cwd') === second ? [{ name: 'b.ts', dir: false }] : [] }),
    '/api/file': async (body, url) => {
      if (body && failSave) return { __http: 409, error: 'Private file save refused' };
      const key = body ? `${body.cwd}/${body.path}` : `${url.searchParams.get('cwd')}/${url.searchParams.get('path')}`;
      if (body && pauseSave) { assert(saveStarted); saveStarted(); await new Promise<void>(resolve => releaseSave = resolve); }
      if (body) { disk.set(key, body.content); return { mtimeMs: ++version }; }
      return { content: disk.get(key), size: disk.get(key)?.length ?? 0, mtimeMs: version };
    },
  } });
  const dirty = () => f.page.evaluate(() => window.__elpisHasUnsavedFiles);
  const editor = (file: string) => f.page.getByRole('textbox', { name: `Contents of ${file}`, exact: true });
  const saveFile = () => f.page.getByRole('region', { name: 'File viewer' }).getByRole('button', { name: 'Save', exact: true }).click();
  try {
    await f.open('chat-a'); await f.page.locator('.message.agent').getByRole('button', { name: 'src/a.ts', exact: true }).click();
    await editor('src/a.ts').fill(changed); assert.equal(await dirty(), true, 'actual typed file edits are exposed');
    assert.equal(await f.page.evaluate(() => Reflect.set(window, '__elpisHasUnsavedFiles', false)), false, 'the status is read-only'); assert.equal(await dirty(), true);
    assert.equal(disk.get(`${CWD}/src/a.ts`), original, 'the safety probe never writes source files');
    await f.page.getByRole('button', { name: 'Close side panel', exact: true }).click(); assert.equal(await dirty(), true, 'hidden pane edits remain dirty');
    await f.open('chat-b'); await f.page.locator('.message.agent').getByRole('button', { name: 'src/b.ts', exact: true }).click();
    await editor('src/b.ts').fill(changed); await saveFile();
    await eventually(async () => assert.equal(disk.get(`${second}/src/b.ts`), changed));
    assert.equal(await dirty(), true, 'saving the current project cannot hide edits in another project');
    await f.open('chat-a'); assert.equal(await editor('src/a.ts').inputValue(), changed);
    failSave = true; await saveFile(); await f.page.getByRole('alert').filter({ hasText: 'Private file save refused' }).waitFor();
    assert.equal(await dirty(), true); assert.equal(await editor('src/a.ts').inputValue(), changed); assert.equal(disk.get(`${CWD}/src/a.ts`), original);
    failSave = false; await saveFile(); await f.page.waitForFunction(() => window.__elpisHasUnsavedFiles === false);
    assert.equal(disk.get(`${CWD}/src/a.ts`), changed);
    await editor('src/a.ts').fill(changed + '// deliberately reverted\n'); assert.equal(await dirty(), true);
    await f.page.getByRole('button', { name: 'Revert changes', exact: true }).click(); assert.equal(await dirty(), false); assert.equal(await editor('src/a.ts').inputValue(), changed);
    pauseSave = true; await editor('src/a.ts').fill(changed + '// pending save\n'); await saveFile(); await pendingSave;
    await f.page.getByRole('button', { name: 'Revert changes', exact: true }).click();
    assert.equal(await editor('src/a.ts').inputValue(), changed); assert.equal(await dirty(), true, 'a write still in flight blocks even when current text equals its old saved text');
    assert(releaseSave); releaseSave(); await f.page.getByRole('button', { name: 'Save', exact: true }).waitFor();
    assert.equal(await dirty(), true, 'acknowledging different sent text keeps the current local text dirty');
    await f.page.getByRole('button', { name: 'Revert changes', exact: true }).click(); assert.equal(await dirty(), false);
    assert.equal(await editor('src/a.ts').inputValue(), changed + '// pending save\n');
    assert.deepEqual(f.errors, []);
  } finally { releaseSave?.(); await f.close(); }
});

/** The desktop calls the pane makes, recorded in the page: the system's app, the folder, the editors installed and one started. */
const prepare = (page: Page, editors: Editor[]) => page.evaluate(editors => {
  (window as FileWindow).__opened = []; (window as FileWindow).__edited = [];
  (window as FileWindow).elpisDesktop.openExternalFile = async target => { (window as FileWindow).__opened.push(target); };
  (window as FileWindow).elpisDesktop.openFolder = async target => { (window as FileWindow).__folder = target; };
  (window as FileWindow).elpisDesktop.editors = async () => editors;
  (window as FileWindow).elpisDesktop.openInEditor = async (target, editor, line) => { (window as FileWindow).__edited.push({ target, editor, line }); };
}, editors);
async function open({ editors = [], ...options }: Options & { editors?: Editor[] } = {}) {
  await writeProject();
  const handlers = await routes();
  const f = await fixture({ chat: TURNS, cwd: CWD, routes: handlers, width: 1400, height: 800, ...(process.env.ELPIS_TEST_STATIC_DIR ? { staticDir: process.env.ELPIS_TEST_STATIC_DIR } : {}), ...options });
  await prepare(f.page, editors);
  await f.open('chat-a');
  const side = f.page.getByRole('region', { name: 'Side panel' });
  const view = side.getByRole('region', { name: 'File viewer' });
  const tree = side.getByRole('tree', { name: 'Project files' });
  const tabs = side.getByRole('tablist', { name: 'Open files' });
  const row = (name: string) => tree.getByRole('treeitem', { name, exact: true });
  const editor = (file: string) => side.getByRole('textbox', { name: `Contents of ${file}`, exact: true });
  const shot = async (name: string) => { if (process.env.ELPIS_SHOTS) { await fs.mkdir(process.env.ELPIS_SHOTS, { recursive: true }); await f.page.waitForTimeout(400); await f.page.screenshot({ path: path.join(process.env.ELPIS_SHOTS, `${name}.png`) }); } };
  const ref = (name: string) => f.page.locator('.message.agent').first().getByRole('button', { name, exact: true });
  return { ...f, close: async () => { await f.close(); await handlers.close(); await trashProject(); }, side, view, tree, tabs, row, editor, shot, ref };
}
async function openWidePanel(f: FileView) {
  await f.page.getByRole('button', { name: 'Show side panel' }).click();
  await widenSidePanel(f.page, 600);
}
async function openFilesTab(f: FileView, width = 600) {
  await f.page.getByRole('button', { name: 'Show side panel' }).click();
  await f.side.getByRole('button', { name: 'New side panel tab', exact: true }).click();
  await f.page.getByRole('menuitem', { name: 'Files', exact: true }).click();
  await f.tree.waitFor();
  // The empty chooser has its own width; widen the actual Files content before opening a file.
  if (width) await widenSidePanel(f.page, width);
}
const lit = (f: FileView) => f.side.locator('.fe-line.hit').evaluateAll(lines => lines.map(line => line.textContent));

test('Files returns to the list after compact browsing and respects an explicit hide', async () => {
  const f = await open();
  try {
    await openFilesTab(f, 0);
    const divider = f.side.getByRole('separator', { name: 'Resize side panel' });
    const close = f.tabs.getByRole('button', { name: 'Close package.json' });
    const file = f.editor('package.json');
    await f.row('package.json').click();
    await file.waitFor();
    await f.tree.waitFor();
    assert.equal(await file.inputValue(), PROJECT['package.json']);
    // Narrow the viewer until the tree and file take turns. The list still belongs to this project.
    for (let i = 0; i < 5; i++) await divider.press('ArrowRight');
    await f.tree.waitFor({ state: 'hidden' });
    await f.side.getByRole('button', { name: 'Show file tree' }).click();
    await f.row('package.json').press('Enter');
    await file.waitFor();
    await close.click();
    await f.row('package.json').waitFor();
    await f.row('package.json').click();
    await file.waitFor();
    await widenSidePanel(f.page, 620);
    await f.tree.waitFor();
    await f.side.getByRole('button', { name: 'Hide file tree' }).click();
    await divider.press('ArrowLeft');
    assert.equal(await f.tree.count(), 0, 'resizing does not undo Hide file tree');
    assert.equal(await file.inputValue(), PROJECT['package.json']);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('editing a preview keeps the file while its folder changes on disk', async () => {
  const f = await open();
  try {
    await openFilesTab(f);
    await f.row('src').click();
    await f.row('app.ts').click();
    const editor = f.editor('src/app.ts');
    const changed = '// keep this draft';
    await editor.fill(changed);
    await editor.press('End');
    await f.page.keyboard.type(' while refreshing');
    await fs.writeFile(path.join(CWD, 'src/new.ts'), '// new sibling');
    await f.side.getByRole('button', { name: 'Refresh files' }).click();
    await f.row('new.ts').click();
    assert.equal(await f.editor('src/new.ts').inputValue(), '// new sibling');
    await f.tabs.getByRole('tab', { name: /app\.ts/ }).click();
    assert.equal(await editor.inputValue(), changed + ' while refreshing');
    assert.equal(await fs.readFile(path.join(CWD, 'src/app.ts'), 'utf8'), PROJECT['src/app.ts']);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Markdown opens as a document; source editing and relative links/images keep their file context', async () => {
  for (const colorScheme of ['light']) {
    const f = await open({ colorScheme });
    try {
      const document = '# Project tasks\n\n| Task | Status |\n| --- | --- |\n| File previews | Working |\n\n[Open the guide](guide.md)\n\n![Preview diagram](picture.png)\n\n![Remote](https://example.invalid/spy.png)\n\n![Outside](../../outside.png)\n\n<script>window.markdownExecuted=true</script>\n';
      await fs.writeFile(path.join(CWD, 'docs/preview.md'), document);
      await fs.writeFile(path.join(CWD, 'docs/picture.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGM4o6SEFTEMLQkAvM5EAT6yk8sAAAAASUVORK5CYII=', 'base64'));
      const requested: string[] = [];
      f.page.on('request', request => { if (/spy\.png|outside\.png/.test(request.url())) requested.push(request.url()); });
      await openFilesTab(f); await f.row('docs').click(); await f.row('preview.md').click();
      await f.view.getByRole('heading', { name: 'Project tasks', exact: true }).waitFor();
      assert.equal(await f.editor('docs/preview.md').count(), 0, 'the default is the document, not markup');
      assert.deepEqual(await f.view.getByRole('cell').allInnerTexts(), ['File previews', 'Working']);
      const image = f.view.getByRole('img', { name: 'Preview diagram', exact: true });
      await eventually(async () => assert.equal(await image.evaluate(node => node instanceof HTMLImageElement && node.complete && node.naturalWidth), 8));
      assert.deepEqual(requested, [], 'remote images and paths outside the project are not loaded');
      assert.equal(await f.page.evaluate(() => (window as FileWindow).markdownExecuted), undefined, 'Markdown HTML is never executed');
      await f.shot(`files-markdown-${colorScheme}`);
      await f.view.getByRole('button', { name: 'Edit', exact: true }).click();
      await f.editor('docs/preview.md').fill(`${document}\n## Unsaved edit\n`);
      await f.view.getByRole('button', { name: 'Preview', exact: true }).click();
      await f.view.getByRole('heading', { name: 'Unsaved edit', exact: true }).waitFor();
      await f.view.getByRole('button', { name: 'Edit', exact: true }).click();
      assert.equal(await f.editor('docs/preview.md').inputValue(), `${document}\n## Unsaved edit\n`, 'switching views preserves the draft');
      await f.editor('docs/preview.md').focus(); await f.page.keyboard.press('Control+s');
      await eventually(async () => assert.equal(await fs.readFile(path.join(CWD, 'docs/preview.md'), 'utf8'), `${document}\n## Unsaved edit\n`));
      await f.view.getByRole('button', { name: 'Preview', exact: true }).click();
      await f.view.getByRole('button', { name: 'Open the guide', exact: true }).click();
      await eventually(async () => assert.equal(await f.tabs.getByRole('tab', { name: 'guide.md', exact: true }).getAttribute('aria-selected'), 'true'));
      await eventually(async () => assert.match(await f.view.innerText(), /See the parser section/));
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  }
});

test('large HTML previews local styling and computed content in an isolated frame; Source is bounded and read-only', async () => {
  const f = await open();
  try {
    // The real host's default-src 'self' also governs frame navigation; this fixture otherwise has no CSP.
    await f.page.evaluate(() => { const policy = document.createElement('meta'); policy.httpEquiv = 'Content-Security-Policy'; policy.content = "frame-src 'self'"; document.head.prepend(policy); });
    const requests: string[] = [];
    f.page.on('request', request => { if (request.url().includes('example.invalid/html-preview-')) requests.push(request.url()); });
    const html = '<!doctype html><html><head><link rel="stylesheet" href="preview.css"></head><body><h1>Authority proposal</h1><table><tr><th>Measure</th><th>Total</th></tr><tr><td>Votes</td><td>6</td></tr></table><pre><code>const total = 6;</code></pre><button id="compute">Compute total</button><output id="result">Waiting</output><button id="navigate">Navigate away</button><img src="https://example.invalid/html-preview-image"><iframe src="https://example.invalid/html-preview-frame"></iframe><p id="isolation"></p><script>fetch("https://example.invalid/html-preview-fetch").catch(() => {});document.getElementById("isolation").textContent = "Isolated"; try { parent.document.body.dataset.htmlEscaped = "yes"; document.getElementById("isolation").textContent = "Escaped"; } catch {}</script><script src="preview.js"></script><!--' + 'padding '.repeat(80000) + '--></body></html>';
    assert.ok(Buffer.byteLength(html) > 512 * 1024);
    await fs.writeFile(path.join(CWD, 'docs/proposal.html'), html);
    await fs.writeFile(path.join(CWD, 'docs/preview.css'), 'h1 { color: rgb(12, 34, 56); }');
    await fs.writeFile(path.join(CWD, 'docs/preview.js'), 'document.getElementById("compute").addEventListener("click", () => { document.getElementById("result").textContent = String(2 * 3); }); document.getElementById("navigate").addEventListener("click", () => { location.href = "https://example.invalid/html-preview-navigation"; });');
    await openFilesTab(f); await f.row('docs').click(); await f.row('proposal.html').click();
    const frame = f.view.frameLocator('iframe[title="Preview of docs/proposal.html"]');
    await frame.getByRole('heading', { name: 'Authority proposal' }).waitFor();
    assert.equal(await frame.getByRole('heading').evaluate(node => getComputedStyle(node).color), 'rgb(12, 34, 56)');
    assert.deepEqual(await frame.getByRole('cell').allInnerTexts(), ['Votes', '6']);
    assert.equal(await frame.locator('pre code').innerText(), 'const total = 6;');
    await frame.getByRole('button', { name: 'Compute total' }).click();
    await frame.getByText('6', { exact: true }).last().waitFor();
    assert.equal(await frame.locator('#result').innerText(), '6');
    assert.equal(await frame.locator('#isolation').innerText(), 'Isolated');
    assert.equal(await f.page.locator('body').getAttribute('data-html-escaped'), null);
    assert.equal(await f.view.locator('iframe').getAttribute('sandbox'), 'allow-scripts');
    await frame.getByRole('heading', { name: 'Authority proposal' }).evaluate(node => {
      const range = document.createRange(); range.selectNodeContents(node); const selected = window.getSelection(); if (!selected) throw Error('Selection missing'); selected.removeAllRanges(); selected.addRange(range);
    });
    await f.view.getByRole('button', { name: 'More file actions', exact: true }).click();
    await f.page.getByRole('menuitem', { name: 'Suggest edit', exact: true }).click();
    const review = f.page.getByRole('alertdialog', { name: 'Document feedback', exact: true });
    assert.equal(await review.getByRole('textbox', { name: 'Selected passage', exact: true }).inputValue(), 'Authority proposal');
    await review.getByRole('button', { name: 'Cancel', exact: true }).click();
    await frame.getByRole('button', { name: 'Navigate away' }).click();
    await f.page.waitForTimeout(150);
    await frame.getByRole('heading', { name: 'Authority proposal' }).waitFor();
    assert.deepEqual(requests, [], 'parsing and scripts cannot request external resources or navigate away');
    await f.shot('files-large-html-preview');
    await f.view.getByRole('button', { name: 'Source', exact: true }).click();
    assert.equal(await f.editor('docs/proposal.html').count(), 0, 'large source never mounts the editor');
    const source = f.view.getByRole('region', { name: 'Read-only file contents' });
    assert.ok((await source.innerText()).length < 40000, 'only one bounded page enters the document');
    await f.view.getByRole('button', { name: 'Next page', exact: true }).click();
    await f.view.getByText(/Page 2 of/).waitFor();
    await f.view.getByRole('button', { name: 'Preview', exact: true }).click();
    await frame.getByRole('heading', { name: 'Authority proposal' }).waitFor();
    assert.equal(await fs.readFile(path.join(CWD, 'docs/proposal.html'), 'utf8'), html, 'preview and page navigation never write the file');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

/** Two real PDF pages with distinct visible content and proper object offsets. No renderer or inference is involved. */
function previewPdf() {
  const texts = ['Elpis document preview', 'Second page: previews work'];
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>'];
  for (let index = 0; index < 2; index++) {
    const stream = `BT /F1 24 Tf 32 400 Td (${texts[index]}) Tj ET\n`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 480] /Resources << /Font << /F1 7 0 R >> >> /Contents ${4 + index * 2} 0 R >>`, `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`);
  }
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let pdf = '%PDF-1.4\n'; const offsets = [0];
  for (const [index, object] of objects.entries()) { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 8\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

test('PDF files open in a document frame, served as a PDF, instead of raw bytes in an editor', async () => {
  const f = await open();
  try {
    await fs.writeFile(path.join(CWD, 'report.pdf'), previewPdf());
    await openFilesTab(f); await f.row('report.pdf').click();
    const preview = f.view.locator('iframe[title="Preview of report.pdf"]');
    await preview.waitFor();
    assert.equal(await f.editor('report.pdf').count(), 0);
    // What Elpis owns is the frame and the file it serves; drawing the pages is the browser's own viewer.
    const src = await preview.getAttribute('src'); assert(src);
    const served = await f.page.evaluate(async src => { const response = await fetch(src); return { status: response.status, type: response.headers.get('content-type'), head: (await response.text()).slice(0, 8) }; }, src);
    assert.deepEqual(served, { status: 200, type: 'application/pdf', head: '%PDF-1.4' });
    await f.shot('files-pdf-light');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('folder links browse nested, outside and empty folders while preserving an edited file', async () => {
  const outside = `${CWD}-outside`;
  const f = await open({ chat: [
    ['folders', 'Open these folders', `[Inside](docs) [Outside](${outside}) [Empty](empty-folder)`],
    ['folder-tail', 'Ready', 'All green.'],
  ] });
  try {
    await fs.mkdir(path.join(CWD, 'empty-folder'));
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(outside, 'outside.txt'), 'Outside folder contents');
    await openWidePanel(f);
    await f.ref('Inside').click();
    await f.view.getByRole('treeitem', { name: 'guide.md', exact: true }).waitFor();
    assert.equal(await f.view.getByRole('alert').count(), 0);
    await f.view.getByRole('treeitem', { name: 'guide.md', exact: true }).press('Enter');
    await f.view.getByRole('button', { name: 'Edit', exact: true }).click();
    await f.editor('docs/guide.md').fill('Keep this unsaved edit');
    await f.ref('Outside').click();
    await f.view.getByRole('treeitem', { name: 'outside.txt', exact: true }).click();
    await f.editor(`${outside}/outside.txt`).waitFor();
    assert.equal(await f.editor(`${outside}/outside.txt`).inputValue(), 'Outside folder contents');
    await f.ref('Empty').click();
    await f.view.getByText('Folder is empty', { exact: true }).waitFor();
    assert.equal(await f.view.getByRole('alert').count(), 0);
    await f.tabs.getByRole('tab', { name: /guide\.md/ }).click();
    assert.equal(await f.editor('docs/guide.md').inputValue(), 'Keep this unsaved edit');
    assert.deepEqual(f.errors, []);
    if (process.env.ELPIS_REVIEW_SHOTS) {
      await f.ref('Inside').click();
      await f.view.getByRole('treeitem', { name: 'guide.md', exact: true }).waitFor();
      await f.page.screenshot({ path: path.join(process.env.ELPIS_REVIEW_SHOTS, 'folder-reference.png') });
    }
  } finally { await f.close(); await execFile('gio', ['trash', outside]); }
});

test('a path in a reply is a button that opens the Files tab on the file at its lines and shows it in the tree', async () => {
  const f = await open();
  try {
    // Which of the reply's words are file refs: inline code that is a path, a Markdown link to a path, a file:/// address
    // and an absolute path in plain text. A bare name, a command and the rest stay as they were.
    for (const name of ['src/lib/parser.ts:2-3', 'the lexer', 'the app', `${CWD}/docs/guide.md:2`, '/etc/hosts.conf:3']) assert.equal(await f.ref(name).count(), 1, name);
    assert.equal(await f.ref('lexer.ts').count(), 0, 'a name with no folder is not a ref');
    assert.equal(await f.ref('npm run build').count(), 0);
    assert.equal(await f.page.getByRole('region', { name: 'Side panel' }).count(), 0, 'nothing is open before a click');

    await openWidePanel(f);
    await f.ref('src/lib/parser.ts:2-3').click();
    assert.equal(await f.side.getByRole('tab', { name: 'Files', exact: true }).getAttribute('aria-selected'), 'true');
    // A short label still puts its × at the tab's right end, as on chat tabs (Masih's screenshot 19:35).
    const filesTab = await f.side.locator('.task-tab', { has: f.page.getByRole('tab', { name: 'Files', exact: true }) }).boundingBox();
    const filesClose = await f.side.getByRole('button', { name: 'Close Files tab', exact: true }).boundingBox();
    assert(filesTab && filesClose);
    assert.ok(filesTab.x + filesTab.width - (filesClose.x + filesClose.width) <= 6, 'the close button sits at the right end');
    const parser = f.tabs.getByRole('tab', { name: 'parser.ts', exact: true });
    assert.equal(await parser.getAttribute('aria-selected'), 'true');
    await f.editor('src/lib/parser.ts').waitFor();
    assert.equal(await f.editor('src/lib/parser.ts').inputValue(), PROJECT['src/lib/parser.ts']);
    assert.deepEqual(await lit(f), ['  const tree = [];', '  for (const token of tokens) tree.push(token);'], 'lines 2 to 3 are marked');
    // The tree opened the folders on the way and shows the file selected, in view.
    for (const folder of ['src', 'lib']) assert.equal(await f.row(folder).getAttribute('aria-expanded'), 'true', folder);
    assert.equal(await f.row('parser.ts').getAttribute('aria-selected'), 'true');
    const [box, inner] = [await f.tree.boundingBox(), await f.row('parser.ts').boundingBox()];
    assert(box && inner);
    assert.ok(inner.y >= box.y && inner.y + inner.height <= box.y + box.height, 'the revealed row is inside the tree');
    await f.shot('files-ref-light');

    // The other forms, each in its own tab and with its own lines.
    await f.ref('the lexer').click();
    await f.editor('src/lib/lexer.ts').waitFor();
    assert.deepEqual(await lit(f), ['export const lex = (s: string) => s.split(" ");', 'export const done = true;']);
    await f.ref('the app').click();
    await f.editor('src/app.ts').waitFor();
    assert.deepEqual(await lit(f), ['import { parse } from "./lib/parser";']);
    await f.ref(`${CWD}/docs/guide.md:2`).click();
    await f.editor('docs/guide.md').waitFor();
    assert.deepEqual(await lit(f), ['See the parser section.']);
    assert.deepEqual(await f.tabs.getByRole('tab').allInnerTexts(), ['parser.ts', 'lexer.ts', 'app.ts', 'guide.md']);
    await f.tabs.getByRole('tab', { name: 'parser.ts', exact: true }).click();
    assert.deepEqual(await lit(f), ['  const tree = [];', '  for (const token of tokens) tree.push(token);'], 'a tab comes back as it was');

    // Outside references stay in Files, including unavailable-file feedback.
    await f.ref('/etc/hosts.conf:3').click();
    await f.view.getByRole('alert').waitFor();
    assert.deepEqual(await f.page.evaluate(() => (window as FileWindow).__opened), []);
    assert.equal(await f.tabs.getByRole('tab').count(), 5);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a file is edited in place: the tab shows unsaved edits, Ctrl+S saves them, a file that changed on disk is not overwritten, a closed edit asks first', async () => {
  const f = await open();
  try {
    await f.ref('src/lib/parser.ts:2-3').click();
    const text = f.editor('src/lib/parser.ts');
    await text.waitFor();
    await text.click();
    await f.page.keyboard.press('Control+End');
    await f.page.keyboard.type('// done\n');
    const tab = f.tabs.getByRole('tab', { name: /parser\.ts/ });
    await f.tabs.getByRole('img', { name: 'Unsaved changes' }).waitFor();
    assert.equal(await fs.readFile(path.join(CWD, 'src/lib/parser.ts'), 'utf8'), PROJECT['src/lib/parser.ts'], 'nothing is written before the save');
    await f.page.keyboard.press('Control+s');
    await f.tabs.getByRole('img', { name: 'Unsaved changes' }).waitFor({ state: 'detached' });
    assert.equal(await fs.readFile(path.join(CWD, 'src/lib/parser.ts'), 'utf8'), `${PROJECT['src/lib/parser.ts']}// done\n`);
    const save = f.posts.filter(post => post.path === '/api/file').at(-1);
    assert(save);
    assert.deepEqual([save.body.cwd, save.body.path, save.body.content], [CWD, 'src/lib/parser.ts', `${PROJECT['src/lib/parser.ts']}// done\n`]);

    // Saved again after another edit works (the new time was taken); a change made elsewhere is not overwritten.
    await f.page.keyboard.type('// more\n');
    await f.page.keyboard.press('Control+s');
    await f.tabs.getByRole('img', { name: 'Unsaved changes' }).waitFor({ state: 'detached' });
    await fs.writeFile(path.join(CWD, 'src/lib/parser.ts'), 'changed elsewhere\n'); await fs.utimes(path.join(CWD, 'src/lib/parser.ts'), new Date(), new Date(Date.now() + 9000));
    await f.page.keyboard.type('// mine\n');
    await f.page.keyboard.press('Control+s');
    await f.view.getByRole('alert').filter({ hasText: /changed on disk/ }).waitFor();
    assert.equal(await fs.readFile(path.join(CWD, 'src/lib/parser.ts'), 'utf8'), 'changed elsewhere\n');
    await f.tabs.getByRole('img', { name: 'Unsaved changes' }).waitFor();

    // Closing a tab with unsaved edits asks; Keep editing keeps it, Discard drops the edits.
    await f.tabs.getByRole('button', { name: 'Close parser.ts', exact: true }).click();
    const dialog = f.page.getByRole('alertdialog', { name: 'Discard unsaved changes?' });
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /Your edits to parser\.ts have not been saved\. Leaving this tab discards them\./);
    await dialog.getByRole('button', { name: 'Keep editing', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await tab.count(), 1);
    await f.tabs.getByRole('button', { name: 'Close parser.ts', exact: true }).click();
    await f.page.getByRole('alertdialog').getByRole('button', { name: 'Discard', exact: true }).click();
    await tab.waitFor({ state: 'detached' });
    assert.equal(await fs.readFile(path.join(CWD, 'src/lib/parser.ts'), 'utf8'), 'changed elsewhere\n', 'discarded edits never reached the file');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('open files and unsaved edits stay when another side-panel tab is shown', async () => {
  const f = await open();
  try {
    await f.ref('the lexer').click();
    const text = f.editor('src/lib/lexer.ts');
    await text.waitFor();
    await text.click(); await f.page.keyboard.type('x');
    await f.side.getByRole('button', { name: 'New side panel tab', exact: true }).click();
    await f.page.getByRole('menuitem', { name: 'Terminal', exact: true }).click();
    assert.equal(await f.view.count(), 0, 'the pane is not drawn behind another tab');
    await f.side.getByRole('tab', { name: 'Files', exact: true }).click();
    assert.match(await f.editor('src/lib/lexer.ts').inputValue(), /done = true;\nx$/);
    await f.tabs.getByRole('img', { name: 'Unsaved changes' }).waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('find in file: Ctrl+F opens a bar that counts and steps through the matches, and Esc closes it', async () => {
  const f = await open();
  try {
    await f.ref('src/lib/parser.ts:2-3').click();
    const text = f.editor('src/lib/parser.ts');
    await text.waitFor(); await text.click();
    await f.page.keyboard.press('Control+f');
    const find = f.view.getByRole('textbox', { name: 'Find in file', exact: true });
    await find.waitFor();
    assert.equal(await f.page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Find in file');
    await find.fill('tree');
    const status = f.view.getByRole('status');
    assert.equal(await status.innerText(), 'Finding 1 of 3');
    assert.equal(await f.view.locator('.fe-find-hit').count(), 3, 'every match is marked');
    assert.equal(await f.view.locator('.fe-find-hit.current').count(), 1);
    await f.page.keyboard.press('Enter');
    assert.equal(await status.innerText(), 'Finding 2 of 3');
    await f.view.getByRole('button', { name: 'Next finding', exact: true }).click();
    assert.equal(await status.innerText(), 'Finding 3 of 3');
    await f.page.keyboard.press('Enter');
    assert.equal(await status.innerText(), 'Finding 1 of 3', 'after the last, the first');
    await f.view.getByRole('button', { name: 'Previous finding', exact: true }).click();
    assert.equal(await status.innerText(), 'Finding 3 of 3');
    await find.fill('zzz');
    assert.equal(await status.innerText(), 'No matches');
    await f.page.keyboard.press('Escape');
    await find.waitFor({ state: 'detached' });
    assert.equal(await f.view.locator('.fe-find-hit').count(), 0);
    assert.equal(await f.page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA', 'the cursor is back in the file');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

const reviewPreview = async (page: Page, name: string) => {
  const folder = process.env.ELPIS_REVIEW_SHOTS;
  if (!folder) return;
  await fs.mkdir(folder, { recursive: true });
  await page.screenshot({ path: path.join(folder, name + '.png'), animations: 'disabled' });
};

test('Files recovers an interrupted picture without losing the chat draft', async () => {
  const f = await open({ width: 1560, height: 860, colorScheme: 'light' });
  const name = 'نقشه overview.png';
  const picture = f.view.getByRole('img', { name, exact: true });
  const draft = f.page.getByLabel('Message Elpis', { exact: true });
  const retry = f.view.getByRole('button', { name: 'Retry preview' });
  try {
    const data = await f.page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1800;
      canvas.height = 1200;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#ecf6f5'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = ctx.fillStyle = '#186c64';
      ctx.lineWidth = 6; ctx.font = '58px sans-serif'; ctx.textAlign = 'center';
      for (let i = 0; i < 3; i++) {
        const x = 70 + 580 * i;
        ctx.strokeRect(x, 444, 500, 300);
        if (i) ctx.fillRect(x - 80, 590, 80, 6);
        ctx.fillText(['Draft', 'Review', 'Delivery'][i]!, x + 250, 608);
      }
      return canvas.toDataURL().split(',')[1]!;
    });
    const file = path.join(CWD, name);
    const bytes = Buffer.from(data, 'base64');
    await fs.writeFile(file, bytes);
    await draft.fill('Keep the draft.');
    await openFilesTab(f, 680);
    let attempts = 0;
    await f.page.route('**/api/file/asset?**', route => ++attempts === 1 ? route.abort() : route.continue());
    await f.row(name).click();
    await f.view.getByRole('alert').waitFor({ timeout: 3500 });
    assert.equal(await picture.count(), 0, 'a broken image must not be left in Files');
    assert.equal(attempts, 1);
    await reviewPreview(f.page, 'preview-unavailable');
    await retry.focus(); await retry.press('Enter');
    await eventually(async () => assert.equal(await picture.evaluate(node => (node as HTMLImageElement).naturalWidth), 1800));
    assert.equal(attempts, 2);
    assert.equal(await f.view.getByRole('alert').count(), 0);
    assert.equal(await draft.inputValue(), 'Keep the draft.');
    await reviewPreview(f.page, 'preview-restored');
    const original = await picture.boundingBox();
    assert.ok(original && original.width < 900);
    await picture.click();
    await eventually(async () => assert.ok(((await picture.boundingBox())?.width ?? 0) >= 1800));
    await f.page.keyboard.press('Escape');
    await eventually(async () => assert.equal((await picture.boundingBox())?.width, original.width));
    await fs.writeFile(file, bytes.subarray(0, 24));
    await f.side.getByRole('button', { name: 'Refresh files', exact: true }).click();
    await retry.waitFor({ timeout: 3500 });
    await fs.unlink(file);
    await retry.click();
    await f.view.getByRole('alert').filter({ hasText: /No such file|no longer|not found|find this file/i }).waitFor();
    await fs.writeFile(file, bytes);
    await retry.click();
    await picture.waitFor();
    assert.equal(await draft.inputValue(), 'Keep the draft.');
    assert.equal(await f.tabs.getByRole('tab').count(), 1);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('the active chat tab stays inside the strip when Files narrows a chat', async () => {
  const f = await open({ width: 1480, height: 850, colorScheme: 'dark' });
  try {
    const tabs = f.page.getByRole('tablist', { name: 'Chat tabs' });
    await f.page.locator('.thread-row[data-thread-id="chat-b"] .thread-link').click({ button: 'middle' });
    await f.page.locator('.thread-row[data-thread-id="chat-c"] .thread-link').click({ button: 'middle' });
    const last = tabs.getByRole('tab').last();
    await last.click();
    await openFilesTab(f, 768);
    const checkTab = (narrow: boolean) => eventually(async () => {
      const { visible, close, overflow } = await tabs.evaluate(list => {
        const area = list.getBoundingClientRect();
        const active = list.querySelector('.task-tab.active')!;
        const box = active.getBoundingClientRect();
        const end = active.lastElementChild!.getBoundingClientRect();
        return {
          visible: box.left >= area.left - 1 && box.right <= area.right + 1,
          close: active.contains(document.elementFromPoint(end.right - 2, end.top + end.height / 2)),
          overflow: list.scrollWidth > list.clientWidth,
        };
      });
      if (narrow) assert.equal(overflow, true, 'exercise a narrow tab strip');
      assert.ok(visible && close, 'the active tab including its close control stays on screen');
    });
    await checkTab(true);
    await reviewPreview(f.page, 'split-active-tab');
    await tabs.getByRole('tab').first().click();
    await checkTab(false);
    await last.click();
    await checkTab(true);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('the tree can be hidden and shown; large text is paged, binary says so, and an image shows as itself', async () => {
  await fs.mkdir(CWD, { recursive: true });
  const f = await open();
  try {
    await fs.writeFile(path.join(CWD, 'blob.bin'), Buffer.from([1, 2, 0, 3]));
    await fs.writeFile(path.join(CWD, 'big.txt'), 'a'.repeat(600 * 1024));
    await fs.writeFile(path.join(CWD, 'shot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP4z8DAwMDAxMDAwAAAHQAHAS/1UvQAAAAASUVORK5CYII=', 'base64'));
    await openFilesTab(f);
    await f.side.getByRole('button', { name: 'Refresh files', exact: true }).click();
    await f.row('blob.bin').click();
    await f.view.getByText('This is a binary file, so it is not shown here.').waitFor();
    await f.row('big.txt').click();
    await f.view.getByRole('region', { name: 'Read-only file contents' }).waitFor();
    assert.equal(await f.editor('big.txt').count(), 0);
    await f.view.getByRole('button', { name: 'Next page', exact: true }).click();
    await f.view.getByText(/Page 2 of/).waitFor();
    await f.row('shot.png').click();
    const picture = f.view.getByRole('img', { name: 'shot.png', exact: true });
    await picture.waitFor();
    await eventually(async () => assert.equal(await picture.evaluate(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth), 2, 'an image file is shown as the picture it is'));
    await f.side.getByRole('button', { name: 'Hide file tree', exact: true }).click();
    assert.equal(await f.tree.count(), 0);
    await f.side.getByRole('button', { name: 'Show file tree', exact: true }).click();
    await f.tree.waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('reopening a file recovers a private draft, protects a newer file and clears the draft on discard or save', async () => {
  const f = await open();
  const file = 'src/lib/parser.ts', disk = path.join(CWD, file);
  const draft = '// unsaved متن فارسی 927\n', external = '// independent update\n';
  const editor = f.editor(file);
  const reopen = async () => {
    await f.page.reload();
    await f.open('chat-a');
    await f.ref('src/lib/parser.ts:2-3').click();
    await editor.waitFor();
  };
  try {
    await f.ref('src/lib/parser.ts:2-3').click();
    await editor.fill(draft);
    await reopen();
    assert.equal(await editor.inputValue(), draft);
    await f.tabs.getByRole('img', { name: 'Unsaved changes' }).waitFor();
    assert.equal(await fs.readFile(disk, 'utf8'), PROJECT[file]);
    assert.ok(!JSON.stringify(f.posts).includes('unsaved متن فارسی 927'), 'unsaved text stays out of bridge requests');

    await fs.writeFile(disk, external);
    await reopen();
    assert.equal(await editor.inputValue(), draft);
    await f.view.getByRole('alert').filter({ hasText: /changed on disk/ }).waitFor();
    await editor.press('Control+s');
    assert.equal(await fs.readFile(disk, 'utf8'), external);
    assert.equal(f.posts.filter(post => post.path === '/api/file').length, 0);
    await f.view.getByRole('button', { name: 'Revert changes' }).click();
    await reopen();
    assert.equal(await editor.inputValue(), external);
    await editor.fill(draft);
    await reopen();
    await editor.press('Control+s');
    await f.tabs.getByRole('img', { name: 'Unsaved changes' }).waitFor({ state: 'detached' });
    assert.equal(await fs.readFile(disk, 'utf8'), draft);
    await fs.writeFile(disk, external);
    await reopen();
    assert.equal(await editor.inputValue(), external, 'a saved draft never returns over later changes');

    await editor.fill('Deliberately discarded');
    await f.tabs.getByRole('button', { name: 'Close parser.ts', exact: true }).click();
    await f.page.getByRole('alertdialog').getByRole('button', { name: 'Discard', exact: true }).click();
    await reopen();
    assert.equal(await editor.inputValue(), external);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
