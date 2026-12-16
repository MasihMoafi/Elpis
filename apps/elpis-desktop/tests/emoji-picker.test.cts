import type { Page, Locator } from 'playwright-core';
import type { fixture as Fixture } from './parity-fixture.cts';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture }: { fixture: typeof Fixture } = require('./parity-fixture.cts');

const draft = 'm**2 :cry :';
async function selection(list: Locator) {
  return list.evaluate(element => {
    const current = element.querySelector('[aria-selected="true"]')!;
    const grid = element.getBoundingClientRect();
    const box = current.getBoundingClientRect();
    const menu = element.parentElement!.getBoundingClientRect();
    return {
      focused: document.activeElement?.getAttribute('aria-activedescendant') === current.id,
      visible: box.left >= grid.left && box.top >= grid.top && box.bottom <= grid.bottom + 0.5 && box.right <= grid.right,
      padding: Math.min(box.left - menu.left, box.top - menu.top, menu.bottom - box.bottom, menu.right - box.right),
    };
  });
}
for (const [width, height, cornerStyle, interfaceSize] of [[390, 580, 'rounded', 'l'], [1440, 960, 'sharp', 's']] as const) {
  test(`emoji starter grid leaves space around both edges at ${width}px with ${cornerStyle} corners`, async t => {
    const f = await fixture({ width: Math.max(1024, width), height, showScrollbars: true,
      storage: { 'elpis-preferences-v1': JSON.stringify({ cornerStyle, interfaceSize }) } });
    t.after(() => f.close());
    await f.open('chat-a');
    const page = f.page as unknown as Page;
    await page.setViewportSize({ width, height });
    const composer = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
    const list = page.getByRole('listbox', { name: 'Emoji' });
    await page.locator(`html[data-corners="${cornerStyle}"]`).waitFor();
    await composer.fill(draft);
    await list.waitFor();
    const layout = await list.evaluate(element => {
      const area = element.getBoundingClientRect();
      const bounds = element.parentElement!.getBoundingClientRect();
      const items = [...element.querySelectorAll('[role="option"]')];
      const glyphs = items.map(option => option.querySelector('.slash-name')!.textContent).filter(Boolean);
      return {
        glyphs, rows: new Set(items.map(item => item.getBoundingClientRect().top)).size,
        onScreen: bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight,
        padding: Math.min(area.left - bounds.left, bounds.right - area.right, area.top - bounds.top, bounds.bottom - area.bottom),
        fits: element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight,
        compact: bounds.width < 300,
      };
    });
    assert.ok(layout.onScreen && layout.compact && layout.fits && layout.padding >= 10, JSON.stringify(layout));
    assert.deepEqual(layout.glyphs.slice(0, 3), ['❤️', '🤔', '😂']);
    assert.equal(new Set(layout.glyphs).size, layout.glyphs.length);
    assert.ok(layout.rows > 1);
    await page.keyboard.press('ArrowDown');
    const vertical = await list.evaluate(el => {
      const first = el.firstElementChild!.getBoundingClientRect();
      const next = el.querySelector('[aria-selected="true"]')!.getBoundingClientRect();
      return next.top > first.top && Math.abs(next.left - first.left) < 1;
    });
    assert.ok(vertical);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    assert.equal(await composer.inputValue(), 'm**2 :cry 🤔');
    await composer.fill(':joy');
    await list.getByRole('option', { name: /Tears of joy/ }).click();
    assert.equal(await composer.inputValue(), '😂');
    assert.ok(!f.posts.some(post => post.path.endsWith('/turns')));
    assert.deepEqual(f.errors, []);
  });
}

