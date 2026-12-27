import type { Locator, Page } from 'playwright-core';

type Turn = [string, string, string, unknown[]?, (number | null)?];
type Options = {
  staticDir?: string | undefined;
  width?: number;
  height?: number;
  colorScheme?: string;
  showScrollbars?: boolean;
  nativeClipboard?: boolean;
  chat?: Turn[];
  routes?: Record<string, () => object>;
};
type Fixture = {
  page: Page;
  composer: Locator;
  errors: string[];
  open(id: string): Promise<void>;
  emit(event: string, data: unknown): void;
  close(): Promise<void>;
};
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture, CWD }: { fixture(options: Options): Promise<Fixture>; CWD: string } = require('./parity-fixture.cts');

const envStaticDir = process.env.ELPIS_RENDERER_OUT || undefined;

async function using(options: Options, run: (f: Fixture) => Promise<void>) {
  const f = await fixture({
    staticDir: envStaticDir,
    width: 820,
    height: 750,
    colorScheme: 'dark',
    showScrollbars: true,
    ...options,
  });
  try {
    await f.open('chat-a');
    await run(f);
    assert.deepEqual(f.errors, []);
  } finally {
    await f.close();
  }
}

test('quoted display math renders without quote markers and selected formulas copy once', async () => {
  const equation = '4a^3 + 2b^3 = c^3.';
  const reply = [
    'Given \\(x\\) and $x^3$, compare:',
    `> \\[\n> ${equation}\n> \\]`,
    '> $$\n> x > 2\n> $$',
    'Code: `\\(z\\)`.',
  ].join('\n\n');
  // The fixture waits for the last reply as plain text. Exercise the rendered math in the earlier turn.
  const chat: Turn[] = [['t1', 'Check formulas', reply], ['t2', 'Keep the quote', 'Ready']];
  await using({ chat, nativeClipboard: true }, async ({ page }) => {
    const body = page.locator('.message.agent .markdown').first();
    await body.locator('.katex').first().waitFor();
    const displays = body.locator('blockquote .katex-display');
    const sizes = await page.evaluate(() => Array.from(document.querySelectorAll('.message.agent .markdown .katex'), formula => ({
      display: Boolean(formula.closest('.katex-display')),
      text: parseFloat(getComputedStyle(formula.parentElement!).fontSize),
      math: parseFloat(getComputedStyle(formula).fontSize),
    })));
    assert.deepEqual(sizes.map(({ display }) => display), [false, false, true, true]);
    for (const { math, text } of sizes) assert.ok(Math.abs(math - (1.21 * text + 1)) < 0.02, 'math is one pixel above its usual scale');
    assert.deepEqual(await displays.locator('math annotation').allTextContents(), [equation, 'x > 2']);
    assert.doesNotMatch(await displays.first().locator('.katex-html').innerText(), />/);
    assert.match(await displays.last().locator('.katex-html').innerText(), />/);
    assert.equal(await body.locator('code').innerText(), '\\(z\\)');
    await body.selectText();
    await page.keyboard.press('ControlOrMeta+c');
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(copied.replace(/\s+/g, ' ').trim(),
      `Given $x$ and $x^3$, compare: $$${equation}$$ $$x > 2$$ Code: \\(z\\).`);
  });
});

test('inline and display boxes surround the entire formula in a reply', async () => {
  const reply = 'Inline \\(\\boxed{a=3}\\).\n\n\\[\n\\boxed{\\frac{du}{dt}=2t+1}\n\\]';
  const chat: Turn[] = [['t1', 'Show boxed answers', reply], ['t2', 'Continue', 'Ready']];
  await using({ chat }, async ({ page }) => {
    const formulas = page.locator('.message.agent .markdown .katex-html');
    await formulas.nth(1).waitFor();
    await page.evaluate(async () => { await document.fonts.ready; });
    const boxes = await formulas.evaluateAll(nodes => nodes.map(node => {
      const frame = node.querySelector('.fbox')!.getBoundingClientRect();
      const content = node.querySelector('.boxpad')!.getBoundingClientRect();
      return { width: content.width, left: content.left - frame.left, right: frame.right - content.right };
    }));
    assert.equal(boxes.length, 2);
    for (const { width, left, right } of boxes) {
      assert.ok(width > 0 && left >= -0.5 && right >= -0.5, 'the border must span the padded equation');
    }
  });
});

