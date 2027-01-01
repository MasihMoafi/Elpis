import type { Locator, Page } from 'playwright-core';
import type { LoveSpotFixture, LoveSpotOptions } from './love-spot-test-types.mts';

type Entry = { turnId: string; item: { id: string; type: string; text?: string; content?: { type: string; text: string; text_elements?: object[] }[] } };
type ParityFixture = { page: Page; composer: Locator; posts: { path: string; body: { action?: string; text?: string } }[]; errors: string[]; open(id: string): Promise<void>; close(): Promise<void> };
type Options = { colorScheme?: string; nativeClipboard?: boolean; width: number; height: number; routes: Record<string, (body: { action?: string; text?: string } | null) => unknown> };
type TestWindow = typeof window & { __push(patch: object): void };
const test: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { checkZenLeaf } = require('./controls.cts');
const { loveSpotFixture }: { loveSpotFixture(options: LoveSpotOptions): Promise<LoveSpotFixture> } = require('./love-spot-fixture.cts');

test('Matilda moves before saving and a refused reversal restores the confirmed position', async t => {
  const { fixture }: { fixture(options: Options): Promise<ParityFixture> } = require('./parity-fixture.cts');
  const pinSave = Promise.withResolvers<void>(), unpinSave = Promise.withResolvers<void>();
  let pinned = false, refuse = true;
  const f = await fixture({ width: 1000, height: 800, routes: {
    '/api/love-spot/companion': async body => {
      if (body?.action === 'pin') { await pinSave.promise; pinned = true; }
      if (body?.action === 'unpin') {
        await unpinSave.promise;
        if (refuse) return { __http: 400, error: 'Could not change placement.' };
        pinned = false;
      }
      return { pinned, favorite: null, music: null, reason: '' };
    },
  } });
  t.after(() => { pinSave.resolve(); unpinSave.resolve(); return f.close(); });
  await f.open('chat-a');
  const pin = f.page.getByRole('button', { name: 'Pin Matilda', exact: true });
  const pet = f.page.getByRole('region', { name: 'Pinned Matilda' });
  const unpin = pet.getByRole('button', { name: 'Unpin Matilda' });
  await pin.click();
  await pet.waitFor({ timeout: 1500 });
  assert.equal(pinned, false);
  await pet.hover();
  await unpin.click();
  await pin.waitFor({ timeout: 1500 });
  assert.ok(await pin.isEnabled(), 'another click is available during the save');
  const unpinStarted = f.page.waitForRequest(request =>
    request.url().endsWith('/love-spot/companion') && request.postDataJSON()?.action === 'unpin');
  pinSave.resolve();
  await unpinStarted;
  assert.ok(await pin.isVisible(), 'confirming the first click does not undo the second');
  unpinSave.resolve();
  await pet.getByRole('alert').filter({ hasText: 'Could not change placement.' }).waitFor();
  assert.ok(pinned);
  refuse = false;
  await pet.hover();
  await unpin.click();
  await pin.waitFor();
  await f.page.waitForFunction(() => !document.querySelector('.matilda-alert'));
  assert.deepEqual(f.errors, []);
});

