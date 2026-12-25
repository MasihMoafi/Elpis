const { test } = require('node:test');
const assert = require('node:assert/strict');
const { settingsFixture } = require('./settings-row-audit.cts');

// Compare the painted controls across tabs. A correctly aligned flex wrapper can still
// contain an inset switch, and a whole group can move without changing its row padding.
const sections = {
  General: ['Show context window usage', 'Send shortcut', 'Follow-up behavior'],
  Notifications: ['Approval and question notifications', 'Turn completion notifications', 'Notification sound'],
  Appearance: ['Colorful', 'Interface font', 'Corner style'],
} as const;

function measure(control: HTMLElement) {
  const row = control.closest('[data-slot="settings-row"]');
  const textStart = (element: Element | null | undefined) => {
    if (!element) throw Error('Missing setting text');
    const range = document.createRange();
    range.selectNodeContents(element);
    const first = range.getClientRects()[0];
    if (!first) throw Error('Missing rendered text');
    return first.left;
  };
  const heading = row!.querySelector('.settings-row-heading')!.getBoundingClientRect();
  const description = row!.querySelector('.settings-row-description')!.getBoundingClientRect();
  const text = row!.querySelector('.settings-row-text')!.getBoundingClientRect();
  const field = row!.querySelector('.settings-row-control')!.getBoundingClientRect();
  return {
    descriptionGap: description.top - heading.bottom,
    controlGap: field.left - text.right,
    title: textStart(row?.querySelector('.settings-row-title')),
    description: textStart(row?.querySelector('.settings-row-description')),
    right: control.getBoundingClientRect().right,
  };
}

test('Settings keeps labels, descriptions and actual controls aligned across sections', async () => {
  const app = await settingsFixture('light', { staticDir: process.env.ELPIS_RENDERER_OUT });
  const { page } = app;
  try {
    for (const viewport of [{ width: 1100, height: 750 }, { width: 1280, height: 1000 }]) {
      await page.setViewportSize(viewport);
      let reference: ReturnType<typeof measure> | undefined;
      const aligned = (actual: number, expected: number, label: string) =>
        assert.ok(Math.abs(actual - expected) <= 1, `${viewport.width}px · ${label} at ${actual}px, expected ${expected}px`);
      for (const [section, [toggle, choice, group]] of Object.entries(sections)) {
        await page.getByRole('tab', { name: section, exact: true }).click();
        const panel = page.getByRole('tabpanel', { name: section, exact: true });
        await panel.getByRole('switch', { name: toggle, exact: true }).waitFor();
        await page.evaluate(async () => { await document.fonts.ready; });
        for (const [role, name] of [['switch', toggle], ['combobox', choice], ['radiogroup', group]] as const) {
          const edges: ReturnType<typeof measure> = await panel.getByRole(role, { name, exact: true }).evaluate(measure);
          reference ??= edges;
          aligned(edges.descriptionGap, 4, `${section} / ${name} description gap`);
          aligned(edges.controlGap, 16, `${section} / ${name} control gap`);
          aligned(edges.title, reference.title, `${section} / ${name} title`);
          aligned(edges.description, reference.title, `${section} / ${name} description`);
          aligned(edges.right, reference.right, `${section} / ${name} control`);
        }
        if (section === 'General') {
          const sidebar = panel.locator('details[aria-label="Sidebar sections"]');
          if (await sidebar.getAttribute('open') === null) await sidebar.locator('summary').click();
          const switches: number[] = await sidebar.getByRole('switch').evaluateAll((controls: Element[]) =>
            controls.map(control => control.getBoundingClientRect().right));
          assert.ok(switches.length > 1, 'Sidebar section switches are visible');
          for (const right of switches) aligned(right, reference!.right, 'General / Sidebar switch');
        }
      }
    }
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('Settings searches whole groups and respects a manually reopened section with an unsaved draft', async () => {
  const app = await settingsFixture('dark', { staticDir: process.env.ELPIS_RENDERER_OUT });
  const { page } = app;
  try {
    const search = page.getByLabel('Search settings', { exact: true });
    await search.fill('composer');
    const general = page.getByRole('tabpanel', { name: 'General', exact: true });
    await general.getByRole('combobox', { name: 'Send shortcut' }).waitFor();
    await general.getByRole('radiogroup', { name: 'Follow-up behavior' }).waitFor();
    await general.getByRole('switch', { name: 'Show context window usage' }).waitFor();
    await general.getByRole('switch', { name: 'Confirm before deleting chats' }).waitFor({ state: 'hidden' });

    await search.fill('coding markers');
    const git = page.getByRole('tabpanel', { name: 'Git & worktrees', exact: true });
    const summary = git.locator('summary').filter({ hasText: 'Project detection' });
    const markers = git.getByLabel('Project root markers', { exact: true });
    await markers.fill('.git, .workspace-root');
    await summary.press('Enter');
    await markers.waitFor({ state: 'hidden' });
    await summary.press('Enter');
    await search.fill('');
    await markers.waitFor();
    assert.equal(await markers.inputValue(), '.git, .workspace-root');

    await summary.press('Enter');
    await markers.waitFor({ state: 'hidden' });
    await search.fill('project root markers');
    await markers.waitFor();
    await search.fill('');
    await markers.waitFor({ state: 'hidden' });
    assert.equal(await markers.inputValue(), '.git, .workspace-root');
    assert.deepEqual(app.posts.filter((post: { path: string }) => post.path === '/api/settings'), []);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('Settings section alignment includes the heading, introduction and first row', async () => {
  const app = await settingsFixture('light');
  try {
    const { page } = app;
    await page.getByRole('tab', { name: 'Configuration', exact: true }).click();
    const group = page.locator('.settings-group[aria-label="Conversation defaults"]');
    await group.locator('.settings-row-title').first().waitFor();
    for (const width of [1475, 600]) {
      await page.setViewportSize({ width, height: 758 });
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/configuration-${width}.png` });
      const edges = await group.evaluate((section: HTMLElement) =>
        ['.settings-group-heading h3', '.settings-group-description', '.settings-row-title'].map(selector => {
            const text = document.createRange();
            text.selectNodeContents(section.querySelector(selector)!);
            return text.getClientRects()[0]!.left;
          }));
      assert.ok(Math.max(...edges) - Math.min(...edges) <= 1, `${width}px: text starts ${edges}`);
    }
  } finally { await app.close(); }
});
