const { test } = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
type Prompt = [string, string, string];
type Mark = { locator(selector: string): Mark; nth(index: number): Mark; first(): Mark; last(): Mark; hover(): Promise<void>; click(): Promise<void>; getAttribute(name: string): Promise<string | null> };
type RailPage = { getByRole(role: string, options: object): Mark; locator(selector: string): { evaluate<T>(fn: (rail: HTMLElement) => T): Promise<T> } };
type Geometry = { gap: number; left: number; width: number; highlighted: number };

const indexOf = (chat: Prompt[]) => ({ data: chat.map(([turnId, text, reply]) => ({ turnId, text, reply })) });
const marksOf = (page: RailPage) => page.getByRole('navigation', { name: 'User messages' }).locator('[data-slot="prompt-mark"]');

async function railGeometry(page: RailPage) {
  return page.locator('.prompt-rail').evaluate(rail => {
    const content = document.querySelector('.chat-content'), wrap = rail.closest('.chat-scroll-wrap');
    if (!content || !wrap) throw Error('Chat geometry is unavailable');
    const column = content.getBoundingClientRect();
    const pane = wrap.getBoundingClientRect(), railBox = rail.getBoundingClientRect();
    const boxes = [rail, ...rail.querySelectorAll('.prompt-tick, .prompt-tick i')].map(node => node.getBoundingClientRect());
    return {
      gap: column.left - Math.max(...boxes.map(box => box.right)),
      left: railBox.left - pane.left, width: railBox.width,
      highlighted: rail.querySelector('[data-distance="0"] i')?.getBoundingClientRect().width ?? 0,
    };
  });
}
function assertRailGap(geometry: Geometry) {
  assert.ok(geometry.left >= -0.5 && Math.abs(geometry.width - 28) < 0.5, `rail keeps its 28px width inside its pane: ${JSON.stringify(geometry)}`);
  assert.ok(geometry.gap >= 3.5, `rail stays clear of message text: ${JSON.stringify(geometry)}`);
  assert.ok(Math.abs(geometry.left - 16) < 0.5, `rail sits 16px from the pane edge, as in ChatGPT: ${JSON.stringify(geometry)}`);
}

