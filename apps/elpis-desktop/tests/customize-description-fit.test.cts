const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { assertUiFit } = require('./ui-fit.cts');

const description = 'Check every shared component, compare the rendered layout with the design, and explain which parts need attention before changing the interface. '.repeat(3);
for (const colorScheme of ['light']) for (const width of [900]) test(`Customize keeps the full description available (${colorScheme}, ${width}px)`, async () => {
  const f = await fixture({ width, height: width === 900 ? 700 : 800, colorScheme, routes: {
    '/api/customize': () => ({ skills: { data: [{ name: 'web-dev', path: '/tmp/fixture/web-dev/SKILL.md', scope: 'user', enabled: true, description }], errors: [] },
      plugins: { data: [{ id: 'design', name: 'Design', marketplace: 'Local', enabled: true, description }] }, connectors: { data: [] } }),
  } }), { page } = f;
  try {
    await page.locator('.startup-splash').waitFor({ state: 'detached' });
    await page.locator('.nav-list').getByRole('button', { name: 'Customize', exact: true }).click();
    for (const section of ['Skills', 'Plugins']) {
      await page.getByRole('radiogroup', { name: 'Customize', exact: true }).getByRole('radio', { name: section, exact: true }).click();
      const text = page.locator('.customize-description');
      await text.waitFor(); await text.hover();
      const tooltip = page.getByRole('tooltip').filter({ hasText: description.trim() });
      await tooltip.waitFor();
      assert.equal(await tooltip.textContent(), description, 'an ellipsis must expose the full description on hover');
      await page.mouse.move(0, 0);
      await tooltip.waitFor({ state: 'hidden' });
      await assertUiFit(page.locator('.customize'), `${section} descriptions fit at ${width}px`);
      const gap = await page.locator('.customize-note + .customize-list').evaluate((list: HTMLElement) =>
        list.getBoundingClientRect().top - list.previousElementSibling!.getBoundingClientRect().bottom);
      assert.equal(gap, 8, `${section} leaves one gap between the description and its list`);
    }
    await page.getByRole('radio', { name: 'Connectors', exact: true }).click();
    const empty = page.locator('.customize .settings-empty');
    await empty.waitFor();
    const spacing = await empty.evaluate((card: HTMLElement) => {
      const section = card.closest('section')!;
      const note = section.querySelector('.customize-note')!.getBoundingClientRect();
      const buttons = section.querySelectorAll('.customize-actions button');
      return {
        gap: card.getBoundingClientRect().top - note.bottom,
        actions: buttons[1]!.getBoundingClientRect().left - buttons[0]!.getBoundingClientRect().right,
        inset: getComputedStyle(card).padding,
        titleInset: getComputedStyle(card.querySelector('strong')!).padding,
        descriptionGap: getComputedStyle(card).rowGap,
      };
    });
    assert.deepEqual(spacing, { gap: 8, actions: 8, inset: '24px 16px', titleInset: '0px', descriptionGap: '4px' },
      'Empty Connectors keeps the same section gap and gives the title no extra row padding');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Narrow Customize keeps descriptions readable and controls reachable across sections', async () => {
  const { assertReachable } = require('./ui-fit.cts');
  const f = await fixture({ width: 900, height: 800, colorScheme: 'dark', routes: {
    '/api/customize': () => ({
      skills: { data: [{ id: 'preview', name: 'preview', path: '/tmp/preview/SKILL.md', scope: 'repo',
        enabled: false, deletable: true, description, plugin: 'pstack@cursor-plugins' }] },
      plugins: { version: 'v1', write: { available: true }, data: [{ id: 'pstack@cursor-plugins',
        name: 'pstack', marketplace: 'Marketplace-for-very-long-plugin-names', enabled: true, description }] },
      connectors: { data: [{ name: 'GitHub', enabled: false, transport: 'gh' }] },
    }),
  } });
  const { page } = f;
  try {
    await page.locator('.startup-splash').waitFor({ state: 'detached' });
    await page.locator('.nav-list').getByRole('button', { name: 'Customize', exact: true }).click();
    await page.setViewportSize({ width: 360, height: 800 });
    const view = page.locator('.customize');
    for (const section of ['Skills', 'Plugins', 'Connectors']) {
      await page.getByRole('radiogroup', { name: 'Customize', exact: true }).getByRole('radio', { name: section }).click();
      const row = view.getByRole('listitem');
      await row.getByRole('switch').waitFor();
      const summary = await row.locator('.customize-description').boundingBox();
      assert.ok(summary && summary.width >= 160, section + ' leaves room for a readable preview');
      await assertReachable(row.locator('button, [role="switch"]'), section + ' actions are reachable');
      await assertUiFit(view, section + ' fits');
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('A long catalog error wraps without pushing plugin search out of a narrow pane', async () => {
  const error = 'Cannot read /catalog/' + 'community'.repeat(16) + '/plugins.json';
  const f = await fixture({ width: 900, height: 800, routes: {
    '/api/customize': () => ({ skills: { data: [] }, plugins: { data: [] }, connectors: { data: [] } }),
    '/api/customize/plugins': (_: unknown, url: URL) => ({
      plugins: [], marketplaces: [], nextCursor: null, errors: url.searchParams.get('search') === 'calendar' ? [] : [error],
    }),
  } });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Customize', exact: true }).click();
    await page.getByRole('radio', { name: 'Plugins', exact: true }).click();
    await page.setViewportSize({ width: 360, height: 800 });
    await page.getByRole('button', { name: 'Add plugins', exact: true }).click();
    const catalog = page.getByRole('region', { name: 'Plugin catalog' });
    const warning = catalog.getByRole('alert').filter({ hasText: error });
    await warning.waitFor();
    assert.ok(await catalog.evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth + 1),
      'A catalog path must not widen the search form');
    assert.ok(await warning.evaluate((el: HTMLElement) => {
      const text = document.createRange();
      text.selectNodeContents(el);
      return text.getClientRects().length > 1 && el.scrollWidth <= el.clientWidth + 1;
    }), 'The entire path wraps inside the alert');
    await catalog.getByRole('textbox', { name: 'Search plugins' }).fill('calendar');
    await catalog.getByRole('button', { name: 'Search', exact: true }).click();
    await catalog.getByText('No plugins match this search').waitFor();
    assert.equal(await warning.count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Skills searches by plugin and description and keeps disabled matches reachable', async () => {
  const skill = { id: 'papers:audit', name: 'Audit', path: '/demo/audit/SKILL.md', enabled: false, description: 'Check references', plugin: 'papers@catalog' };
  const f = await fixture({ routes: {
    '/api/customize': () => ({
      skills: { data: [skill, { ...skill, id: 'author', name: 'Author', path: '/demo/author/SKILL.md', plugin: null }] },
      plugins: { data: [{ id: skill.plugin, name: 'Study Room', enabled: true }] }, connectors: { data: [] },
    }),
  } });
  try {
    const { page } = f;
    await page.locator('.startup-splash').waitFor({ state: 'detached' });
    await page.locator('.nav-list').getByRole('button', { name: 'Customize', exact: true }).click();
    const search = page.getByLabel('Search skills');
    await search.fill('STUDY references');
    await page.getByRole('switch', { name: 'Use Audit' }).waitFor();
    const rows = page.locator('.customize-name');
    assert.deepEqual(await rows.allInnerTexts(), ['Audit']);
    await search.fill('absent');
    await page.getByText('No matching skills.').waitFor();
    await search.fill('');
    assert.deepEqual(await rows.allInnerTexts(), ['Audit', 'Author']);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
