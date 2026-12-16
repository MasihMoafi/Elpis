// Production renderer benchmark; the bridge supplies data only. Interactions use real clicks, keys and wheels.
// Run serially on an idle workstation. Raw samples/profiles make machine-dependent budgets reviewable.
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
import type { Page, Locator } from './playwright-types.mts';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { performance } = require('node:perf_hooks');
type Fiber = { flags: number; type: (Function & { displayName?: string }) | unknown; child?: Fiber | null; sibling?: Fiber | null };
type LongTask = { start: number; ms: number };
type KeyTiming = { createdMs: number; capturedMs: number };
type PresentedKey = { createdMs: number; dispatchWaitMs: number; handlingMs: number; presentationWaitMs: number; durationMs: number };
type InputTiming = { key: KeyTiming | null; inputCreatedMs: number; inputMs: number; bubbledMs: number | null; firstFrameMs: number; secondFrameMs: number };
declare global { interface Window { __speedCommits: Record<string, number>[]; __speedLong: LongTask[]; __speedInput: InputTiming[]; __speedPresented: PresentedKey[]; __speedFrames: number[]; __speedFrameAt: number; __speedScroll: boolean; __REACT_DEVTOOLS_GLOBAL_HOOK__: { supportsFiber: boolean; renderers: Map<number, unknown>; inject(renderer: unknown): number; onCommitFiberRoot(id: number, root: { current: Fiber }): void; onCommitFiberUnmount(): void } } }
type ProcessSample = { id: number; cpuTime: number };
type SamplingWindow = { startTime: number; timeDeltas?: number[] };
type CDP = {
  send(method: 'Performance.getMetrics'): Promise<{ metrics: { name: string; value: number }[] }>;
  send(method: 'SystemInfo.getProcessInfo'): Promise<{ processInfo: (ProcessSample & { type: string })[] }>;
  send(method: 'Profiler.stop'): Promise<{ profile: SamplingWindow }>;
  send(method: string, params?: object): Promise<void>;
};
type SpeedPage = Omit<Page, 'context'> & { context(): { newCDPSession(page: SpeedPage): Promise<CDP>; browser(): { newBrowserCDPSession(): Promise<CDP>; version(): string } } };
type SpeedFixture = { page: SpeedPage; composer: Locator; open(id: string): Promise<void>; emit(type: string, data: unknown): void; errors: string[]; close(): Promise<void> };
const { fixture, THREADS }: { fixture(options: object): Promise<SpeedFixture>; THREADS: object[] } = require('./parity-fixture.cts');
type HistoryItem = { id: string; type: string; content?: { type: string; text: string }[]; [key: string]: unknown };
type Phase = { ms: number; taskOccupancyMs: number; scriptMs: number; layoutMs: number; longTasks: LongTask[]; commits: Record<string, number>[] };
type Sample = { timings: InputTiming[]; samples: number[]; p95: number; max: number; deltas?: number; evidence?: ReturnType<typeof inputEvidence> };
type Cpu = { atMs: number; uncertaintyMs: number; processes: ProcessSample[] };
type Report = { presentedKeys?: PresentedKey[]; navigationStartUs?: number; label: string; large: boolean; at: string; items: number; bytes: number; browser: string; phases: Record<string, Phase>; typing?: Sample; streaming?: Sample; scroll?: { samples: number[]; top: number; p95?: number; dropped?: number }; idleStateBefore?: unknown; idleStateAfter?: unknown; idleCpu?: { before: Cpu; after: Cpu; measurement: string; ms?: number; elapsedMs?: number }; idleCpuPercent?: number; idleTaskOccupancyPercent?: number; domNodes?: number | undefined };

const COUNT = 600; // Five items per turn, including large command output and a real diff.
const large = process.env.ELPIS_SPEED_LARGE === '1';
const AT = Date.UTC(2026, 9, 20, 8);
const prose = 'The parser preserves source positions, checks Unicode input and reports incomplete expressions. ';
const prompt = prose.repeat(45);
const reply = prose.repeat(large ? 180 : 40);
const output = large ? 'PASS src/parser.test.ts: nested expressions and Unicode offsets\n'.repeat(800)
  : 'PASS src/parser.test.ts\n' + 'PASS nested expressions and Unicode offsets\n'.repeat(200);
