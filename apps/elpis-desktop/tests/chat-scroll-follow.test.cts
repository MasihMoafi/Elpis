// specs/chat-scrolling.md C1, C2, C4 (Masih, 10 Nov: "do the same for the scrolling of chats"): at the bottom a streaming
// reply stays in view; scrolled up even 40px nothing moves; "Scroll to bottom" shows once away and re-pins on click.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');

type Locator = {
  waitFor(options?: object): Promise<void>;
  click(): Promise<void>;
  last(): Locator;
  count(): Promise<number>;
  evaluate(fn: (element: HTMLElement) => void): Promise<void>;
};
type Page = {
  locator(selector: string): Locator;
  getByText(text: string | RegExp, options?: object): Locator;
  getByRole(role: string, options?: object): Locator;
  evaluate<T>(fn: () => T): Promise<Awaited<T>>;
  waitForTimeout(ms: number): Promise<void>;
  keyboard: { press(key: string): Promise<void> };
};
const view = (page: Page) => page.evaluate(() => {
  const s = document.querySelector('.chat-scroll') as HTMLElement;
  return { top: s.scrollTop, gap: s.scrollHeight - s.scrollTop - s.clientHeight, height: s.clientHeight };
});

test('opening live command output reveals its final command and reselecting the chat goes to the end', async () => {
  const commands = ['a', 'b'].map(id => ({
    id, type: 'commandExecution', command: 'list ' + id, status: 'completed', exitCode: 0,
    commandActions: [{ type: 'unknown', command: 'list ' + id }], aggregatedOutput: 'A line of output\n'.repeat(30),
  }));
  const f = await fixture({ running: true, height: 680, chat: [
    ['first', 'Background', 'An earlier answer. '.repeat(350)],
    ['t4', 'Check the logs', 'Looking at both logs.', commands],
  ] });
  const page: Page = f.page;
  try {
    await f.open('chat-a');
    const header = page.locator('.activity-group > summary');
    await header.waitFor();
    // Deliver the native toggle late, as on a busy renderer. The empty disclosure
    // has already settled by the time the command cards mount.
    await header.evaluate(element => {
      const group = element.closest('details')!;
      const defer = (event: Event) => {
        if (event.target !== group || !group.open) return;
        event.stopImmediatePropagation();
        document.removeEventListener('toggle', defer, true);
        setTimeout(() => group.dispatchEvent(new Event('toggle')), 100);
      };
      document.addEventListener('toggle', defer, true);
    });
    await header.click();
    await page.locator('.activity-group-body').waitFor();
    await page.waitForTimeout(160);
    // Browser zoom rounds scrollHeight and clientHeight independently. Measure
    // actual remaining movement rather than tolerating a small numerical gap.
    const remainingTravel = () => page.evaluate(() => {
      const scroll = document.querySelector('.chat-scroll')!;
      const before = scroll.scrollTop;
      scroll.scrollTop = scroll.scrollHeight;
      return scroll.scrollTop - before;
    });
    assert.equal(await remainingTravel(), 0, 'opening delayed tool output leaves no downward travel');
    assert.ok(await page.evaluate(() => {
      const viewport = document.querySelector('.chat-scroll')!.getBoundingClientRect();
      const last = document.querySelector('.activity-group-body > .tool-collapse')!.getBoundingClientRect();
      return last.top >= viewport.top && last.bottom <= viewport.bottom + 1;
    }), 'the end of the expanded group is visible');
    await page.locator('.step-input > summary').last().click();
    await page.locator('.step-input[open] .step-output').waitFor();
    assert.equal(await remainingTravel(), 0, 'opening the full result keeps the transcript at its actual end');
    await page.locator('.chat-scroll').evaluate(element => { element.scrollTop -= 300; });
    await page.waitForTimeout(140);
    assert.ok((await view(page)).gap > 150);
    await f.composer.fill('Unsent words');
    // A picture finishes layout after the jump, before its scroll event reaches React.
    await page.locator('.chat-scroll').evaluate(element => {
      element.addEventListener('scroll', () => {
        const late = document.createElement('div');
        late.style.height = '365px';
        element.querySelector('.chat-content')?.append(late);
      }, { capture: true, once: true });
    });
    await page.locator('.thread-row[data-thread-id="chat-a"] > .thread-link').click();
    await page.waitForTimeout(240);
    assert.ok((await view(page)).gap <= 2, 'a repeated click should show the newest content');
    assert.equal(await f.composer.inputValue(), 'Unsent words');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a streaming reply follows only a reader at the bottom', async () => {
  const f = await fixture({ width: 1100, height: 750 });
  try {
    await f.open('chat-a');
    const page: Page = f.page;
    const line = (n: number) => `Paragraph ${n}: ${'words that fill the reply line '.repeat(6)}\n\n`;
    let sent = 0;
    const stream = (count: number) => { for (let i = 0; i < count; i++) f.emit('message', { method: 'item/agentMessage/delta', params: { threadId: 'chat-a', turnId: 'follow', itemId: 'follow-reply', delta: line(++sent) } }); };
    f.emit('message', { method: 'turn/started', params: { threadId: 'chat-a', turn: { id: 'follow' } } });
    f.emit('message', { method: 'item/started', params: { threadId: 'chat-a', turnId: 'follow', item: { id: 'follow-reply', type: 'agentMessage', text: '', status: 'inProgress' } } });
    stream(30);
    await page.getByText(/Paragraph 30:/).waitFor();
    const bottom = page.getByRole('button', { name: 'Scroll to bottom', exact: true });
    if (await bottom.count()) await bottom.click();
    await page.waitForTimeout(600);
    stream(10);
    await page.getByText(/Paragraph 40:/).waitFor();
    await page.waitForTimeout(300);
    assert.ok((await view(page)).gap <= 2, `C1: at the bottom the newest line stays in view (${JSON.stringify(await view(page))})`);
    // C2: forty pixels up, more text arrives and nothing moves.
    await page.locator('.chat-scroll').evaluate((s: HTMLElement) => { s.scrollTop -= 40; });
    await page.waitForTimeout(300);
    const held = (await view(page)).top;
    stream(10);
    await page.getByText(/Paragraph 50:/).waitFor();
    await page.waitForTimeout(300);
    assert.ok(Math.abs((await view(page)).top - held) <= 1, `C2: the reader's place holds (${held} → ${(await view(page)).top})`);
    // C4: far enough away the button shows; clicking it returns to the bottom and following resumes.
    await page.locator('.chat-scroll').evaluate((s: HTMLElement) => { s.scrollTop -= s.clientHeight; });
    await bottom.waitFor();
    await bottom.click();
    await page.waitForTimeout(800);
    stream(5);
    await page.getByText(/Paragraph 55:/).waitFor();
    await page.waitForTimeout(300);
    assert.ok((await view(page)).gap <= 2, `C4: after Scroll to bottom it follows again (${JSON.stringify(await view(page))})`);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('switching back opens the latest reply; sending leaves room below the prompt; the gutter is reserved', async () => {
  const chat = Array.from({ length: 30 }, (_, i) => [`s${i}`, `Scroll prompt ${i}`, `Scroll reply ${i}: ${'text that fills a line '.repeat(12)}`]);
  const f = await fixture({ width: 1100, height: 750, chat });
  try {
    await f.open('chat-a');
    const page: Page = f.page;
    await page.getByText(/Scroll reply 29:/).waitFor();
    await page.waitForTimeout(400);
    // C7: the scrollbar's gutter is always reserved, so text never shifts when it appears.
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.chat-scroll') as HTMLElement).scrollbarGutter), 'stable');
    // C5: scrolled up, away and back, the latest reply.
    await page.locator('.chat-scroll').evaluate((s: HTMLElement) => { s.scrollTop = Math.max(0, s.scrollTop - 300); });
    await page.waitForTimeout(300);
    assert.ok((await view(page)).gap > 200);
    await f.open('chat-b');
    await page.waitForTimeout(400);
    await f.open('chat-a');
    await page.getByText(/Scroll reply 29:/).waitFor();
    await page.waitForTimeout(500);
    assert.ok((await view(page)).gap <= 2, 'C5: the refreshed chat stays at its newest reply');
    await page.locator('.chat-scroll').evaluate((s: HTMLElement) => { s.scrollTop -= 300; });
    await page.waitForTimeout(300);
    assert.ok((await view(page)).gap > 200);
    // C8: The reply fills the space below the prompt before the transcript moves.
    await f.composer.fill('Pinned after sending');
    await f.composer.press('Enter');
    await page.getByText('Pinned after sending', { exact: true }).waitFor();
    const promptTop = () => page.evaluate(() => {
      const scroller = document.querySelector('.chat-scroll')!;
      return Array.from(scroller.querySelectorAll('.message.user')).at(-1)!
        .getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    });
    const first = await promptTop();
    assert.ok(first >= 0 && first < 80, `C8: prompt starts near the top (${first}px)`);
    const ids = { threadId: 'chat-a', turnId: 't-new' };
    f.emit('message', { method: 'item/started', params: { ...ids, item: { id: 'answer', type: 'agentMessage', text: '', status: 'inProgress' } } });
    const append = (delta: string) => f.emit('message', { method: 'item/agentMessage/delta', params: { ...ids, itemId: 'answer', delta } });
    append('A short reply.');
    await page.getByText('A short reply.', { exact: true }).waitFor();
    assert.ok(Math.abs(await promptTop() - first) <= 2, 'The first lines leave the prompt in place');
    append('\n\n' + 'Longer paragraph.\n\n'.repeat(50) + 'Last line.');
    await page.getByText('Last line.', { exact: true }).waitFor();
    assert.ok(await promptTop() < 0 && (await view(page)).gap <= 2, 'The last line stays visible after the reply fills the viewport');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a failed send keeps the error next to its prompt', async () => {
  const f = await fixture({ width: 900, height: 750, colorScheme: 'dark' });
  try {
    await f.open('chat-a');
    const page: Page = f.page;
    await f.composer.fill('Check the chart');
    await f.composer.press('Enter');
    await page.getByText('Check the chart', { exact: true }).waitFor();
    await page.locator('.turn[data-working]').waitFor();
    f.emit('message', { method: 'turn/completed', params: { threadId: 'chat-a',
      turn: { id: 't-new', status: 'failed', error: { message: 'Connection ended.', codexErrorInfo: 'other' } } } });
    await page.locator('.failed-turn-card').waitFor();
    const gap = await page.evaluate(() => {
      const prompt = Array.from(document.querySelectorAll('.chat-scroll .user-turn')).at(-1)!;
      return document.querySelector('.failed-turn-card')!.getBoundingClientRect().top - prompt.getBoundingClientRect().bottom;
    });
    assert.ok(gap >= 0 && gap < 80, `Error follows the prompt without a blank screen (${gap}px)`);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('PageUp/PageDown move one screen less one line; End and Ctrl+End reach the newest message (C6)', async () => {
  const chat = Array.from({ length: 30 }, (_, i) => [`k${i}`, `Key prompt ${i}`, `Key reply ${i}: ${'text that fills a line '.repeat(12)}`]);
  const f = await fixture({ width: 1100, height: 750, chat });
  try {
    await f.open('chat-a');
    const page: Page = f.page;
    await page.getByText(/Key reply 29:/).waitFor();
    await page.waitForTimeout(400);
    const line = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.chat-scroll .message') as HTMLElement).lineHeight));
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const start = await view(page);
    await page.keyboard.press('PageUp'); await page.waitForTimeout(250);
    const up = await view(page);
    assert.ok(start.top - up.top >= (start.height - line) * 0.8, `PageUp moves about a screen (${start.top} -> ${up.top}, screen ${start.height})`);
    // Turns below are already drawn, so PageDown's step is exact: the screen less one line.
    await page.keyboard.press('PageDown'); await page.waitForTimeout(250);
    const down = await view(page);
    assert.ok(Math.abs(down.top - up.top - (up.height - line)) <= 2 || down.gap <= 2, `PageDown moves a screen less a line (${up.top} -> ${down.top}, line ${line})`);
    await page.keyboard.press('PageUp'); await page.keyboard.press('PageUp'); await page.waitForTimeout(250);
    await page.keyboard.press('End'); await page.waitForTimeout(400);
    assert.ok((await view(page)).gap <= 2, 'End reaches the newest message');
    // In the message box, Home moves its caret, not the chat; Ctrl+End still reaches the end.
    await page.keyboard.press('PageUp'); await page.waitForTimeout(250);
    await f.composer.fill('caret text');
    const before = await view(page);
    await f.composer.press('Home'); await page.waitForTimeout(200);
    assert.equal((await view(page)).top, before.top, 'Home in the message box leaves the chat where it is');
    await f.composer.press('Control+End'); await page.waitForTimeout(400);
    assert.ok((await view(page)).gap <= 2, 'Ctrl+End from the message box reaches the newest message');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
