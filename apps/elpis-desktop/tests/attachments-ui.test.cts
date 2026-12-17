// Files in the composer as Claude's desktop app has them (read from its source): no cap of three; one "Add files or
// photos" for everything, a picture being a file; one chip, with a thumbnail when the file is a picture; one notice
// that names the file that did not fit; paste and drop going the way the chooser goes. Real clicks, a real file
// chooser, synthetic paste and drop events (never the system clipboard). Local bridge fixture; no engine or model.
import type { FileChooser, Locator, Page } from 'playwright-core';

type Options = { running?: boolean; colorScheme?: string; width?: number; height?: number; routes?: Record<string, (body: { name: string }) => object> };
type Fixture = { page: Page; composer: Locator; posts: { path: string; body: { text: string; attachments: { name: string; type: string }[] } }[]; errors: string[]; open(id: string): Promise<void>; close(): Promise<void> };
type FileSpec = { name: string; image?: boolean; type?: string; text?: string | undefined };
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');
const { fixture }: { fixture(options: Options): Promise<Fixture> } = require('./parity-fixture.cts');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGM4o6SEFTEMLQkAvM5EAT6yk8sAAAAASUVORK5CYII=', 'base64');
const MiB = 1024 * 1024;
const routes = { '/api/attachments/extract': (body: { name: string }) => ({ attachment: { id: `pdf-${body.name.replace(/\W/g, '')}`, name: body.name, type: 'text', mimeType: 'text/plain', text: `Text of ${body.name}` } }) };
const shots = process.env.ELPIS_COMPOSER_SHOTS;

async function using(options: Options, run: (fixture: Fixture) => Promise<void>) {
  const f = await fixture({ routes, ...options });
  try { await f.open('chat-a'); await run(f); assert.deepEqual(f.errors, []); } finally { await f.close(); }
}
const list = (page: Page) => page.getByRole('list', { name: 'Message attachments', exact: true });
const chips = (page: Page) => list(page).locator('[data-slot="attachment-chip"]');
const alerts = (page: Page) => page.locator('.composer [role="alert"]');
const turns = (f: Fixture) => f.posts.filter(post => /\/threads\/chat-a\/(turns|steer)$/.test(post.path));
const plus = (page: Page) => page.getByRole('button', { name: 'Add files and more', exact: true });
const draftTextLeft = (composer: Locator) => composer.evaluate(box => {
  const style = getComputedStyle(box);
  return box.getBoundingClientRect().left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
});
/** Through the + menu and its one item, the way a person does. */
async function chooseFiles(page: Page, files: Parameters<FileChooser['setFiles']>[0]) {
  await plus(page).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: /^Add files or photos/ }).click()]);
  // The over-limit case transfers a 31 MB buffer through Playwright before the app can reject it.
  await chooser.setFiles(files, { timeout: 30_000 }); return chooser;
}
const text = (name: string, body = `contents of ${name}`) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(body) });
const picture = (name: string, buffer = PNG) => ({ name, mimeType: 'image/png', buffer });
const mixed = () => [text('notes.md'), picture('first.png'), text('todo.txt'), picture('second.png'), { name: 'brief.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 synthetic') }];
/** A paste or a drop of these files, built inside the page. */
async function transfer(page: Page, kind: 'paste' | 'drop', specs: FileSpec[]) {
  return page.evaluate(async ({ kind, specs }) => {
    const box = document.querySelector('textarea[aria-label="Message Elpis"]'), data = new DataTransfer(); if (!box) throw Error('Composer missing');
    for (const spec of specs) {
      if (spec.image) {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 32;
        const context = canvas.getContext('2d'); if (!context) throw Error('Canvas missing'); context.fillStyle = '#7450d7'; context.fillRect(0, 0, 32, 32);
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png')); if (!blob) throw Error('Image missing'); data.items.add(new File([blob], spec.name, { type: 'image/png' }));
      } else data.items.add(new File([spec.text ?? `contents of ${spec.name}`], spec.name, { type: spec.type ?? 'text/plain' }));
    }
    let overPrevented = false;
    const composer = box.closest('.composer'); if (!composer) throw Error('Composer missing');
    if (kind === 'drop') { const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }); composer.dispatchEvent(over); overPrevented = over.defaultPrevented; }
    const event = kind === 'paste' ? new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }) : new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data });
    const destination = kind === 'paste' ? box : box.closest('.composer'); if (!destination) throw Error('Composer missing'); destination.dispatchEvent(event);
    return { prevented: event.defaultPrevented, overPrevented };
  }, { kind, specs });
}
const fiveSpecs = [{ name: 'notes.md' }, { image: true, name: 'first.png' }, { name: 'todo.txt' }, { image: true, name: 'second.png' }, { name: 'brief.pdf', type: 'application/pdf', text: '%PDF-1.4 synthetic' }];

