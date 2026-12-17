import type { Locator } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');

test('rounded cards leave the full selection visible inside draft, folded message and edit', async t => {
  const prompt = Array.from({ length: 32 }, (_, i) => `متن فارسی — Line ${i + 1}`).join('\n');
  const draft = `Unsent draft\n${prompt}`;
  const f = await fixture({
    height: 900,
    chat: [['long', prompt, 'Received.']],
    storage: { 'elpis-preferences-v1': JSON.stringify({ cornerStyle: 'rounded' }) },
  });
  t.after(() => f.close());
  await f.open('chat-a');
  const { page, composer } = f;
  await page.locator('html[data-corners="rounded"]').waitFor();

  const editorRadius = await page.locator('.composer-frame > .composer').evaluate((node: Element) => getComputedStyle(node).borderRadius);
  assert.ok(parseFloat(editorRadius) > 0, 'the editor uses rounded corners');

  async function checkSelection(field: Locator, expected: string) {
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
        outerRadius: getComputedStyle(card).borderRadius,
        outlineRadius: getComputedStyle(card, '::before').borderRadius,
        innerRadius: style.borderRadius,
        clearance: Math.min(parseFloat(style.paddingLeft), parseFloat(style.paddingRight)),
        inset: [box.left - frame.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
          frame.right - box.right + parseFloat(style.borderRightWidth) + parseFloat(style.paddingRight),
          box.top - frame.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop)],
      };
    });
    assert.equal(result.selected, expected);
    assert.ok(result.clearance > 0, 'both ends of a line have room inside the clipping boundary');
    assert.equal(result.outerRadius, editorRadius, 'draft, sent bubble and edit keep the same corners');
    assert.equal(result.outlineRadius, editorRadius, 'the visible edge follows the card');
    assert.equal(result.innerRadius, '0px', 'the scrollable text area cannot crop the selection corners');
    const [left, right, top] = result.inset;
    assert.equal(left, right);
    assert.ok(left! > result.clearance && top! > result.clearance, 'selection stays inside the card');
  }

  async function checkMessageFocus(field: Locator) {
    await field.focus();
    await field.press('Tab');
    await page.keyboard.press('Shift+Tab');
    const ring = await field.evaluate(node => {
      const bubble = getComputedStyle(node.closest('.message.user')!);
      return {
        focused: node.matches(':focus-visible'),
        inner: getComputedStyle(node).outlineStyle,
        outer: bubble.outlineStyle,
        radius: parseFloat(bubble.borderTopLeftRadius),
      };
    });
    assert.ok(ring.focused && ring.radius > 0, 'keyboard focus returns to the rounded message');
    assert.equal(ring.inner, 'none', 'no square outline over the selected text');
    assert.notEqual(ring.outer, 'none', 'the bubble shows keyboard focus');
  }

  await composer.fill(draft);
  await checkSelection(composer, draft);
  const sent = page.locator('.message-body[data-clamped]');
  await checkMessageFocus(sent);
  await checkSelection(sent, prompt);
  await page.getByRole('button', { name: 'Edit message', exact: true }).click();
  const edit = page.getByRole('textbox', { name: 'Edited message', exact: true });
  await checkMessageFocus(edit);
  await checkSelection(edit, prompt);
  await edit.press('Escape');
  assert.equal(await composer.inputValue(), draft);
  assert.deepEqual(f.errors, []);
});