const patch = '@@ -1,120 +1,120 @@\n' + Array.from({ length: large ? 120 : 8 }, (_, i) => `-const previous${i} = ${i};\n+const current${i} = ${i + 1};\n`).join('');
const history = Array.from({ length: COUNT }, (_, i) => {
  const turnId = `speed-${i}`, startedAtMs = AT + i * 60_000;
  const entry = (item: HistoryItem) => ({ turnId, item, startedAtMs, completedAtMs: startedAtMs + 4000 });
  return [
    entry({ id: `u-${i}`, type: 'userMessage', content: [{ type: 'text', text: `Prompt ${i}. ${prompt}` }] }),
    entry({ id: `reason-${i}`, type: 'reasoning', summary: [prose.repeat(40)], status: 'completed' }),
    entry({ id: `cmd-${i}`, type: 'commandExecution', command: `npm test -- parser-${i}`, aggregatedOutput: output, exitCode: 0, status: 'completed' }),
    entry({ id: `diff-${i}`, type: 'fileChange', status: 'completed', changes: [{ path: `src/parser-${i}.ts`, kind: { type: 'update' }, diff: patch }] }),
    entry({ id: `a-${i}`, type: 'agentMessage', text: `Response ${i}.\n\n${reply}` }),
  ];
}).flat();
const p95 = (values: number[]) => [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * .95) - 1)] ?? 0;

// Join the clocks after measurement. A sampling gap is evidence of overlap only.
function inputEvidence(sample: Sample, tasks: LongTask[], presented: PresentedKey[], profiles: SamplingWindow[], originUs?: number) {
  const describe = (index: number) => {
    const timing = sample.timings[index];
    if (!timing?.key || timing.bubbledMs === null) return null;
    const { key, inputMs, bubbledMs, firstFrameMs, secondFrameMs } = timing;
    const overlaps = (start: number, end: number) => start < secondFrameMs && end > key.createdMs;
    let largestGap: { startMs: number; durationMs: number } | null = null;
    if (originUs !== undefined) for (const { startTime, timeDeltas = [] } of profiles) {
      let at = (startTime - originUs) / 1000;
      for (const [i, delta] of timeDeltas.entries()) {
        const ms = delta / 1000;
        // The first delta is profiler startup, not the interval between samples.
        if (i > 0 && ms > (largestGap?.durationMs ?? 0) && overlaps(at, at + ms)) largestGap = { startMs: at, durationMs: ms };
        at += ms;
      }
    }
    return {
      index, inputToSecondFrameMs: secondFrameMs - inputMs, dispatchWaitMs: key.capturedMs - key.createdMs,
      keyToInputMs: inputMs - key.capturedMs, inputHandlingMs: bubbledMs - inputMs,
      waitForFirstFrameMs: firstFrameMs - bubbledMs, betweenFramesMs: secondFrameMs - firstFrameMs,
      presented: presented.find(entry => entry.createdMs === key.createdMs) ?? null,
      longTasks: tasks.filter(task => overlaps(task.start, task.start + task.ms)), largestProfilerGap: largestGap,
    };
  };
  return { first: describe(0), worst: describe(sample.samples.indexOf(sample.max)) };
}