test('a hidden rail releases its gutter in narrow windows and panes', async () => {
  const f = await fixture({ width: 1130, height: 800 });
  try {
    await f.open('chat-a');
    for (const [width, padding] of [[760, 16], [896, 22]]) {
      await f.page.setViewportSize({ width, height: 800 });
      assert.equal(await f.page.locator('.prompt-rail').isVisible(), false);
      assert.equal(await f.page.locator('.chat-scroll').evaluate((node: HTMLElement) => parseFloat(getComputedStyle(node).paddingLeft)), padding);
      const message = await f.page.locator('.chat-content').boundingBox();
      const editor = await f.page.locator('.composer').boundingBox();
      assert.ok(message && editor);
      assert.ok(Math.abs(message.x - editor.x) <= 1, 'Hiding the rail must preserve the left edge');
      assert.ok(Math.abs(message.x + message.width - editor.x - editor.width) <= 1,
        'Hiding the rail must preserve the right edge');
    }
    await f.page.setViewportSize({ width: 1130, height: 800 });
    await f.page.locator('.prompt-rail').waitFor({ state: 'visible', timeout: 2000 });
    assertRailGap(await railGeometry(f.page));
    await f.page.getByRole('button', { name: 'Show side panel', exact: true }).click();
    assert.equal(await f.page.locator('.prompt-rail').isVisible(), false);
    assert.equal(await f.page.locator('.chat-scroll').evaluate((node: HTMLElement) => parseFloat(getComputedStyle(node).paddingLeft)), 22);
    await f.page.getByRole('button', { name: 'Close side panel', exact: true }).click();
    await f.open('chat-b');
    assert.equal(await f.page.locator('.prompt-rail').count(), 0);
    assert.equal(await f.page.locator('.chat-scroll').evaluate((node: HTMLElement) => parseFloat(getComputedStyle(node).paddingLeft)), 32);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('crossing the rail stays quiet, dwelling previews formatted replies and scrubbing follows immediately', async () => {
  const chat: Prompt[] = [
    ['t1', 'First prompt', '### Result\n\nUse **two passes**.\n\nMore text.\n\nLast line.'],
    ['t2', 'Second prompt', 'Try `scan.ts`.'],
    ['t3', 'Third prompt', 'Third reply.'],
    ['t4', 'Fourth prompt', 'Fourth reply.'],
  ];
  const f = await fixture({ chat, routes: { '/api/threads/chat-a/prompts': () => indexOf(chat) } });
  try {
    const { page } = f;
    await f.open('chat-a');
    await page.locator('.prompt-rail[data-indexed="true"]').waitFor();
    await page.clock.install();
    await page.clock.pauseAt(Date.now() + 1000);
    const marks = marksOf(page), card = page.locator('.prompt-preview');
    await marks.first().hover();
    await page.clock.runFor(100);
    assert.equal(await card.count(), 0, 'a brief crossing never opens a preview');
    await page.mouse.move(0, 0);
    await page.clock.runFor(500);
    assert.equal(await card.count(), 0, 'leaving cancels the pending preview');
    await marks.first().hover();
    await page.clock.runFor(200);
    await card.locator('strong').waitFor();
    assert.equal(await card.locator('strong').textContent(), 'two passes');
    assert.equal(await card.locator('h3').textContent(), 'Result');
    assert.ok(await card.locator('.prompt-preview-reply').evaluate((node: HTMLElement) =>
      node.getBoundingClientRect().height <= 3 * parseFloat(getComputedStyle(node).lineHeight) + 1));
    await marks.nth(1).hover();
    await card.locator('code').waitFor();
    assert.equal(await card.locator('code').textContent(), 'scan.ts');
    await page.mouse.move(0, 0);
    await card.waitFor({ state: 'hidden' });
    await page.locator('[data-slot="prompt-mark"]').nth(2).focus();
    await card.getByText('Third reply.').waitFor();
    await page.keyboard.press('Escape');
    await card.waitFor({ state: 'hidden' });
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('bookmarks restore from the desktop store when the loopback origin changes', async () => {
  const f = await fixture();
  try {
    await f.page.evaluate(() => {
      const storage = window.elpisDesktop?.storage; if (!storage) throw Error('Desktop storage is unavailable'); const read = storage.getItem.bind(storage);
      storage.getItem = key => key === 'elpis:prompt-rail-bookmarks:chat-a' ? '["t2"]' : read(key);
      localStorage.removeItem('elpis:prompt-rail-bookmarks:chat-a');
    });
    await f.open('chat-a');
    assert.equal(await marksOf(f.page).nth(1).getAttribute('data-bookmarked'), 'true');
  } finally { await f.close(); }
});

test('follow-ups in one reply move the latest message without reloading the full prompt index', async () => {
  const chat: Prompt[] = Array.from({ length: 4 }, (_, i) => [`t${i + 1}`, `Prompt ${i + 1}.`, `Answer ${i + 1}.`]);
  let requests = 0;
  const f = await fixture({ chat, running: true, routes: {
    '/api/threads/chat-a/prompts': () => { requests++; return indexOf(chat); },
  } });
  try {
    await f.open('chat-a');
    await f.page.locator('.prompt-rail[data-indexed="true"]').waitFor();
    const follow = async (turnId: string, text: string) => {
      f.emit('message', { method: 'item/completed', params: { threadId: 'chat-a', turnId,
        item: { id: text, type: 'userMessage', content: [{ type: 'text', text }] } } });
      await f.page.locator('.message.user').filter({ hasText: text }).waitFor();
    };
    await follow('t4', 'First correction');
    await follow('t4', 'Second correction');
    assert.equal(requests, 1);
    assert.equal(await f.page.locator('[data-slot="prompt-mark"]').count(), 4);
    f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-a', turn: { id: 't4', status: 'completed', items: [] } } });
    f.emit('message', { method: 'turn/started', params: { threadId: 'chat-a', turn: { id: 't5', status: 'inProgress', items: [] } } });
    await follow('t5', 'A different request');
    await f.page.locator('[data-slot="prompt-mark"]').nth(4).waitFor();
    await f.page.locator('.prompt-rail[data-indexed="true"]').waitFor();
    assert.equal(requests, 2);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

// As in the ChatGPT app, the rail appears from four prompts (specs/chatgpt-chat-style.md; 29 Oct, Masih: "I explicitly told
// you to create a parity of chatgpt app ... the spaces, distances, etc. should be exactly like that").
// R24: a hover card never covers text; here, the live "Working" row at the foot of a running chat.
test('the hover card stays above the live Working row', async () => {
  // The fixture runs turn t4, so it is the last of the 24.
  const chat: Prompt[] = Array.from({ length: 24 }, (_, i) => [i === 23 ? 't4' : `p${i + 1}`, `Prompt ${i + 1}.`, `Reply ${i + 1}, which runs to a second line of preview so the card has its usual height.`]);
  const f = await fixture({ chat, running: true, height: 560, routes: { '/api/threads/chat-a/prompts': () => indexOf(chat) } });
  try {
    await f.open('chat-a');
    const working = f.page.locator('.turn-working[role="status"]').last();
    await working.waitFor();
    await f.page.locator('.chat-scroll').evaluate((element: HTMLElement) => element.scrollTo({ top: element.scrollHeight }));
    const marks = marksOf(f.page);
    await marks.last().hover();
    const card = f.page.locator('.prompt-preview');
    await card.waitFor();
    await f.page.waitForTimeout(100);
    const [c, w] = [await card.boundingBox(), await working.boundingBox()];
    assert.ok(c && w);
    assert.ok(c.y + c.height <= w.y, `card bottom ${c.y + c.height} stays above the Working row's top ${w.y}`);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a later loaded-tick click wins while an older page is arriving', async () => {
  const chat: Prompt[] = Array.from({ length: 5 }, (_, index) => [`t${index + 1}`, `Prompt ${index + 1}.`, `Answer ${index + 1}.\n\n${'Long explanation.\n\n'.repeat(18)}`]);
  let release: () => void = () => { throw Error('Release callback is unavailable'); }, requested: () => void = () => { throw Error('Request callback is unavailable'); };
  const arriving = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { requested = resolve; });
  const thread = { id: 'chat-a', name: 'Fix the parser', cwd: '/tmp/parity-fixture', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } };
  const entries = chat.map(([turnId, text, reply]) => [
    { turnId, item: { id: `u-${turnId}`, type: 'userMessage', content: [{ type: 'text', text }] } },
    { turnId, item: { id: `a-${turnId}`, type: 'agentMessage', text: reply } },
  ]);
  const f = await fixture({ chat, width: 1280, height: 700, routes: {
    '/api/threads/chat-a': async (_body: unknown, url: URL) => {
      if (url.searchParams.has('cursor')) { requested(); await arriving; return { thread, data: entries.slice(0, 3).flat().reverse(), nextCursor: null }; }
      return { thread, data: entries.slice(3).flat().reverse(), nextCursor: 'older' };
    },
    '/api/threads/chat-a/prompts': () => indexOf(chat),
  } });
  try {
    await f.open('chat-a');
    await f.page.waitForFunction(() => document.querySelectorAll('[data-slot="prompt-mark"]').length === 5);
    await marksOf(f.page).first().click();
    await started;
    await marksOf(f.page).last().click();
    release();
    await f.page.waitForFunction(() => document.querySelectorAll('section.turn[data-prompt]').length === 5);
    await f.page.waitForFunction(() => {
      const root = document.querySelector('.chat-scroll'); if (!root) throw Error('Chat scroll is missing'); const last = root.querySelectorAll('section.turn[data-prompt]')[4]; if (!last) return false;
      return Math.abs(last.getBoundingClientRect().top - root.getBoundingClientRect().top - 16) < 24;
    }, { timeout: 3000 });
    assert.deepEqual(f.errors, []);
  } finally { release(); await f.close(); }
});

test('a retry clears a rejected history request and keeps loaded ticks usable', async () => {
  const chat: Prompt[] = Array.from({ length: 5 }, (_, index) => [`t${index + 1}`, `Prompt ${index + 1}.`, `Answer ${index + 1}.\n\n${'Long explanation.\n\n'.repeat(18)}`]);
  const thread = { id: 'chat-a', name: 'Fix the parser', cwd: '/tmp/parity-fixture', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } };
  const entries = chat.map(([turnId, text, reply]) => [
    { turnId, item: { id: `u-${turnId}`, type: 'userMessage', content: [{ type: 'text', text }] } },
    { turnId, item: { id: `a-${turnId}`, type: 'agentMessage', text: reply } },
  ]);
  let rejected = false;
  const f = await fixture({ staticDir: process.env.ELPIS_RAIL_RENDERER, chat, width: 1280, height: 700, routes: {
    '/api/threads/chat-a': (_body: unknown, url: URL) => {
      if (!url.searchParams.has('cursor')) return { thread, data: entries.slice(3).flat().reverse(), nextCursor: 'older' };
      if (!rejected) { rejected = true; return { __http: 400, error: 'This history page was rejected. Try again.' }; }
      return { thread, data: entries.slice(0, 3).flat().reverse(), nextCursor: null };
    },
    '/api/threads/chat-a/prompts': () => indexOf(chat),
  } });
  try {
    await f.open('chat-a');
    await f.page.waitForFunction(() => document.querySelectorAll('[data-slot="prompt-mark"]').length === 5);
    await marksOf(f.page).first().click();
    await f.page.getByText(/This history page was rejected/).waitFor();
    await marksOf(f.page).last().click();
    await f.page.waitForFunction(() => document.querySelectorAll('[data-slot="prompt-mark"]')[4]?.getAttribute('aria-current') === 'true');
    await marksOf(f.page).first().click();
    await f.page.waitForFunction(() => document.querySelectorAll('section.turn[data-prompt]').length === 5);
    assert.equal(await f.page.getByText(/This history page was rejected/).count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('bookmark state persists per chat after reload', async () => {
  const f = await fixture({ width: 1280 });
  try {
    await f.open('chat-a');
    let marks = marksOf(f.page);
    await marks.nth(1).hover();
    await f.page.getByRole('button', { name: 'Bookmark turn' }).click();
    assert.equal(await marks.nth(1).getAttribute('aria-label'), 'Jump to user message 2, bookmarked turn');
    assert.equal(await f.page.getByRole('button', { name: 'Remove bookmark' }).getAttribute('aria-pressed'), 'true');
    await f.page.reload();
    await f.open('chat-a');
    marks = marksOf(f.page);
    assert.equal(await marks.nth(1).getAttribute('aria-label'), 'Jump to user message 2, bookmarked turn');
    assert.equal(await marks.nth(0).getAttribute('aria-label'), 'Jump to user message 1');
    assert.equal(await marks.nth(1).getAttribute('data-bookmarked'), 'true');
    await marks.nth(1).hover();
    await f.page.getByRole('button', { name: 'Remove bookmark' }).click();
    assert.equal(await marks.nth(1).getAttribute('aria-label'), 'Jump to user message 2');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a partially loaded turn pages past steering messages to the exact previewed prompt', async () => {
  // Two older prompts, listed by the index only, bring the rail to the four prompts it needs.
  const chat: [Prompt, Prompt, Prompt, Prompt] = [['t0a', 'Earlier prompt A.', 'A.'], ['t0b', 'Earlier prompt B.', 'B.'], ['t1', 'The original prompt.', 'Original answer.'], ['t2', 'The latest prompt.', 'Latest answer.']];
  const thread = { id: 'chat-a', name: 'Fix the parser', cwd: '/tmp/parity-fixture', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } };
  const user = (turnId: string, id: string, text: string) => ({ turnId, item: { id, type: 'userMessage', content: [{ type: 'text', text }] } });
  const reply = (turnId: string) => ({ turnId, item: { id: `a-${turnId}`, type: 'agentMessage', text: `${chat[turnId === 't2' ? 3 : 2][2]}\n\n${'A long explanation.\n\n'.repeat(25)}` } });
  const requested: (string | null)[] = [];
  const f = await fixture({ chat, width: 1280, height: 700, routes: {
    '/api/threads/chat-a': (_body: unknown, url: URL) => {
      const cursor = url.searchParams.get('cursor'); requested.push(cursor);
      if (cursor === 'oldest') return { thread, data: [user('t1', 'original', chat[2][1])], nextCursor: null };
      if (cursor === 'middle') return { thread, data: [user('t1', 'earlier-steer', 'An earlier follow-up.')], nextCursor: 'oldest' };
      return { thread, data: [reply('t2'), user('t2', 'latest', chat[3][1]), reply('t1'), user('t1', 'later-steer', 'A later follow-up.')], nextCursor: 'middle' };
    },
    '/api/threads/chat-a/prompts': () => ({ data: chat.map(([turnId, text, reply], index) => ({ turnId, itemId: ['old-a', 'old-b', 'original', 'latest'][index], text, reply })) }),
  } });
  try {
    await f.open('chat-a');
    await marksOf(f.page).nth(2).hover();
    await f.page.getByText('The original prompt.', { exact: true }).waitFor();
    await marksOf(f.page).nth(2).click();
    await f.page.waitForFunction(() => {
      const root = document.querySelector('.chat-scroll'); if (!root) throw Error('Chat scroll is missing'); const bounds = root.getBoundingClientRect();
      return [...root.querySelectorAll('.message.user')].some(node => {
        const rect = node.getBoundingClientRect();
        return node.textContent?.trim() === 'The original prompt.' && rect.top >= bounds.top && rect.top < bounds.bottom;
      });
    });
    assert.deepEqual(requested.filter(Boolean), ['middle', 'oldest']);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('205 prompts land inside the settled viewport, including unloaded first and middle prompts', async () => {
  const chat: Prompt[] = Array.from({ length: 205 }, (_, index) => [`t${index + 1}`, `Prompt ${index + 1}.`, `Answer ${index + 1}.\n\n${'A paragraph of recorded history for scrolling.\n\n'.repeat(12)}`]);
  const thread = { id: 'chat-a', name: 'Fix the parser', cwd: '/tmp/parity-fixture', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } };
  const entries = chat.flatMap(([turnId, text, reply]) => [
    { turnId, item: { id: `u-${turnId}`, type: 'userMessage', content: [{ type: 'text', text }] } },
    { turnId, item: { id: `a-${turnId}`, type: 'agentMessage', text: reply } },
  ]);
  const f = await fixture({ chat, width: 1280, height: 700, routes: {
    '/api/threads/chat-a': (_body: unknown, url: URL) => {
      const end = url.searchParams.has('cursor') ? Number(url.searchParams.get('cursor')) : entries.length;
      const start = Math.max(0, end - 100);
      return { thread, data: entries.slice(start, end).reverse(), nextCursor: start ? String(start) : null };
    },
    '/api/threads/chat-a/prompts': () => indexOf(chat),
  } });
  try {
    await f.open('chat-a');
    await f.page.waitForFunction(() => document.querySelectorAll('[data-slot="prompt-mark"]').length === 205);
    assert.ok(await f.page.locator('section.turn[data-prompt]').count() < 205);
    for (const position of [204, 102, 0, 204]) {
      await marksOf(f.page).nth(position).click();
      const inView = (text: string) => {
        const root = document.querySelector('.chat-scroll'); if (!root) throw Error('Chat scroll is missing'); const bounds = root.getBoundingClientRect();
        return [...root.querySelectorAll('.message.user')].some(node => {
          const rect = node.getBoundingClientRect();
          return node.textContent?.trim() === text && rect.top >= bounds.top && rect.top < bounds.bottom;
        });
      };
      const prompt = chat[position]; assert.ok(prompt);
      await f.page.waitForFunction(inView, prompt[1]);
      await f.page.waitForTimeout(700);
      assert.ok(await f.page.evaluate(inView, prompt[1]), `prompt ${position + 1} stays visible after lazy turns render`);
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('large-chat navigation preserves a visited message edit while older turns become visible', async () => {
  const chat: Prompt[] = Array.from({ length: 65 }, (_, index) => [`t${index + 1}`, `Prompt ${index + 1}.`, `Answer ${index + 1}.\n\n${'A paragraph of recorded history for scrolling.\n\n'.repeat(12)}`]);
  const f = await fixture({ chat, width: 1280, height: 700, routes: { '/api/threads/chat-a/prompts': () => indexOf(chat) } });
  try {
    await f.open('chat-a');
    const marks = marksOf(f.page);
    await f.page.waitForFunction(() => document.querySelectorAll('[data-slot="prompt-mark"]').length === 65);
    await marks.first().click();
    const firstPrompt = chat[0]; assert.ok(firstPrompt); const first = f.page.locator('.user-turn').filter({ hasText: firstPrompt[1] });
    await first.getByRole('button', { name: 'Edit message', exact: true }).click();
    const edit = f.page.getByRole('textbox', { name: 'Edited message', exact: true });
    await edit.fill('An unsent revision of the first message.');
    await f.composer.fill('An unrelated composer draft.');
    for (const position of [32, 64, 0]) {
      await marks.nth(position).click();
      const target = chat[position]; assert.ok(target);
      await f.page.waitForFunction(({ position, prompt }: { position: number; prompt: string }) => {
        const root = document.querySelector('.chat-scroll'); if (!root) throw Error('Chat scroll is missing'); const bounds = root.getBoundingClientRect();
        const turn = root.querySelectorAll('section.turn[data-prompt]')[position];
        const message = turn?.querySelector('[aria-label="Edited message"]') ?? turn?.querySelector('.message.user');
        if (!message || (message.textContent?.trim() !== prompt && (message as HTMLTextAreaElement).value !== 'An unsent revision of the first message.')) return false;
        const rect = message.getBoundingClientRect();
        return rect.top >= bounds.top && rect.top < bounds.bottom;
      }, { position, prompt: target[1] });
      assert.equal(await edit.inputValue(), 'An unsent revision of the first message.', 'reading another turn never discards the visited editor draft');
    }
    assert.equal(await edit.inputValue(), 'An unsent revision of the first message.');
    assert.equal(await f.composer.inputValue(), 'An unrelated composer draft.');
    assert.equal(f.posts.filter((post: { path: string }) => post.path.endsWith('/revert') || post.path.endsWith('/turns')).length, 0, 'navigation never sends either draft');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

const latestReplyVisible = () => {
  const root = document.querySelector('.chat-scroll');
  const prompt = root?.querySelectorAll('.message.user');
  const latest = prompt?.item(prompt.length - 1);
  return !!root && !!latest && latest.getBoundingClientRect().bottom <= root.getBoundingClientRect().top &&
    root.scrollHeight - root.clientHeight - root.scrollTop < 4;
};

test('the rail reaches the newest prompt and the down arrow returns to an uncluttered reply', async () => {
  const chat: Prompt[] = Array.from({ length: 4 }, (_, i) => [`t${i}`, `Request ${i}`, `Answer to request ${i}.\n\n` + 'Long answer.\n\n'.repeat(100)]);
  const f = await fixture({ chat, width: 1280, height: 700 });
  try {
    await f.open('chat-a');
    const scroll = f.page.locator('.chat-scroll');
    const goUp = () => scroll.evaluate((el: HTMLElement) => { el.scrollTop = 0; });
    const atPrompt = () => f.page.waitForFunction(() => {
      const root = document.querySelector('.chat-scroll'), prompt = root?.querySelectorAll('.message.user').item(3);
      if (!root || !prompt) return false;
      const y = prompt.getBoundingClientRect().top - root.getBoundingClientRect().top;
      return y >= -2 && y < 85 && root.scrollHeight - root.scrollTop - root.clientHeight > 200;
    }, { timeout: 3500 });
    const mine = f.page.getByRole('button', { name: 'My last message', exact: true });
    const down = f.page.getByRole('button', { name: 'Scroll to bottom', exact: true });
    const shot = async (name: string) => {
      if (process.env.ELPIS_REVIEW_SHOTS) await f.page.screenshot({ path: `${process.env.ELPIS_REVIEW_SHOTS}/${name}.png` });
    };
    await f.page.waitForFunction(latestReplyVisible);
    assert.equal(await mine.count(), 0);
    assert.equal(await down.count(), 0);
    await shot('long-reply');
    await goUp();
    await down.waitFor();
    assert.equal(await mine.count(), 0, 'only the down arrow when the prompt is below the viewport');
    await shot('older-turns');
    await marksOf(f.page).last().hover();
    await f.page.locator('.prompt-preview-title').click();
    await atPrompt();
    await f.page.setViewportSize({ width: 760, height: 700 });
    await shot('visible-prompt');
    await down.click();
    await f.page.waitForFunction(latestReplyVisible);
    await down.waitFor({ state: 'detached' });
    assert.equal(await mine.count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('shrinking a one-turn chat leaves the lower corner clear', async () => {
  const f = await fixture({ chat: [['t1', 'A single question', 'Answer.\n\n'.repeat(12)]], width: 900, height: 1100, colorScheme: 'dark' });
  try {
    await f.open('chat-a');
    const mine = f.page.getByRole('button', { name: 'My last message', exact: true });
    const down = f.page.getByRole('button', { name: 'Scroll to bottom', exact: true });
    await f.page.getByText('A single question', { exact: true }).first().waitFor();
    assert.equal(await mine.count(), 0);
    await f.page.setViewportSize({ width: 740, height: 470 });
    await f.page.waitForFunction(latestReplyVisible);
    // The arrow follows the scroll position on the next animation frame.
    await down.waitFor({ state: 'detached', timeout: 1000 });
    assert.equal(await mine.count(), 0);
    if (process.env.ELPIS_REVIEW_SHOTS) await f.page.screenshot({ path: `${process.env.ELPIS_REVIEW_SHOTS}/one-prompt.png` });
    await f.page.setViewportSize({ width: 900, height: 1100 });
    assert.equal(await mine.count(), 0);
    assert.equal(await down.count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('follow-ups in a running turn leave the bottom of the chat clear', async () => {
  const thread = { id: 'chat-a', name: 'Fix the parser', cwd: '/tmp/parity-fixture', status: { type: 'active' } };
  const ask = (id: string) => ({ turnId: 't4', item: { type: 'userMessage', id, content: [{ type: 'text', text: id }] } });
  const reply = (id: string) => ({ turnId: 't4', item: { type: 'agentMessage', id, text: 'Reading the project.\n\n'.repeat(38) } });
  const f = await fixture({ running: true, height: 630, routes: {
    '/api/threads/chat-a': () => ({ thread, data: [reply('last'), ask('Newest request'), reply('middle'), ask('Earlier request'), ask('Start here')], nextCursor: null }),
  } });
  try {
    await f.page.locator('.thread-row[data-thread-id="chat-a"] .thread-link').click();
    await f.page.getByText('Newest request', { exact: true }).first().waitFor({ state: 'attached' });
    const mine = f.page.getByRole('button', { name: 'My last message', exact: true });
    await f.page.waitForFunction(latestReplyVisible);
    assert.equal(await mine.count(), 0);
    assert.equal(await f.page.getByRole('button', { name: 'Scroll to bottom', exact: true }).count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('live text advances through a burst, flushes corrections and respects reduced motion', async () => {
  const f = await fixture();
  try {
    await f.open('chat-a');
    const send = (method: string, value: object) =>
      f.emit('message', { method, params: { threadId: 'chat-a', turnId: 'live', ...value } });
    send('turn/started', { turn: { id: 'live' } });
    const item = { type: 'agentMessage', id: 'answer', text: 'Lead', status: 'inProgress' };
    send('item/started', { item });
    const area = f.page.locator('.message.agent .message-body').filter({ hasText: 'Lead' }).last();
    await area.waitFor();
    await area.evaluate((node: HTMLElement) => {
      const sizes = new Set<number>();
      new MutationObserver(() => {
        sizes.add(node.textContent?.length ?? 0);
        node.dataset.samples = String(sizes.size);
      }).observe(node, { childList: true, characterData: true, subtree: true });
    });
    send('item/agentMessage/delta', { itemId: 'answer', delta: ' into the garden past the orchard and down to the sea.' });
    await area.getByText(/down to the sea/).waitFor();
    assert.ok(Number(await area.getAttribute('data-samples')) > 1);
    await f.page.emulateMedia({ reducedMotion: 'reduce' });
    const before = Number(await area.getAttribute('data-samples'));
    send('item/agentMessage/delta', { itemId: 'answer', delta: ' This entire sentence appears in one update.' });
    await area.getByText(/one update/).waitFor();
    assert.equal(Number(await area.getAttribute('data-samples')), before + 1);
    send('item/completed', { item: { ...item, text: 'Lead corrected.', status: 'completed' } });
    await area.getByText('Lead corrected.', { exact: true }).waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
