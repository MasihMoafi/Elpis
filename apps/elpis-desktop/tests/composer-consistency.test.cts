const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');

test('the draft has space above and beside its first line, including inline math', async () => {
  const f = await fixture();
  try {
    await f.open('chat-a');
    for (const text of [
      '', 'A short thought', 'First line\nSecond line', 'A longer thought that wraps. '.repeat(12),
      'I reached n**2 and sqrt2', 'خط اول\nSecond line\nThird line',
    ]) {
      await f.composer.fill(text);
      if (text.includes('sqrt')) await f.page.locator('.composer .draft-ink .katex').first().waitFor();
      const { gaps, lines, toolbarGap, added, target } = await f.page.locator('.composer').evaluate((form: HTMLElement) => {
        const field = form.querySelector<HTMLElement>('.draft-ink') ?? form.querySelector('textarea')!;
        const box = form.getBoundingClientRect(), ink = field.getBoundingClientRect(), style = getComputedStyle(field);
        const gaps = [ink.left - box.left + parseFloat(style.paddingLeft), box.right - ink.right + parseFloat(style.paddingRight),
          ink.top - box.top + parseFloat(style.paddingTop)].map(Math.round);
        const toolbar = form.querySelector<HTMLElement>('.composer-controls')!;
        const toolbarGap = toolbar.getBoundingClientRect().top - field.parentElement!.getBoundingClientRect().bottom;
        const input = form.querySelector('textarea')!;
        const rect = input.getBoundingClientRect();
        const target = document.elementFromPoint(rect.left + 20, rect.bottom - 4) === input;
        const lines = Math.floor((ink.height - parseFloat(style.paddingBottom)) / parseFloat(style.lineHeight) + 0.01);
        // Compare both rectangles to the preceding installed field, including its bottom padding.
        form.style.setProperty('--draft-min', 'calc(2lh + 20px)');
        const added = [box.height - form.getBoundingClientRect().height, rect.height - input.getBoundingClientRect().height];
        form.style.removeProperty('--draft-min');
        return { gaps, lines, toolbarGap, added, target };
      });
      assert.deepEqual(gaps, [22, 22, 20]);
      if (lines === 2) assert.deepEqual(added, [-8, -8], 'short drafts keep two lines in eight fewer pixels');
      assert.ok(target, 'the extra space belongs to the text input');
      assert.equal(Math.round(toolbarGap), 12, 'the toolbar keeps its original gap');
      if (text.endsWith('Third line')) assert.equal(lines, 3);
      else if (text.length < 45) assert.equal(lines, 2, 'empty, short and inline drafts reserve two lines');
      else assert.ok(lines > 2, 'wrapped text grows past the minimum');
    }
  } finally { await f.close(); }
});