test('the + menu has one item for files and photos, no separate Images, and its one chooser takes pictures and documents', () => using({}, async f => {
  const { page } = f;
  await plus(page).click(); await page.getByRole('menu').getByRole('menuitem').first().waitFor();
  const names = (await page.getByRole('menu').getByRole('menuitem').allInnerTexts()).map(item => (item.split('\n')[0] as string).trim());
  assert.deepEqual(names, ['Add files or photos', 'Mention', 'Slash commands', 'Plan mode', 'Run as a shell command']);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: /^Add files or photos/ }).click()]);
  const accept = await chooser.element().getAttribute('accept'); assert.ok(accept);
  for (const kind of ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf', '.md']) assert.match(accept, new RegExp(kind.replace('.', '\\.')));
  assert.equal(await Promise.resolve(chooser.isMultiple()), true);
  assert.doesNotMatch(await page.locator('.hud-menu').innerText().catch(() => ''), /up to (3|three)/i);
}));

test('five files, two of them pictures, attach as five chips of one kind and send as five', () => using({}, async f => {
  const { page } = f;
  await chooseFiles(page, mixed());
  await chips(page).nth(4).waitFor();
  assert.equal(await chips(page).count(), 5); assert.equal(await alerts(page).count(), 0);
  const looks = await chips(page).evaluateAll(nodes => nodes.map(node => {
    const box = node.getBoundingClientRect(), thumb = node.querySelectorAll('[data-slot="attachment-thumb"]'), art = thumb[0]?.getBoundingClientRect();
    return { height: Math.round(box.height), thumbs: thumb.length, thumb: art && [Math.round(art.width), Math.round(art.height)], picture: !!thumb[0]?.querySelector('img'), caption: node.querySelector('[data-slot="attachment-kind"]')?.textContent, name: node.querySelector('[data-slot="attachment-name"]')?.textContent, label: node.textContent };
  }));
  assert.deepEqual(looks.map(look => look.name), ['notes.md', 'first.png', 'todo.txt', 'second.png', 'brief.pdf']);
  assert.deepEqual(looks.map(look => look.picture), [false, true, false, true, false], 'a thumbnail for the pictures only');
  assert.ok(looks.every(look => look.thumbs === 1), 'every chip has its one leading picture or icon');
  assert.equal(new Set(looks.map(look => look.height)).size, 1, 'one chip height');
  assert.equal(new Set(looks.map(look => { assert.ok(look.thumb); return look.thumb.join('x'); })).size, 1, 'one thumbnail size, picture or icon');
  assert.deepEqual(looks.map(look => look.caption), ['Document · MD', 'Image · PNG', 'Document · TXT', 'Image · PNG', 'Document · PDF']);
  assert.ok(looks.every(look => !/Text snapshot/.test(String(look.label))), 'no separate wording for text files');
  const thumb = await list(page).getByRole('img', { name: 'first.png', exact: true }).getAttribute('src');
  assert.equal(thumb, `data:image/png;base64,${PNG.toString('base64')}`, 'a small picture goes as it was');
  await f.composer.fill('read these'); await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.composer [aria-label="Message attachments"]') === null);
  const submitted = page.locator('.chat-content .message.user').last();
  await submitted.getByRole('list', { name: 'Message attachments', exact: true }).waitFor();
  assert.deepEqual(await submitted.locator('summary').allTextContents(), ['notes.md', 'todo.txt', 'brief.pdf'], 'submitted documents keep their names and folded previews');
  const [sent] = turns(f); assert.ok(sent);
  // The typed text is the message body (in its collapsible wrapper since 540411af9); file bodies stay in the attachment list.
  assert.equal(await submitted.locator('.message-body').textContent(), 'read these', 'file bodies do not spill into the message text');
  assert.equal(sent.body.text, 'read these', 'the typed text is what is sent');
  assert.equal(sent.body.attachments.length, 5);
  assert.deepEqual(sent.body.attachments.map(part => [part.name, part.type]), [['notes.md', 'text'], ['first.png', 'image'], ['todo.txt', 'text'], ['second.png', 'image'], ['brief.pdf', 'text']]);
}));

