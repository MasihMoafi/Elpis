import type { Locator, Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { CHAT_DISTANCES: gapsPx }: typeof import('./chat-distances.cts') = require('./chat-distances.cts');
const { fixture } = require('./parity-fixture.cts');
const { openSettings, leaveSettings } = require('./controls.cts');

async function messageLayout(page: Page) {
  return page.locator('.chat-content .turn').evaluateAll(async turns => {
    await document.fonts.ready;
    const boxes = turns.flatMap(turn => [
      '.message.user', '.user-turn .message-actions', '.message.agent .message-body', '.message.agent .message-actions',
    ].map(selector => {
      const box = turn.querySelector(selector)?.getBoundingClientRect();
      if (!box?.height) throw Error(`Missing visible ${selector}`);
      return box;
    }));
    return {
      gaps: boxes.slice(1).map((box, i) => box.top - boxes[i]!.bottom),
      positions: boxes.map(box => [box.top - boxes[0]!.top, box.height]),
    };
  });
}

test('multiline chat keeps action rows closer to their own message at normal and large interface sizes', async t => {
  const f = await fixture({ width: 1280, height: 940, chat: [
    ['first', 'نکته اول را بررسی کن.\nCheck the second line too.', 'First line checked.\n\nخط دوم هم درست است.', [], null],
    ['second', 'What changed?\nچه چیزی تغییر کرد؟', 'Only the heading changed.', [], null],
  ] });
  t.after(f.close);
  const page: Page = f.page;
  await f.open('chat-a');
  assert.deepEqual((await messageLayout(page)).gaps, [gapsPx.actions, gapsPx.speaker, gapsPx.actions, gapsPx.nextPrompt, gapsPx.actions, gapsPx.speaker, gapsPx.actions]);
  await openSettings(page, 'Appearance');
  await page.getByRole('radiogroup', { name: 'Interface size', exact: true })
    .getByRole('radio', { name: 'Large', exact: true }).click();
  await leaveSettings(page);
  await page.setViewportSize({ width: 390, height: 940 });
  const reply = page.getByRole('button', { name: 'Copy reply', exact: true }).first();
  await reply.waitFor();
  const narrow = await messageLayout(page);
  assert.deepEqual(narrow.gaps, [13.5, 31.5, 13.5, 42, 13.5, 31.5, 13.5]);
  await reply.hover();
  assert.deepEqual(await messageLayout(page), narrow);
  await page.mouse.move(2, 2);
  await page.getByRole('button', { name: 'Copy message', exact: true }).last().focus();
  assert.deepEqual(await messageLayout(page), narrow);
  assert.deepEqual(f.errors, []);
});

test('a sent prompt clears the previous reply actions by the same distance as the composer', async t => {
  const f = await fixture({ width: 1100, height: 640, chat: [
    ['first', 'Start here.', 'A short answer.', [], null],
    ['second', 'Continue.', 'A longer reply fills the conversation. '.repeat(100), [], null],
  ] });
  t.after(f.close);
  const page: Page = f.page;
  await f.open('chat-a');
  await page.locator('.message.agent > .message-actions').nth(1).waitFor();
  await page.evaluate(() => { document.documentElement.dataset.corners = 'rounded'; });
  const distances = await page.evaluate(async () => {
    await document.fonts.ready;
    const scroller = document.querySelector('.chat-scroll')!;
    scroller.scrollTop = scroller.scrollHeight;
    await new Promise(resolve => requestAnimationFrame(resolve));
    const actions = document.querySelectorAll('.message.agent > .message-actions');
    const sent = document.querySelectorAll('.turn .message.user')[1]!.getBoundingClientRect();
    const draft = document.querySelector('.composer')!.getBoundingClientRect();
    return [sent.top - actions[0]!.getBoundingClientRect().bottom, draft.top - actions[1]!.getBoundingClientRect().bottom];
  });
  assert.equal(distances[0], 40);
  assert.ok(Math.abs(distances[0]! - distances[1]!) <= 1, JSON.stringify(distances));
});

function gaps(root: Locator, selector: string) {
  return root.evaluate((element, selector) => {
    const boxes = [...element.querySelectorAll(selector)].map(node => node.getBoundingClientRect());
    return boxes.slice(1).map((box, i) => box.top - boxes[i]!.bottom);
  }, selector);
}

test('opening commands keeps one gap between work, continuing text and a mid-turn follow-up', async t => {
  const command = (id: string, command: string) => ({
    id, type: 'commandExecution', command, status: 'completed', exitCode: 0,
    commandActions: [{ type: 'unknown', command }], aggregatedOutput: 'Checked.',
  });
  const f = await fixture({ width: 1280, height: 1280, colorScheme: 'dark', chat: [
    ['check', 'Compare both drafts.', 'Both drafts agree.', [
      { id: 'before', type: 'agentMessage', text: 'Checking the first draft.' },
      command('one', 'cat first.txt'), command('two', 'cat second.txt'),
      { id: 'after', type: 'agentMessage', text: 'I checked the second draft too.' },
    ], null],
    ['revise', 'Revise the title.', 'The date is unchanged.', [
      { id: 'progress', type: 'agentMessage', text: 'Updating the title.' },
      { id: 'followup', type: 'userMessage', content: [{ type: 'text', text: 'Keep the date.' }] },
    ], null],
  ] });
  t.after(f.close);
  const page: Page = f.page;
  await f.open('chat-a');
  const turns = page.locator('.chat-content .turn');
  const first = turns.first(), second = turns.last();
  const outer = () => gaps(first, '.user-turn .message-actions, .worked-for, [data-reply-end] .message-body');
  const followup = () => gaps(second, '.user-turn .message-actions, .worked-for, .worked-for ~ div .message.user, [data-reply-end] .message-body');
  await second.locator('.user-turn').getByText('Keep the date.', { exact: true }).waitFor();
  assert.deepEqual(await followup(), [gapsPx.speaker, gapsPx.speaker, gapsPx.actions, gapsPx.speaker]);
  assert.deepEqual(await outer(), [gapsPx.speaker, gapsPx.actions]);
  await first.locator('.worked-for > summary').click();
  const work = first.locator('.worked-for');
  const activity = work.locator('.activity-group');
  await activity.waitFor();
  const commentary = () => gaps(work, ':scope > summary, .message.agent .message-body, .activity-group');
  assert.deepEqual(await commentary(), [gapsPx.step, gapsPx.actions, gapsPx.actions]);
  await activity.locator('summary').first().click();
  await activity.locator('.step').nth(1).waitFor();
  const tools = () => gaps(activity, ':scope > summary, .step');
  const commands = activity.locator('.step');
  const firstCommand = commands.first();
  const output = firstCommand.locator('.step-card');
  const secondOutput = commands.nth(1).locator('.step-card');
  const outputGaps = () => Promise.all([output, secondOutput].map(async card => {
    // A closed native disclosure can retain its content's last layout box.
    if (!await card.isVisible()) return null;
    return card.evaluate(node => {
      const header = node.closest('.step')!.querySelector('.step-head')!.getBoundingClientRect();
      return node.getBoundingClientRect().top - header.bottom;
    });
  }));
  await output.waitFor();
  await secondOutput.waitFor();
  assert.deepEqual(await outputGaps(), [8, 8], 'both command results use two spacing units');
  assert.deepEqual(await tools(), [8, 8]);
  await firstCommand.locator('.step-head').click();
  await output.waitFor({ state: 'hidden' });
  assert.equal(await firstCommand.evaluate(step => step.matches('details:not([open])')), true, 'the first command is closed');
  assert.equal(await secondOutput.isVisible(), true, 'the second result remains visible');
  assert.deepEqual(await outputGaps(), [null, 8], 'closing the first leaves the second result in place under its heading');
  assert.deepEqual(await tools(), [8, 8], 'closing the first command keeps one gap');
  await firstCommand.locator('.step-head').click();
  await output.waitFor();
  assert.deepEqual(await outputGaps(), [8, 8], 'both results keep their spacing after reopening');
  assert.deepEqual(await tools(), [8, 8], 'opening the first command keeps the next one close');
  assert.deepEqual(await commentary(), [gapsPx.step, gapsPx.actions, gapsPx.actions]);
  assert.deepEqual(await outer(), [gapsPx.speaker, gapsPx.actions]);
  await second.locator('.worked-for > summary').click();
  await second.getByText('Updating the title.', { exact: true }).waitFor();
  assert.deepEqual(await followup(), [gapsPx.speaker, gapsPx.speaker, gapsPx.actions, gapsPx.speaker]);
  assert.deepEqual(f.errors, []);
});
