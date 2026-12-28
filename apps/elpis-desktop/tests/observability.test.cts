// 5 Nov, Masih: "I don't see an observability in Elpis gui ... it already was there with a logo I had approved." The
// sidebar's Observability (pulse icon) shows the TUI's /dashboard page, DeepSeek's Trajectory, for the selected chat: its
// turns, tool calls, cache share and cache-break cause come from the chat's own rollout, read by the bridge.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { assertReachable, assertSectionSwitch, assertUiFit } = require('./ui-fit.cts');
const fs = require('node:fs/promises');
const path = require('node:path');
const { loveSpotFixture } = require('./love-spot-fixture.cts');
const { fixture: parityFixture } = require('./parity-fixture.cts');

const line = (timestamp: string, type: string, payload: unknown) => JSON.stringify({ timestamp, type, payload });
const usage = (input: number, cached: number, output: number) => ({ usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 5, total_tokens: input + output } });
/** The same rollout as codex-rs/elpis-trajectory/src/projection_tests.rs: a tool call, a cache hit, a Ledger change that
 * breaks the cache, and a second turn. */
const ROLLOUT = [
  line('2026-11-05T10:00:00.000Z', 'session_meta', { id: 'thread-1', cwd: '/w', model_provider: 'openai', base_instructions: { text: 'You are Elpis.' } }),
  line('2026-11-05T10:00:00.000Z', 'turn_context', { model: 'gpt-6.1-terra' }),
  line('2026-11-05T10:00:00.000Z', 'world_state', { full: true, state: { agents_md: {} } }),
  line('2026-11-05T10:00:00.000Z', 'event_msg', { type: 'task_started', started_at: 1793872800, model_context_window: 400000 }),
  line('2026-11-05T10:00:00.200Z', 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'List the files' }] }),
  line('2026-11-05T10:00:01.000Z', 'response_item', { type: 'function_call', name: 'exec_command', arguments: '{"cmd":"ls"}', call_id: 'call-1' }),
  line('2026-11-05T10:00:02.000Z', 'token_usage_record', usage(10000, 0, 50)),
  line('2026-11-05T10:00:02.500Z', 'response_item', { type: 'function_call_output', call_id: 'call-1', output: 'Exit code: 2\nls: no such file' }),
  line('2026-11-05T10:00:04.000Z', 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'The folder is empty.' }] }),
  line('2026-11-05T10:00:04.000Z', 'token_usage_record', usage(10200, 9000, 20)),
  line('2026-11-05T10:00:05.000Z', 'event_msg', { type: 'task_complete', time_to_first_token_ms: 700 }),
  line('2026-11-05T10:01:00.000Z', 'world_state', { full: false, state: { agents_md: {} } }),
  line('2026-11-05T10:01:00.000Z', 'event_msg', { type: 'task_started', started_at: 1793872860 }),
  line('2026-11-05T10:01:00.100Z', 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Again' }] }),
  line('2026-11-05T10:01:02.000Z', 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] }),
  line('2026-11-05T10:01:02.000Z', 'token_usage_record', usage(10400, 1000, 10)),
].join('\n');

