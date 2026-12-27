// The real Files tree and chat links against the bridge's file reader. Measure from the
// dispatched click through a painted content frame, including layout and deferred highlighting.
import type { Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs/promises') = require('node:fs/promises');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { fixture } = require('./parity-fixture.cts');
const { widenSidePanel } = require('./controls.cts');
type Sample = { name: string; paintMs: number; longestTaskMs: number; rows: number; heapBytes: number };
type Probe = { start: number; paint: number; tasks: { start: number; duration: number }[]; observer: PerformanceObserver };
type ProbeWindow = Window & { fileProbe?: Probe };

async function arm(page: Page, action: 'open' | 'click' | 'keydown' = 'open') {
  await page.evaluate(action => {
    const target = window as ProbeWindow;
    target.fileProbe?.observer.disconnect();
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) target.fileProbe?.tasks.push({ start: entry.startTime, duration: entry.duration });
    });
    const probe = { start: 0, paint: 0, tasks: [], observer };
    target.fileProbe = probe;
    observer.observe({ type: 'longtask' });
    document.addEventListener(action === 'open' ? 'click' : action, () => {
      probe.start = performance.now();
      if (action !== 'open') return;
      const frame = () => {
        const text = document.querySelector<HTMLTextAreaElement>('.fe-text');
        const preview = document.querySelector('.cm-content, [aria-label="Read-only file contents"]');
        if ((text?.value || preview?.textContent) && (text ?? preview)?.getBoundingClientRect().height) {
          requestAnimationFrame(() => { probe.paint = performance.now(); });
        } else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }, { capture: true, once: true });
  }, action);
}

async function finish(page: Page) {
  return page.evaluate(async () => {
    const probe = (window as ProbeWindow).fileProbe!;
    if (!probe.start) throw new Error('File interaction did not dispatch');
    // For interactions, allow a paint after the expected state before draining pending entries.
    if (!probe.paint) await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const end = probe.paint || performance.now();
    for (const entry of probe.observer.takeRecords()) probe.tasks.push({ start: entry.startTime, duration: entry.duration });
    probe.observer.disconnect();
    const tasks = probe.tasks.filter(task => task.start + task.duration >= probe.start);
    return {
      elapsedMs: end - probe.start,
      longestTaskMs: Math.max(0, ...tasks.map(task => task.duration)),
      rows: document.querySelectorAll('.fe-line,.fe-gutter-line,.cm-line').length,
    };
  });
}