test('a long personal emoji list scrolls to the keyboard choice without moving the draft', async t => {
  const keys = Array.from({ length: 42 }, (_, index) => 'art_' + String.fromCharCode(97 + Math.floor(index / 26), 97 + index % 26));
  const f = await fixture({ width: 1024, height: 560, showScrollbars: true, routes: {
    '/api/health': () => ({ connected: true, emoji: keys }),
    ...Object.fromEntries(keys.map((key, index) => [`/api/emoji/${key}`, () => ({ __asset: {
      mimeType: 'image/svg+xml', bytes: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><text y="15">${index}</text></svg>`),
    } })])),
  } });
  t.after(() => f.close());
  await f.open('chat-a');
  const page = f.page as unknown as Page;
  await page.setViewportSize({ width: 420, height: 560 });
  const composer = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
  const list = page.getByRole('listbox', { name: 'Emoji' });
  await composer.fill(draft);
  await list.getByRole('option', { name: 'art bp' }).waitFor();
  const top = await page.locator('.chat-scroll').evaluate(el => el.scrollTop);
  for (const key of ['End', 'Home', 'End']) {
    await page.keyboard.press(key);
    const selected = await selection(list);
    assert.ok(selected.focused && selected.visible && selected.padding >= 10, JSON.stringify(selected));
    assert.equal(await list.evaluate(el => el.scrollTop > 0), key === 'End');
    assert.equal(await page.locator('.chat-scroll').evaluate(el => el.scrollTop), top);
  }
  await page.keyboard.press('Escape');
  await list.waitFor({ state: 'hidden' });
  assert.equal(await composer.inputValue(), draft);
  await page.keyboard.type('art');
  await list.waitFor();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  assert.equal(await composer.inputValue(), 'm**2 :cry :art_bp:');
  assert.ok(!f.posts.some(post => post.path.endsWith('/turns')));
  assert.deepEqual(f.errors, []);
});

test('assistant replies show personal emoji in prose and standalone code spans while preserving examples', async t => {
  const { FACE_DATA_URL } = require('../bridge/matilda-face.cts');
  const reply = [
    'Hello `:sun_rise:` and :sun_rise:!',
    '- **:sun_rise:** and `:sun_rise:`',
    'Keep `:unknown:` and `print(":sun_rise:")`.',
    '```\n:sun_rise:\n```',
  ].join('\n\n');
  const f = await fixture({
    chat: [['t1', 'Keep `:sun_rise:`', reply], ['t2', 'Next', 'Ready.']],
    nativeClipboard: true,
    routes: {
      '/api/health': () => ({ connected: true, emoji: ['sun_rise'] }),
      '/api/love-spot/companion': () => ({ pinned: true, face: FACE_DATA_URL, threadId: 'chat-a', favorite: null, music: null, reason: '' }),
      '/api/love-spot/talk': () => ({ busy: false, entries: [
        { turnId: 'mini', item: { id: 'm1', type: 'userMessage', content: [{ type: 'text', text: 'Keep `:sun_rise:`' }] } },
        { turnId: 'mini', item: { id: 'm2', type: 'agentMessage', text: 'Here `:sun_rise:`' } },
      ] }),
      '/api/emoji/sun_rise': () => ({ __asset: {
        mimeType: 'image/svg+xml', bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"/>'),
      } }),
    },
  });
  t.after(() => f.close());
  await f.open('chat-a');
  const page = f.page as unknown as Page;
  const message = page.locator('.message.agent .markdown').filter({ hasText: 'Hello' });
  const icons = message.getByRole('img', { name: 'sun rise' });
  await icons.nth(3).waitFor();
  assert.equal(await icons.count(), 4);
  await icons.evaluateAll(images => Promise.all(images.map(image => (image as HTMLImageElement).decode())));
  assert.equal(await page.locator('.message.user img.inline-emoji').count(), 0);
  assert.deepEqual(await message.locator('code').allTextContents(), [':unknown:', 'print(":sun_rise:")', ':sun_rise:\n']);
  await message.locator('p').first().evaluate(element => window.getSelection()!.selectAllChildren(element));
  await page.keyboard.press('Control+c');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Hello :sun_rise: and :sun_rise:!');
  await page.getByRole('region', { name: 'Pinned Matilda' }).getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda' });
  await mini.locator('[data-speaker="matilda"]').getByRole('img', { name: 'sun rise' }).waitFor();
  assert.equal(await mini.locator('[data-speaker="you"] code').textContent(), ':sun_rise:');
  assert.deepEqual(f.errors, []);
});

test('unreadable personal artwork leaves the original text and code in place', async t => {
  let requests = 0;
  const f = await fixture({
    chat: [['t1', 'Keep :sun_rise:', 'Morning :sun_rise: and `:sun_rise:`'], ['t2', 'Next', 'Ready.']],
    routes: {
      '/api/health': () => ({ connected: true, emoji: ['sun_rise'] }),
      '/api/emoji/sun_rise': () => {
        requests++;
        return { __asset: { mimeType: 'image/png', bytes: Buffer.from('broken') } };
      },
    },
  });
  t.after(() => f.close());
  await f.open('chat-a');
  const page = f.page as unknown as Page;
  await page.waitForFunction(() => performance.getEntriesByType('resource').some(e => e.name.endsWith('/api/emoji/sun_rise')));
  await page.locator('.message img.inline-emoji').first().waitFor({ state: 'detached' });
  assert.ok(requests > 0);
  await page.locator('.message.user').filter({ hasText: 'Keep :sun_rise:' }).waitFor();
  const reply = page.locator('.message.agent').filter({ hasText: 'Morning' });
  assert.equal(await reply.locator('code').textContent(), ':sun_rise:');
  assert.match(await reply.innerText(), /Morning :sun_rise: and :sun_rise:/);
  assert.deepEqual(f.errors, []);
});