test('streamed and saved formulas render beside emoji, currency and literal code', async () => {
  const prefix = '🧮 $5 each. مقدار \\(1/x';
  const suffix = '\\) and \\(2 x + 1\\).\n\n~~~tex\n\\(z\\) $5\n~~~';
  const reply = prefix + suffix;
  const chat: Turn[] = [['t1', 'Saved example', reply], ['t2', 'Continue', 'Ready']];
  await using({ chat }, async ({ page, open, emit }) => {
    const verify = async (body: Locator) => {
      await body.locator('.katex-html').nth(1).waitFor();
      assert.deepEqual(await body.locator('math annotation').allTextContents(), ['1/x', '2 x + 1']);
      assert.match(await body.innerText(), /🧮 \$5 each/);
      assert.equal((await body.locator('code').innerText()).trim(), '\\(z\\) $5');
    };
    const messages = page.locator('.message.agent .markdown');
    await open('chat-b');
    await open('chat-a');
    await verify(messages.first());
    const send = (method: string, value: object) =>
      emit('message', { method, params: { threadId: 'chat-a', turnId: 'live', ...value } });
    send('turn/started', { turn: { id: 'live' } });
    const item = { type: 'agentMessage', id: 'answer', text: prefix, status: 'inProgress' };
    send('item/started', { item });
    const live = messages.nth(2);
    await live.getByText(/1\/x/).waitFor();
    assert.equal(await live.locator('.katex').count(), 0);
    send('item/agentMessage/delta', { itemId: item.id, delta: suffix });
    await live.locator('code').filter({ hasText: '$5' }).waitFor();
    await verify(live);
    send('item/completed', { item: { ...item, text: reply + '\n\nFinished', status: 'completed' } });
    await live.getByText('Finished', { exact: true }).waitFor();
    await verify(live);
  });
});

test('streamed display delimiters preserve inline math and surrounding prose through completion', async () => {
  await using({ chat: [['t1', 'Find the area', 'Ready']] }, async ({ page, emit }) => {
    const send = (method: string, value: object) =>
      emit('message', { method, params: { threadId: 'chat-a', turnId: 'live', ...value } });
    const live = page.locator('.message.agent .markdown').nth(1);
    const item = { type: 'agentMessage', id: 'area', text: 'For radius \\(r\\), the area is\n\n\\', status: 'inProgress' };
    send('turn/started', { turn: { id: 'live' } });
    send('item/started', { item });
    await live.locator('.katex-html').waitFor();
    const check = async (formulas: string[]) => {
      assert.match(await live.innerText(), /the area is/);
      assert.deepEqual(await live.locator('math annotation').allTextContents(), formulas);
      assert.equal(await live.locator('.katex-error').count(), 0);
    };
    await check(['r']);
    const partial = '[A = \\pi r^2\\';
    send('item/agentMessage/delta', { itemId: item.id, delta: partial });
    await live.getByText('A =').waitFor();
    await check(['r']);
    const close = ']\n\nDoubling the radius';
    send('item/agentMessage/delta', { itemId: item.id, delta: close });
    const display = live.locator('.katex-display .katex-html');
    await display.waitFor();
    await check(['r', 'A = \\pi r^2']);
    const rest = ' multiplies the area by \\(4\\).';
    send('item/agentMessage/delta', { itemId: item.id, delta: rest });
    await live.locator('.katex-html').nth(2).waitFor();
    await check(['r', 'A = \\pi r^2', '4']);
    const text = item.text + partial + close + rest + ' That is the scaling law.';
    send('item/completed', { item: { ...item, text, status: 'completed' } });
    await live.getByText(/That is the scaling law/).waitFor();
    await check(['r', 'A = \\pi r^2', '4']);
    assert.match(await live.innerText(), /Doubling the radius multiplies the area by/);
    assert.equal(await display.isVisible(), true);
  });
});