test('composer keeps native typing and selection-replacement undo groups', async () => {
  const f = await fixture();
  try {
    await f.open('chat-a');
    await f.composer.fill('Base');
    await f.composer.press('End');
    await f.composer.pressSequentially(' abcdef', { delay: 30 });
    await f.composer.press('Control+z');
    assert.equal(await f.composer.inputValue(), 'Base');
    await f.composer.press('Control+Shift+z');
    assert.equal(await f.composer.inputValue(), 'Base abcdef');

    await f.composer.fill('one two three');
    await f.composer.evaluate((box: HTMLTextAreaElement) => box.setSelectionRange(4, 7));
    await f.composer.pressSequentially('TWO', { delay: 30 });
    assert.equal(await f.composer.inputValue(), 'one TWO three');
    await f.composer.press('Control+z');
    assert.equal(await f.composer.inputValue(), 'one two three');
    await f.composer.press('Control+Shift+z');
    assert.equal(await f.composer.inputValue(), 'one TWO three');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('composer isolates undo by draft owner even when two chats have identical drafts', async () => {
  const f = await fixture();
  try {
    await f.open('chat-a');
    await f.composer.fill('Private earlier text');
    await f.composer.press('Control+a');
    await f.composer.pressSequentially('Shared draft', { delay: 20 });
    await f.open('chat-b');
    await f.composer.fill('Shared draft');
    await f.open('chat-a');
    assert.equal(await f.composer.inputValue(), 'Shared draft');
    await f.composer.press('Control+z');
    assert.equal(await f.composer.inputValue(), 'Shared draft');
    await f.open('chat-b');
    await f.composer.press('Control+z');
    assert.equal(await f.composer.inputValue(), 'Shared draft');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});



// A wrapped draft grows until its input ceiling; width changes must not clip it or add an early scrollbar.
async function waitForDraftFit(page: { evaluate<T>(fn: () => T): Promise<T>; waitForFunction(fn: () => boolean): Promise<unknown> }) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.waitForFunction(() => {
    const input = document.querySelector<HTMLTextAreaElement>('.composer textarea');
    if (!input) return false;
    const style = getComputedStyle(input);
    return input.scrollHeight <= input.clientHeight + 1 || (input.clientHeight >= parseFloat(style.maxHeight) - 1 && style.overflowY === 'auto');
  });
}

test('composer fits multiline text and wrapping, then scrolls at its height limit without losing selection', async () => {
  const f = await fixture({ width: 1100, height: 700 });
  try {
    await f.open('chat-a');
    await f.composer.fill('First line\nSecond line\nThird line');
    await waitForDraftFit(f.page);
    const multiline = await f.composer.evaluate((input: HTMLTextAreaElement) => ({ height: input.clientHeight, overflow: getComputedStyle(input).overflowY }));
    assert.ok(multiline.height > 44 && multiline.height < 248);
    assert.equal(multiline.overflow, 'hidden');

    const draft = 'A message that wraps when the composer becomes narrower. '.repeat(5);
    await f.composer.fill(draft);
    await f.composer.evaluate((input: HTMLTextAreaElement) => input.setSelectionRange(4, 17));
    const before = await f.composer.evaluate((input: HTMLTextAreaElement) => input.clientHeight);
    await f.page.locator('.composer').evaluate((element: HTMLElement) => { element.style.width = '320px'; });
    await waitForDraftFit(f.page);
    const wrapped = await f.composer.evaluate((input: HTMLTextAreaElement) => ({
      height: input.clientHeight, start: input.selectionStart, end: input.selectionEnd,
      value: input.value, overflow: getComputedStyle(input).overflowY,
    }));
    assert.ok(wrapped.height > before && wrapped.height < 248);
    assert.equal(wrapped.overflow, 'hidden');
    assert.deepEqual([wrapped.start, wrapped.end, wrapped.value], [4, 17, draft]);

    // Check an exact scroll offset with one visual row per line at both widths.
    // Wrapped text changes the offset of the same visible line.
    await f.composer.fill('Another line of the draft.\n'.repeat(50));
    await waitForDraftFit(f.page);
    const capped = await f.composer.evaluate((input: HTMLTextAreaElement) => {
      input.scrollTop = input.scrollHeight;
      return { height: input.clientHeight, scrollHeight: input.scrollHeight, scrollTop: input.scrollTop, overflow: getComputedStyle(input).overflowY };
    });
    assert.ok(capped.height >= 251 && capped.height <= 252);
    assert.equal(capped.overflow, 'auto');
    assert.ok(capped.scrollHeight > capped.height && capped.scrollTop > 0);
    await f.composer.evaluate((input: HTMLTextAreaElement) => { input.setSelectionRange(10, 10); input.scrollTop = 100; });
    await f.page.locator('.composer').evaluate((element: HTMLElement) => { element.style.width = '300px'; });
    await waitForDraftFit(f.page);
    const afterResize = await f.composer.evaluate((input: HTMLTextAreaElement) => ({
      scrollTop: input.scrollTop, scrollHeight: input.scrollHeight, caret: input.selectionStart,
    }));
    assert.deepEqual(afterResize, { scrollTop: 100, scrollHeight: capped.scrollHeight, caret: 10 });
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('New chat joins the project bar to the frame and keeps its hide control aligned', async () => {
  const f = await fixture({ storage: { 'elpis-preferences-v1': JSON.stringify({ cornerStyle: 'rounded' }) } });
  try {
    await f.open('chat-a');
    await f.page.locator('.nav-list').getByRole('button', { name: 'New chat', exact: true }).click();
    const tray = f.page.locator('.composer-tray');
    await tray.waitFor();
    await f.composer.fill('Draft · پیش نویس');
    for (const width of [1150, 720, 390, 320, 1150]) {
      await f.page.setViewportSize({ width, height: 700 });
      await waitForDraftFit(f.page);
      const shape = await tray.evaluate((bar: HTMLElement) => {
        const editor = document.querySelector('.composer')!;
        const frame = editor.parentElement!;
        const top = bar.getBoundingClientRect(), outside = frame.getBoundingClientRect();
        const edge = getComputedStyle(bar), box = getComputedStyle(editor);
        return {
          aligned: Math.abs(top.bottom - outside.top) < 0.5 && Math.abs(top.left - outside.left) < 0.5 &&
            Math.abs(top.right - outside.right) < 0.5,
          joined: edge.backgroundColor === getComputedStyle(frame).backgroundColor &&
            getComputedStyle(bar, '::before').content === 'none',
          rounded: parseFloat(edge.borderTopLeftRadius) > 0 && parseFloat(box.borderTopLeftRadius) > 0 &&
            box.borderTopLeftRadius === box.borderBottomRightRadius,
        };
      });
      assert.deepEqual(shape, { aligned: true, joined: true, rounded: true });
      const alignment = await tray.evaluate((bar: HTMLElement) => {
        const centre = (element: Element) => {
          const rect = element.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        };
        const toggle = document.querySelector('.composer-toggle'), composer = document.querySelector('.composer'),
          environment = bar.querySelector('[data-composer-control="environment"]'), project = bar.querySelector('[data-composer-control="project"]');
        if (!toggle || !composer || !environment || !project) throw Error('Missing composer control');
        const edge = Math.max(environment.getBoundingClientRect().right, project.getBoundingClientRect().right);
        return { toggle: centre(toggle), environment: centre(environment), project: centre(project), composer: centre(composer),
          clearance: toggle.getBoundingClientRect().left - edge };
      });
      assert.ok(alignment.clearance >= 3.5, `Project controls clear the collapse button at ${width}px`);
      assert.ok(Math.abs(alignment.toggle.y - alignment.environment.y) < 0.6,
        `Hide chat box shares Local's centre line: ${JSON.stringify(alignment)}`);
      assert.ok(Math.abs(alignment.toggle.y - alignment.project.y) < 0.6,
        `Hide chat box shares the project chip's centre line: ${JSON.stringify(alignment)}`);
      assert.ok(Math.abs(alignment.toggle.x - alignment.composer.x) < 0.6,
        `Hide chat box stays horizontally centred: ${JSON.stringify(alignment)}`);
    }
    const choose = tray.getByRole('button', { name: 'Choose project' });
    assert.match(await choose.innerText(), /Work in a project/, 'the project label returns when space is available');
    await f.page.getByRole('button', { name: 'Hide chat box', exact: true }).click();
    assert.equal(await f.composer.isVisible(), false);
    const folded = await f.page.locator('.composer').evaluate((form: HTMLElement) => {
      const strip = form.getBoundingClientRect(), toggle = form.querySelector('.composer-toggle')!.getBoundingClientRect();
      return { strip: (strip.top + strip.bottom) / 2, toggle: (toggle.top + toggle.bottom) / 2 };
    });
    assert.ok(Math.abs(folded.toggle - folded.strip) < 0.6, `folded Hide chat box stays centred: ${JSON.stringify(folded)}`);
    await f.page.getByRole('button', { name: 'Show chat box', exact: true }).press('Enter');
    await f.composer.and(f.page.locator(':focus')).waitFor();
    assert.equal(await f.composer.inputValue(), 'Draft · پیش نویس');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

for (const cornerStyle of ['rounded', 'cut', 'sharp']) test(`composer and footer framing with ${cornerStyle} corners`, async (t: import('node:test').TestContext) => {
  const f = await fixture({ storage: { 'elpis-preferences-v1': JSON.stringify({ cornerStyle }) } });
  t.after(async () => { await f.close(); assert.deepEqual(f.errors, []); });
  await f.open('chat-a');
  await f.page.locator(`html[data-corners="${cornerStyle}"]`).waitFor();
  const footer = f.page.locator('.composer-meta');
  await footer.getByRole('button', { name: 'Change folder', exact: true }).waitFor();
  for (const width of cornerStyle === 'rounded' ? [1130, 390] : [1130]) {
    await f.page.setViewportSize({ width, height: 700 });
    await waitForDraftFit(f.page);
    const layout = await footer.evaluate((row: HTMLElement) => {
      const editor = document.querySelector('.composer')!;
      const input = editor.getBoundingClientRect(), bar = row.getBoundingClientRect();
      const style = getComputedStyle(row);
      const borders = [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].map(parseFloat);
      const frame = row.parentElement!;
      const outer = frame.getBoundingClientRect(), surface = getComputedStyle(frame);
      return {
        separate: bar.top > input.bottom && bar.left === input.left && bar.right === input.right && borders.every(size => size > 0),
        inset: outer.top < input.top && outer.left < input.left && outer.right > input.right,
        rounded: parseFloat(surface.borderTopLeftRadius) > 0 && parseFloat(surface.borderBottomRightRadius) > 0,
        backdrop: surface.backgroundColor !== 'rgba(0, 0, 0, 0)' && surface.backgroundColor !== getComputedStyle(editor).backgroundColor,
        joined: bar.top === input.bottom && bar.bottom <= outer.bottom && bar.left >= outer.left && bar.right <= outer.right &&
          borders.every(size => size === 0) && style.backgroundColor === 'rgba(0, 0, 0, 0)',
      };
    });
    if (cornerStyle === 'rounded') {
      assert.deepEqual(layout, { separate: false, inset: true, rounded: true, backdrop: true, joined: true }, `one continuous frame at ${width}px`);
    } else {
      assert.ok(layout.separate, 'the footer keeps its own aligned border');
    }
  }
});

// The composer's toolbar is one layout whatever the chat, provider or neighbouring pane: the model button names the model
// only (the provider never rides inside it), the permission label is the full "Approve for me" until the workspace itself
// is narrow, the box's inset follows the workspace's width (not the window's), and nothing leaves the box.
const probe = (page: { evaluate<T>(fn: () => T): Promise<T> }) => page.evaluate(() => {
  const q = (selector: string): HTMLElement => { const element = document.querySelector<HTMLElement>(selector); if (!element) throw new Error(`Missing ${selector}`); return element; }, box = (element: Element) => element.getBoundingClientRect();
  const workspace = box(q('.workspace-body')), composer = box(q('.composer')), wrap = q('.composer-wrap');
  const visible = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
  const controls = [...q('.composer-controls').querySelectorAll('button, select, [role="combobox"]')].filter(visible).map(element => ({ ...box(element).toJSON(), label: element.getAttribute('aria-label') || element.textContent }));
  return {
    shown: composer.width > 0 && composer.height > 0, toolbarWidth: q('.composer-controls').clientWidth, workspace: Math.round(workspace.width), inset: getComputedStyle(wrap).paddingLeft,
    permission: q('.composer-pill .pill-long').offsetParent ? q('.composer-pill .pill-long').textContent : q('.composer-pill .pill-short').textContent,
    model: q('.model-picker-trigger').innerText, providerLabel: !!q('.composer .model-trigger-provider') && visible(q('.composer .model-trigger-provider')),
    leaks: controls.filter(rect => rect.left < composer.left - 0.5 || rect.right > composer.right + 0.5).length,
    cut: controls.filter(rect => rect.top < composer.top - 0.5 || rect.bottom > composer.bottom + 0.5).length,
    page: document.documentElement.scrollWidth > innerWidth,
    toolbarRows: new Set(controls.map(rect => Math.round((rect.top + rect.bottom) / 2))).size,
    overlaps: controls.flatMap((a, i) => controls.slice(i + 1).filter(b => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5)).length,
    overlapPairs: controls.flatMap((a, i) => controls.slice(i + 1).filter(b => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5).map(b => [a.label, b.label, a, b])),
  };
});

for (const colorScheme of ['light']) for (const running of [false, true]) test(`composer options and context icon fit at 600, 430, 400 and 320px (${colorScheme}, ${running ? 'running' : 'idle'})`, async (t: import('node:test').TestContext) => {
  const f = await fixture({ width: 1100, height: 700, colorScheme, running, routes: {
    '/api/models': () => ({ data: [{ id: 'sol', model: 'sol', displayName: 'Sol', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }], serviceTiers: [{ id: 'priority', name: 'Fast' }] }] }),
    '/api/voice': () => ({ available: true }),
  } });
  t.after(async () => { await f.close(); assert.deepEqual(f.errors, []); });
  await f.open('chat-a');
  await f.page.getByRole('button', { name: 'Add files and more' }).click();
  await f.page.getByRole('menuitem', { name: /Plan mode/ }).click();
  await f.page.getByRole('button', { name: 'Fast mode', exact: true }).waitFor();
  await f.page.getByRole('button', { name: 'Start voice chat', exact: true }).waitFor();
  const draft = 'Keep this unfinished message while resizing the pane. I still need to add details before sending it to the agent.';
  await f.composer.fill(draft);
  for (const width of [1100, 760, 500, 390]) {
    await f.page.setViewportSize({ width, height: 700 });
    await waitForDraftFit(f.page);
    const m = await probe(f.page);
    assert.equal(m.toolbarRows, 1, `controls share a row at ${width}px`);
    assert.equal(await f.page.locator('.composer .context-ring').isVisible(), true, 'the context icon stays visible');
    assert.equal(await f.page.locator('.composer .fast-toggle').isVisible(), m.toolbarWidth > 380, 'Fast stays visible except in a genuinely tight composer');
    assert.equal(m.leaks, 0, `controls stay inside the composer at ${width}px`);
    assert.equal(m.overlaps, 0, `controls do not overlap at ${width}px: ${JSON.stringify(m.overlapPairs)}`);
  }
  await f.page.setViewportSize({ width: 1100, height: 700 });
  // 430: the mid-turn width where the end-aligned right group once spilled under the permissions pill (5 Nov).
  for (const width of [600, 430, 400, 320]) {
    await f.page.locator('.composer').evaluate((element: HTMLElement, width: number) => { element.style.width = `${width}px`; }, width);
    await waitForDraftFit(f.page);
    const floating = await probe(f.page);
    if (process.env.ELPIS_PARITY_SHOTS) await f.page.screenshot({ path: `${process.env.ELPIS_PARITY_SHOTS}/composer-${colorScheme}-${running ? 'running' : 'idle'}-${width}.png` });
    assert.equal(floating.toolbarRows, 1, `controls fit the ${width}px composer without hiding context`);
    const context = f.page.locator('.composer .context-ring');
    assert.equal(await context.count(), 1); assert.equal(await context.isVisible(), true);
    assert.equal(await f.page.locator('.composer .fast-toggle').isVisible(), floating.toolbarWidth > 380, 'Fast remains on the toolbar when there is room');
    const contextBox = await context.boundingBox(); assert.ok(contextBox.width >= 28 && contextBox.height >= 28, 'the icon keeps its 28px target');
    await context.click();
    await f.page.getByRole('dialog', { name: 'Context window usage', exact: true }).waitFor();
    await f.page.keyboard.press('Escape');
    assert.equal(floating.leaks, 0, 'floating controls stay inside the composer');
    assert.equal(floating.overlaps, 0, `floating controls do not overlap at ${width}px: ${JSON.stringify(floating.overlapPairs)}`);
    assert.equal(await f.composer.inputValue(), draft);
    assert.equal(await f.page.getByRole('combobox', { name: 'Reasoning effort', exact: true }).isVisible(), true, 'thinking/effort stays visible at every composer width');
    assert.equal(await f.page.getByRole('button', { name: running ? 'Send follow-up' : 'Send message', exact: true }).isVisible(), true);
    if (running) assert.equal(await f.page.getByRole('button', { name: 'Stop response', exact: true }).isVisible(), true);
    await f.page.getByRole('button', { name: 'Add files and more', exact: true }).click();
    await f.page.getByRole('menuitem', { name: /Fast mode/ }).waitFor();
    assert.equal(await f.page.getByRole('menuitemradio', { name: 'high', exact: true }).count(), 0, 'effort remains a primary control instead of a duplicate in Plus');
    await f.page.keyboard.press('Escape');
  }
  });

test('showing Fast from the right-click menu keeps a running chat’s confirmed speed even when speed changes are unavailable', async (t: import('node:test').TestContext) => {
  const f = await fixture({ width: 1200, height: 800, running: true, colorScheme: 'dark',
    storage: { 'elpis-preferences-v1': JSON.stringify({ hiddenComposerControls: 'fast,voice' }) },
    threads: [{ id: 'chat-a', name: 'Fix the parser', preview: 'Fix the parser', cwd: '/tmp/chat',
      model: 'sol', modelProvider: 'openai', serviceTier: 'priority', status: { type: 'active' },
      desktopAccess: { writable: true, mode: 'direct' } }],
  });
  t.after(f.close);
  const { page, composer } = f;
  await f.open('chat-a');
  await page.getByRole('button', { name: 'Stop response', exact: true }).waitFor();
  await composer.fill('Keep this draft — ادامه بده');
  const add = page.getByRole('button', { name: 'Add files and more', exact: true });
  const fast = page.getByRole('button', { name: 'Fast mode', exact: true });
  assert.equal(await fast.count(), 0);
  await add.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Chat controls', exact: true });
  await menu.getByText('Show buttons in chat', { exact: true }).waitFor();
  await menu.getByRole('menuitemcheckbox', { name: 'Fast mode', checked: false, exact: true }).click();
  await menu.getByRole('menuitemcheckbox', { name: 'Voice chat', checked: false, exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await fast.hover();
  assert.equal(await fast.isDisabled(), true);
  assert.equal(await fast.getAttribute('aria-pressed'), 'true');
  await page.getByRole('tooltip').filter({ hasText: 'Fast is on. No speed options were listed for this connection.' }).waitFor();
  assert.equal(await fast.evaluate((button: HTMLElement) => getComputedStyle(button).opacity), '1');
  assert.equal(await composer.inputValue(), 'Keep this draft — ادامه بده');
  assert.deepEqual(f.posts.filter(({ path }: { path: string }) => /\/(service-tier|turns|steer|settings)$/.test(path)), []);
  assert.deepEqual(f.errors, []);
});

test('choosing the current speed again sends no request, including after switching to Fast', async (t: import('node:test').TestContext) => {
  const f = await fixture({ routes: {
    '/api/models': () => ({ data: [{ id: 'sol', model: 'sol', displayName: 'Sol',
      serviceTiers: [{ id: 'priority', name: 'Fast' }, { id: 'ultrafast', name: 'Ultrafast' }] }] }),
    '/api/threads/chat-a/service-tier': () => ({ serviceTier: 'fast' }),
  } });
  t.after(f.close);
  await f.open('chat-a');
  const fast = f.page.getByRole('button', { name: 'Fast mode', exact: true });
  const speedChanges = () => f.posts.filter(({ path }: { path: string }) => path.endsWith('/service-tier'));
  await fast.click();
  await f.page.getByRole('menuitem', { name: /Standard/ }).click();
  assert.deepEqual(speedChanges(), []);
  await fast.click();
  await f.page.getByRole('menuitem', { name: 'Fast', exact: true }).click();
  await f.page.getByRole('button', { name: 'Fast mode', exact: true, pressed: true }).waitFor();
  await fast.click();
  await f.page.getByRole('menuitem', { name: 'Fast', exact: true }).click();
  assert.deepEqual(speedChanges(), [{ path: '/api/threads/chat-a/service-tier', body: { serviceTier: 'priority' } }]);
  assert.deepEqual(f.errors, []);
});

test('Fast stays on screen, switched off with its reason, when the chat model offers no Fast tier', async (t: import('node:test').TestContext) => {
  const f = await fixture({ width: 1100, height: 700, colorScheme: 'light', routes: {
    '/api/models': () => ({ data: [{ id: 'sol', model: 'sol', displayName: 'Sol', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }], serviceTiers: [] }], nextCursor: null }),
    '/api/voice': () => ({ available: true }),
  } });
  t.after(async () => { await f.close(); assert.deepEqual(f.errors, []); });
  await f.open('chat-a');
  const fast = f.page.getByRole('button', { name: 'Fast mode', exact: true });
  await fast.waitFor();
  assert.equal(await fast.isDisabled(), true, 'a model without a Fast tier cannot switch Fast on');
  assert.equal(await fast.getAttribute('aria-pressed'), 'false');
  await fast.hover();
  await f.page.getByRole('tooltip').filter({ hasText: 'Fast is off. No speed options were listed for this connection.' }).waitFor();
  await f.page.locator('.composer').evaluate((element: HTMLElement) => { element.style.width = '520px'; });
  await fast.waitFor({ state: 'hidden' });
  await f.page.getByRole('button', { name: 'Add files and more' }).click();
  const item = f.page.getByRole('menuitem', { name: /Fast mode/ });
  await item.waitFor();
  assert.match(await item.innerText(), /No speed options were listed for this connection/);
});

// Matilda's error stays in her own place (1 Nov): it sat fixed at the bottom right, over the Send button. Positive: the
// alert shows; negative: it touches neither the composer nor Send, in both themes and a narrow window.

test('Astra Fast switches on and off after refreshing the ChatGPT catalog without resending the draft', async (t: import('node:test').TestContext) => {
  const { toModel } = await import('../bridge/subscription-models.mts');
  const model = 'gpt-6.3-astra';
  const tiers = [{ id: 'priority', name: 'Fast', description: '2x speed, increased usage' }];
  const profile = { slug: model, visibility: 'list', display_name: 'GPT-6.3-Astra', service_tiers: tiers, additional_speed_tiers: ['fast'] };
  const f = await fixture({ width: 1376, height: 776, deviceScaleFactor: 1.8,
    storage: { 'elpis-preferences-v1': JSON.stringify({ interfaceFont: 'serif', interfaceSize: 's', selectedPalette: 'palette-teal' }) },
    threads: [{ id: 'chat-a', name: 'Fix the parser', preview: 'Fix the parser', cwd: '/tmp/chat',
      model, modelProvider: 'openai', serviceTier: 'default', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } }],
    routes: {
      '/api/settings': () => ({
        version: 'v1', main: { provider: 'openai', model }, providers: [], options: {},
        background: {}, smartPrune: { explicitOverride: {} }, memory: {}, write: { available: true },
      }),
      '/api/models': (_: unknown, url: URL) => ({ data: [url.searchParams.get('provider') === 'openai'
        ? toModel(profile) : { model, id: model, displayName: 'Astra', serviceTiers: tiers }] }),
      '/api/threads/chat-a/service-tier': ({enabled}: {enabled: boolean}) => ({serviceTier: enabled ? 'priority' : 'default'}),
    },
  });
  t.after(f.close);
  const page: import('playwright-core').Page = f.page;
  await f.open('chat-a');
  await f.composer.fill('Keep this draft');
  const fast = page.getByRole('button', { name: 'Fast mode', exact: true });
  await page.getByRole('combobox', { name: 'Model', exact: true }).click();
  await page.getByRole('option').filter({ hasText: 'GPT-6.3-Astra' }).first().waitFor();
  await page.keyboard.press('Escape');
  await fast.hover();
  await require('./controls.cts').captureReview(page, 'astra-standard');
  assert.equal(await fast.isEnabled(), true);
  await fast.click();
  await page.getByRole('button', { name: 'Fast mode', exact: true, pressed: true }).waitFor();
  await require('./controls.cts').captureReview(page, 'astra-fast');
  await fast.click();
  await page.getByRole('button', { name: 'Fast mode', exact: true, pressed: false }).waitFor();
  assert.equal(await f.composer.inputValue(), 'Keep this draft');
  assert.deepEqual(f.posts.filter(({path}: {path: string}) => /\/(service-tier|turns|steer|settings)$/.test(path)), [
    {path:'/api/threads/chat-a/service-tier', body:{enabled:true}},
    {path:'/api/threads/chat-a/service-tier', body:{enabled:false}},
  ]);
  assert.deepEqual(f.errors, []);
});
