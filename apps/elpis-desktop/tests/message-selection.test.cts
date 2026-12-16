import type { Locator } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');

test('rounded cards leave the full selection visible inside draft, folded message and edit', async t => {
  const prompt = Array.from({ length: 32 }, (_, i) => `Line ${i + 1} — متن فارسی`).join('\n');
  const f = await fixture({
    height: 900,
    chat: [['long', prompt, 'Received.']],
    storage: { 'elpis-preferences-v1': JSON.stringify({ cornerStyle: 'rounded' }) },
  });
  t.after(() => f.close());
  await f.open('chat-a');
  const { page, composer } = f;
  await page.locator('html[data-corners="rounded"]').waitFor();

  async function checkSelection(field: Locator) {
    await field.focus();
    if (await field.evaluate(node => node instanceof HTMLTextAreaElement)) await field.press('Control+a');
    else await field.evaluate(node => window.getSelection()!.selectAllChildren(node));
    const result = await field.evaluate((node: HTMLElement) => {
      const card = node.closest('.composer, .message.user')!;
      const frame = card.getBoundingClientRect(), box = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return {
        selected: node instanceof HTMLTextAreaElement
          ? node.value.slice(node.selectionStart, node.selectionEnd)
          : window.getSelection()?.toString(),
        outerRadius: parseFloat(getComputedStyle(card).borderBottomRightRadius),
        innerRadius: style.borderRadius,
        inset: [box.left - frame.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
          frame.right - box.right + parseFloat(style.borderRightWidth) + parseFloat(style.paddingRight),
          box.top - frame.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop)],
      };
    });
    assert.equal(result.selected, prompt);
    assert.ok(result.outerRadius > 0, 'the card keeps its rounded corners');
    assert.equal(result.innerRadius, '0px', 'the scrollable text area cannot crop the selection corners');
    assert.deepEqual(result.inset, [14, 14, 12]);
  }

  await composer.fill(prompt);
  await checkSelection(composer);
  const sent = page.locator('.message-body[data-clamped]');
  await checkSelection(sent);
  await page.getByRole('button', { name: 'Edit message', exact: true }).click();
  const edit = page.getByRole('textbox', { name: 'Edited message', exact: true });
  await checkSelection(edit);
  await edit.press('Escape');
  assert.equal(await composer.inputValue(), prompt);
  assert.deepEqual(f.errors, []);
});