test('3,000-item chat stays responsive when opening, typing, scrolling, streaming and idle', { timeout: 240_000 }, async t => {
  const label = process.env.ELPIS_SPEED_LABEL || 'current';
  const destination = process.env.ELPIS_SPEED_EVIDENCE || (process.env.ELPIS_REVIEW_SHOTS
    ? path.join(process.env.ELPIS_REVIEW_SHOTS, 'speed') : path.join(os.homedir(), '.cache/elpis-briefs/cc/speed-evidence'));
  await fs.mkdir(destination, { recursive: true });
  const thread = THREADS[0];
  const f = await fixture({ desktop: true, width: 1440, height: 900, routes: {
    '/api/threads/chat-a': () => ({ thread, data: [...history].reverse(), nextCursor: null }),
    '/api/threads/chat-a/prompts': () => ({ data: history.filter(e => e.item.type === 'userMessage').map(e => { const content = e.item.content?.[0]; assert.ok(content); return { turnId: e.turnId, itemId: e.item.id, text: content.text }; }) }),
  } });
  const { page, composer } = f;
  page.setDefaultTimeout(120_000);
  const cdp = await page.context().newCDPSession(page);
  const browserCdp = await page.context().browser().newBrowserCDPSession();
  await cdp.send('Performance.enable');
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 1000 });
  // The standard React DevTools hook observes commits without adding production instrumentation.
  await page.addInitScript(() => {
    let previous = new WeakSet<Fiber>();
    window.__speedCommits = [];
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true, renderers: new Map(), inject(renderer) { this.renderers.set(1, renderer); return 1; },
      onCommitFiberRoot(_id, root) {
        const names: Record<string, number> = {}, seen = new WeakSet<Fiber>();
        const walk = (fiber: Fiber | null | undefined): void => {
          if (!fiber) return;
          seen.add(fiber);
          if (!previous.has(fiber) && (fiber.flags & 1) && typeof fiber.type === 'function') {
            const component = fiber.type as Function & { displayName?: string }; const name = component.displayName || component.name || '(anonymous)';
            names[name] = (names[name] || 0) + 1;
          }
          walk(fiber.child); walk(fiber.sibling);
        };
        walk(root.current); previous = seen;
        window.__speedCommits.push(names);
      },
      onCommitFiberUnmount() {},
    };
  });
  await page.reload();
  await page.locator('.startup-splash').waitFor({ state: 'detached' });
  await page.evaluate(() => {
    window.__speedLong = [];
    new PerformanceObserver(list => window.__speedLong.push(...list.getEntries().map(e => ({ start: e.startTime, ms: e.duration })))).observe({ type: 'longtask', buffered: false });
    window.__speedInput = [];
    // The paint budget starts at input. Keep earlier dispatch and synchronous handling
    // separate so a queued key or a slow React update is visible in the same profile.
    let pendingKey: KeyTiming | null = null;
    const inComposer = ({ target }: { target: EventTarget | null }) => target instanceof HTMLTextAreaElement && target.getAttribute('aria-label') === 'Message Elpis';
    // Event Timing reports presentation independently of our two frame callbacks.
    // Chromium rounds durations to 8 ms and omits fast events. Keep absolute timestamps
    // for matching to the raw key samples and CPU profile, never the key or input value.
    window.__speedPresented = [];
    const eventOptions = { type: 'event', durationThreshold: 16 };
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (!(entry instanceof PerformanceEventTiming) || entry.name !== 'keydown' || !inComposer(entry)) continue;
        const { startTime, processingStart, processingEnd, duration } = entry;
        window.__speedPresented.push({
          createdMs: startTime, dispatchWaitMs: processingStart - startTime,
          handlingMs: processingEnd - processingStart,
          presentationWaitMs: Math.max(0, duration - (processingEnd - startTime)), durationMs: duration,
        });
      }
    }).observe(eventOptions);
    document.addEventListener('keydown', event => {
      pendingKey = inComposer(event) ? { createdMs: event.timeStamp, capturedMs: performance.now() } : null;
    }, true);
    document.addEventListener('keyup', () => { pendingKey = null; }, true);
    const bubbled = new WeakMap<Event, number>();
    document.addEventListener('input', event => { if (inComposer(event)) bubbled.set(event, performance.now()); });
    document.addEventListener('input', event => {
      if (!inComposer(event)) return;
      // Capture the phase buffer now. A delayed frame from clearing the composer
      // between phases must never be counted as a streaming keystroke.
      const inputMs = performance.now(), inputCreatedMs = event.timeStamp, key = pendingKey, buffer = window.__speedInput;
      pendingKey = null;
      requestAnimationFrame(() => {
        const firstFrameMs = performance.now();
        requestAnimationFrame(() => buffer.push({ inputCreatedMs, inputMs, firstFrameMs, secondFrameMs: performance.now(), key, bubbledMs: bubbled.get(event) ?? null }));
      });
    }, true);
  });
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(({ name, value }) => [name, value]));
  // This fixture owns a separate browser. Sum all of its renderer processes, including worker threads;
  // CDP Performance's default TaskDuration measures wall occupancy, not process CPU time.
  const rendererCpu = async () => {
    const before = performance.now();
    const { processInfo } = await browserCdp.send('SystemInfo.getProcessInfo');
    const after = performance.now();
    const processes = processInfo.filter(process => process.type === 'renderer').map(({ id, cpuTime }) => ({ id, cpuTime })).sort((a, b) => a.id - b.id);
    assert.ok(processes.length && processes.every(process => Number.isFinite(process.cpuTime)), 'renderer CPU counters must be available');
    return { atMs: (before + after) / 2, uncertaintyMs: (after - before) / 2, processes };
  };
  const idleState = () => page.evaluate(() => ({
    focus: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName,
    animations: document.getAnimations().filter(animation => animation.playState === 'running').map(animation => {
      const target = (animation.effect as KeyframeEffect | null)?.target, timing = animation.effect?.getTiming(), named = animation as Animation & { animationName?: string; transitionProperty?: string };
      return { name: named.animationName ?? named.transitionProperty, target: target?.getAttribute?.('class') ?? target?.tagName,
        duration: timing?.duration, iterations: String(timing?.iterations) };
    }),
    // SVG image animations live outside document.getAnimations(); retain the exact visible assets too.
    brandImages: [...document.images].filter(image => image.currentSrc.includes('/branding/') && image.checkVisibility()).map(image => ({
      source: new URL(image.currentSrc).pathname, loaded: image.complete && image.naturalWidth > 0,
    })),
  }));
  const paint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const report: Report = { label, large, at: new Date().toISOString(), items: history.length, bytes: Buffer.byteLength(JSON.stringify(history)), browser: page.context().browser().version(), phases: {} };
  const profiles: SamplingWindow[] = [];
  const phase = async (name: string, action: () => Promise<void>) => {
    const before = await metrics();
    // Add page-relative milliseconds × 1000 to this origin to compare inputs and long tasks
    // with the CPU profile's monotonic startTime + cumulative timeDeltas (microseconds).
    if (name === 'typing' && before.NavigationStart !== undefined) report.navigationStartUs = before.NavigationStart * 1_000_000;
    const start = await page.evaluate(() => ({ at: performance.now(), commits: window.__speedCommits.length }));
    // CPU sampling and its eight-second restart add work to an otherwise idle renderer.
    const profiling = name !== 'idle';
    if (profiling) await cdp.send('Profiler.start');
    let snapshot = Promise.resolve();
    const saveProfile = async (suffix: string) => {
      const { profile } = await cdp.send('Profiler.stop');
      if (name === 'typing' || name === 'streaming') {
        const { startTime, timeDeltas = [] } = profile;
        profiles.push({ startTime, timeDeltas });
      }
      await fs.writeFile(path.join(destination, `${label}-${name}${suffix}.cpuprofile`), JSON.stringify(profile));
    };
    const timer = profiling && setTimeout(() => {
      snapshot = (async () => {
        await saveProfile('-partial');
        await cdp.send('Profiler.start');
      })().catch(() => {});
    }, 8000);
    try { await action(); await paint(); }
    finally { if (timer) clearTimeout(timer); await snapshot; }
    const end = await page.evaluate(start => ({ at: performance.now(), longTasks: window.__speedLong.filter(e => e.start >= start.at), commits: window.__speedCommits.slice(start.commits) }), start);
    const after = await metrics();
    if (profiling) await saveProfile('');
    assert.ok(after.TaskDuration !== undefined && before.TaskDuration !== undefined && after.ScriptDuration !== undefined && before.ScriptDuration !== undefined && after.LayoutDuration !== undefined && before.LayoutDuration !== undefined);
    report.phases[name] = { ms: end.at - start.at, taskOccupancyMs: (after.TaskDuration - before.TaskDuration) * 1000,
      scriptMs: (after.ScriptDuration - before.ScriptDuration) * 1000, layoutMs: (after.LayoutDuration - before.LayoutDuration) * 1000,
      longTasks: end.longTasks, commits: end.commits };
  };
  const measured = (name: string) => { const value = report.phases[name]; assert.ok(value); return value; };
  try {
    // Negative control: another chat is empty and cannot display this history.
    await f.open('chat-b');
    assert.equal(await page.locator('.message.agent').count(), 0);
    await phase('open', async () => {
      await page.locator('.thread-row[data-thread-id="chat-a"] .thread-link').click();
      await page.waitForFunction(() => {
        const last = [...document.querySelectorAll('.message.agent')].at(-1);
        const root = document.querySelector('.chat-scroll');
        return last?.textContent.includes('Response 599.') && root && root.scrollHeight - root.scrollTop - root.clientHeight < 80;
      });
    });
    await t.test('opening budget', () => assert.ok(measured('open').ms < 2000, `open ${measured('open').ms.toFixed(1)} ms >= 2000 ms`));
    const type = async (text: string) => {
      await composer.focus();
      await page.evaluate(() => { window.__speedInput = []; });
      await page.keyboard.type(text, { delay: 35 });
      await paint();
      const timings = await page.evaluate(() => window.__speedInput);
      const samples = timings.map(({ inputMs, secondFrameMs }) => secondFrameMs - inputMs);
      assert.equal(samples.length, text.length, 'every real input reaches a paint');
      for (const { key, inputCreatedMs, inputMs, bubbledMs, firstFrameMs, secondFrameMs } of timings) {
        assert.ok(key && key.createdMs <= key.capturedMs && key.capturedMs <= inputMs, 'every input has a matching keydown');
        assert.ok(inputCreatedMs <= inputMs && bubbledMs !== null && inputMs <= bubbledMs
          && bubbledMs <= firstFrameMs && firstFrameMs <= secondFrameMs, 'input dispatch and both frame callbacks are ordered');
      }
      return { timings, samples, p95: p95(samples), max: Math.max(...samples) };
    };
    await phase('typing', async () => { report.typing = await type('measure typing latency'); });
    assert.equal(await composer.inputValue(), 'measure typing latency');
    await phase('scroll', async () => {
      await page.evaluate(() => {
        window.__speedFrames = []; window.__speedFrameAt = performance.now(); window.__speedScroll = true;
        const tick = (now: number) => { window.__speedFrames.push(now - window.__speedFrameAt); window.__speedFrameAt = now; if (window.__speedScroll) requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
      });
      const bounds = await page.locator('.chat-scroll').boundingBox(); assert.ok(bounds);
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      for (let i = 0; i < 20; i++) { await page.mouse.wheel(0, -600); await page.waitForTimeout(35); }
      report.scroll = await page.evaluate(() => { window.__speedScroll = false; return { samples: window.__speedFrames, top: (document.querySelector('.chat-scroll') as HTMLElement).scrollTop }; });
      report.scroll.p95 = p95(report.scroll.samples);
      report.scroll.dropped = report.scroll.samples.filter(ms => ms > 34).length;
    });
    // Keep the last answer visible for streaming, using the same real control a person uses.
    const bottom = page.getByRole('button', { name: 'Scroll to bottom', exact: true });
    if (await bottom.count()) await bottom.click();
    await page.waitForTimeout(400);
    await composer.fill('');
    let sent = 0;
    await phase('streaming', async () => {
      f.emit('message', { method: 'turn/started', params: { threadId: 'chat-a', turn: { id: 'speed-live' } } });
      f.emit('message', { method: 'item/started', params: { threadId: 'chat-a', turnId: 'speed-live', item: { id: 'speed-reply', type: 'agentMessage', text: '', status: 'inProgress' } } });
      const deltas = setInterval(() => { if (sent >= 80) return; sent++; f.emit('message', { method: 'item/agentMessage/delta', params: { threadId: 'chat-a', turnId: 'speed-live', itemId: 'speed-reply', delta: `chunk-${sent} ` } }); }, 20);
      try { report.streaming = await type('typing during a streaming response'); }
      finally { clearInterval(deltas); }
      assert.match(await page.locator('.message.agent').last().innerText(), /\bchunk-1\b/, 'a partial reply rendered before completion');
      const text = Array.from({ length: sent }, (_, i) => `chunk-${i + 1} `).join('');
      f.emit('message', { method: 'item/completed', params: { threadId: 'chat-a', turnId: 'speed-live', item: { id: 'speed-reply', type: 'agentMessage', text, status: 'completed' } } });
      f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-a', turn: { id: 'speed-live', status: 'completed' } } });
      await page.getByText(text, { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Stop response', exact: true }).waitFor({ state: 'hidden' });
      report.streaming.deltas = sent;
      assert.equal(await composer.inputValue(), 'typing during a streaming response', 'streaming never drops typed text');
      // A delta for a different chat must not enter this transcript.
      f.emit('message', { method: 'item/agentMessage/delta', params: { threadId: 'chat-b', turnId: 'foreign', itemId: 'foreign', delta: 'FOREIGN DELTA MUST STAY ABSENT' } });
      await paint();
      assert.equal(await page.getByText('FOREIGN DELTA MUST STAY ABSENT').count(), 0);
    });
    report.idleStateBefore = await idleState();
    const cpuBefore = await rendererCpu();
    await phase('idle', () => page.waitForTimeout(10_000));
    const cpuAfter = await rendererCpu();
    report.idleStateAfter = await idleState();
    report.idleCpu = { before: cpuBefore, after: cpuAfter, measurement: 'SystemInfo cumulative CPU seconds, all renderer processes and threads in the private fixture browser' };
    assert.deepEqual(cpuAfter.processes.map(process => process.id), cpuBefore.processes.map(process => process.id), 'renderer processes must remain the same throughout the CPU observation');
    report.idleCpu.ms = cpuAfter.processes.reduce((total, process, index) => { const previous = cpuBefore.processes[index]; assert.ok(previous); return total + (process.cpuTime - previous.cpuTime) * 1000; }, 0);
    assert.ok(report.idleCpu.ms >= 0, 'renderer CPU counters must be monotonic');
    report.idleCpu.elapsedMs = cpuAfter.atMs - cpuBefore.atMs;
    report.idleCpuPercent = report.idleCpu.ms / report.idleCpu.elapsedMs * 100;
    report.idleTaskOccupancyPercent = measured('idle').taskOccupancyMs / measured('idle').ms * 100;
    report.domNodes = (await metrics()).Nodes;
    const shots = path.join(destination, 'shots');
    await fs.mkdir(shots, { recursive: true });
    for (const colorScheme of ['light']) {
      await page.emulateMedia({ colorScheme }); await paint();
      await page.screenshot({ path: path.join(shots, `speed-${label}-${colorScheme}.png`) });
    }
    assert.deepEqual(f.errors, []);
    // Deliberately generous wall-time budgets; both input cases include a whole paint interval.
    await t.test('typing budget', () => { const typing = report.typing; assert.ok(typing); assert.ok(typing.p95 < 100, `typing p95 ${typing.p95.toFixed(1)} ms >= 100 ms`); });
    // Frames come in steps of 16.7 ms and a scroll records about 95 of them, so p95 is the fifth-slowest frame: it sat
    // exactly on the old limit of 50 and flipped to 66.7 on one more slow frame. This morning's build and tonight's both
    // measured 50.0 in ten alternated runs here; GitHub passed or failed by its runner's load (11 Nov). The budget is now
    // on shares, which move with the work a scroll does: in those ten runs the median was one step, 9 to 12% of frames
    // took over two steps and 1 to 4% took four or more.
    await t.test('scroll budget', () => {
      const scroll = report.scroll; assert.ok(scroll && scroll.samples.length > 50, 'the scroll recorded too few frames');
      const sorted = [...scroll.samples].sort((a, b) => a - b), median = sorted[Math.floor(sorted.length / 2)]!;
      const share = (over: number) => scroll.samples.filter(ms => ms > over).length / scroll.samples.length;
      assert.ok(median < 20, `the median scroll frame took ${median.toFixed(1)} ms; one frame step is 16.7`);
      assert.ok(share(34) < 0.2, `${Math.round(share(34) * 100)}% of scroll frames took over two steps (under 20% allowed)`);
      assert.ok(share(60) < 0.1, `${Math.round(share(60) * 100)}% of scroll frames took four steps or more (under 10% allowed)`);
    });
    await t.test('streaming budget', () => { const streaming = report.streaming; assert.ok(streaming); assert.ok(streaming.p95 < 120, `streaming input p95 ${streaming.p95.toFixed(1)} ms >= 120 ms`); });
    // 3%, not 2%: Masih chose the sidebar wordmark's light to sweep all the time (10 Nov), which measured 2.19% idle.
    await t.test('idle budget', () => { const cpu = report.idleCpuPercent; assert.ok(cpu !== undefined); assert.ok(cpu < 3, `idle renderer CPU ${cpu.toFixed(2)}% >= 3%`); });
  } finally {
    report.presentedKeys = await page.evaluate(() => window.__speedPresented).catch(() => []);
    for (const name of ['typing', 'streaming'] as const) {
      const sample = report[name];
      if (sample) sample.evidence = inputEvidence(sample, report.phases[name]?.longTasks ?? [], report.presentedKeys, profiles, report.navigationStartUs);
    }
    await fs.writeFile(path.join(destination, `${label}.json`), JSON.stringify(report, null, 2));
    console.log('SPEED', JSON.stringify({ label, open: report.phases.open?.ms, typing: report.typing?.p95, scroll: report.scroll?.p95, streaming: report.streaming?.p95,
      typingMax: report.typing?.max, streamingMax: report.streaming?.max,
      idle: report.idleCpuPercent, idleCpuMs: report.idleCpu?.ms, idleWindowMs: report.idleCpu?.elapsedMs, idleTaskOccupancyPercent: report.idleTaskOccupancyPercent, nodes: report.domNodes }));
    await f.close();
  }
});
