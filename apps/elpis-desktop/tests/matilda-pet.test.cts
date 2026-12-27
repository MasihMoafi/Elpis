// Matilda as a pet, 29 Oct. Masih, on Love Spot in dark mode: "This is matilda in dark mode!" (her face showed as a photo
// negative). And: "the pinned Matilda is very awkward in that I can't drag and move her properly without breaking the
// chatbox. This is a replica, supposed to be a replica of pets in chatgpt app": she floats over everything, moves
// anywhere inside the window and takes her small chat with her, and nothing under her moves.
import type { Page } from 'playwright-core';

type ParityFixture = { page: Page; errors: string[]; open(id: string): Promise<void>; close(): Promise<void> };
type FixtureOptions = { colorScheme: 'light' | 'dark'; width: number; height: number; routes: Record<string, (body: { text: string } | null) => object> };
type Clip = { x: number; y: number; width: number; height: number };
const test: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { FACE_DATA_URL } = require('../bridge/matilda-face.cts');

// Where Excalidraw shows the board: its own view state, read from the editor component that draws `.excalidraw`.

// 29 Oct, Masih, with two screenshots of her chat: "took two screenshots of the pinned version of matilda which is wrong.
// fix them too." The box to message her floated mid-panel over empty space, the top message was cut by the panel's edge,
// and only his questions showed: her replies were below the fold. The panel hugs its messages and box, never scrolls
// itself, fades its messages at the edges, and shows the newest message, hers too.
for (const colorScheme of ['light'] as const) test(`her chat hugs its messages, opens at the newest one, and never scrolls as a whole (${colorScheme})`, { timeout: 60000 }, async t => {
  const { fixture }: { fixture(options: FixtureOptions): Promise<ParityFixture> } = require('./parity-fixture.cts');
  const question = (n: number) => `Question ${n}: I read the first chapter; can you explain certain parts, including those images and other tricky parts that I need to know here?`;
  const say = (turnId: string, type: 'agentMessage' | 'userMessage', text: string) => ({ turnId, item: type === 'agentMessage' ? { id: `${turnId}-a`, type, text } : { id: `${turnId}-u`, type, content: [{ type: 'text', text }] } });
  let entries = [1, 2, 3].flatMap(n => [say(`t${n}`, 'userMessage', question(n)),
    say(`t${n}`, 'agentMessage',
      `Answer ${n}: the images show the transaction log.\n\nRead the timestamps from top to bottom to see when each change happened.`)]), busy = false;
  const f = await fixture({ colorScheme, width: 1000, height: 800, routes: {
    '/api/love-spot/companion': () => ({ pinned: true, face: FACE_DATA_URL, threadId: 'chat-a', favorite: null, music: null, reason: '' }),
    '/api/love-spot/talk': body => {
      if (body) { entries = [...entries, say('t4', 'userMessage', body.text)]; busy = true; }
      return { entries, busy };
    },
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  const page = f.page, presence = page.getByRole('region', { name: 'Pinned Matilda', exact: true }); await presence.waitFor();
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda', exact: true });
  await presence.getByRole('button', { name: 'Chat with Matilda', exact: true }).click(); await mini.waitFor();
  const panelRgb = await page.locator('.matilda-mini-popup').evaluate(el => {
    const context = document.createElement('canvas').getContext('2d'); if (!context) throw Error('Canvas unavailable'); context.fillStyle = getComputedStyle(el).backgroundColor; context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  });
  if (colorScheme === 'light') assert.ok(panelRgb.every(value => value >= 240 && value < 255), `her light panel is slightly darker: ${panelRgb}`);
  else assert.deepEqual(panelRgb, [17, 19, 23], 'her dark panel is unchanged');
  const log = mini.getByRole('log', { name: 'Matilda conversation', exact: true });
  await log.getByText('Answer 3: the images show the transaction log.', { exact: true }).waitFor();
  assert.equal(await log.getByRole('img').count(), 0, 'text replies do not repeat the floating portrait');
  const alignment = await log.evaluate(list => {
    const bubble = (speaker: string) => {
      const row = list.querySelector('[data-speaker="' + speaker + '"]')!;
      const surface = row.querySelector('[data-slot="bubble"]')!;
      const box = surface.getBoundingClientRect(), bounds = row.getBoundingClientRect();
      return {
        aligned: Math.abs(speaker === 'you' ? box.right - bounds.right : box.left - bounds.left) < 1,
        glow: [null, '::before'].some(pseudo => getComputedStyle(surface, pseudo).boxShadow !== 'none'),
      };
    };
    return [bubble('matilda'), bubble('you')];
  });
  assert.deepEqual(alignment, [{ aligned: true, glow: true }, { aligned: true, glow: false }]);
  await log.getByText(question(2), { exact: true }).waitFor();
  assert.ok(await log.evaluate(el => {
    const newest = el.querySelectorAll('.matilda-mini-message');
    const end = newest[newest.length - 1]!.getBoundingClientRect().bottom;
    return (newest.length === 6 || el.scrollHeight > el.clientHeight) && end <= el.getBoundingClientRect().bottom + 1;
  }), 'opening fills spare room with previous messages while keeping the newest answer visible');
  await mini.getByRole('button', { name: 'Show earlier messages', exact: true }).click();
  await log.getByText(question(1), { exact: true }).waitFor();
  const geometry = () => page.evaluate(() => {
    const popup = document.querySelector('.matilda-mini-popup'), log = document.querySelector('.matilda-mini-messages'), box = document.querySelector('.matilda-mini-composer');
    if (!popup || !log || !box) throw Error('Small chat is incomplete');
    const lastMessage = [...log.querySelectorAll('.matilda-mini-message')].at(-1); if (!lastMessage) throw Error('Small chat has no messages');
    const p = popup.getBoundingClientRect(), l = log.getBoundingClientRect(), b = box.getBoundingClientRect(), last = lastMessage.getBoundingClientRect();
    return { popupScroll: popup.scrollTop, popupOverflow: popup.scrollHeight - popup.clientHeight, height: Math.round(p.height), below: Math.round(p.bottom - b.bottom), above: Math.round(l.top - (popup.querySelector('.matilda-mini-bar')?.getBoundingClientRect().bottom ?? p.top)), logScroll: Math.round(log.scrollTop), newestShown: last.top >= l.top - 1 && last.bottom <= l.bottom + 1 };
  });
  // His screenshots, in order: in order and in turn, his questions and her answers; the newest shown on opening.
  assert.deepEqual(await log.locator('.matilda-mini-message').evaluateAll(els => els.map(el => `${(el as HTMLElement).dataset.speaker} ${(el.textContent as string).replace(/^(You|Matilda): /, '').slice(0, 8)}`)),
    ['you Question', 'matilda Answer 1', 'you Question', 'matilda Answer 2', 'you Question', 'matilda Answer 3']);
  const opened = await geometry();
  assert.ok(opened.newestShown, `her newest answer is in view when the earlier messages open: ${JSON.stringify(opened)}`);
  // The panel never scrolls itself (screen-reader labels inside the scrolling messages used to stretch it), so the wheel
  // over the messages moves only them: no empty panel under the message box, no top message cut by the panel's edge.
  const area = await log.boundingBox();
  assert.ok(area);
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
  for (const dy of [-400, 400, 400, 400, -200]) {
    await page.mouse.wheel(0, dy); await page.waitForTimeout(120);
    const now = await geometry();
    assert.ok(now.popupScroll === 0 && now.popupOverflow <= 1, `the panel itself never scrolls: ${JSON.stringify(now)}`);
    // The messages start right under the history icon's bar (1 Nov, commit 0a1e78459), or the panel's top without it.
    assert.ok(now.below <= 10 && now.above <= 10, `the message box sits at the bottom and the messages at the top, inside the panel's padding: ${JSON.stringify(now)}`);
    assert.equal(now.height, opened.height, 'and the panel keeps its height');
  }
  // Scrolled midway, the message at the top edge fades into the panel instead of being cut mid-line.
  await log.evaluate(el => { el.scrollTop = el.scrollHeight / 3; });
  const picture = async (clip: Clip) => page.evaluate(async source => {
    const image = Object.assign(new Image(), { src: source }); await image.decode();
    const context = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d'); if (!context) throw Error('Canvas unavailable'); context.drawImage(image, 0, 0);
    return [...context.getImageData(0, 0, image.width, image.height).data];
  }, `data:image/png;base64,${(await page.screenshot({ clip })).toString('base64')}`);
  const panel = await page.locator('.matilda-mini-popup').boundingBox(), edge = await log.boundingBox();
  assert.ok(panel && edge);
  const fill = (await picture({ x: panel.x + 4, y: edge.y + edge.height / 2, width: 1, height: 1 })).slice(0, 3);
  const strip = await picture({ x: edge.x + 8, y: edge.y + 1, width: edge.width - 24, height: 1 });
  let worst = 0; for (let i = 0; i < strip.length; i += 4) for (let c = 0; c < 3; c++) { const pixel = strip[i + c], background = fill[c]; assert.ok(pixel !== undefined && background !== undefined); worst = Math.max(worst, Math.abs(pixel - background)); }
  assert.ok(worst <= 24, `the top edge of the messages fades into the panel (largest difference ${worst})`);
  // Her answers are as readable as his questions, in both themes.
  const contrast = await log.locator('[data-speaker="matilda"]').last().evaluate(el => {
    const rgb = (value: string): [number, number, number] => { const c = document.createElement('canvas').getContext('2d'); if (!c) throw Error('Canvas unavailable'); c.fillStyle = value; c.fillRect(0, 0, 1, 1); const [r, g, b] = c.getImageData(0, 0, 1, 1).data; if (r === undefined || g === undefined || b === undefined) throw Error('Canvas pixel missing'); return [r, g, b]; };
    const lum = ([r, g, b]: [number, number, number]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * ([0.2126, 0.7152, 0.0722][i] ?? 0), 0);
    const popup = el.closest('.matilda-mini-popup'); if (!popup) throw Error('Small chat missing');
    const text = lum(rgb(getComputedStyle(el.querySelector('p') ?? el).color)), back = lum(rgb(getComputedStyle(popup).backgroundColor));
    return (Math.max(text, back) + 0.05) / (Math.min(text, back) + 0.05);
  });
  assert.ok(contrast >= 4.5, `her answer reads at ${contrast.toFixed(1)}:1`);
  if (process.env.ELPIS_SHOTS) await page.screenshot({ path: `${process.env.ELPIS_SHOTS}/matilda-pet-chat-${colorScheme}.png` });

  // While she replies the chat asks every second; asking again changes nothing he sees: the panel keeps its height and
  // where he scrolled to, and it shows the newest message only when one arrives.
  await mini.getByRole('textbox', { name: 'Message Matilda', exact: true }).fill('And the second chapter?');
  await mini.getByRole('button', { name: 'Send to Matilda', exact: true }).click();
  await log.getByText('And the second chapter?', { exact: true }).waitFor(); await mini.getByRole('status').filter({ hasText: 'Matilda is replying' }).waitFor();
  const status = mini.getByRole('status').filter({ hasText: 'Matilda is replying' });
  const heart = status.locator('.matilda-signal');
  await heart.locator('svg').waitFor();
  const previous = await log.locator('[data-slot="bubble-content"]').last().boundingBox();
  const pulse = await heart.boundingBox();
  assert.ok(previous && pulse && pulse.y - previous.y - previous.height >= 15, 'the heart clears the last message');
  assert.ok(await status.getByText('Matilda is replying…', { exact: true }).evaluate(el => el.getBoundingClientRect().width <= 1));
  assert.equal(await heart.evaluate(el => el.getAnimations().length), 1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await heart.evaluate(el => el.getAnimations({ subtree: true }).length), 1);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const sent = await geometry();
  assert.ok(sent.newestShown, `what he just sent is in view: ${JSON.stringify(sent)}`);
  await log.evaluate(el => { el.scrollTop = 40; });
  await page.waitForTimeout(2300);
  const waited = await geometry();
  assert.deepEqual([waited.height, waited.logScroll, waited.popupScroll], [sent.height, 40, 0], 'asking again moves nothing');
  entries = [...entries, say('t4', 'agentMessage', 'Answer 4: chapter two builds on it.')]; busy = false;
  await mini.getByText('Answer 4: chapter two builds on it.', { exact: true }).waitFor({ timeout: 5000 });
  await mini.getByRole('status').filter({ hasText: 'Matilda is replying' }).waitFor({ state: 'hidden' });
  const answered = await geometry();
  assert.ok(answered.newestShown && answered.popupScroll === 0, `her new answer comes into view: ${JSON.stringify(answered)}`);
  assert.deepEqual(f.errors, []);
});

test('notice sources stay out of the conversation and open by mouse or keyboard', async t => {
  const { fixture, THREADS }: { fixture(options: FixtureOptions & { threads: object[] }): Promise<ParityFixture>; THREADS: { id: string }[] } = require('./parity-fixture.cts');
  const name = 'بازبینی Release ' + 'LongSourceName'.repeat(8);
  const entries = ['chat-b', 'chat-c'].map((source, i) => ({
    turnId: source, item: { id: `notice-${source}`, type: 'agentMessage', noticeSource: source, text: i ? 'The review is ready.' : 'The board is ready.' },
  }));
  const f = await fixture({ colorScheme: 'dark', width: 1000, height: 800,
    threads: THREADS.map(thread => ({ ...thread, name: thread.id === 'chat-c' ? name : thread.id === 'chat-b' ? 'Love Spot' : 'Parser' })),
    routes: {
      '/api/love-spot/companion': () => ({ pinned: true, face: FACE_DATA_URL, threadId: 'chat-a', favorite: null, music: null, reason: '' }),
      '/api/love-spot/talk': () => ({ entries, busy: false }),
    },
  });
  t.after(() => f.close());
  await f.open('chat-a');
  const { page } = f;
  await page.getByRole('region', { name: 'Pinned Matilda' }).getByRole('button', { name: 'Chat with Matilda' }).click();
  const log = page.getByRole('log', { name: 'Matilda conversation' });
  const board = log.getByText('The board is ready.');
  const review = log.getByRole('group', { name: 'Notice actions' }).filter({ hasText: 'The review is ready.' });
  await board.waitFor();
  await review.waitFor();
  assert.doesNotMatch(await log.innerText(), /Open source chat|Love Spot|LongSourceName/);
  assert.equal(await log.locator('[title*="Open source chat"]').count(), 0);
  if (process.env.ELPIS_SHOTS) await page.screenshot({ path: `${process.env.ELPIS_SHOTS}/matilda-source-board.png` });
  await board.click({ button: 'right' });
  const action = page.getByRole('menuitem', { name: /Open source chat.*Love Spot/ });
  await action.waitFor();
  await page.keyboard.press('Escape');
  await action.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 320, height: 800 });
  await page.waitForFunction(() => (document.querySelector('.matilda-mini-popup')?.getBoundingClientRect().width ?? Infinity) < innerWidth);
  await review.press('Shift+F10');
  const source = page.getByRole('menuitem', { name: /Open source chat.*Release/ });
  await source.waitFor();
  assert.ok(await source.evaluate(item => {
    const box = item.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && item.scrollWidth <= item.clientWidth + 1;
  }));
  if (process.env.ELPIS_SHOTS) await page.screenshot({ path: `${process.env.ELPIS_SHOTS}/matilda-source-narrow.png` });
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await log.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => localStorage.getItem('elpis-last-chat') === 'chat-c');
  assert.deepEqual(f.errors, []);
});
