// Settings spec (specs/settings.md), measured against the ChatGPT and Claude apps on 10 Nov:
// each row's control sits on the right, centred on the row (S3), and a group's rows share one box with hairlines
// between them, never a box per item (S4). Every Settings page is checked at a desktop width.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { openSettings } = require('./controls.cts');

type Finding = string;

test('every Settings row puts its control on the right, centred, and each group keeps its rows in one box (S3, S4)', async () => {
  const f = await fixture({ staticDir: process.env.ELPIS_RENDERER_OUT, width: 1280, height: 900 }), { page } = f;
  try {
    await f.open('chat-a');
    await openSettings(page);
    const tabs = page.locator('.settings-nav [role="tab"]');
    const names: string[] = await tabs.evaluateAll((all: Element[]) => all.map(tab => (tab.textContent ?? '').trim()));
    assert.ok(names.length >= 8, `Settings has its pages (${names.join(', ')})`);
    const findings: Finding[] = [];
    for (const [index, name] of names.entries()) {
      await tabs.nth(index).click();
      await page.waitForTimeout(300);
      findings.push(...await page.locator('.settings-page').evaluate((pageEl: HTMLElement, tab: string) => {
        const out: string[] = [];
        const panel = [...pageEl.querySelectorAll('[role="tabpanel"]')].find(el => !(el as HTMLElement).hidden) ?? pageEl;
        for (const row of panel.querySelectorAll<HTMLElement>('[data-slot="settings-row"]:not(.stacked):not(.settings-actions)')) {
          const control = row.querySelector<HTMLElement>(':scope > .settings-row-control');
          if (!control || !row.offsetParent) continue;
          const r = row.getBoundingClientRect(), c = control.getBoundingClientRect();
          const title = (row.querySelector('.settings-row-text')?.textContent ?? '').trim().slice(0, 40);
          const pad = parseFloat(getComputedStyle(row).paddingRight);
          if (Math.abs(r.right - pad - c.right) > 2) out.push(`${tab} › ${title}: control ends ${Math.round(r.right - pad - c.right)}px from the right`);
          if (Math.abs((r.top + r.bottom) / 2 - (c.top + c.bottom) / 2) > 3) out.push(`${tab} › ${title}: control not centred on the row`);
          if (c.top >= (row.querySelector('.settings-row-text')?.getBoundingClientRect().bottom ?? Infinity) - 1) out.push(`${tab} › ${title}: control sits under its text`);
        }
        for (const group of panel.querySelectorAll<HTMLElement>('.settings-group')) {
          if (!group.offsetParent) continue;
          const boxes = [...group.querySelectorAll('.settings-rows, .settings-card')].filter(box => !box.parentElement?.closest('.settings-rows, .settings-card'));
          const perItem = group.querySelectorAll('.settings-rows .settings-card').length;
          const label = group.getAttribute('aria-label') ?? '';
          if (boxes.length > 1) out.push(`${tab} › ${label}: ${boxes.length} boxes in one group`);
          if (perItem > 1) out.push(`${tab} › ${label}: ${perItem} cards inside the group's box`);
        }
        return out;
      }, name));
    }
    assert.deepEqual(findings, []);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('short and narrow Settings keep controls clear of their labels, including expanded sidebar pages', async () => {
  const { settingsFixture, visit } = require('./settings-row-audit.cts');
  const app = await settingsFixture('dark', { width: 1024, height: 540 });
  try {
    const page: import('playwright-core').Page = app.page;
    await visit(page, 'General');
    const panel = page.getByRole('tabpanel', { name: 'General', exact: true });
    const disclosure = panel.locator('details[aria-label="Sidebar sections"]');
    await disclosure.locator('summary').press('Enter');
    const display = disclosure.getByRole('combobox', { name: 'Observability sidebar display', exact: true });
    await display.waitFor();
    for (const width of [1024, 400]) {
      await page.setViewportSize({ width, height: 540 });
      const center = (control: import('playwright-core').Locator) => control.evaluate(node => {
        const box = node.getBoundingClientRect();
        return box.top + box.height / 2;
      });
      for (const direction of ['up', 'down']) {
        const move = disclosure.getByRole('button', { name: `Move Observability ${direction}`, exact: true });
        assert.ok(Math.abs(await center(move) - await center(display)) <= 1, `Move ${direction} wraps at ${width}px`);
      }
      const result = await panel.evaluate(async root => {
        await document.fonts.ready;
        const pane = root.closest('.settings-page')!;
        const problems: string[] = [];
        const rows = [...root.querySelectorAll<HTMLElement>('[data-slot="settings-row"]')].filter(row => row.checkVisibility());
        for (const row of rows) {
          const text = row.querySelector('.settings-row-text'), control = row.querySelector('.settings-row-control');
          if (!text || !control) continue;
          const name = text.querySelector('.settings-row-title')?.textContent ?? 'Actions';
          const label = text.getBoundingClientRect(), field = control.getBoundingClientRect(), frame = row.getBoundingClientRect();
          if (field.top < label.bottom - 0.5 && field.left < label.right - 0.5) problems.push(name + ' overlaps');
          if (text.scrollWidth > text.clientWidth + 1) problems.push(name + ' label overflows');
          // Base UI's switch and select also emit a clipped, aria-hidden form input at the viewport origin.
          // checkVisibility() still reports that 1px input. Measure each visible trigger and editable field.
          const fields = 'button, [role="switch"], [role="combobox"], input:not([type="hidden"], [aria-hidden="true"]), textarea';
          for (const target of control.querySelectorAll(fields)) {
            if (!target.checkVisibility()) continue;
            const box = target.getBoundingClientRect();
            if (box.left < frame.left - 1 || box.right > frame.right + 1 || box.top < frame.top - 1 || box.bottom > frame.bottom + 1)
              problems.push(`${name} ${target.getAttribute('role') ?? target.localName} is clipped: ${JSON.stringify({ box, frame })}`);
          }
        }
        const position = (selector: string) => {
          const field = root.querySelector(selector)!.closest('.settings-row-control')!;
          const control = field.getBoundingClientRect();
          const label = field.parentElement!.querySelector('.settings-row-text')!.getBoundingClientRect();
          return { beside: control.left >= label.right, gapBelow: control.top - label.bottom };
        };
        return {
          problems, overflow: pane.scrollWidth - pane.clientWidth,
          top: parseFloat(getComputedStyle(pane).paddingTop),
          choice: position('[aria-label="Send shortcut"]'),
          toggle: position('[aria-label="Confirm before deleting chats"]'),
        };
      });
      assert.deepEqual(result.problems, [], String(width));
      assert.ok(result.overflow <= 1 && result.top <= 16, JSON.stringify(result));
      assert.equal(result.toggle.beside, true);
      assert.equal(result.choice.beside, width === 1024);
      if (!result.choice.beside) assert.ok(Math.abs(result.choice.gapBelow - 8) <= 1, JSON.stringify(result));
    }
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('General edits the default folder in place and keeps the saved path after refusal and Escape', async () => {
  const { settingsFixture, visit } = require('./settings-row-audit.cts');
  const app = await settingsFixture();
  try {
    const page: import('playwright-core').Page = app.page;
    await visit(page, 'General');
    const title = 'Default folder for new chats';
    const row = page.locator('[data-slot="settings-row"]').filter({ hasText: title });
    const change = row.getByRole('button', { name: 'Change', exact: true });
    const input = row.getByRole('textbox', { name: title });
    const path = row.locator('.settings-path');
    const metrics = (target: import('playwright-core').Locator) => target.evaluate(node => {
      const style = getComputedStyle(node);
      const box = node.getBoundingClientRect();
      const frame = node.closest('[data-slot="settings-row"]')!.getBoundingClientRect();
      return {
        left: box.left - frame.left, top: box.top - frame.top, width: box.width, height: box.height,
        type: [style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight, style.color],
      };
    });
    const saved = '/projects/' + 'long-folder/'.repeat(8) + 'نمونه';
    const edit = async (width: number) => {
      await page.setViewportSize({ width, height: 900 });
      await change.scrollIntoViewIfNeeded();
      const before = await metrics(path);
      await change.click();
      await input.waitFor();
      assert.ok(await input.evaluate(node => node === document.activeElement));
      const after = await metrics(input);
      assert.deepEqual(after.type, before.type);
      for (const key of ['left', 'top', 'width', 'height'] as const)
        assert.ok(Math.abs(after[key] - before[key]) <= 1, JSON.stringify({ width, key, before, after }));
    };

    await edit(1280);
    await input.fill(saved);
    await input.press('Enter');
    await change.waitFor();
    assert.equal(await path.getAttribute('title'), saved);

    await edit(1280);
    await input.fill('/discard');
    await row.getByRole('button', { name: 'Cancel', exact: true }).click();
    await change.waitFor();
    assert.equal(await path.getAttribute('title'), saved);

    await edit(400);
    assert.equal(await input.inputValue(), saved);
    await input.fill('relative/path');
    await row.getByRole('button', { name: 'Save', exact: true }).click();
    await row.getByRole('alert').waitFor();
    assert.equal(await input.inputValue(), 'relative/path');
    await input.press('Escape');
    await change.waitFor();
    assert.equal(await row.getByRole('alert').count(), 0);
    assert.equal(await path.getAttribute('title'), saved);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
