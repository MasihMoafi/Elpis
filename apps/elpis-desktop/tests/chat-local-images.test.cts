const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { fixture } = require('./parity-fixture.cts');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const renderer = process.env.ELPIS_RENDERER_OUT;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGM4o6SEFTEMLQkAvM5EAT6yk8sAAAAASUVORK5CYII=', 'base64');

test('chat displays local images inside and outside its folder and explains unreadable images', async () => {
  const root = await fs.mkdtemp(path.join(os.homedir(), '.cache', 'elpis-chat-images-finish-'));
  const cwd = path.join(root, 'project'), outside = path.join(root, 'generated');
  await fs.mkdir(cwd); await fs.mkdir(outside);
  await fs.writeFile(path.join(cwd, 'relative.png'), PNG);
  await fs.writeFile(path.join(outside, 'face with space.png'), PNG);
  await fs.writeFile(path.join(outside, 'invalid.png'), 'not an image');
  const { readFileAsset } = await import('../bridge/files.mts');
  const reply = [
    `![Absolute](<${outside}/face with space.png>)`,
    `![File URI](file://${outside}/face%20with%20space.png)`,
    '![Relative](relative.png)',
    `![Missing](<${outside}/missing.png>)`,
    `![Invalid](<${outside}/invalid.png>)`,
  ].join('\n\n');
  const f = await fixture({ cwd, ...(renderer ? { staticDir: renderer } : {}), chat: [['images', 'Show the images.', reply], ['tail', 'Done?', 'Ready.']], routes: {
    '/api/file/asset': async (_body: unknown, url: URL) => {
      try { const asset = await readFileAsset(url.searchParams.get('cwd'), url.searchParams.get('path')); return { __asset: asset }; }
      catch (e) {
        const status = typeof e === 'object' && e !== null && 'status' in e && typeof e.status === 'number' ? e.status : 500;
        return { __http: status, error: e instanceof Error ? e.message : String(e) };
      }
    },
  } });
  try {
    await f.open('chat-a');
    for (const name of ['Absolute', 'File URI', 'Relative']) {
      const image = f.page.getByRole('img', { name, exact: true });
      await image.scrollIntoViewIfNeeded();
      await image.evaluate((img: HTMLImageElement) => img.decode());
      assert.equal(await image.evaluate((img: HTMLImageElement) => img.naturalWidth), 8, `${name} renders actual PNG bytes`);
      assert.match(await image.getAttribute('src'), /^\/api\/file\/asset\?/);
    }
    for (const name of ['Missing', 'Invalid']) {
      const image = f.page.getByRole('img', { name, exact: true });
      if (await image.count()) await image.scrollIntoViewIfNeeded();
      await f.page.getByText(`${name} (image unavailable)`, { exact: true }).waitFor();
      assert.equal(await image.count(), 0, 'no broken-image icon remains');
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); await execFile('gio', ['trash', root]); }
});


for (const colorScheme of ['dark', 'light']) test(`chat frames a wide illustration without cropping it or framing the reply preview (${colorScheme})`, async () => {
  const f = await fixture({
    colorScheme, width: colorScheme === 'dark' ? 1280 : 780, height: 860,
    ...(renderer ? { staticDir: renderer } : {}),
    chat: [['cover', 'Show the landscape.', '![Landscape](landscape.png)'], ['tail', 'Done?', 'Ready.']],
  });
  const { page } = f;
  try {
    await page.route('**/api/file/asset?**', async (route: import('playwright-core').Route) => {
      const png = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 1200;
        canvas.height = 600;
        const pen = canvas.getContext('2d')!;
        const sky = pen.createLinearGradient(0, 0, 0, 460);
        sky.addColorStop(0, '#142540');
        sky.addColorStop(1, '#ff9556');
        pen.fillStyle = sky;
        pen.fillRect(0, 0, 1200, 600);
        pen.fillStyle = '#ffdb91';
        pen.beginPath();
        pen.arc(836, 320, 100, 0, 2 * Math.PI);
        pen.fill();
        pen.fillStyle = '#18202c';
        pen.fill(new Path2D('M0 300L250 420 450 330 800 440 1200 290V600H0Z'));
        return canvas.toDataURL().split(',')[1]!;
      });
      await route.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') });
    });
    await f.open('chat-a');
    const image = page.getByRole('img', { name: 'Landscape', exact: true });
    await image.scrollIntoViewIfNeeded();
    await image.evaluate((img: HTMLImageElement) => img.decode());
    await image.evaluate((img: HTMLImageElement) => img.scrollIntoView({ block: 'center' }));
    if (process.env.ELPIS_REVIEW_SHOTS) {
      await fs.mkdir(process.env.ELPIS_REVIEW_SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(process.env.ELPIS_REVIEW_SHOTS, `frame-${colorScheme}.png`) });
    }
    const result = await image.evaluate((img: HTMLImageElement) => {
      const photo = img.getBoundingClientRect(), frame = img.parentElement!, box = frame.getBoundingClientRect();
      const style = getComputedStyle(frame);
      const mark = frame.querySelector('svg')?.getBoundingClientRect();
      return {
        framed: parseFloat(style.borderTopWidth) > 0 && parseFloat(style.borderTopLeftRadius) > 0 &&
          photo.left > box.left && photo.right < box.right && photo.top > box.top && photo.bottom < box.bottom,
        clear: mark && mark.width > 0 && mark.bottom <= photo.top && Math.abs(mark.left + mark.width / 2 - (box.left + box.width / 2)) < 1,
        ratio: photo.width / photo.height,
        fits: box.left >= 0 && box.right <= innerWidth && frame.scrollWidth <= frame.clientWidth + 1,
      };
    });
    assert.ok(result.framed, 'the app draws an angled frame outside the picture');
    assert.ok(result.clear, 'the centered emblem leaves every image pixel visible');
    assert.ok(result.fits && Math.abs(result.ratio - 2) < 0.01, 'the entire landscape fits');
    await image.click();
    const full = page.getByRole('dialog', { name: 'Landscape' });
    await full.getByRole('img').waitFor();
    await page.keyboard.press('Escape');
    await full.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Open image: Landscape' }).press('Enter');
    await full.click();
    await full.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Reply to image: Landscape' }).click();
    const preview = page.locator('.composer [data-slot="reply-preview"] img');
    await preview.waitFor();
    await preview.evaluate((img: HTMLImageElement) => img.decode());
    assert.equal(await preview.evaluate((img: HTMLImageElement) => img.naturalWidth), 1200);
    assert.ok(await preview.evaluate((img: HTMLImageElement) => img.height <= 64), 'the reply stays a small thumbnail');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