test('dropping five files, two of them pictures, on the composer attaches all five and cancels the browser\'s own drop', () => using({}, async f => {
  const { page } = f;
  const result = await transfer(page, 'drop', fiveSpecs);
  assert.equal(result.overPrevented, true); assert.equal(result.prevented, true);
  await chips(page).nth(4).waitFor();
  assert.deepEqual(await chips(page).locator('[data-slot="attachment-name"]').allInnerTexts(), ['notes.md', 'first.png', 'todo.txt', 'second.png', 'brief.pdf']);
  assert.equal(await alerts(page).count(), 0);
}));

test('pasting five files attaches all five, the same five a drop or the chooser gives', () => using({}, async f => {
  const { page } = f;
  await transfer(page, 'paste', fiveSpecs);
  await chips(page).nth(4).waitFor();
  assert.deepEqual(await chips(page).locator('[data-slot="attachment-name"]').allInnerTexts(), ['notes.md', 'first.png', 'todo.txt', 'second.png', 'brief.pdf']);
  assert.equal(await list(page).getByRole('img').count(), 2, 'a thumbnail for each picture');
  assert.equal(await alerts(page).count(), 0);
  await f.composer.fill('Review these files');
  const first = chips(page).first();
  async function checkLeadingFile(name: string) {
    assert.equal(await first.locator('[data-slot="attachment-name"]').innerText(), name);
    assert.equal(await first.evaluate(chip => chip.getBoundingClientRect().left), await draftTextLeft(f.composer), `${name} starts at the draft text edge`);
  }
  await checkLeadingFile('notes.md');
  await first.getByRole('button', { name: 'Remove notes.md' }).click();
  await checkLeadingFile('first.png');
  const gap = await f.composer.evaluate(input => {
    const files = input.closest('.composer')!.querySelector('[data-slot="attachment-chips"]')!;
    return input.getBoundingClientRect().top - files.getBoundingClientRect().bottom;
  });
  assert.equal(gap, 16, 'keep the image row clear of the draft text');
}));

test('pasting an image keeps the empty conversation visible above the draft', () => using({}, async f => {
  const { page, composer } = f;
  await f.open('chat-b');
  const heading = page.getByRole('heading', { name: 'This conversation has no messages yet.' });
  await heading.waitFor();
  await page.setViewportSize({ width: 360, height: 640 });
  await composer.fill('Explain this diagram.');
  await transfer(page, 'paste', [{ name: 'diagram.png', image: true }]);
  await chips(page).first().waitFor();
  for (const width of [360, 520, 1130]) {
    await page.setViewportSize({ width, height: 640 });
    const extra = await heading.evaluate(node => {
      const area = node.closest('.chat-scroll')!;
      return area.scrollHeight - area.clientHeight;
    });
    assert.ok(extra <= 1, `Empty chat scrolls by ${extra}px at ${width}px`);
    assert.equal(await composer.inputValue(), 'Explain this diagram.');
  }
}));

test('twenty files fit and a pinned companion leaves the overflow notice dismissible', () => using({ routes: {
  '/api/love-spot/companion': () => ({ pinned: true, threadId: 'chat-a', favorite: null, music: null, reason: '' }),
  '/api/love-spot/talk': () => ({ entries: [], busy: false }),
} }, async f => {
  const { page } = f;
  const portrait = page.getByRole('button', { name: 'Chat with Matilda', exact: true });
  await portrait.waitFor();
  await f.composer.fill('Keep this draft');
  await chooseFiles(page, Array.from({ length: 22 }, (_, i) => i % 4 === 1 ? picture(`pic-${i}.png`) : text(`file-${i}.txt`)));
  await chips(page).nth(19).waitFor();
  await alerts(page).first().waitFor();
  assert.equal(await chips(page).count(), 20);
  const notice = await alerts(page).innerText();
  assert.match(notice, /20 files/); assert.match(notice, /file-20\.txt/); assert.match(notice, /pic-21\.png|file-21\.txt/); assert.doesNotMatch(notice, /file-19\.txt/);
  await plus(page).click();
  assert.equal(await page.getByRole('menuitem', { name: /^Add files or photos/ }).getAttribute('aria-disabled'), 'true');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 540, height: 610 });
  await transfer(page, 'drop', [
    { name: 'one-more.txt' },
    ...Array.from({ length: 19 }, (_, i) => ({ name: 'additional-report-' + i + '.txt' })),
  ]);
  const warning = alerts(page).filter({ hasText: 'one-more.txt' });
  await warning.waitFor();
  assert.match(await warning.innerText(), /additional-report-18/);
  await portrait.hover();
  const pin = await portrait.boundingBox(), note = await warning.boundingBox();
  assert.ok(pin && note && pin.y + pin.height <= note.y, 'the portrait clears the whole notice');
  await warning.getByRole('button', { name: 'Dismiss file notice' }).click();
  await warning.waitFor({ state: 'hidden' });
  assert.equal(await f.composer.inputValue(), 'Keep this draft');
  await page.getByRole('button', { name: 'Send message', exact: true }).click({ trial: true });
  assert.equal(await chips(page).count(), 20);
  await list(page).getByRole('button', { name: 'Remove file-19.txt', exact: true }).click();
  assert.equal(await chips(page).count(), 19);
  await plus(page).click();
  assert.equal(await page.getByRole('menuitem', { name: /^Add files or photos/ }).isEnabled(), true);
  await page.keyboard.press('Escape');
}));