test('large Rust files paint within 200 ms and keep visible rows and main-thread tasks bounded', async () => {
  const progress = (phase: string) => process.env.ELPIS_PERF_REPORT ? fs.appendFile(`${process.env.ELPIS_PERF_REPORT}.log`, `${Date.now()} ${phase}\n`) : Promise.resolve();
  await progress('preparing');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'elpis-file-open-'));
  const files = await import('../bridge/files.mts');
  const rust = path.resolve(__dirname, '../../../codex-rs');
  // The configuration tests now live in separate modules. Keep at least the old
  // 13,538 lines and 431,506 bytes, still on the non-paged editor path.
  const config = path.join(rust, 'core/src/config');
  const modules = (await fs.readdir(config)).filter(file => file.endsWith('_tests.rs')).sort();
  let sample = '';
  for (const file of modules) {
    sample += await fs.readFile(path.join(config, file), 'utf8') + '\n';
    if (Buffer.byteLength(sample) >= 431_506 && sample.split('\n').length > 13_538) break;
  }
  assert.ok(Buffer.byteLength(sample) >= 431_506 && Buffer.byteLength(sample) <= files.MAX_VIEW);
  assert.ok(sample.split('\n').length > 13_538);
  const sourceFiles = [
    'core/src/session/tests.rs', 'tui/src/bottom_pane/chat_composer.rs',
    null, 'tui/src/app/tests.rs', 'core/tests/suite/code_mode.rs',
  ];
  const names: string[] = [];
  await fs.mkdir(path.join(root, 'src'));
  for (const [index, file] of sourceFiles.entries()) {
    const name = `real-${index}.rs`; names.push(name);
    const destination = path.join(root, 'src', name);
    if (file === null) await fs.writeFile(destination, sample);
    else await fs.copyFile(path.join(rust, file), destination);
  }
  const generated = Array.from({ length: 20_000 }, (_, line) => `// Rust line ${line + 1}`).join('\n');
  await fs.writeFile(path.join(root, 'src/generated.rs'), generated); names.push('generated.rs');
  const paged = Array.from({ length: 40_000 }, (_, line) => `// Paged Rust line ${line + 1}`).join('\n');
  await fs.writeFile(path.join(root, 'src/paged.rs'), paged); names.push('paged.rs');
  // A file selection used to rebuild every sibling's actions. Keep the existing
  // response budgets while opening the same files among hundreds of other entries.
  for (let i = 0; i < 500; i++) await fs.writeFile(path.join(root, 'src', 'z-sibling-' + i + '.ts'), '');
  const reads: number[] = [];
  const f: { page: Page; errors: string[]; open(id: string): Promise<void>; close(): Promise<void> } = await fixture({
    cwd: root, width: 1440, height: 900,
    ...(process.env.ELPIS_TEST_STATIC_DIR ? { staticDir: process.env.ELPIS_TEST_STATIC_DIR } : {}),
    chat: [['file-perf', 'Show the Rust', '`src/generated.rs:19000`, `src/paged.rs:39000` and `src/z-sibling-499.ts`'], ['tail', 'Ready', 'Ready.']],
    routes: {
      '/api/files/dir': (_body: unknown, url: URL) => files.listDirectory(root, url.searchParams.get('dir') ?? ''),
      '/api/file': async (body: unknown, url: URL) => {
        if (body && typeof body === 'object') {
          const edit = body as { path?: unknown; content?: unknown; mtimeMs?: unknown };
          return files.writeFile(root, edit.path, edit.content, edit.mtimeMs);
        }
        const result = await files.readFile(root, url.searchParams.get('path'), {
          ...(url.searchParams.has('page') ? { page: Number(url.searchParams.get('page')) } : {}),
          ...(url.searchParams.has('line') ? { line: Number(url.searchParams.get('line')) } : {}),
          ...(url.searchParams.has('mtimeMs') ? { mtimeMs: Number(url.searchParams.get('mtimeMs')) } : {}),
        });
        reads.push(Buffer.byteLength(JSON.stringify(result))); return result;
      },
    },
  });
  await progress('fixture ready');
  const samples: Sample[] = [];
  const interactions: { name: string; elapsedMs: number; longestTaskMs: number; rows: number }[] = [];
  async function measure(name: string, event: 'click' | 'keydown', run: () => Promise<void>) {
    await arm(f.page, event);
    await run();
    interactions.push({ name, ...await finish(f.page) });
  }
  try {
    await f.open('chat-a');
    await progress('chat ready');
    await f.page.getByRole('button', { name: 'Show side panel', exact: true }).click();
    const side = f.page.getByRole('region', { name: 'Side panel', exact: true });
    await side.getByRole('button', { name: 'New side panel tab', exact: true }).click();
    await f.page.getByRole('menuitem', { name: 'Files', exact: true }).click();
    await widenSidePanel(f.page, 700);
    const panelWidth = () => side.evaluate((element: HTMLElement) => Math.round(element.getBoundingClientRect().width));
    const treeWidth = await panelWidth();
    const divider = side.getByRole('separator', { name: 'Resize side panel' });
    let viewerWidth: number | undefined;
    const tree = side.getByRole('tree', { name: 'Project files' });
    await tree.getByRole('treeitem', { name: 'src', exact: true }).click();
    const item = (name: string) => tree.getByRole('treeitem', { name, exact: true });
    await item('generated.rs').waitFor();
    await item('src').press('End');
    const last = item('z-sibling-499.ts');
    await last.waitFor();
    assert.ok(await last.evaluate((el: HTMLElement) => el === document.activeElement && el.getBoundingClientRect().bottom <= el.parentElement!.getBoundingClientRect().bottom + 1));
    assert.equal(await last.getAttribute('aria-setsize'), String(500 + names.length));
    await last.press('ArrowUp');
    assert.ok(await item('z-sibling-498.ts').evaluate((el: HTMLElement) => el === document.activeElement));
    await f.page.keyboard.press('ArrowLeft');
    assert.ok(await item('src').evaluate((el: HTMLElement) => el === document.activeElement));
    await item('generated.rs').waitFor();
    assert.ok(await tree.getByRole('treeitem').count() < 100, 'the side panel only needs nearby files');

    const cdp = await f.page.context().newCDPSession(f.page);
    const trace: unknown[] = [];
    if (process.env.ELPIS_PERF_TRACE) {
      cdp.on('Tracing.dataCollected', (data: { value: unknown[] }) => trace.push(...data.value));
      await cdp.send('Tracing.start', { categories: 'devtools.timeline,v8,blink.user_timing' });
    }
    await cdp.send('HeapProfiler.collectGarbage');
    const initial = (await cdp.send('Runtime.getHeapUsage')).usedSize;
    for (const name of names) {
      await progress(`opening ${name}`);
      // Close the previous document so the probe cannot mistake it for the new file.
      const close = side.getByRole('button', { name: /^Close .*\.rs$/ });
      if (await close.count()) {
        await close.first().click();
        assert.equal(await panelWidth(), treeWidth, 'closing the last file restores the file list width');
      }
      await cdp.send('HeapProfiler.collectGarbage');
      await arm(f.page);
      await tree.getByRole('treeitem', { name, exact: true }).click();
      await f.page.waitForFunction(() => (window as ProbeWindow).fileProbe?.paint);
      await f.page.waitForTimeout(500);
      await side.locator('.cm-content [class*="hljs-"]').first().waitFor();
      const { elapsedMs: paintMs, ...measured } = await finish(f.page);
      samples.push({ name, paintMs, ...measured, heapBytes: (await cdp.send('Runtime.getHeapUsage')).usedSize - initial });
      if (viewerWidth === undefined) {
        const before = await panelWidth();
        await divider.press('ArrowRight');
        viewerWidth = await panelWidth();
        assert.equal(viewerWidth, before - 32, 'the divider narrows the file viewer');
      } else {
        assert.equal(await panelWidth(), viewerWidth, 'a new file restores the chosen viewer width');
      }
      await progress(`painted ${name}: ${JSON.stringify(samples.at(-1))}`);
    }
    await measure('jump-paged', 'click', async () => {
      await f.page.locator('.message.agent').getByRole('button', { name: 'src/paged.rs:39000', exact: true }).click();
      await f.page.waitForFunction(() => document.querySelector('.cm-line.hit')?.textContent?.includes('Paged Rust line 39000'));
    });
    assert.equal(await side.getByRole('textbox', { name: 'Contents of src/paged.rs', exact: true }).count(), 0, 'partial source cannot accidentally overwrite the full file');
    await measure('previous-page', 'click', async () => {
      await side.getByRole('button', { name: 'Previous page', exact: true }).click();
      await f.page.waitForFunction(() => {
        const text = document.querySelector('.cm-content')?.textContent;
        return text?.includes('Paged Rust line') && !text.includes('Paged Rust line 39000');
      });
    });
    await measure('jump-editable', 'click', async () => {
      await f.page.locator('.message.agent').getByRole('button', { name: 'src/generated.rs:19000', exact: true }).click();
      await f.page.waitForFunction(() => {
        const line = document.querySelector('.fe-line.hit,.cm-line.hit');
        return line?.textContent?.includes('Rust line 19000');
      });
    });
    const visible = await f.page.locator('.fe-line.hit,.cm-line.hit').first().boundingBox();
    const viewer = await side.getByRole('region', { name: 'File viewer' }).boundingBox();
    assert(visible && viewer && visible.y >= viewer.y && visible.y < viewer.y + viewer.height, 'requested line is on screen');
    const code = side.getByRole('textbox', { name: 'Contents of src/generated.rs', exact: true });
    await code.focus();
    await measure('edit', 'keydown', async () => {
      await f.page.keyboard.press('Control+End');
      await f.page.keyboard.type('\n// saved edit');
      await f.page.waitForFunction(() => window.__elpisHasUnsavedFiles === true);
    });
    const save = async () => {
      await f.page.keyboard.press('Control+s');
      await f.page.waitForFunction(() => window.__elpisHasUnsavedFiles === false);
    };
    await measure('save', 'keydown', save);
    assert.equal(await fs.readFile(path.join(root, 'src/generated.rs'), 'utf8'), `${generated}\n// saved edit`);
    await measure('undo', 'keydown', async () => {
      await f.page.keyboard.press('Control+z');
      await f.page.waitForFunction(() => window.__elpisHasUnsavedFiles === true);
    });
    await measure('save-after-undo', 'keydown', save);
    assert.equal(await fs.readFile(path.join(root, 'src/generated.rs'), 'utf8'), generated, 'undo survives saving a virtualized document');
    assert.deepEqual(f.errors, []);
    if (process.env.ELPIS_PERF_TRACE) {
      const complete = new Promise<void>(resolve => cdp.once('Tracing.tracingComplete', () => resolve()));
      await cdp.send('Tracing.end'); await complete;
      await fs.writeFile(process.env.ELPIS_PERF_TRACE, JSON.stringify({ traceEvents: trace }));
    }
    if (process.env.ELPIS_SHOTS) await f.page.screenshot({ path: path.join(process.env.ELPIS_SHOTS, 'rust-file-line-19000.png') });
    const report = { samples, interactions, maxResponseBytes: Math.max(...reads) };
    console.log(JSON.stringify(report));
    if (process.env.ELPIS_PERF_REPORT) await fs.writeFile(process.env.ELPIS_PERF_REPORT, JSON.stringify(report, null, 2));
    for (const sample of samples) {
      assert.ok(sample.paintMs <= 200, `${sample.name}: first paint ${sample.paintMs.toFixed(1)} ms exceeds 200 ms`);
    }
    for (const sample of [...samples, ...interactions]) {
      assert.ok(sample.longestTaskMs < 50, `${sample.name}: main-thread task ${sample.longestTaskMs} ms exceeds 50 ms`);
      assert.ok(sample.rows <= 240, `${sample.name}: ${sample.rows} DOM rows must depend on the viewport`);
    }
    await f.page.locator('.message.agent').getByRole('button', { name: 'src/z-sibling-499.ts', exact: true }).click();
    await last.waitFor();
    const lastRowVisible = () => last.evaluate(el => {
      const area = el.closest('[role="tree"]')!.getBoundingClientRect();
      const bounds = el.getBoundingClientRect();
      return el.getAttribute('aria-selected') === 'true' && bounds.top >= area.top - 1 && bounds.bottom <= area.bottom + 1;
    });
    await f.page.waitForFunction(() => {
      const tree = document.querySelector('[role="tree"][aria-label="Project files"]')!;
      return tree.scrollTop > 0 && tree.scrollHeight - tree.scrollTop - tree.clientHeight < 12;
    }, null, { timeout: 3500 });
    assert.ok(await lastRowVisible(), 'the chat link reveals the last file');
    const before = await tree.evaluate(el => el.clientHeight);
    await f.page.setViewportSize({ width: 1440, height: 740 });
    await f.page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.ok(await tree.evaluate(el => el.clientHeight) < before);
    assert.ok(await lastRowVisible(), 'a shorter pane keeps the revealed file in view');
    await tree.evaluate(el => { el.scrollTop = 0; });
    await f.page.setViewportSize({ width: 1440, height: 680 });
    await f.page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.equal(await tree.evaluate(el => el.scrollTop), 0, 'resizing after scrolling away respects that position');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); await fs.rm(root, { recursive: true, force: true }); }
});
