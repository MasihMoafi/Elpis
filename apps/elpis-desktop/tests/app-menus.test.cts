const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');

test('Edit restores the text field and selection before requesting native Paste', async () => {
  const f = await fixture();
  try {
    await f.page.addInitScript(() => {
      const testWindow = window as Window & { __menuCalls?: { command: string; label: string | null; start: number | null; end: number | null }[] };
      testWindow.__menuCalls = [];
      if (!window.elpisDesktop) throw new Error('Desktop bridge missing');
      window.elpisDesktop.menu = { command: async command => { const element = document.activeElement; if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) throw new Error('Text field is not focused'); testWindow.__menuCalls?.push({ command, label: element.getAttribute('aria-label'), start: element.selectionStart, end: element.selectionEnd }); return { performed: true };  }, subscribe: () => () => {} };
    });
    await f.page.reload(); await f.page.locator('.startup-splash').waitFor({ state: 'detached' });
    const input = f.page.getByLabel('Message Elpis', { exact: true }); await input.fill('selected text');
    await input.evaluate((element: HTMLInputElement) => { element.focus(); element.setSelectionRange(0, 8); });
    await f.page.getByRole('menubar', { name: 'Application' }).getByRole('menuitem', { name: 'Edit', exact: true }).click();
    await f.page.getByRole('menuitem', { name: 'Paste', exact: true }).click();
    await f.page.waitForFunction(() => (window as Window & { __menuCalls?: unknown[] }).__menuCalls?.length === 1);
    assert.deepEqual(await f.page.evaluate(() => (window as Window & { __menuCalls?: unknown[] }).__menuCalls), [{ command: 'paste', label: 'Message Elpis', start: 0, end: 8 }]);
  } finally { await f.close(); }
});

test('the text menu fits near the bottom edge and gives Paste and Escape the original selection', async () => {
  const f = await fixture();
  try {
    await f.page.addInitScript(() => {
      if (!window.elpisDesktop) throw Error('Desktop bridge missing');
      window.elpisDesktop.improve = {
        onPoint: () => () => {},
        capture: async () => ({ image: '' }),
      };
      window.elpisDesktop.menu = {
        command: async () => ({ performed: true }),
        subscribe: () => () => {},
        onTextMenu: show => {
          const open = (event: MouseEvent) => {
            if (!(event.target instanceof HTMLTextAreaElement)) return;
            event.preventDefault();
            show({ id: 7, x: event.clientX, y: event.clientY, items: [
              { label: 'Cut', enabled: false, shortcut: 'Ctrl+X' },
              { label: 'Paste', enabled: true, shortcut: 'Ctrl+V' },
              null, { label: 'Change this…', enabled: true, shortcut: '' },
            ] });
          };
          document.addEventListener('contextmenu', open, true);
          return () => document.removeEventListener('contextmenu', open, true);
        },
        chooseTextItem: (id, index) => {
          const field = document.activeElement;
          if (!(field instanceof HTMLTextAreaElement)) return;
          field.dataset.choice = [id, index, field.selectionStart, field.selectionEnd].join('/');
        },
      };
    });
    await f.page.reload();
    await f.page.locator('.startup-splash').waitFor({ state: 'detached' });
    await f.page.setViewportSize({ width: 420, height: 610 });
    const input = f.page.getByLabel('Message Elpis', { exact: true });
    await input.fill('Keep this draft.');
    const menu = f.page.getByRole('menu', { name: 'Editing actions' });
    for (const action of ['paste', 'escape']) {
      await input.evaluate((field: HTMLTextAreaElement) => {
        field.focus();
        field.setSelectionRange(5, 9);
        field.dispatchEvent(new MouseEvent('contextmenu', {
          clientX: innerWidth - 3, clientY: innerHeight - 3, bubbles: true, cancelable: true,
        }));
      });
      await menu.waitFor();
      assert.equal(await menu.locator('[role="menuitem"] > svg:first-child').count(), 3);
      if (action === 'paste') await require('./controls.cts').captureReview(f.page, 'editing-icons');
      await f.page.waitForFunction(() => !!document.activeElement?.closest('[aria-label="Editing actions"]'));
      await f.page.keyboard.press('ArrowDown');
      assert.equal(await menu.evaluate((el: HTMLElement) => getComputedStyle(el).outlineStyle), 'none');
      await menu.locator('[role="menuitem"][data-highlighted]').first().waitFor();
      const bounds = await menu.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 &&
        bounds.x + bounds.width <= 421 && bounds.y + bounds.height <= 611);
      assert.equal(await menu.getByRole('menuitem', { name: 'Cut' }).isDisabled(), true);
      assert.equal(await menu.getByText('Change this…', { exact: true }).count(), 1);
      if (action === 'paste') await menu.getByRole('menuitem', { name: 'Paste' }).click();
      else await f.page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached' });
      const expected = action === 'paste' ? '7/1/5/9' : '7//5/9';
      await f.page.locator('[data-choice="' + expected + '"]').waitFor();
      assert.equal(await input.inputValue(), 'Keep this draft.');
    }
  } finally { await f.close(); }
});