test('a picture past 2048 px or 3.5 MB is shrunk to a JPEG that fits, a smaller one goes as it was', () => using({}, async f => {
  const { page } = f;
  const noise = Buffer.from(await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 1300; canvas.height = 1100;
    const context = canvas.getContext('2d'); if (!context) throw Error('Canvas missing'); const image = context.createImageData(1300, 1100);
    for (let i = 0; i < image.data.length; i += 4) { image.data[i] = Math.random() * 256; image.data[i + 1] = Math.random() * 256; image.data[i + 2] = Math.random() * 256; image.data[i + 3] = 255; }
    context.putImageData(image, 0, 0);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png')); if (!blob) throw Error('Image missing'); const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = ''; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary);
  }), 'base64');
  assert.ok(noise.length > 3.5 * MiB, `the noise picture is ${noise.length} bytes`);
  const wide = Buffer.from(await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 3000; canvas.height = 1500;
    const context = canvas.getContext('2d'); if (!context) throw Error('Canvas missing'); const fill = context.createLinearGradient(0, 0, 3000, 1500); fill.addColorStop(0, '#2b6cb0'); fill.addColorStop(1, '#d69e2e');
    context.fillStyle = fill; context.fillRect(0, 0, 3000, 1500);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png')); if (!blob) throw Error('Image missing'); const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = ''; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary);
  }), 'base64');
  await chooseFiles(page, [picture('noise.png', noise), picture('wide.png', wide), picture('small.png')]);
  await chips(page).nth(2).waitFor();
  assert.equal(await alerts(page).count(), 0, 'shrinking is not an error');
  const sources = await list(page).locator('img').evaluateAll(images => images.map(image => (image as HTMLImageElement).src));
  const sizeOf = (url: string) => Math.floor((url.length - url.indexOf(',') - 1) * 3 / 4); assert.ok(sources[0] && sources[1]);
  assert.match(sources[0], /^data:image\/jpeg;base64,/); assert.ok(sizeOf(sources[0]) < 3.5 * MiB, 'the noise picture now fits');
  assert.match(sources[1], /^data:image\/jpeg;base64,/);
  const wideSize = await list(page).locator('img').nth(1).evaluate(image => new Promise(resolve => { const copy = new Image(); copy.onload = () => resolve([copy.naturalWidth, copy.naturalHeight]); copy.src = (image as HTMLImageElement).src; }));
  assert.deepEqual(wideSize, [2048, 1024], 'the longer side is 2048 px, as the engine would cut it');
  assert.equal(sources[2], `data:image/png;base64,${PNG.toString('base64')}`);
  assert.deepEqual(await chips(page).locator('[data-slot="attachment-name"]').allInnerTexts(), ['noise.png', 'wide.png', 'small.png'], 'names are kept');
}));

test('a queued message edited back into the box keeps every file, with the ones already there', () => using({ running: true }, async f => {
  const { page, composer } = f;
  await page.getByRole('button', { name: 'Stop response', exact: true }).waitFor();
  await chooseFiles(page, [text('q1.txt'), picture('q2.png')]);
  await chips(page).nth(1).waitFor();
  await composer.click(); await composer.fill('with two files'); await page.keyboard.press('Control+Enter');
  await page.getByRole('list', { name: 'Queued follow-ups', exact: true }).getByText('with two files', { exact: true }).waitFor();
  await chips(page).first().waitFor({ state: 'detached' });
  await chooseFiles(page, [text('n1.txt'), picture('n2.png'), text('n3.txt')]);
  await chips(page).nth(2).waitFor();
  await page.getByRole('button', { name: 'Edit in composer', exact: true }).click();
  await chips(page).nth(4).waitFor();
  assert.deepEqual(await chips(page).locator('[data-slot="attachment-name"]').allInnerTexts(), ['n1.txt', 'n2.png', 'n3.txt', 'q1.txt', 'q2.png']);
  assert.equal(await alerts(page).count(), 0);
}));