test('the pin handles /clear locally and protects an active reply and the main draft', async t => {
  const { fixture }: { fixture(options: Options): Promise<ParityFixture> } = require('./parity-fixture.cts');
  const { FACE_DATA_URL } = require('../bridge/matilda-face.cts');
  const original = { id: 'chat-a', model: 'sample', modelProvider: 'openai', cwd: '/tmp/fixture' };
  const earlier = { turnId: 'earlier', item: { id: 'first', type: 'agentMessage', text: 'Previous test answer' } };
  let thread = original, busy = true, refused = false;
  const f = await fixture({ width: 1200, height: 800, colorScheme: 'light', routes: {
    '/api/love-spot/companion': () => ({ pinned: true, face: FACE_DATA_URL, threadId: thread.id, reason: '' }),
    '/api/love-spot/talk': () => ({ thread, entries: thread === original ? [earlier] : [], busy }),
    '/api/love-spot/talk/new': () => {
      if (busy || refused) return { __http: 409, error: 'Love Spot is already replying. Wait for this turn.' };
      thread = { ...original, id: 'new-chat' };
      return { thread };
    },
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  const { page } = f;
  const pin = page.getByRole('region', { name: 'Pinned Matilda', exact: true });
  const avatar = pin.getByRole('button', { name: 'Chat with Matilda', exact: true });
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda', exact: true });
  const field = mini.getByRole('textbox', { name: 'Message Matilda', exact: true });
  const previous = mini.getByText('Previous test answer', { exact: true });
  const requests = () => f.posts.filter(post => post.path === '/api/love-spot/talk/new');
  const shot = async (label: string) => {
    const dir = process.env.ELPIS_REVIEW_SHOTS;
    if (dir) await page.screenshot({ path: `${dir}/pin-clear-${label}.png`, animations: 'disabled' });
  };
  await f.composer.fill('Unrelated draft');
  await avatar.click(); await previous.waitFor();
  await field.fill('/clear'); await field.press('Enter');
  await mini.getByRole('alert').filter({ hasText: /replying/i }).waitFor({ timeout: 3500 });
  assert.equal(await field.inputValue(), '/clear');
  assert.equal(requests().length, 0);
  await shot('busy');
  busy = false; refused = true;
  await mini.getByText('Matilda is replying…', { exact: true }).waitFor({ state: 'detached' });
  await field.press('Enter');
  await mini.getByRole('alert').filter({ hasText: 'Wait for this turn' }).waitFor({ timeout: 3500 });
  assert.equal(requests().length, 1);
  assert.ok(await previous.isVisible());
  assert.equal(await field.inputValue(), '/clear');
  refused = false;
  await field.fill('/cle');
  const option = mini.getByRole('option', { name: /\/clear/ });
  await option.waitFor();
  await shot('choice');
  await option.click();
  await previous.waitFor({ state: 'detached' });
  assert.equal(await field.inputValue(), '');
  assert.equal(requests().length, 2);
  assert.equal((requests()[1]!.body as { threadId?: string }).threadId, original.id);
  await page.keyboard.press('Escape');
  await mini.waitFor({ state: 'hidden' });
  await avatar.click(); await field.waitFor();
  assert.ok(await pin.isVisible());
  assert.equal(await previous.count(), 0);
  assert.equal(await f.composer.inputValue(), 'Unrelated draft');
  assert.equal(f.posts.filter(post => post.path === '/api/love-spot/talk').length, 0);
  assert.deepEqual(f.errors, []);
});

// Fitting her into a narrow window is temporary: it never rewrites where she was put (27 Oct: she "jumps from top
// right to that position when I opened something").
test('a narrow window keeps Matilda on screen, then she returns to her place', { timeout: 60000 }, async t => {
  const f = await loveSpotFixture({ colorScheme: 'light' });
  t.after(() => f.close());
  const page = f.page;
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.locator('.app-menus').waitFor();
  await page.getByRole('button', { name: 'Pin Matilda', exact: true }).click();
  const presence = page.getByRole('region', { name: 'Pinned Matilda', exact: true });
  await presence.waitFor();
  const home = await presence.boundingBox();
  await page.setViewportSize({ width: 300, height: 760 });
  await page.waitForFunction(() => { const r = (document.querySelector('[aria-label="Pinned Matilda"]') as HTMLElement).getBoundingClientRect(); return r.x >= 0 && r.right <= innerWidth + 1; });
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.waitForTimeout(250);
  const back = await presence.boundingBox();
  assert.ok(back && home);
  assert.ok(Math.abs(back.x - home.x) < 1 && Math.abs(back.y - home.y) < 1, `she returns to her place: ${JSON.stringify({ home, back })}`);
  assert.deepEqual(f.errors ?? [], []);
});

// 13 Nov, Masih: the notification for her reply "makes the pin icon big again". The click brings forward a window that
// read her size when it opened; it now follows the size he last gave her in any window.
test('a window opened earlier follows the size he gave her in another window', { timeout: 60000 }, async t => {
  const f = await loveSpotFixture({ colorScheme: 'light' });
  t.after(() => f.close());
  const presence = (page: Page) => page.getByRole('region', { name: 'Pinned Matilda', exact: true });
  const a = f.page;
  await a.setViewportSize({ width: 1000, height: 800 });
  await a.locator('.app-menus').waitFor();
  await a.getByRole('button', { name: 'Pin Matilda', exact: true }).click();
  await presence(a).waitFor();
  const b = await f.newPage();
  await b.setViewportSize({ width: 1000, height: 800 });
  await presence(b).waitFor();
  const before = await presence(b).boundingBox();
  await a.bringToFront();
  await presence(a).getByRole('button', { name: 'Resize Matilda', exact: true }).focus();
  for (let i = 0; i < 3; i++) await a.keyboard.press('-');
  const small = await presence(a).boundingBox();
  assert.ok(before && small && Math.round(before.width - small.width) === 24, JSON.stringify({ before, small }));
  await b.bringToFront();
  await b.waitForFunction(width => Math.round(document.querySelector('.matilda-float')?.getBoundingClientRect().width ?? 0) === width, Math.round(small.width), { timeout: 3000 });
  assert.deepEqual(await presence(b).boundingBox(), small, 'the same size and place in the window brought forward');
  assert.equal(await b.getByRole('dialog', { name: 'Small chat with Matilda', exact: true }).count(), 0, 'nor does it open her small chat');
  assert.deepEqual(f.errors, []);
});

for (const colorScheme of ['light'] as const) test(`Matilda floats out of the title bar and stays put across app pages, with global Unpin (${colorScheme})`, { timeout: 60000 }, async t => {
  const f = await loveSpotFixture({ colorScheme });
  t.after(() => f.close());
  const page = f.page;
  await page.setViewportSize({ width: 1440, height: 800 });
  await page.locator('.app-menus').waitFor();
  const pin = page.getByRole('button', { name: 'Pin Matilda', exact: true });
  await pin.waitFor({ timeout: 3000 });
  const start = await pin.boundingBox();
  assert.ok(start);
  assert.equal((await pin.innerText()).trim(), '', 'Matilda is a portrait, with no word');
  assert.equal(await pin.locator('img.matilda-pin-face:visible').count(), 1);
  assert.ok(start.y < 36, JSON.stringify(start));
  await pin.click();
  const presence = page.getByRole('region', { name: 'Pinned Matilda', exact: true });
  await presence.waitFor();
  // 28 Oct: "I don't like this to be here" (the title bar). She floats at the bottom right until moved.
  const placed = await presence.boundingBox();
  assert.ok(placed);
  assert.ok(placed.y > 36 && placed.x + placed.width > 1440 - 120 && placed.y + placed.height > 800 - 120, JSON.stringify(placed));
  for (const name of ['Workflows', 'Customize', 'Love Spot']) {
    await page.locator('.nav-list').getByRole('button', { name, exact: true }).click();
    assert.deepEqual(await presence.boundingBox(), placed, name);
  }
  await page.setViewportSize({ width: 1000, height: 800 });
  const before = (await f.scene()).elements.filter(e => !e.isDeleted).map(e => e.id).sort();
  const avatar = presence.getByRole('button', { name: 'Chat with Matilda', exact: true });
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda', exact: true });
  await avatar.click(); await mini.waitFor();
  await mini.getByRole('textbox', { name: 'Message Matilda', exact: true }).fill('Keep this unsent');
  await page.keyboard.press('Escape'); await mini.waitFor({ state: 'hidden' });
  assert.equal(await avatar.evaluate(el => el === document.activeElement), true);
  await avatar.click(); await mini.waitFor();
  assert.equal(await mini.getByRole('textbox', { name: 'Message Matilda', exact: true }).inputValue(), 'Keep this unsent');
  await page.locator('.love-spot-editor').click({ position: { x: 40, y: 300 } });
  await mini.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await presence.waitFor();
  await page.reload();
  await page.locator('.app-menus').waitFor();
  await presence.waitFor();
  await page.setViewportSize({ width: 360, height: 760 });
  await page.waitForFunction(() => {
    const box = document.querySelector('.matilda-float')?.getBoundingClientRect();
    return box && box.x >= 0 && box.right <= innerWidth && box.y > 36 && box.bottom <= innerHeight;
  });
  const box = await presence.boundingBox();
  assert.ok(box);
  assert.ok(box.x >= 0 && box.x + box.width <= 360 && box.y > 36 && box.y + box.height <= 760, JSON.stringify(box));
  await page.getByRole('button', { name: 'Unpin Matilda', exact: true }).focus();
  await page.keyboard.press('Enter');
  await pin.waitFor();
  assert.equal(await presence.count(), 0);
  const tucked = await pin.boundingBox();
  assert.ok(tucked);
  assert.ok(tucked.x >= 0 && tucked.x + tucked.width <= 360 && tucked.y < 36, JSON.stringify(tucked));
  assert.deepEqual((await f.scene()).elements.filter(e => !e.isDeleted).map(e => e.id).sort(), before);
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.reload();
  await page.locator('.app-menus').waitFor();
  await pin.waitFor();
  assert.equal(await presence.count(), 0);
  assert.equal(f.requests.some(url => /\/agents\/run|\/turn\/interrupt/.test(url)), false);
});


for (const colorScheme of ['light'] as const) test(`Matilda mini chat, mute and dragging leave the main conversation unchanged (${colorScheme})`, { timeout: 60000 }, async t => {
  const { fixture }: { fixture(options: Options): Promise<ParityFixture> } = require('./parity-fixture.cts');
  const { FACE_DATA_URL } = require('../bridge/matilda-face.cts');
  let music = { title: 'Linkin Park masterpiece', artist: 'Linkin Park', uri: 'file:///favorite.m4a', status: 'Playing', canMute: true, muted: false };
  let entries: Entry[] = [], replyMode = 'ok', release: (() => void) | undefined, slowArrived: (() => void) | undefined;
  const slowStarted = new Promise<void>(resolve => { slowArrived = resolve; });
  const talk = () => ({ entries, busy: false });
  const f = await fixture({ colorScheme, nativeClipboard: true, width: 1000, height: 800, routes: {
    '/api/love-spot/companion': body => {
      if (body?.action === 'toggle-mute') music = { ...music, muted: !music.muted };
      return { pinned: true, face: FACE_DATA_URL, threadId: 'chat-a', favorite: { ...music }, music, reason: '' };
    },
    '/api/love-spot/talk': async body => {
      if (!body) return talk();
      if (replyMode === 'failure') return { __http: 503, error: 'Matilda could not send this message.' };
      if (replyMode === 'slow') await new Promise<void>(resolve => { release = resolve; const arrived = slowArrived; if (!arrived) throw Error('Slow callback missing'); arrived(); });
      if (typeof body.text !== 'string') throw Error('Message text missing');
      const id = `mini-${entries.length}`;
      // Recorded as the engine records it: what was typed, then each attached file as its own tagged text part.
      const notes = 'File: Love Spot notes.txt\nCurrent Love Spot board notes (by colour):\n[]';
      entries = [...entries, { turnId: id, item: { id, type: 'userMessage', content: [{ type: 'text', text: body.text }, { type: 'text', text: notes, text_elements: [{ byteRange: { start: 0, end: Buffer.byteLength(notes) }, placeholder: 'Attachment: Love Spot notes.txt' }] }] } }, { turnId: id, item: { id: `${id}-reply`, type: 'agentMessage', text: 'Matilda heard you.' } }];
      return talk();
    },
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  const page = f.page, presence = page.getByRole('region', { name: 'Pinned Matilda', exact: true }); await presence.waitFor();
  const avatar = presence.getByRole('button', { name: 'Chat with Matilda', exact: true });
  assert.equal(await avatar.getByAltText('Matilda', { exact: true }).count(), 1, 'the avatar itself opens the mini chat');
  assert.equal(await presence.getByRole('button').count(), 5, 'avatar, resize, character, mute and unpin; no separate chat or music-menu button');
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda', exact: true });
  const field = mini.getByRole('textbox', { name: 'Message Matilda', exact: true });
  const sends = () => f.posts.filter(post => post.path === '/api/love-spot/talk');
  await f.composer.fill('Main chat draft stays here');
  const mainState = async () => ({ url: page.url(), active: await page.locator('.thread-row.active').getAttribute('data-thread-id'), draft: await f.composer.inputValue(), composer: await page.locator('.composer').boundingBox(), chat: await page.locator('.chat-scroll').boundingBox() });
  const mainBefore = await mainState();
  // 29 Oct, Masih: "I don't like the word mute and there should be an icon".
  assert.equal((await presence.getByRole('button', { name: 'Mute music', exact: true }).innerText()).trim(), '', 'sound is an icon, with no word');
  const mute = presence.getByRole('button', { name: 'Mute music', exact: true });
  const reachable = () => mute.evaluate(el => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  });
  await page.mouse.move(0, 0);
  assert.equal(await reachable(), false, 'hidden music controls leave the conversation clickable');
  await avatar.hover();
  await mute.click();
  await presence.getByRole('button', { name: 'Unmute music', exact: true }).waitFor();
  assert.equal(await mini.count(), 0, 'mute opens no panel');
  await presence.getByRole('button', { name: 'Unmute music', exact: true }).click();
  await presence.getByRole('button', { name: 'Mute music', exact: true }).waitFor();
  assert.deepEqual(f.posts.filter(post => post.path === '/api/love-spot/companion').map(post => post.body.action), ['toggle-mute', 'toggle-mute']);
  assert.deepEqual(await mainState(), mainBefore);

  await avatar.click(); await mini.waitFor();
  await page.evaluate(() => navigator.clipboard.writeText('Pasted message'));
  await field.focus();
  await avatar.hover();
  assert.equal(await reachable(), true, 'the portrait toolbar is available while writing');
  await field.hover();
  assert.equal(await reachable(), false);
  await page.keyboard.press('Control+V');
  await field.press('End'); await field.pressSequentially(' and typed text');
  assert.equal(await field.inputValue(), 'Pasted message and typed text');
  await page.waitForTimeout(650);
  assert.equal(sends().length, 0, 'paste, typing and pause never auto-send');
  await page.keyboard.press('Escape'); await mini.waitFor({ state: 'hidden' });
  await avatar.click(); await mini.waitFor();
  assert.equal(await field.inputValue(), 'Pasted message and typed text', 'dismissal preserves unsent text');
  await mini.getByRole('button', { name: 'Send to Matilda', exact: true }).click();
  await mini.getByText('Matilda heard you.', { exact: true }).waitFor();
  assert.equal(await mini.getByText('Pasted message and typed text', { exact: true }).count(), 1, 'the small chat shows what was typed');
  assert.equal(await mini.getByText(/Love Spot notes|board notes/).count(), 0, 'attached board notes are not shown as part of the message');
  assert.equal(sends().length, 1, 'explicit Send posts exactly once');
  const firstSend = sends()[0]; assert.ok(firstSend); assert.equal(firstSend.body.text, 'Pasted message and typed text');
  assert.equal(await field.inputValue(), '');
  assert.deepEqual(await mainState(), mainBefore);

  replyMode = 'failure'; await field.fill('Keep failed message');
  await mini.getByRole('button', { name: 'Send to Matilda', exact: true }).click();
  await mini.getByRole('alert').filter({ hasText: 'Matilda could not send' }).waitFor();
  assert.equal(await field.inputValue(), 'Keep failed message');
  assert.equal(await mini.getByRole('log').getByText('Keep failed message', { exact: true }).count(), 0, 'a message not sent is not shown as sent');
  assert.equal(sends().length, 2);
  // 13 Nov, Masih: "when I press enter in the pinned chat for the first message it doesn't send the message right away".
  // While the chat is still being prepared his message shows as sent, at once and once.
  replyMode = 'slow'; await field.fill('Slow message');
  await field.press('Enter');
  await page.waitForFunction(() => document.querySelector('.matilda-mini-status'));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const signal = mini.locator('.matilda-signal');
  await signal.waitFor();
  // Inspect the painted opacity between endpoints. A hard blink also visits 1, 0, 1.
  const fade = await signal.evaluate(heart => {
    const [pulse] = heart.getAnimations();
    if (!pulse?.effect) throw Error('Missing reply pulse');
    const duration = Number(pulse.effect.getComputedTiming().duration);
    pulse.pause();
    const samples = Array.from({ length: 9 }, (_, i) => {
      pulse.currentTime = duration * i / 8;
      return Number(getComputedStyle(heart).opacity);
    });
    pulse.play();
    return samples;
  });
  assert.deepEqual([fade[0], fade[4], fade[8]], [1, 0, 1]);
  for (let i = 1; i < fade.length; i++) {
    assert.ok(i <= 4 ? fade[i]! < fade[i - 1]! : fade[i]! > fade[i - 1]!, 'the heart fades out and back in');
  }
  await slowStarted;
  await mini.getByRole('log').getByText('Slow message', { exact: true }).waitFor({ timeout: 1000 });
  assert.equal(await field.inputValue(), '', 'Enter takes his message out of the box at once');
  await field.fill('New text while waiting');
  assert.equal(sends().length, 3);
  await slowStarted; const resume = release as (() => void) | undefined; assert.ok(resume); resume();
  await mini.getByRole('status').filter({ hasText: 'Matilda is replying' }).waitFor({ state: 'hidden' });
  assert.equal(await field.inputValue(), 'New text while waiting', 'a slow acknowledgement cannot erase later typing');
  assert.equal(await mini.getByRole('log').getByText('Slow message', { exact: true }).count(), 1, 'shown once, not twice');
  assert.deepEqual(await mainState(), mainBefore);
  await page.keyboard.press('Escape'); await mini.waitFor({ state: 'hidden' });

  const before = await presence.boundingBox(), face = await avatar.boundingBox();
  assert.ok(before && face);
  await page.mouse.move(face.x + face.width / 2, face.y + face.height / 2);
  await page.mouse.down(); await page.mouse.move(face.x - 180, face.y - 140, { steps: 8 }); await page.mouse.up();
  const dragged = await presence.boundingBox();
  assert.ok(dragged);
  assert.ok(dragged.x < before.x - 150 && dragged.y < before.y - 100, JSON.stringify({ before, dragged }));
  assert.equal(await mini.count(), 0, 'a drag never opens the mini chat');
  const hit = await avatar.evaluate(el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); });
  assert.equal(hit, true, 'the moved avatar stays visible and usable above the page');
  await page.reload(); await page.locator('.startup-splash').waitFor({ state: 'detached' }); await presence.waitFor();
  assert.deepEqual(await presence.boundingBox(), dragged, 'position survives a reload');
  await avatar.focus(); await page.keyboard.press('Shift+ArrowLeft');
  const keyed = await presence.boundingBox(); assert.ok(keyed); assert.equal(Math.round(dragged.x - keyed.x), 30);
  assert.equal(await mini.count(), 0, 'keyboard movement never opens the mini chat');
  // 28 Oct: "I should be able to increase its size just like I could with Dot". Her corner grows her up and left.
  const handle = presence.getByRole('button', { name: 'Resize Matilda', exact: true });
  await avatar.hover(); const corner = await handle.boundingBox();
  assert.ok(corner);
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2); await page.mouse.down();
  await page.mouse.move(corner.x - 60, corner.y - 60, { steps: 6 }); await page.mouse.up();
  const big = await presence.boundingBox();
  assert.ok(big);
  assert.ok(big.width - keyed.width > 50 && big.width === big.height, JSON.stringify({ keyed, big }));
  assert.ok(Math.abs(big.x + big.width - keyed.x - keyed.width) < 2 && Math.abs(big.y + big.height - keyed.y - keyed.height) < 2, 'her bottom-right corner stays put');
  await handle.focus(); await page.keyboard.press('-');
  const sized = await presence.boundingBox(); assert.ok(sized); assert.equal(Math.round(big.width - sized.width), 8, 'the minus key makes her smaller');
  assert.equal(await mini.count(), 0, 'resizing never opens the mini chat');
  await page.reload(); await page.locator('.startup-splash').waitFor({ state: 'detached' }); await presence.waitFor();
  assert.deepEqual(await presence.boundingBox(), sized, 'size survives a reload');
  await page.evaluate(() => (window as TestWindow).__push({ visible: true, activeId: 'page-proof', fullView: 0, tabs: [{ id: 'page-proof', url: 'https://example.invalid/', title: 'Native page', comments: 0, zoom: 100 }] }));
  const viewport = page.locator('.browser-viewport'); await viewport.waitFor();
  // The startup splash mounts once the desktop bridge is seen and covers her for its moment; wait it out.
  await page.waitForFunction(() => !document.querySelector('.startup-splash'));
  const browser = await page.locator('.browser-panel').boundingBox(), grip = await avatar.boundingBox();
  assert.ok(browser && grip);
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2); await page.mouse.down();
  await page.mouse.move(browser.x + browser.width / 2, browser.y + browser.height / 2, { steps: 8 });
  // 10 Nov recording: held over the page she follows the pointer, and the native page steps aside so she is not under it.
  const held = await presence.boundingBox();
  assert.ok(held && held.x < browser.x + browser.width / 2 && held.x + held.width > browser.x + browser.width / 2, JSON.stringify({ held, browser }));
  assert.equal((await page.evaluate(() => (window as unknown as { __layouts: { obscured: boolean }[] }).__layouts.at(-1)))?.obscured, true, 'the page steps aside while she is held');
  await page.mouse.up();
  await page.waitForFunction(() => (window as unknown as { __layouts: { obscured: boolean }[] }).__layouts.at(-1)?.obscured === false);
  const kept = await presence.boundingBox();
  assert.ok(kept);
  assert.ok(kept.y + kept.height <= browser.y || kept.x + kept.width <= browser.x || kept.x >= browser.x + browser.width, JSON.stringify({ kept, browser }));
  // A Workflows side panel over her half: she stays where she is, and the panel, not she, takes a click there (1 Nov).
  const covered = await page.evaluate(() => {
    const her = (document.querySelector('.matilda-float') as HTMLElement).getBoundingClientRect(), side = document.createElement('aside');
    side.className = 'canvas-side'; Object.assign(side.style, { position: 'fixed', top: '0px', left: `${Math.round(her.left + her.width / 2)}px`, right: '0px', height: '100vh' });
    document.body.append(side); return { her: her.toJSON(), x: Math.round(her.left + her.width * 0.75), y: Math.round(her.top + her.height / 2) };
  });
  await page.waitForFunction(({ x, y }) => document.elementFromPoint(x, y)?.matches('aside.canvas-side'), covered);
  assert.deepEqual(await presence.boundingBox(), { x: covered.her.x, y: covered.her.y, width: covered.her.width, height: covered.her.height }, 'she stays put');
  assert.ok(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x - Math.round((document.querySelector('.matilda-float') as HTMLElement).getBoundingClientRect().width / 2), y)?.closest('.matilda-float'), covered), 'her uncovered half is still hers');
  await page.evaluate(() => (document.querySelector('aside.canvas-side') as HTMLElement).remove());
  await page.waitForFunction(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.matilda-float'), covered);
  assert.equal(await mini.count(), 0);
  await page.evaluate(() => (window as TestWindow).__push({ fullView: 1 }));
  await page.getByRole('button', { name: 'Collapse floating chat', exact: true }).click();
  assert.equal(await f.composer.isVisible(), false);
  await avatar.click(); await mini.waitFor();
  assert.equal(await f.composer.isVisible(), false, 'mini chat does not reopen the main floating conversation');
  await page.keyboard.press('Escape'); await mini.waitFor({ state: 'hidden' });
  await page.evaluate(() => (window as TestWindow).__push({ visible: false, activeId: null, tabs: [] }));
  await viewport.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 360, height: 400 });
  await page.waitForFunction(() => { const r = (document.querySelector('[aria-label="Pinned Matilda"]') as HTMLElement).getBoundingClientRect(); return r.x >= 0 && r.right <= innerWidth && r.y >= 0 && r.bottom <= innerHeight; });
  await avatar.click(); await mini.waitFor();
  const small = await mini.boundingBox(); assert.ok(small); assert.ok(small.x >= 0 && small.x + small.width <= 361, JSON.stringify(small));
  await page.keyboard.press('Escape');
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const evidence = path.join(os.homedir(), '.cache/elpis-tests/avatar-proof'); await fs.mkdir(evidence, { recursive: true });
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.screenshot({ path: path.join(evidence, `drag-${colorScheme}.png`) });
  assert.deepEqual(f.errors, []);
});