test('Smart Prune history spans chats, pages attempts and opens the exact original/compact evidence in both themes', async () => {
  for (const colorScheme of ['light', 'dark']) {
    const first = { attemptId: 'p1', threadId: 'chat-a', chatTitle: 'Parser audit', timestamp: 'Saved first', turnId: 't1', turnNumber: 1,
      model: 'Local pruner', reasoningEffort: 'low', estimatedSourceTokens: 1200, estimatedAdmittedTokens: 200, estimatedSavedTokens: 1000, note: null };
    const second = { ...first, attemptId: 'p2', threadId: 'chat-b', chatTitle: 'Docs audit' };
    const unchanged = { ...first, attemptId: 'p3', chatTitle: 'Unchanged', estimatedAdmittedTokens: 1200, estimatedSavedTokens: 0 };
    const grew = { ...first, attemptId: 'p4', chatTitle: 'Longer', estimatedAdmittedTokens: 1300 };
    const original = 'Exact original output\nwith retained whitespace\n' + 'long_word_'.repeat(50);
    let detailReads = 0;
    const f = await parityFixture({ colorScheme, width: 1280, routes: {
      '/api/smart-prune': (_body: unknown, url: URL) => url.searchParams.has('cursor')
        ? { data: [grew, second], nextCursor: null, unreadable: 1 } : { data: [first, unchanged], nextCursor: 'next', unreadable: 1 },
      '/api/smart-prune/chat-a/p1': () => { detailReads++; return { record: { ...first, items: [{ callId: 'c1', description: 'Build output',
        estimatedSourceTokens: 1200, estimatedAdmittedTokens: 200, decision: 'Replaced', kept: 'Compiler errors', original,
        compact: 'Error: missing name', diff: '--- Original\n+++ Compact\n@@ -1,3 +1,3 @@\n retained first\n-Removed source line\n+Error: missing name\n retained end' }] } }; },
      '/api/smart-prune/chat-b/p2': () => ({ record: { ...second, items: [{ callId: 'c2', description: 'Search output',
        estimatedSourceTokens: 100, estimatedAdmittedTokens: 100, decision: 'Original kept', kept: null, original: 'All search results', compact: null, diff: null },
        { callId: 'c3', description: 'Document', estimatedSourceTokens: 1100, estimatedAdmittedTokens: 100,
          decision: 'Replaced', kept: null, original: 'All sections', compact: 'Outline', diff: null }] } }),
    } });
    try {
      const { page } = f;
      await page.locator('.nav-list').getByRole('button', { name: 'Observability', exact: true }).click();
      await assertSectionSwitch(page, ['Trajectory', 'Codebase', 'Smart Prune']);
      await page.getByRole('radio', { name: 'Smart Prune', exact: true }).click();
      const history = page.getByRole('region', { name: 'Smart Prune history' });
      await history.getByRole('button', { name: /Parser audit/ }).waitFor();
      assert.equal(detailReads, 0, 'list does not fetch full evidence');
      await history.getByText('1 saved record could not be read. The list is incomplete.').waitFor();
      await history.getByRole('button', { name: 'Load earlier savings' }).click();
      await history.getByRole('button', { name: /Docs audit/ }).waitFor();
      assert.equal(await history.getByRole('button', { name: /Unchanged|Longer/ }).count(), 0);
      assert.equal(await history.getByRole('button', { name: /Parser audit/ }).count(), 1);
      await history.getByRole('button', { name: /Parser audit/ }).click();
      await history.locator('.diff-line.add .diff-text').filter({ hasText: 'Error: missing name' }).waitFor();
      await history.locator('.diff-line.del .diff-text').filter({ hasText: 'Removed source line' }).waitFor();
      await history.locator('.diff-line.ctx .diff-text').filter({ hasText: 'retained first' }).waitFor();
      assert.equal(await history.locator('.diff-line.ctx .diff-sign').first().textContent(), '+');
      const evidenceColors = await history.evaluate((el: HTMLElement) => [
        '.diff-line.del .diff-sign', '.diff-line.del .diff-text', '.diff-line.add .diff-sign', '.diff-line.add .diff-text',
        '.diff-line.ctx .diff-sign', '.diff-line.ctx .diff-text',
      ].map(selector => getComputedStyle(el.querySelector(selector)!).color));
      const destructive = colorScheme === 'light' ? 'rgb(181, 16, 46)' : 'rgb(255, 33, 71)';
      const success = colorScheme === 'light' ? 'rgb(22, 112, 63)' : 'rgb(95, 211, 160)';
      assert.deepEqual(evidenceColors, [destructive, destructive, success, success, success, success]);
      assert.equal(await history.getByText('--- Original', { exact: true }).count(), 0, 'diff headers stay out of the evidence');
      assert.equal(await history.getByText('@@ -1,3 +1,3 @@', { exact: true }).count(), 0, 'hunk noise stays out of the evidence');
      await history.getByText('Full original output', { exact: true }).click();
      assert.equal(await history.locator('pre').first().textContent(), original);
      if (colorScheme === 'dark') await page.setViewportSize({ width: 390, height: 900 });
      assert.equal(await history.evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth), true, 'comparison fits a narrow view');
      const toggle = history.getByText('What Smart Prune removed and admitted', { exact: true });
      await toggle.click();
      assert.equal(await history.locator('.diff-line.del').first().isVisible(), false);
      await toggle.press('Enter');
      await history.locator('.diff-line.del').first().waitFor();
      const downloadEvent = page.waitForEvent('download');
      await history.getByRole('button', { name: 'Save HTML' }).click();
      const download = await downloadEvent;
      assert.match(download.suggestedFilename(), /Parser audit.*\.html$/);
      const html = await fs.readFile(await download.path(), 'utf8');
      assert.ok(html.includes('<summary>What changed</summary>') && html.includes('Removed source line'));
      await page.keyboard.press('Escape');
      await history.getByRole('button', { name: /Parser audit/ }).waitFor();
      assert.equal(await history.getByRole('button', { name: /Parser audit/ }).evaluate((el: HTMLElement) => el === document.activeElement), true);
      await history.getByRole('button', { name: /Parser audit/ }).click();
      await history.getByRole('button', { name: 'Back to prune history' }).click();
      await history.getByRole('button', { name: /Docs audit/ }).click();
      await history.getByText('Original kept unchanged', { exact: true }).waitFor();
      await history.getByText('Smart Prune removed nothing; the main model received the original output.', { exact: true }).waitFor();
      assert.equal(await history.getByText('Error: missing name', { exact: true }).count(), 0, 'other-chat evidence is gone');
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  }
});