test('wide display KaTeX stays contained and never scrolls .chat-scroll sideways', async () => {
  const rtlQuote = '> آرش، کاورلتر JISA و جدول مقایسه رو اصلاح کردم و فایل‌ها رو برات می‌فرستم.';
  const longMath =
    '$$\\mathcal{L}_{\\text{total}}(\\theta) = \\sum_{i=1}^{N} \\left(' +
    '\\alpha_i \\cdot \\text{CrossEntropy}(y_i, \\hat{y}_i) + ' +
    '\\beta_i \\cdot \\text{KL}(q_\\phi(z|x_i) \\| p(z)) + ' +
    '\\gamma_i \\cdot \\|\\nabla_x f_\\theta(x_i)\\|_2^2\\right)$$';
  const filler = Array.from({ length: 8 }, (_, i) => `Paragraph ${i + 1} with normal prose.`).join('\n\n');
  const chat: Turn[] = [
    ['t1', 'Check equation layout', `${rtlQuote}\n\n${longMath}\n\n${filler}`],
    ['t2', 'Final status?', 'Done.'],
  ];
  await using({ chat }, async ({ page }) => {
    const katex = page.locator('.markdown .katex-display').first();
    await katex.waitFor();
    const box = await page.locator('.chat-scroll').boundingBox();
    assert.ok(box, 'chat-scroll bounding box');
    const before = await page.evaluate(() => {
      const scroller = document.querySelector('.chat-scroll') as HTMLElement;
      const content = document.querySelector('.chat-content') as HTMLElement;
      const kd = document.querySelector('.markdown .katex-display') as HTMLElement;
      const para = document.querySelector('.markdown p') as HTMLElement;
      const sc = getComputedStyle(scroller);
      const kdc = getComputedStyle(kd);
      return {
        overflowX: sc.overflowX,
        overflowY: sc.overflowY,
        sw: scroller.scrollWidth,
        cw: scroller.clientWidth,
        kdW: kd.clientWidth,
        kdSw: kd.scrollWidth,
        kdOverflowX: kdc.overflowX,
        contentW: content.clientWidth,
        paraLeft: para.getBoundingClientRect().left,
      };
    });
    assert.equal(before.overflowX, 'hidden');
    assert.equal(before.overflowY, 'auto');
    assert.ok(before.sw <= before.cw + 1, `chat-scroll overflows: ${before.sw} > ${before.cw}`);
    assert.ok(before.kdW <= before.contentW + 1, `katex-display widens chat-content: ${before.kdW} > ${before.contentW}`);
    assert.ok(before.kdSw > before.kdW, `expected display math to require local scroll: ${before.kdSw} <= ${before.kdW}`);
    assert.equal(before.kdOverflowX, 'auto');

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(180, 0);
    await page.waitForTimeout(150);
    const after = await page.evaluate(() => {
      const scroller = document.querySelector('.chat-scroll') as HTMLElement;
      scroller.scrollLeft = 200;
      const para = document.querySelector('.markdown p') as HTMLElement;
      return { scrollLeft: scroller.scrollLeft, paraLeft: para.getBoundingClientRect().left };
    });
    assert.equal(after.scrollLeft, 0, 'chat-scroll must not scroll horizontally');
    assert.ok(Math.abs(after.paraLeft - before.paraLeft) <= 1, 'message left edge shifted horizontally');
  });
});

test('long unspaced tokens inside plan, reasoning, and context-event wrap without overflowing', async () => {
  const longToken = `token_${'x'.repeat(180)}`;
  const chat: Turn[] = [
    [
      't1',
      'Inspect non-message blocks',
      'Summary ready.',
      [
        { id: 'r1', type: 'reasoning', summary: [longToken] },
        { id: 'p1', type: 'plan', text: longToken },
        { id: 'n1', type: 'routerNote', text: longToken },
      ],
    ],
    ['t2', 'Final status?', 'Done.'],
  ];
  await using({ chat }, async ({ page }) => {
    await page.locator('.plan-card').waitFor();
    const workedFor = page.locator('.worked-for > summary');
    // Reasoning mounts lazily inside Worked for, while the note after the plan is already there.
    // Counting groups during that transition can click the first group and miss the other.
    await workedFor.click();
    await page.locator('.worked-for .activity-group > summary').click();
    await page.locator('.activity-group:not(.worked-for *) > summary').click();
    await page.locator('.step-card').first().waitFor();
    await page.locator('.context-event').first().waitFor();
    const metrics = await page.evaluate(() => {
      const scroller = document.querySelector('.chat-scroll') as HTMLElement;
      const sr = scroller.getBoundingClientRect();
      const blocks = ['.plan-card', '.step-card', '.context-event'].map(selector => {
        const el = document.querySelector(selector) as HTMLElement | null;
        return el ? { selector, right: el.getBoundingClientRect().right, srRight: sr.right } : null;
      });
      return { sw: scroller.scrollWidth, cw: scroller.clientWidth, blocks };
    });
    assert.ok(metrics.sw <= metrics.cw + 1, `chat-scroll overflows with unspaced URLs: ${metrics.sw} > ${metrics.cw}`);
    for (const block of metrics.blocks) {
      assert.ok(block, 'expected block to be rendered');
      assert.ok(block.right <= block.srRight + 1, `${block.selector} overflows right: ${block.right} > ${block.srRight}`);
    }
  });
});

