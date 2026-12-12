// S4, R40: a file that does not exist reads "Not created yet", and a file that exists can be previewed rendered.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { captureReview, openSettings } = require('./controls.cts');
const { settingsBody } = require('./settings-fixture.cts');

const home = '/home/person/.elpis-next';
const routes = {
  '/api/settings': () => settingsBody(),
  '/api/settings/files/instructions': () => ({ path: `${home}/AGENTS.md`, content: '', version: 'missing' }),
  '/api/settings/files/memory': () => ({ path: `${home}/memories/MEMORY.md`, content: '# Saved memory\n\n- Prefers short replies', version: 'v1' }),
};

test('Personalization explains missing files without showing a successful save', async () => {
  const f = await fixture({ routes }), { page } = f;
  try {
    await openSettings(page, 'Personalization');
    const missing = page.getByRole('region', { name: 'Global instructions', exact: true });
    await missing.getByText(/AGENTS\.md · not created yet/).waitFor();
    assert.doesNotMatch(await missing.innerText(), /saved on this device/i, 'a missing file is not a saved file');
    assert.equal(await missing.getByRole('button', { name: 'Save Global instructions' }).isEnabled(), false);
    const panel = page.getByRole('tabpanel', { name: 'Personalization' });
    const instructions = panel.getByRole('region', { name: 'Custom instructions', exact: true });
    await instructions.getByText('new chats', { exact: true }).waitFor();
    assert.equal((await panel.innerText()).match(/this device/gi)?.length, 1, 'state the location once');
    await captureReview(page, 'personalization-missing');
  } finally { await f.close(); }
});

test('Personalization files recover locally, preview text without images, and preserve editable drafts', async () => {
  for (const [kind, label, name] of [['instructions', 'Global instructions', 'AGENTS.md'], ['memory', 'Memory file', 'memories/MEMORY.md']]) {
    const colorScheme = kind === 'memory' ? 'dark' : 'light';
    let unavailable = true, file = { path: `${home}/${name}`, content: '# Local text\n\n![Stored figure](https://preview.invalid/figure.png)', version: 'v1' };
    const endpoint = `/api/settings/files/${kind}`;
    const f = await fixture({ colorScheme, routes: { ...routes, [endpoint]: (body: { content: string } | null) => {
      if (unavailable) return { __http: 503, error: 'This file could not be read.' };
      if (body) file = { ...file, content: body.content, version: 'v2' };
      return file;
    } } }), { page } = f;
    const images: string[] = [];
    await page.route('https://preview.invalid/**', (route: { request(): { url(): string }; fulfill(options: { status: number; body: string }): Promise<void> }) => { images.push(route.request().url()); return route.fulfill({ status: 200, body: '' }); });
    try {
      await openSettings(page); await page.getByRole('tab', { name: 'Personalization', exact: true }).click();
      const group = page.getByRole('region', { name: label, exact: true });
      await group.getByRole('alert').filter({ hasText: 'could not be read' }).waitFor();
      assert.doesNotMatch(await group.innerText(), /Loading|file could not be loaded/i, 'one explanation of the failed read');
      assert.equal(await group.getByRole('button', { name: `Reload ${label}`, exact: true }).isEnabled(), true);
      unavailable = false;
      await group.getByRole('button', { name: `Reload ${label}`, exact: true }).click();
      const editor = group.getByRole('textbox', { name: label, exact: true });
      await editor.waitFor();
      await page.waitForFunction((label: string) => { const editor = document.querySelector(`textarea[aria-label="${label}"]`); return editor instanceof HTMLTextAreaElement && !editor.disabled; }, label);
      assert.equal(await editor.inputValue(), file.content);
      const fillsRow = async (field: { evaluate(fn: (element: Element) => { width: number; available: number; left: number }): Promise<{ width: number; available: number; left: number }> }) => {
        const geometry = await field.evaluate(element => {
          const field = element.getBoundingClientRect(), control = element.closest('.settings-row-control');
          if (!control) throw new Error('Missing settings row');
          const row = control.getBoundingClientRect();
          return { width: field.width, available: row.width, left: field.left - row.left };
        });
        assert.ok(Math.abs(geometry.width - geometry.available) <= 1 && Math.abs(geometry.left) <= 1, `the file field fills its row: ${JSON.stringify(geometry)}`);
      };
      await fillsRow(editor);
      await captureReview(page, `personalization-${kind}-loaded-edit-${colorScheme}`);
      await group.getByRole('radio', { name: 'Preview', exact: true }).click();
      await group.getByRole('heading', { name: 'Local text', exact: true }).waitFor();
      assert.equal(await group.locator('img').count(), 0);
      assert.deepEqual(images, [], 'a text preview never requests image resources');
      const preview = group.getByLabel(`${label} preview`, { exact: true });
      await fillsRow(preview);
      await captureReview(page, `personalization-${kind}-text-preview-${colorScheme}`);
      await page.setViewportSize({ width: 390, height: 844 });
      await fillsRow(preview);
      await group.getByRole('radio', { name: 'Edit', exact: true }).click();
      await fillsRow(editor);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.setViewportSize({ width: 1130, height: 660 });
      await editor.fill('Keep this local draft');
      await group.getByRole('status').filter({ hasText: /unsaved changes/i }).waitFor();
      await page.getByRole('tab', { name: 'General', exact: true }).click();
      await page.getByRole('tab', { name: 'Personalization', exact: true }).click();
      assert.equal(await editor.inputValue(), 'Keep this local draft');
      await editor.press('Control+s');
      await group.getByRole('status').filter({ hasText: `${label} saved.` }).waitFor();
      assert.equal(file.content, 'Keep this local draft');
      assert.equal(await group.getByRole('alert').count(), 0);
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  }
});