test('Smart Prune empty, failed and recovered reads stay distinct; late detail cannot overwrite another chat', async () => {
  let fail = false, empty = true;
  let release: (() => void) | undefined;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const a = { attemptId: 'a', threadId: 'chat-a', chatTitle: 'Slow evidence', timestamp: '', turnId: 't', turnNumber: null,
    model: 'Local', reasoningEffort: 'low', estimatedSourceTokens: 1000, estimatedAdmittedTokens: 900, estimatedSavedTokens: 100, note: null };
  const b = { ...a, attemptId: 'b', threadId: 'chat-b', chatTitle: 'Current evidence' };
  const unknown = { ...a, estimatedSourceTokens: null, estimatedAdmittedTokens: null, estimatedSavedTokens: null };
  const f = await parityFixture({ routes: {
    '/api/smart-prune': () => fail ? { __http: 503, error: 'History temporarily unavailable' } : { data: empty ? [unknown] : [a, b], nextCursor: null, unreadable: 0 },
    '/api/smart-prune/chat-a/a': async () => { await delayed; return { record: { ...a, note: 'STALE RECORD', items: [] } }; },
    '/api/smart-prune/chat-b/b': () => ({ record: { ...b,
      estimatedSourceTokens: null, estimatedAdmittedTokens: null, estimatedSavedTokens: null,
      note: 'CURRENT RECORD', items: [{ callId: 'unknown', description: 'Missing admission',
      estimatedSourceTokens: 100, estimatedAdmittedTokens: 100, decision: 'Evidence missing', kept: null,
      original: 'Original still readable', compact: null, diff: null }] } }),
  } });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Observability', exact: true }).click();
    await page.getByRole('radio', { name: 'Smart Prune', exact: true }).click();
    const history = page.getByRole('region', { name: 'Smart Prune history' });
    await history.getByText('No token savings recorded yet.').waitFor();
    fail = true;
    await history.getByRole('button', { name: 'Refresh prune history' }).click();
    await history.getByRole('alert').waitFor();
    assert.equal(await history.getByText('No token savings recorded yet.').count(), 0);
    fail = false; empty = false;
    await history.getByRole('button', { name: 'Retry', exact: true }).click();
    await history.getByRole('button', { name: /Slow evidence/ }).click();
    await history.getByRole('status').waitFor();
    await history.getByRole('button', { name: 'Back to prune history' }).click();
    await history.getByRole('button', { name: /Current evidence/ }).click();
    await history.getByText('CURRENT RECORD', { exact: true }).waitFor();
    await history.getByText('Committed replacement evidence is unavailable.').waitFor();
    assert.equal(await history.getByText('Original kept unchanged', { exact: true }).count(), 0);
    assert.equal(await history.locator('meter').count(), 0, 'missing evidence does not claim a measured result');
    release?.();
    await page.waitForTimeout(100);
    assert.equal(await history.getByText('STALE RECORD', { exact: true }).count(), 0);
    assert.equal(await history.getByText('CURRENT RECORD', { exact: true }).count(), 1);
    assert.deepEqual(f.errors, []);
  } finally { release?.(); await f.close(); }
});