test('wide tables, long code, long model names, side chat, and scrollbar corner stay contained', async () => {
  const wideTable =
    '| Col1 | Col2 | Col3 | Col4 | Col5 | Col6 | Col7 | Col8 |\n' +
    '|---|---|---|---|---|---|---|---|\n' +
    '| alpha_v | beta_v | gamma_v | delta_v | epsilon_v | zeta_v | eta_v | theta_v |';
  const wideCode = `\`\`\`ts\nconst line = "${'sample-word-'.repeat(16)}";\n\`\`\``;
  const filler = Array.from({ length: 12 }, (_, i) => `Filler line ${i + 1}`).join('\n\n');
  const longModel = 'claude-opus-4-6-very-long-model-identifier-with-extra-suffix-20261129-release';
  await using(
    {
      chat: [['t2', 'Done?', 'Done.']],
      routes: {
        '/api/threads/chat-a': () => ({
          thread: { id: 'chat-a', name: 'Overflow check', cwd: CWD, status: { type: 'idle' } },
          nextCursor: null,
          data: [
            { turnId: 't2', item: { id: 'a-t2', type: 'agentMessage', text: 'Done.' } },
            { turnId: 't2', item: { id: 'u-t2', type: 'userMessage', content: [{ type: 'text', text: 'Done?' }] } },
            {
              turnId: 't1',
              model: longModel,
              item: { id: 'a-t1', type: 'agentMessage', text: `${wideTable}\n\n${wideCode}\n\n${filler}` },
            },
            { turnId: 't1', item: { id: 'u-t1', type: 'userMessage', content: [{ type: 'text', text: 'Show wide' }] } },
          ],
        }),
      },
    },
    async ({ page, composer }) => {
      await page.locator('.markdown-table').waitFor();
      await page.locator('.message-model').waitFor();
      await composer.click();
      await page.keyboard.press('Control+;');
      await page.locator('.side-chat-content').waitFor();
      const metrics = await page.evaluate(() => {
        const scroller = document.querySelector('.chat-scroll') as HTMLElement;
        const content = document.querySelector('.chat-content') as HTMLElement;
        const tableWrap = document.querySelector('.markdown-table') as HTMLElement;
        const pre = document.querySelector('.markdown pre') as HTMLElement;
        const actions = document.querySelector('.message-actions') as HTMLElement;
        const sideChatContent = document.querySelector('.side-chat-content') as HTMLElement | null;
        const sr = scroller.getBoundingClientRect();
        const cornerBg = getComputedStyle(scroller, '::-webkit-scrollbar-corner').backgroundColor;
        return {
          sw: scroller.scrollWidth,
          cw: scroller.clientWidth,
          contentW: content.clientWidth,
          tableW: tableWrap.clientWidth,
          tableSw: tableWrap.scrollWidth,
          preW: pre.clientWidth,
          preSw: pre.scrollWidth,
          actionsRight: actions.getBoundingClientRect().right,
          srRight: sr.right,
          cornerBg,
          sideChatOverflowX: sideChatContent ? getComputedStyle(sideChatContent).overflowX : null,
        };
      });
      assert.ok(metrics.sw <= metrics.cw + 1, `chat-scroll overflows: ${metrics.sw} > ${metrics.cw}`);
      assert.ok(metrics.tableW <= metrics.contentW + 1, `table wrapper widened: ${metrics.tableW} > ${metrics.contentW}`);
      assert.ok(metrics.tableSw > metrics.tableW, `expected wide table to scroll locally: ${metrics.tableSw} <= ${metrics.tableW}`);
      assert.ok(metrics.preW <= metrics.contentW + 1, `code block widened: ${metrics.preW} > ${metrics.contentW}`);
      assert.ok(metrics.preSw > metrics.preW, `expected wide code to scroll locally: ${metrics.preSw} <= ${metrics.preW}`);
      assert.ok(metrics.actionsRight <= metrics.srRight + 1, `message-actions overflows: ${metrics.actionsRight} > ${metrics.srRight}`);
      assert.equal(metrics.cornerBg, 'rgba(0, 0, 0, 0)', `expected transparent scrollbar corner, got ${metrics.cornerBg}`);
      assert.equal(metrics.sideChatOverflowX, 'hidden', 'side-chat-content should hide horizontal overflow');
    },
  );
});