test('pin history keeps personal files separate from generated board instructions after reload', async t => {
  const { fixture }: { fixture(options: Options): Promise<ParityFixture> } = require('./parity-fixture.cts');
  const { FACE_DATA_URL } = require('../bridge/matilda-face.cts');
  const file = (name: string, value: string) => {
    const text = `File: ${name}\n${value}`;
    return { type: 'text', text, text_elements: [{ byteRange: { start: 0, end: Buffer.byteLength(text) }, placeholder: `Attachment: ${name}` }] };
  };
  const entries = [
    { turnId: 'earlier', item: { id: 'upload', type: 'userMessage', content: [file('outline.txt', 'Only a file')] } },
    { turnId: 'earlier', item: { id: 'first', type: 'agentMessage', text: 'Read it.' } },
    { turnId: 'latest', item: { id: 'mixed', type: 'userMessage', content: [
      { type: 'text', text: 'Keep my Who you are.txt' },
      file('Love Spot notes.txt', 'Current Love Spot board notes (by colour):\n[]'),
      file('Who you are.txt', 'Private board persona'),
      file('How to paint.txt', 'When you draw, include only new shapes that add to the existing artwork.'),
      file('Who you are.txt', 'یادداشت من'),
      file('Love Spot notes.txt', 'My own notes'),
    ] } },
    { turnId: 'latest', item: { id: 'last', type: 'agentMessage', text: 'I kept both.' } },
  ];
  const f = await fixture({ width: 1000, height: 800, routes: {
    '/api/love-spot/companion': () => ({ pinned: true, face: FACE_DATA_URL, threadId: 'chat-a', reason: '' }),
    '/api/love-spot/talk': () => ({ entries, busy: false }),
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  const { page } = f;
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await page.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
    const log = page.getByRole('log', { name: 'Matilda conversation' });
    await log.getByText('Keep my Who you are.txt', { exact: true }).waitFor();
    assert.deepEqual((await log.locator('summary').allTextContents()).slice(-2), ['Who you are.txt', 'Love Spot notes.txt']);
    assert.doesNotMatch(await log.textContent() ?? '', /Private board persona|Current Love Spot board notes|When you draw/);
    await log.getByText('Who you are.txt', { exact: true }).press('Enter');
    await log.getByText('یادداشت من', { exact: true }).waitFor();
    await log.getByText('Love Spot notes.txt', { exact: true }).click();
    await log.getByText('My own notes', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Show earlier messages' }).click();
    await log.getByText('outline.txt', { exact: true }).click();
    await log.getByText('Only a file', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
  }
  assert.deepEqual(f.errors, []);
});

test('the bar and open Matilda thread share follow-ups before recording without flashing on receipt', async t => {
  const { fixture }: typeof import('./parity-fixture.cts') = require('./parity-fixture.cts');
  const { FACE_DATA_URL } = require('../bridge/matilda-face.cts');
  const thread = { id: 'chat-a' };
  const follow = (text: string): Entry => ({
    turnId: 't4', item: { id: text, type: 'userMessage', content: [{ type: 'text', text }] },
  });
  const snapshot = { busy: true, activeTurnId: 't4', thread, entries: [follow('Run them.')] };
  const f = await fixture({ width: 1376, height: 776, deviceScaleFactor: 1.8, running: true,
    storage: { 'elpis-preferences-v1': JSON.stringify({ interfaceFont: 'serif', chatFont: 'serif',
      selectedPalette: 'palette-teal', selectedCharacter: 'palette-violet', cornerStyle: 'rounded', interfaceSize: 's' }) },
    threads: [{ id: thread.id, name: 'Love Spot', cwd: '/tmp/parity-fixture', model: 'sol', modelProvider: 'openai' },
      { id: 'helper', name: 'Helper', cwd: '/tmp/parity-fixture', parentThreadId: thread.id,
        source: { subAgent: { thread_spawn: { parent_thread_id: thread.id, depth: 1, agent_path: '/root/helper', agent_nickname: 'Helper' } } } }],
    routes: {
    '/api/love-spot/companion': () => ({ pinned: true, face: FACE_DATA_URL, threadId: thread.id, reason: '' }),
    '/api/love-spot/talk': () => snapshot,
    '/api/love-spot/voice/settings': () => ({ muted: true, enabled: false }),
    '/api/threads/chat-a/steer': () => ({ turnId: 't4' }),
  } });
  t.after(() => f.close());
  await f.open(thread.id);
  const page = f.page as unknown as Page;
  const portrait = page.getByRole('button', { name: 'Chat with Matilda', exact: true });
  const row = page.locator('.thread-row.love-chat[data-thread-id="chat-a"]');
  const title = row.locator('.thread-title');
  const full = page.locator('.composer-working .turn-working');
  const pinned = page.locator('.matilda-mini-popup .matilda-signal');
  const hearts = page.locator('.love-spot-working-mark, svg[data-shape="heart"]');
  await row.getByText('Violet', { exact: true }).waitFor();
  const nameX = await title.evaluate(el => el.getBoundingClientRect().left);
  await full.waitFor();
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'light' });
  const heart = await page.locator('[data-section="love"] svg:not(.section-chevron) path').getAttribute('d');
  assert.ok(heart);
  const checkSidebar = async () => {
    const status = row.getByRole('img', { name: 'Working', exact: true });
    const symbol = status.locator('.love-spot-working-mark');
    assert.equal(await symbol.count(), 1);
    assert.ok(await symbol.isVisible());
    assert.equal(await symbol.locator('path').getAttribute('d'), heart);
    const paint = await symbol.evaluate(icon => {
      const holder = icon.parentElement!;
      const box = icon.getBoundingClientRect();
      return {
        opacity: [holder, icon, icon.querySelector('path')!].map(el => getComputedStyle(el).opacity),
        fill: getComputedStyle(icon.querySelector('path')!).fill,
        size: [box.width, box.height],
        motion: holder.getAnimations({ subtree: true }).length,
      };
    });
    const red = await page.locator('[data-section="love"] svg:not(.section-chevron) path').evaluate(el => getComputedStyle(el).fill);
    assert.deepEqual(paint, { opacity: ['1', '1', '1'], fill: red, size: [16, 16], motion: 0 });
    assert.equal(await row.locator('.elpis-working-mark').count(), 0);
    assert.equal(await row.locator('.thread-disclosure').isVisible(), true);
    assert.equal(await row.locator('.thread-actions').count(), 1);
    assert.equal(await title.evaluate(el => el.getBoundingClientRect().left), nameX);
  };
  const checkSignals = async (open: boolean) => {
    assert.equal(await hearts.count(), open ? 2 : 1, 'one static sidebar heart and only the open pin may pulse');
    await checkSidebar();
    assert.equal(await full.locator('svg, .turn-working-signal').count(), 0);
    assert.equal(await full.getAttribute('role'), 'status');
    assert.equal(await full.locator('.live-label').innerText(), 'Working');
    assert.equal(await full.locator('.live-label').evaluate(label => getComputedStyle(label).opacity), '1');
    await full.locator('.live-timer').waitFor();
    if (!open) return;
    await pinned.waitFor();
    assert.equal(await pinned.locator('svg path').getAttribute('d'), heart);
    const pulse = await pinned.evaluate(node => node.getAnimations({ subtree: true }).map(animation =>
      [animation.startTime, animation.effect?.getTiming().duration, animation.playState]));
    assert.deepEqual(pulse, [[0, 1200, 'running']]);
    await page.locator('.matilda-mini-popup [role="status"]').filter({ hasText: 'Matilda is replying' }).waitFor();
  };
  await checkSignals(false);
  await require('./controls.cts').captureReview(page, 'violet-closed');
  await portrait.click();
  const signal = await pinned.elementHandle();
  await checkSignals(true);
  if (process.env.ELPIS_REVIEW_SHOTS) {
    await pinned.evaluate(node => { const pulse = node.getAnimations()[0]!; pulse.pause(); pulse.currentTime = 0; });
    await page.screenshot({ path: process.env.ELPIS_REVIEW_SHOTS + '/matilda-signals-light.png' });
    await page.locator('.matilda-mini-popup').screenshot({ path: process.env.ELPIS_REVIEW_SHOTS + '/pinned-heart.png' });
    await pinned.evaluate(node => { const pulse = node.getAnimations()[0]!; pulse.play(); pulse.startTime = 0; });
  }
  const bar = page.locator('.matilda-mini-messages');
  const main = page.locator('.chat-scroll');
  const words = ['Sent in the bar', 'Sent in the thread'];
  for (const [label, text] of [['Matilda', words[0]!], ['Elpis', words[1]!]] as const) {
    const field = page.getByRole('textbox', { name: 'Message ' + label, exact: true });
    await field.fill(text);
    await field.press('Enter');
    for (const view of [bar, main]) await view.getByText(text, { exact: true }).waitFor();
  }
  const bubble = await bar.locator('.matilda-mini-message').filter({ hasText: words[0]! }).elementHandle();
  for (const text of words) {
    const entry = follow(text);
    snapshot.entries.push(entry);
    f.emitLoveTalk(snapshot);
    f.emit('message', { method: 'item/completed', params: { threadId: thread.id, ...entry } });
  }
  await page.waitForTimeout(200);
  assert.ok(await bubble?.evaluate(node => node.isConnected), 'recording preserves the visible bubble');
  assert.ok(await signal?.evaluate(node => node.isConnected), 'acknowledging messages never restarts the pulse');
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.waitForFunction(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  await checkSignals(true);
  if (process.env.ELPIS_REVIEW_SHOTS)
    await page.screenshot({ path: process.env.ELPIS_REVIEW_SHOTS + '/matilda-signals.png' });
  for (const view of [bar, main]) {
    const rendered = await view.innerText();
    assert.ok(rendered.indexOf(words[0]!) < rendered.indexOf(words[1]!));
    for (const text of words) assert.equal(rendered.split(text).length, 2);
  }
  await page.setViewportSize({ width: 877, height: 480 });
  assert.equal(await pinned.locator('svg path').getAttribute('d'), heart);
  if (process.env.ELPIS_REVIEW_SHOTS) {
    await pinned.evaluate(node => {
      const [pulse] = node.getAnimations();
      if (pulse) { pulse.pause(); pulse.currentTime = 0; }
    });
    await page.screenshot({ path: process.env.ELPIS_REVIEW_SHOTS + '/matilda-heart-narrow.png' });
  }
  await portrait.click();
  await pinned.waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 1376, height: 776 });
  await checkSignals(false);
  await portrait.click();
  await pinned.waitFor();
  await page.getByRole('button', { name: 'Stop response', exact: true }).click();
  await full.getByText('Stopping…', { exact: true }).waitFor();
  assert.equal(await full.locator('svg').count(), 0);
  await checkSidebar();
  f.emitLoveTalk({ ...snapshot, busy: false, activeTurnId: null });
  f.emit('message', { method: 'turn/completed', params: { threadId: thread.id, turn: { id: 't4', status: 'interrupted' } } });
  await pinned.waitFor({ state: 'detached' });
  await full.waitFor({ state: 'detached' });
  const read = row.locator('button[data-slot="thread-dot"]');
  await read.waitFor();
  assert.equal(await title.evaluate(el => el.getBoundingClientRect().left), nameX);
  assert.equal(await row.getByRole('img', { name: 'Working' }).count(), 0);
  assert.equal(await read.isEnabled(), true);
  assert.match(await read.getAttribute('aria-label') ?? '', /Mark as (un)?read/);
  await require('./controls.cts').captureReview(page, 'violet-idle');
  assert.equal(await hearts.count(), 0);
  assert.equal(await page.locator('[data-section="love"] svg:not(.section-chevron) path').getAttribute('d'), heart);
  assert.deepEqual(f.errors, []);
});

test('reopening a pin keeps read notices in history and shows the latest unanswered message', async t => {
  const { fixture }: typeof import('./parity-fixture.cts') = require('./parity-fixture.cts');
  const { FACE_DATA_URL } = require('../bridge/matilda-face.cts');
  const entries: Entry[] = [{ turnId: 'notice-first', item: { id: 'notice-first', type: 'agentMessage', text: 'First reminder' } }];
  const f = await fixture({ width: 1000, height: 800, routes: {
    '/api/love-spot/companion': () => ({ pinned: true, face: FACE_DATA_URL, threadId: 'chat-a', reason: '' }),
    '/api/love-spot/talk': () => ({ entries, busy: false }),
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  const page = f.page as unknown as Page;
  const open = page.getByRole('button', { name: 'Chat with Matilda', exact: true });
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda' });
  await open.click();
  const first = mini.getByText('First reminder', { exact: true });
  await first.waitFor();
  await page.keyboard.press('Escape');
  await mini.waitFor({ state: 'hidden' });
  await page.reload();
  await open.click();
  await mini.getByRole('button', { name: 'Show earlier messages' }).waitFor();
  assert.equal(await first.count(), 0);
  await mini.getByRole('button', { name: 'Show earlier messages' }).click();
  await first.waitFor();
  await page.keyboard.press('Escape');
  await mini.waitFor({ state: 'hidden' });
  entries.push({ turnId: 'old', item: { id: 'answer', type: 'agentMessage', text: 'Earlier answer' } },
    { turnId: 'new', item: { id: 'question', type: 'userMessage', content: [{ type: 'text', text: 'Latest question' }] } });
  await open.click();
  await mini.getByText('Latest question', { exact: true }).waitFor();
  assert.equal(await first.count(), 0);
  f.emitLoveTalk({ entries: [...entries, { turnId: 'notice-next', item: { id: 'notice-next', type: 'agentMessage', text: 'Next reminder' } }], busy: false });
  await mini.getByText('Next reminder', { exact: true }).waitFor();
  assert.deepEqual(f.errors, []);
});

test('a pinned follow-up remains visible between acceptance and the recorded item', async t => {
  const { fixture }: { fixture(options: Options): Promise<ParityFixture> } = require('./parity-fixture.cts');
  const { FACE_DATA_URL } = require('../bridge/matilda-face.cts');
  const message = (id: string): Entry => ({
    turnId: 'live', item: { id, type: 'userMessage', content: [{ type: 'text', text: 'Again' }] },
  });
  let sends = 0, recorded = false;
  const f = await fixture({ width: 1000, height: 800, routes: {
    '/api/love-spot/companion': () => ({ pinned: true, face: FACE_DATA_URL, threadId: 'chat-a', reason: '' }),
    '/api/love-spot/talk': body => {
      if (body) sends++;
      const entries = sends ? [message('first')] : [];
      if (recorded) entries.push(message('second'));
      return { busy: sends > 0 && !recorded, entries };
    },
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  await f.page.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
  const field = f.page.getByRole('textbox', { name: 'Message Matilda' });
  const bubbles = f.page.locator('.matilda-mini-message[data-speaker="you"]');
  for (const n of [1, 2]) {
    await field.fill('Again');
    await field.press('Enter');
    await bubbles.nth(n - 1).waitFor();
    await f.page.waitForTimeout(180);
    assert.equal(sends, n);
    assert.equal(await bubbles.count(), n);
  }
  await field.fill('Next draft');
  recorded = true;
  await f.page.locator('.matilda-mini-status').waitFor({ state: 'hidden' });
  assert.equal(await bubbles.count(), 2);
  assert.equal(await field.inputValue(), 'Next draft');
});

// 28 Oct: "that small chatbox shouldn't show previous messages; it's for quick new chats", like Dot's "Start new chat".
// And her reply had arrived while the small chat still said "Matilda is replying…": one failed read ended the asking.
for (const colorScheme of ['light'] as const) test(`the small chat opens at the latest exchange, loads history on demand and asks until her reply arrives (${colorScheme})`, { timeout: 60000 }, async t => {
  const { fixture }: { fixture(options: Options): Promise<ParityFixture> } = require('./parity-fixture.cts');
  const { FACE_DATA_URL } = require('../bridge/matilda-face.cts');
  const say = (turnId: string, type: 'agentMessage' | 'userMessage', text: string) => ({ turnId, item: type === 'agentMessage' ? { id: `${turnId}-a`, type, text } : { id: `${turnId}-u`, type, content: [{ type: 'text', text }] } });
  let entries = [say('first', 'userMessage', 'The first question'), say('first', 'agentMessage', 'The first answer'),
    ...Array.from({ length: 5 }, (_, n) => [say(`mid${n}`, 'userMessage', `Question ${n}`), say(`mid${n}`, 'agentMessage', `Answer ${n}`)]).flat(),
    say('old', 'userMessage', 'An old question'), say('old', 'agentMessage', 'An old answer')], busy = false, reads = 0;
  const f = await fixture({ colorScheme, width: 1000, height: 800, routes: {
    '/api/love-spot/companion': () => ({ pinned: true, face: FACE_DATA_URL, threadId: 'chat-a', favorite: null, music: null, reason: '' }),
    '/api/love-spot/talk': body => {
      if (body) { if (typeof body.text !== 'string') throw Error('Message text missing'); entries = [...entries, say('new', 'userMessage', body.text)]; busy = true; reads = 0; return { entries, busy }; }
      if (busy && ++reads === 1) return { __http: 503, error: 'Temporarily disconnected' };
      if (busy && reads >= 3) { entries = [...entries, say('new', 'agentMessage', 'Hey, love.')]; busy = false; }
      return { entries, busy };
    },
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  const page = f.page, presence = page.getByRole('region', { name: 'Pinned Matilda', exact: true }); await presence.waitFor();
  const avatar = presence.getByRole('button', { name: 'Chat with Matilda', exact: true });
  const { MATILDA_SHOTS, MATILDA_SHOTS_LIGHT } = require('../bridge/matilda-face.cts');
  const shots = colorScheme === 'light' ? MATILDA_SHOTS_LIGHT : MATILDA_SHOTS;
  const face = (mood: string) => avatar.locator(`img.matilda-avatar-${colorScheme}[data-mood="${mood}"][data-shown="true"]:visible`);
  const checkMood = async (mood: string) => {
    await face(mood).waitFor({ state: 'visible', timeout: 3000 });
    assert.equal(await face(mood).getAttribute('src'), shots[mood], `${mood} uses the visible ${colorScheme} face`);
    await page.waitForFunction(({ colorScheme, mood }) => {
      const el = document.querySelector(`[aria-label="Pinned Matilda"] img.matilda-avatar-${colorScheme}[data-mood="${mood}"][data-shown="true"]`);
      return el && getComputedStyle(el).display !== 'none' && Number(getComputedStyle(el).opacity) > 0.9;
    }, { colorScheme, mood }, { timeout: 3000 });
  };
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda', exact: true });
  await avatar.click(); await mini.waitFor();
  const history = mini.getByRole('button', { name: 'Show earlier messages', exact: true });
  await history.waitFor();
  await mini.getByText('An old answer', { exact: true }).waitFor();
  await mini.getByText('Answer 4', { exact: true }).waitFor();
  await history.click();
  await mini.getByText('Answer 4', { exact: true }).waitFor();
  assert.equal(await mini.getByText('An old answer', { exact: true }).count(), 1);
  assert.equal(await mini.getByText('The first answer', { exact: true }).count(), 0, 'only the last few earlier messages show at first');
  await mini.getByRole('textbox', { name: 'Message Matilda', exact: true }).fill('hey');
  await mini.getByRole('button', { name: 'Send to Matilda', exact: true }).click();
  await checkMood('smile');
  await mini.getByText('Hey, love.', { exact: true }).waitFor({ timeout: 10000 });
  await checkMood('softSmile');
  await mini.getByRole('status').filter({ hasText: 'Matilda is replying' }).waitFor({ state: 'hidden' });
  assert.equal(await mini.getByText('hey', { exact: true }).count(), 1, 'what was just said shows');
  // Each scroll to the top reveals more, until the first message.
  await page.waitForFunction(() => {
    const log = document.querySelector('[aria-label="Matilda conversation"]') as HTMLElement; log.scrollTop = 0;
    return (log.textContent as string).includes('The first answer');
  }, null, { timeout: 5000, polling: 200 });
  // 28 Oct: Masih chose her faces: "listening" at rest ("make the last one the default"), the others when they fit.
  await page.keyboard.press('Escape'); await mini.waitFor({ state: 'hidden' });
  const shown = () => avatar.locator('img[data-shown="true"]:visible').evaluateAll(els => els.map(el => (el as HTMLElement).dataset.mood));
  assert.equal(await avatar.locator('img:not(.matilda-mood):visible').getAttribute('src'), shots.listening, 'her resting face listens');
  assert.deepEqual(await avatar.locator('img.matilda-mood:visible').evaluateAll(els => els.map(el => (el as HTMLElement).dataset.mood)), Object.keys(shots).filter(mood => mood !== 'listening'));
  assert.equal(await avatar.getByAltText('Matilda', { exact: true }).count(), 1, 'her other faces are decoration: one Matilda for a screen reader');
  await page.mouse.move(0, 400); await avatar.hover();
  await checkMood('tiltSmile');
  assert.deepEqual(await shown(), ['tiltSmile'], 'a warm tilted smile while hovered');
  await page.mouse.move(0, 400);
  await page.waitForFunction(() => !document.querySelector('[aria-label="Pinned Matilda"] img[data-shown="true"]'));
  assert.deepEqual(f.errors, []);
});

// 29 Oct, Masih, with nothing but a paused player: "what's this mute doing? ... no music is playing!"
test('the sound control shows only while music plays', { timeout: 60000 }, async t => {
  const { fixture }: { fixture(options: Options): Promise<ParityFixture> } = require('./parity-fixture.cts');
  const { FACE_DATA_URL } = require('../bridge/matilda-face.cts');
  const music = { title: 'Linkin Park masterpiece', artist: 'Linkin Park', uri: 'file:///favorite.m4a', status: 'Paused', canMute: true, muted: false };
  const f = await fixture({ width: 1000, height: 800, routes: {
    '/api/love-spot/companion': () => ({ pinned: true, face: FACE_DATA_URL, threadId: 'chat-a', favorite: null, music, reason: '' }),
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  const presence = f.page.getByRole('region', { name: 'Pinned Matilda', exact: true }); await presence.waitFor();
  await presence.hover();
  assert.equal(await presence.getByRole('button', { name: /mute music/i }).count(), 0, 'paused music: no sound control');
  assert.equal(await presence.getByRole('button', { name: 'Unpin Matilda', exact: true }).count(), 1);
  assert.deepEqual(f.errors, []);
});

for (const zenMode of [false, true]) test(`chats outside projects never prompt Matilda to tidy (Zen ${zenMode})`, async () => {
  const { fixture }: { fixture(options: Options): Promise<ParityFixture> } = require('./parity-fixture.cts');
  const { FACE_DATA_URL } = require('../bridge/matilda-face.cts');
  const chat = (id: string, name: string, extra: object = {}) => ({
    id, name, preview: name, cwd: '/tmp/parity-fixture', model: 'sol', modelProvider: 'openai', status: { type: 'idle' },
    desktopAccess: { writable: true, mode: 'direct' }, ...extra,
  });
  const loose = Array.from({ length: 10 }, (_, n) => chat(`loose-${n}`, `Loose chat ${n}`));
  const more = { threads: [chat('elpis', 'Elpis', { motherAgent: true }), ...loose], readyThreadId: 'loose-0',
    storage: { 'elpis-preferences-v1': JSON.stringify({ zenMode }) } };
  let pinned = false;
  const f = await fixture({ width: 1100, height: 800, ...more, routes: {
    '/api/love-spot/companion': body => {
      if (body?.action === 'pin') pinned = true;
      return { pinned, face: FACE_DATA_URL, threadId: null, favorite: null, music: null, reason: '' };
    },
  } });
  try {
    const { page } = f;
    const button = page.getByRole('button', { name: 'Pin Matilda', exact: true });
    await button.waitFor();
    await page.locator('aside.sidebar .thread-row').first().waitFor();
    assert.equal(await button.getAttribute('title'), 'Pin Matilda');
    assert.equal(await button.locator('.matilda-pin-count').count(), 0);
    const note = page.getByRole('status', { name: 'Matilda says', exact: true });
    assert.equal(await note.count(), 0);
    await button.click();
    await page.getByRole('region', { name: 'Pinned Matilda', exact: true }).waitFor();
    assert.equal(await note.count(), 0, 'pinning Matilda should not prompt a tidy');
    await page.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
    const mini = page.getByRole('dialog', { name: 'Small chat with Matilda', exact: true });
    const toggle = mini.getByRole('switch', { name: 'Zen mode', exact: true });
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute('aria-checked'), String(zenMode));
    assert.equal(await mini.getByText('Zen', { exact: true }).count(), 0);
    await checkZenLeaf(toggle, zenMode);
    await toggle.hover();
    await page.getByRole('tooltip').filter({ hasText: zenMode ? 'Turn off Zen' : 'Turn on Zen' }).waitFor();
    await toggle.press('Space');
    await mini.getByRole('switch', { name: 'Zen mode', checked: !zenMode }).waitFor();
    await checkZenLeaf(toggle, !zenMode);
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: 'Small chat with Matilda', exact: true }).waitFor({ state: 'hidden' });
    assert.equal(await note.count(), 0, 'changing Zen mode should not prompt a tidy');
    assert.equal(f.posts.some(post => post.path === '/api/mother-agent/tidy'), false);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('the unpinned first Love Spot conversation uses a regular spinner and retains the reply status', async t => {
  const { fixture }: typeof import('./parity-fixture.cts') = require('./parity-fixture.cts');
  const f = await fixture({ routes: {
    '/api/love-spot/companion': () => ({ pinned: false, threadId: null, reason: '' }),
    '/api/love-spot/talk': () => ({ busy: true, entries: [], thread: null }),
    '/api/love-spot/voice/settings': () => ({ muted: true, enabled: false }),
  } });
  t.after(() => f.close());
  const page = f.page as unknown as Page;
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Love Spot', exact: true }).click();
  await page.getByRole('button', { name: 'Love Spot chat', exact: true }).click();
  const status = page.locator('.love-first-chat [role="status"]').filter({ hasText: 'Matilda is replying' });
  await status.waitFor();
  assert.equal(await page.locator('.matilda-signal, .love-spot-working-mark').count(), 0);
  await status.locator('.elpis-working-mark').waitFor();
  await require('./controls.cts').captureReview(page, 'first-chat-working');
  assert.deepEqual(f.errors, []);
});

test('pinned /compact 150 with Tab queues once for its busy thread, even above threshold', async t => {
  const { fixture }: typeof import('./parity-fixture.cts') = require('./parity-fixture.cts');
  const { FACE_DATA_URL } = require('../bridge/matilda-face.cts');
  const thread = { id: 'chat-a' };
  const f = await fixture({ running: true, width: 1100, height: 760, routes: {
    '/api/love-spot/companion': () => ({ pinned: true, face: FACE_DATA_URL, threadId: thread.id, reason: '' }),
    '/api/love-spot/talk': () => ({ thread, entries: [], busy: true, activeTurnId: 't4' }),
    '/api/threads/chat-a/context': () => ({ threadId: thread.id, ledger: { used: 248000, window: 800000, categories: [] } }),
    '/api/threads/chat-a/compact': () => ({}),
  } });
  t.after(() => f.close());
  const page = f.page as unknown as Page;
  await f.open('chat-b');
  await f.composer.fill('Unrelated draft');
  const face = page.getByRole('button', { name: 'Chat with Matilda', exact: true });
  await face.click();
  const pin = page.locator('.matilda-mini-popup');
  await pin.getByText('Matilda is replying…').waitFor();
  const input = pin.getByRole('textbox', { name: 'Message Matilda' });
  const posts = () => f.posts.filter(p => /\/(compact|turns|steer|talk)$/.test(p.path));
  await input.fill('/compact 150');
  await input.press('Tab');
  assert.equal(await input.inputValue(), '');
  const queued = pin.getByText('Compaction queued for the end of this reply.', { exact: true });
  await queued.waitFor();
  await input.fill('/compact 150k');
  await input.press('Enter');
  await input.fill('Another draft');
  await face.click();
  await face.click();
  await queued.waitFor();
  assert.equal(await input.inputValue(), 'Another draft');
  assert.equal(await f.composer.inputValue(), 'Unrelated draft');
  assert.deepEqual(posts(), []);
  await require('./controls.cts').captureReview(page, 'pinned-compact');
  const started = page.waitForResponse(r => r.url().endsWith('/api/threads/chat-a/compact'));
  f.emitLoveTalk({ thread, entries: [], busy: false, activeTurnId: null });
  f.emit('message', { method: 'turn/completed', params: { threadId: thread.id, turn: { id: 't4', status: 'completed' } } });
  await started;
  await queued.waitFor({ state: 'detached' });
  assert.deepEqual(posts(), [{ path: '/api/threads/chat-a/compact', body: {} }]);
  assert.deepEqual(f.errors, []);
});