for (const colorScheme of ['light']) for (const width of [390]) {
  test(`many mixed files wrap, line up and show whole (${colorScheme}, ${width}px)`, async () => {
    // The chat list is hidden at 390px, so the chat is opened wide and the window then narrowed.
    const f = await fixture({ routes, colorScheme, width: 1130, height: 760 });
    try {
      await f.open('chat-a');
      await f.page.setViewportSize({ width, height: 760 });
      const names = ['quarterly-report-final-version-2026.pdf', 'screenshot.png', 'a-very-long-file-name-that-will-not-fit-on-one-line-of-a-chip-at-all.txt', 'photo-1.png', 'notes.md', 'photo-2.png', 'data.csv', 'diagram.png', 'main.py', 'logo.png', 'readme.md', 'chart.png'];
      await transfer(f.page, 'drop', names.map(name => /\.png$/.test(name) ? { image: true, name } : { name, type: name.endsWith('.pdf') ? 'application/pdf' : 'text/plain', text: name.endsWith('.pdf') ? '%PDF-1.4 synthetic' : undefined }));
      await chips(f.page).nth(names.length - 1).waitFor();
      await f.page.mouse.move(0, 0);
      const fit = await f.page.evaluate(() => {
        const composerNode = document.querySelector('.composer'); if (!composerNode) throw Error('Composer missing'); const composer = composerNode.getBoundingClientRect();
        const boxes = [...document.querySelectorAll('[data-slot="attachment-chip"]')].map(chip => {
          const box = chip.getBoundingClientRect(), name = chip.querySelector<HTMLElement>('[data-slot="attachment-name"]'), thumbnail = chip.querySelector('[data-slot="attachment-thumb"]'), button = chip.querySelector('button'); if (!name || !thumbnail || !button) throw Error('Attachment chip missing'); const thumb = thumbnail.getBoundingClientRect();
          return { top: Math.round(box.top), left: box.left, right: Math.round(box.right), bottom: Math.round(box.bottom), height: Math.round(box.height), inside: box.left >= composer.left && box.right <= composer.right + 0.5 && box.width > 0, nameClipped: name.scrollWidth > name.clientWidth && !name.title, thumbHigh: Math.round(thumb.height), remove: button.getBoundingClientRect().right <= box.right + 0.5 };
        });
        return { boxes, scrolls: document.documentElement.scrollWidth > window.innerWidth };
      });
      assert.ok(fit.boxes.every(box => box.inside), 'every chip lies inside the composer');
      assert.ok(fit.boxes.every(box => !box.nameClipped), 'a name cut short carries its full name as a title');
      assert.ok(fit.boxes.every(box => box.remove), 'the remove button sits inside its chip');
      assert.equal(new Set(fit.boxes.map(box => box.height)).size, 1, 'one chip height');
      assert.equal(new Set(fit.boxes.map(box => box.thumbHigh)).size, 1, 'one thumbnail size');
      const rows = Map.groupBy(fit.boxes, box => box.top); assert.ok(rows.size >= 2, 'the chips wrap onto more rows');
      const textLeft = await draftTextLeft(f.composer);
      for (const row of rows.values()) {
        const first = row[0]; assert.ok(first);
        assert.equal(first.left, textLeft, 'each wrapped row starts at the draft text edge');
        assert.ok(row.every(box => box.bottom === first.bottom), 'chips in a row line up');
      }
      assert.equal(fit.scrolls, false, 'the page does not scroll sideways');
      const clearance = await list(f.page).evaluate(node => {
        const input = node.closest('.composer')!.querySelector('textarea')!;
        return input.getBoundingClientRect().top - node.getBoundingClientRect().bottom;
      });
      assert.ok(clearance >= 8, 'the attachment scroll area stays clear of the draft');
      await plus(f.page).click({ trial: true });
      await list(f.page).getByRole('button', { name: 'Remove chart.png', exact: true }).click({ trial: true });
      assert.ok(await list(f.page).evaluate(node => node.scrollTop > 0), 'the last attachment is reachable by scrolling the file list');
      await f.composer.fill('Review all files');
      await f.page.getByRole('button', { name: 'Send message', exact: true }).click({ trial: true });
      if (shots) { fs.mkdirSync(shots, { recursive: true }); await f.page.screenshot({ path: path.join(shots, `attachments-${colorScheme}-${width}.png`) }); }
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  });
}