test('Observability shows the selected chat as the Trajectory page, names it, and its Chat menu picks another; with no chat it asks for one', async () => {
  const id = '00000000-0000-4000-8000-0000000000a1', other = '00000000-0000-4000-8000-0000000000a2';
  const rollouts: Record<string, string> = {};
  let rollout = '';
  const f = await loveSpotFixture({ configureClient: (client: { readThreadMetadata: (threadId: string) => Promise<{ id: string; path: string }>; git: (threadId: string, view: string) => Promise<object> }) => {
    client.readThreadMetadata = async threadId => ({ id: threadId, path: rollouts[threadId] ?? rollout });
    // The project's loose ends (5 Nov): the first chat's folder is a repository, the other's is not.
    client.git = async (threadId, view) => { if (view !== 'health') return {}; if (threadId !== id) throw Object.assign(new Error('not a Git repository'), { status: 409 }); return { branch: 'main', uncommitted: 3, worktrees: 2, unmerged: { local: 1, remote: 4 }, stashes: 1 }; };
  } });
  try {
    rollout = path.join(f.root, 'rollout.jsonl'); await fs.writeFile(rollout, ROLLOUT);
    const { page } = f;
    const nav = page.locator('.nav-list').getByRole('button', { name: 'Observability', exact: true });
    // Negative: no chat selected, so the page asks for one instead of showing another chat's history.
    await nav.click();
    await page.getByText('Choose a chat to see its trajectory or its project.').waitFor();
    assert.equal(await page.locator('.observability iframe').count(), 0);

    // A second, newer chat with its own rollout, for the Chat menu.
    rollouts[other] = path.join(f.root, 'other.jsonl');
    await fs.writeFile(path.join(f.root, 'other.jsonl'), ROLLOUT.replace(/List the files/g, 'Plan the garden').replace('thread-1', 'thread-2'));
    f.chats.push({ id: other, name: 'Plan the garden', preview: 'Plan the garden', updatedAt: 2000000000, cwd: f.directory, modelProvider: 'openai', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct', reason: null } });
    f.chats.push({ id, updatedAt: 1000000000, name: 'List the files', preview: 'List the files', cwd: f.directory, modelProvider: 'openai', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct', reason: null } });
    await page.reload(); await page.locator('.startup-splash').waitFor({ state: 'detached' });
    await page.locator(`aside [data-thread-id="${id}"] .thread-link`).click();
    await page.locator('.nav-list').getByRole('button', { name: 'Observability', exact: true }).click();
    const frame = page.frameLocator('.observability iframe');
    await frame.getByText('List the files').first().waitFor({ timeout: 20000 });
    const text = await frame.locator('body').innerText();
    for (const shown of ['exec_command', 'Again', 'Done.']) assert.ok(text.includes(shown), `the page shows "${shown}":\n${text.slice(0, 2000)}`);
    assert.match(text, /2 turns/, 'the footer counts the two turns');
    assert.match(text, /Cache hit \d+%/, 'the footer shows the cache share');
    await page.locator('.observability-health').waitFor();
    assert.equal((await page.locator('.observability-health').innerText()).replace(/\s+/g, ' ').trim(), 'Branch main Uncommitted 3 files Worktrees 2 Unmerged branches 1 here · 4 on GitHub Stashes 1');

    // The Chat menu names the chat shown; picking another shows that chat's trajectory, newest first in the list.
    const menu = page.getByRole('combobox', { name: 'Chat' });
    assert.equal((await menu.innerText()).trim(), 'List the files');
    const bar = page.locator('.observability-bar');
    const viewport = page.viewportSize()!;
    for (const width of [viewport.width, 390]) {
      await page.setViewportSize({ width, height: viewport.height });
      await assertUiFit(bar, 'Project details and page controls fit without clipping');
      await assertReachable(bar.locator('button'), 'Every page and the chat selector remain reachable');
      const positions = await bar.evaluate((el: HTMLElement) => {
        const bounds = (selector: string) => el.querySelector(selector)!.getBoundingClientRect();
        const pages = bounds('[role="radiogroup"]'), picker = bounds('[role="combobox"]'), project = bounds('dl');
        return { gap: project.top - Math.max(pages.bottom, picker.bottom), inset: project.left - pages.left };
      });
      assert.ok(positions.gap >= 8 && Math.abs(positions.inset) < 1, 'Project details start on a separate row aligned with the page switch');
      if (process.env.ELPIS_SHOTS) await page.screenshot({ path: `${process.env.ELPIS_SHOTS}/observability-${width}.png` });
    }
    await page.setViewportSize(viewport);
    const search = frame.getByRole('searchbox', { name: 'Search trajectory' });
    await search.fill('files');
    for (const theme of ['dark', 'light']) {
      await page.getByRole('button', { name: `Use ${theme} theme`, exact: true }).click();
      const colors = await frame.getByRole('banner').evaluate((header: HTMLElement) => {
        const surface = getComputedStyle(header.parentElement!);
        return { background: surface.backgroundColor, text: surface.color };
      });
      const rgb = (color: string) => color.match(/\d+/g)?.slice(0, 3).map(Number) ?? [];
      const paper = rgb(colors.background), ink = rgb(colors.text);
      assert.equal(paper.length, 3);
      assert.ok(paper.every((value, i) => theme === 'dark' ? value < ink[i]! : value > ink[i]!), `Trajectory should use ${theme} colors, got ${JSON.stringify(colors)}`);
      assert.equal(await search.inputValue(), 'files');
      assert.equal((await menu.innerText()).trim(), 'List the files');
    }
    await menu.click();
    const options = page.getByRole('option');
    await options.nth(1).waitFor(); // a slower machine draws the list a moment after the click (CI run 42088645101)
    assert.deepEqual((await options.allInnerTexts()).map((s: string) => s.trim()), ['Plan the garden', 'List the files']);
    await options.filter({ hasText: 'Plan the garden' }).click();
    await page.frameLocator('.observability iframe').getByText('Plan the garden').first().waitFor({ timeout: 20000 });
    assert.equal((await menu.innerText()).trim(), 'Plan the garden');
    await page.waitForTimeout(500);
    assert.equal(await page.locator('.observability-health').count(), 0, 'a folder outside Git shows no project numbers');
    assert.equal(await page.frameLocator('.observability iframe').getByText('List the files').count(), 0, 'the other chat is gone from the page');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a long branch leaves the trajectory and the last project count reachable in a short narrow window', async () => {
  const branch = 'feature/' + 'long-segment/'.repeat(15) + 'review';
  const f = await parityFixture({ width: 1280, storage: { 'elpis-sidebar-width': '480' }, routes: {
    '/api/threads/chat-a/git': () => ({ branch, uncommitted: 3, worktrees: 2, unmerged: { local: 1, remote: 4 }, stashes: 7 }),
  } });
  try {
    const { page } = f;
    await f.open('chat-a');
    await page.locator('.nav-list').getByRole('button', { name: 'Observability', exact: true }).click();
    const health = page.locator('.observability-health');
    await health.getByText(branch, { exact: true }).waitFor();
    const bar = page.locator('.observability-bar');
    for (const [width, headerInset, switchInset] of [[1280, 16, 16], [820, 16, 12], [390, 12, 12]] as const) {
      await page.setViewportSize({ width, height: 480 });
      const insets = await bar.evaluate((el: HTMLElement) => {
        const header = el.closest('.workspace')!.querySelector('.workspace-header')!;
        const pages = el.querySelector('[role="radiogroup"]')!;
        return [parseFloat(getComputedStyle(header).paddingInlineStart),
          pages.getBoundingClientRect().left - el.getBoundingClientRect().left];
      });
      assert.deepEqual(insets, [headerInset, switchInset],
        `At ${width}px the switch follows the header unless the sidebar leaves a pane below 360px`);
    }
    const trajectory = page.locator('iframe[title="Trajectory"]');
    const box = await trajectory.boundingBox();
    assert.ok(box && box.height >= 100 && box.y + box.height <= 481, 'The trajectory stays in view');
    const stashes = health.getByText('7', { exact: true });
    await stashes.scrollIntoViewIfNeeded();
    assert.ok(await stashes.evaluate((el: HTMLElement) => {
      const bounds = el.closest('dl')!.getBoundingClientRect();
      const count = el.getBoundingClientRect();
      return count.top >= bounds.top - 1 && count.bottom <= bounds.bottom + 1;
    }), 'The last project count can be read');
    await assertReachable(page.locator('.observability-bar button'), 'Page and chat controls remain reachable');
  } finally { await f.close(); }
});

test('a Smart Prune report opened from chat closes by mouse or Escape without leaving the conversation', async () => {
  const command = { type: 'commandExecution', id: 'cmd', command: 'inspect', status: 'completed', aggregatedOutput: 'old', exitCode: 0 };
  const prune = { type: 'smartPrune', id: 'record', prune: {
    attemptId: 'attempt', callId: 'cmd', tool: 'inspect', sourceTokens: 90, admittedTokens: 5, kept: 'the result', failureReason: null,
  } };
  const f = await parityFixture({ chat: [['turn', 'Read the result', 'The result is ready.', [command, prune]]], routes: {
    '/api/threads/chat-a/smart-prune/attempt/cmd': () => ({ original: 'old', compact: 'new', diff: null }),
  } });
  try {
    const { page } = f;
    await f.open('chat-a');
    await page.locator('.worked-for > summary').click();
    await page.locator('.activity-group > summary').click();
    const entry = page.getByRole('button', { name: /Smart Prune.*inspect/ });
    const report = page.getByRole('region', { name: 'Smart Prune comparison' });
    for (const via of ['mouse', 'Escape']) {
      await entry.click();
      await report.getByText('new', { exact: true }).waitFor();
      if (via === 'mouse') await report.getByRole('button', { name: 'Close report' }).click();
      else await page.keyboard.press('Escape');
      await report.waitFor({ state: 'detached' });
      assert.equal(await f.shown(), 'chat-a');
      assert.equal(await entry.isVisible(), true);
    }
  } finally { await f.close(); }
});

test('Trajectory keeps the desktop palette, type and controls during a live theme change', async () => {
  const { STARTER_THEME } = require('../lib/theme-palettes.ts');
  const custom = {
    ...STARTER_THEME, id: 'custom-bay', name: 'Bay',
    light: { ...STARTER_THEME.light, background: '#eaf2fa', foreground: '#18263c', accent: '#355180' },
    dark: { ...STARTER_THEME.dark, background: '#111f2c', foreground: '#eaf2fa', accent: '#a0d4f9' },
  };
  const sample = require('../../elpis-trajectory/fixtures/sample.json');
  for (const preferences of [
    {},
    { selectedPalette: 'palette-teal', interfaceSize: 's', interfaceFont: 'serif', cornerStyle: 'rounded' },
    { selectedPalette: custom.id, customThemes: JSON.stringify([custom]), interfaceSize: 'l', cornerStyle: 'sharp' },
  ]) {
    let reads = 0;
    const f = await parityFixture({
      storage: { 'elpis-preferences-v1': JSON.stringify(preferences) },
      routes: { '/api/trajectory': () => { reads++; return sample; } },
    });
    try {
      const { page } = f;
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await f.open('chat-a');
      await page.evaluate(() => document.documentElement.style.setProperty('--unrelated', 'private'));
      await page.locator('.nav-list').getByRole('button', { name: 'Observability', exact: true }).click();
      const frame = page.frameLocator('iframe[title="Trajectory"]');
      const search = frame.getByRole('searchbox', { name: 'Search trajectory' });
      await search.fill('tests');
      for (const theme of ['light', 'dark']) {
        if (theme === 'dark') await page.getByRole('button', { name: 'Use dark theme', exact: true }).click();
        await search.focus();
        await page.waitForFunction((dark: boolean) => {
          const report = document.querySelector<HTMLIFrameElement>('iframe[title="Trajectory"]')?.contentDocument;
          const header = report?.querySelector('header');
          return header && document.documentElement.classList.contains('dark') === dark &&
            getComputedStyle(header.parentElement!).backgroundColor === getComputedStyle(document.body).backgroundColor;
        }, theme === 'dark');
        const workspace = await page.evaluate(() => {
          const body = getComputedStyle(document.body);
          const probe = document.createElement('span');
          probe.className = 'hud-cut';
          probe.style.color = 'var(--primary)';
          document.body.append(probe);
          const appearance = { text: body.color, family: body.fontFamily, size: body.fontSize,
            focus: getComputedStyle(probe).color, radius: getComputedStyle(probe).borderRadius };
          probe.remove();
          return appearance;
        });
        const appearance = await search.evaluate((input: HTMLInputElement) => {
          const field = getComputedStyle(input.parentElement!);
          const surface = getComputedStyle(document.querySelector('header')!.parentElement!);
          return { text: surface.color, family: getComputedStyle(input).fontFamily, size: getComputedStyle(document.body).fontSize,
            focus: field.borderTopColor, radius: field.borderRadius };
        });
        assert.deepEqual(appearance, workspace);
        assert.equal(await search.inputValue(), 'tests');
        assert.equal(await frame.locator('body').evaluate((body: HTMLElement) => getComputedStyle(body).getPropertyValue('--unrelated')), '');
        assert.equal(await frame.locator('tbody tr[data-record-index]').first().evaluate((row: HTMLElement) =>
          getComputedStyle(row).transitionDuration), '0s');
      }
      assert.equal(reads, 1, 'a theme change must not reload the rollout');
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  }
});

test('Ledger and Observability share the desktop report type scale', async () => {
  const { PROJECTS, routes }: import('./codebase-report-fixture.cts').CodebaseFixture = require('./codebase-report-fixture.cts');
  const sample = require('../../elpis-trajectory/fixtures/sample.json');
  for (const [interfaceFont, interfaceSize, width] of [['serif', 's', 1376], ['sans', 'l', 900]] as const) {
    const f = await parityFixture({ width, height: 776, deviceScaleFactor: 1.8,
      storage: { 'elpis-preferences-v1': JSON.stringify({
        selectedPalette: 'palette-teal', interfaceFont, interfaceSize, cornerStyle: 'rounded',
      }) },
      routes: {
        ...routes(PROJECTS.map(p => ({ ...p, hasLedger: true })), '/work/demo'),
        '/api/codebase/ledger': () => ({ name: 'Demo', asOf: 'Today', tasks: ['Review the changes', 'Check the release'].map(
          (title, i) => ({ id: 'check' + i, title, area: 'Release', note: title, priority: 1, status: 'Open', needs: [] }),
        ) }),
        '/api/trajectory': () => sample,
        '/api/smart-prune': () => ({ data: [], unreadable: 0, nextCursor: null }),
      },
    });
    try {
      const page: import('playwright-core').Page = f.page;
      const nav = (name: string) => page.locator('.nav-list').getByRole('button', { name, exact: true }).click();
      const type = (e: Element) => {
        const s = getComputedStyle(e);
        return [s.fontFamily, s.fontSize, s.lineHeight, s.fontWeight];
      };
      const capture = async (name: string) => {
        if (process.env.ELPIS_REVIEW_SHOTS) {
          await fs.mkdir(process.env.ELPIS_REVIEW_SHOTS, { recursive: true });
          await page.screenshot({ path: path.join(process.env.ELPIS_REVIEW_SHOTS, 'type-' + name + '-' + interfaceFont + '.png') });
        }
      };
      await f.open('chat-a');
      await nav('Ledger');
      const body = await page.locator('body').evaluate(type);
      const heading = await page.locator('.ledger-project').evaluate(type);
      const picker = page.locator('.observability-chat');
      assert.deepEqual(await picker.evaluate(type), body);
      assert.deepEqual((await page.locator('.ledger-row-title').first().evaluate(type)).slice(0, 3), body.slice(0, 3));
      await capture('Ledger');
      await nav('Observability');
      const trajectory = page.frameLocator('iframe[title="Trajectory"]');
      const search = trajectory.getByRole('searchbox', { name: 'Search trajectory' });
      await search.focus();
      const title = trajectory.locator('header > span:first-child').first();
      const entry = trajectory.locator('tbody tr[data-record-index] td:last-child > span').first();
      const tool = trajectory.locator('tr[data-kind="tool"] td:last-child').getByText('shell', { exact: true }).first();
      await tool.waitFor();
      const verifyTurns = async () => {
        const labels = trajectory.locator('tr[data-turn-start] td:first-child > span[aria-label]');
        await labels.first().waitFor();
        const gaps = await labels.evaluateAll(turns => turns.flatMap(turn => {
          const badge = turn.parentElement?.querySelector('[data-role-kind]');
          return badge ? [badge.getBoundingClientRect().left - turn.getBoundingClientRect().right] : [];
        }));
        assert.ok(gaps.length && gaps.every(gap => gap >= 2), 'turn names must clear the role badges: ' + gaps);
      };
      await verifyTurns();
      await capture('Trajectory');
      assert.deepEqual(await picker.evaluate(type), body);
      assert.deepEqual(await title.evaluate(type), heading);
      for (const row of [search, entry, tool]) assert.deepEqual(await row.evaluate(type), body);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.setViewportSize({ width: 420, height: 540 });
      await verifyTurns();
      await capture('narrow');
      await page.setViewportSize({ width, height: 776 });
      await page.getByRole('radio', { name: 'Codebase', exact: true }).click();
      const report = page.frameLocator('iframe[title="Codebase"]');
      await report.locator('.report-heading h1').first().waitFor();
      assert.deepEqual(await picker.evaluate(type), body);
      assert.deepEqual(await report.locator('.report-heading h1').first().evaluate(type), heading);
      assert.deepEqual(await report.locator('.report-body').evaluate(type), body);
      await capture('Codebase');
      await page.getByRole('radio', { name: 'Smart Prune', exact: true }).click();
      await page.locator('.prune-history h2').waitFor();
      assert.deepEqual((await page.locator('.prune-history').evaluate(type)).slice(0, 2), body.slice(0, 2));
      await capture('Prune');
      console.log('Report type', interfaceFont, { body, heading });
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  }
});
