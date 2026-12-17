import type { LoveSpotFixture, LoveSpotOptions, SceneElement, Turn } from './love-spot-test-types.mts';
// Love Spot's board is where Matilda answers (Masih, 23 Oct: "I want to type in the draw board, or draw something. and I EXPECT a reply from Matilda."):
// what reaches her, where her reply lands, and the board's own microphone. Her face, her painting and who she is: tests/matilda.test.cts.
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { loveSpotFixture }: { loveSpotFixture(options?: LoveSpotOptions): Promise<LoveSpotFixture> } = require('./love-spot-fixture.cts');


// Her reply no longer zooms the board (5 Nov), so a second note goes to its own empty spot, not onto the first.
async function note(f: LoveSpotFixture, text: string, { x = 450, y = 300 } = {}) {
  const bounds = await f.page.locator('.excalidraw').boundingBox(); assert.ok(bounds);
  await f.page.mouse.click(bounds.x + x, bounds.y + y); await f.page.keyboard.press('t');
  await f.page.mouse.click(bounds.x + x, bounds.y + y); await f.page.keyboard.type(text); await f.page.keyboard.press('Escape');
  return f.waitFor(s => s.elements.some(e => e.text === text), 'typed note was not saved');
}

const turn = (fixture: LoveSpotFixture, index: number): Turn => { const value = fixture.turns[index]; assert.ok(value); return value; };
const attachmentText = (value: Turn, type: 'text' | 'image') => { const item = value.attachments.find(part => part.type === type); assert.ok(item); const text = type === 'text' ? item.text : item.dataUrl; assert.ok(text); return text; };
const box = (element: SceneElement) => { const { x, y, width, height } = element; assert.ok(x !== undefined && y !== undefined && width !== undefined && height !== undefined); return { x, y, width, height }; };
const clear = (first: SceneElement, second: SceneElement) => { const a = box(first), b = box(second); return a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y; };
const unit = (e: SceneElement) => e.groupIds?.at(-1) ?? e.id;
test('a drawing waits quietly for its picture and is retried after leaving and returning', { timeout: 60000 }, async () => {
  const f = await loveSpotFixture(); let notices = 0;
  try {
    await f.page.route('**/api/love-spot/talk', async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      const body = route.request().postDataJSON();
      if (body.drawingOnly && ++notices === 1) return route.fulfill({ json: { voice: { enabled: false }, waitingForPicture: true } });
      return route.fallback();
    });
    await f.open(f.page); await f.draw(f.page);
    await f.waitFor(() => notices === 1, 'the drawing did not wait for a picture', 20000);
    await f.page.waitForTimeout(1000);
    assert.equal(notices, 1, 'waiting does not repeatedly send the notice');
    assert.equal(f.turns.length, 0, 'there is no reply while the picture is unavailable');
    await f.page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    await f.open(f.page);
    await f.waitFor(() => f.turns.length === 1, 'the waiting drawing was lost on leaving', 20000);
    assert.ok(turn(f, 0).attachments.some(a => a.type === 'image'), 'the retried drawing includes its picture');
  } finally { await f.close(); }
});
test('returning while an older handover is still in flight does not send the drawing twice', { timeout: 60000 }, async () => {
  const f = await loveSpotFixture(); let held = false, released: () => void = () => { throw Error('Release resolver missing'); };
  const gate = new Promise<void>(resolve => { released = resolve; });
  try {
    await f.page.route('**/api/love-spot/talk', async route => {
      if (route.request().method() !== 'POST' || held || !route.request().postDataJSON().drawingOnly) return route.fallback();
      held = true; await gate;
      await route.fulfill({ json: { voice: { enabled: false }, waitingForPicture: true } }).catch(() => {});
    });
    await f.open(f.page); await f.draw(f.page);
    await f.waitFor(() => held, 'the first handover did not start', 20000);
    await f.page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    await f.open(f.page); await f.page.waitForTimeout(1000);
    assert.equal(f.turns.length, 0, 'the new visit waits for the older handover');
    released(); await f.waitFor(() => f.turns.length === 1, 'the drawing did not resume', 20000);
    await f.page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    await f.open(f.page); await f.page.waitForTimeout(1000);
    assert.equal(f.turns.length, 1, 'the late reply did not restore an already-sent drawing');
  } finally { released(); await f.close(); }
});
test('editing a note during an older handover keeps the newer words', { timeout: 60000 }, async () => {
  const f = await loveSpotFixture(); let held = false, released: () => void = () => { throw Error('Release resolver missing'); };
  const gate = new Promise<void>(resolve => { released = resolve; });
  try {
    await f.page.route('**/api/love-spot/talk', async route => {
      if (route.request().method() !== 'POST' || held) return route.fallback();
      const response = await route.fetch(); held = true; await gate;
      await route.fulfill({ response }).catch(() => {});
    });
    await f.open(f.page); await note(f, 'Original thought');
    await f.waitFor(() => held && f.turns.length === 1, 'the first handover did not start', 20000);
    await f.page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    await f.open(f.page);
    const bounds = await f.page.locator('.excalidraw').boundingBox(); assert.ok(bounds);
    await f.page.mouse.dblclick(bounds.x + 455, bounds.y + 305);
    const editor = f.page.locator('textarea.excalidraw-wysiwyg'); await editor.waitFor();
    await f.page.keyboard.press('ControlOrMeta+a'); await f.page.keyboard.type('Revised thought'); await f.page.keyboard.press('Escape');
    await f.waitFor(s => s.elements.some(e => e.text === 'Revised thought'), 'the revised note did not save', 20000);
    released(); await f.waitFor(() => f.turns.length === 2, 'the new words were lost', 20000);
    assert.match(turn(f, 1).text, /Revised thought/);
  } finally { released(); await f.close(); }
});
test('a waiting drawing is retried when Matilda changes model', { timeout: 60000 }, async () => {
  const f = await loveSpotFixture(); let notices = 0;
  try {
    await f.page.route('**/api/love-spot/talk', async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      const body = route.request().postDataJSON();
      if (body.drawingOnly && ++notices === 1) return route.fulfill({ json: { voice: { enabled: false }, waitingForPicture: true } });
      return route.fallback();
    });
    await f.open(f.page); await f.draw(f.page);
    await f.waitFor(() => notices === 1, 'the drawing did not wait', 20000);
    const model = f.page.getByRole('group', { name: "Matilda's model" }).getByRole('combobox');
    await model.click(); await f.page.getByRole('option', { name: /GPT-6-Luna/ }).click();
    await f.waitFor(() => f.turns.length === 1, 'changing model did not retry the drawing', 20000);
    assert.equal(turn(f, 0).model, 'luna');
    assert.ok(turn(f, 0).attachments.some(a => a.type === 'image'));
  } finally { await f.close(); }
});
test('changing model while a drawing handover is still in flight retries it', { timeout: 60000 }, async () => {
  const f = await loveSpotFixture(); let held = false, released: () => void = () => { throw Error('Release resolver missing'); };
  const gate = new Promise<void>(resolve => { released = resolve; });
  try {
    await f.page.route('**/api/love-spot/talk', async route => {
      if (route.request().method() !== 'POST' || held || !route.request().postDataJSON().drawingOnly) return route.fallback();
      held = true; await gate;
      await route.fulfill({ json: { voice: { enabled: false }, waitingForPicture: true } }).catch(() => {});
    });
    await f.open(f.page); await f.draw(f.page);
    await f.waitFor(() => held, 'the drawing handover did not start', 20000);
    const model = f.page.getByRole('group', { name: "Matilda's model" }).getByRole('combobox');
    await model.click(); await f.page.getByRole('option', { name: /GPT-6-Luna/ }).click();
    released();
    await f.waitFor(() => f.turns.length === 1, 'the in-flight drawing was not retried', 20000);
    assert.equal(turn(f, 0).model, 'luna');
    assert.ok(turn(f, 0).attachments.some(a => a.type === 'image'));
  } finally { released(); await f.close(); }
});
test('turning replies off during a handover does not resurrect that drawing', { timeout: 60000 }, async () => {
  const f = await loveSpotFixture(); let held = false, released: () => void = () => { throw Error('Release resolver missing'); };
  const gate = new Promise<void>(resolve => { released = resolve; });
  try {
    await f.open(f.page);
    await f.page.route('**/api/love-spot/picture', async route => {
      if (held) return route.fallback();
      held = true; await gate; await route.continue().catch(() => {});
    });
    await f.draw(f.page); await f.waitFor(() => held, 'the picture handover did not start', 20000);
    const replies = f.page.getByRole('switch', { name: 'Matilda', exact: true });
    await replies.click(); await f.page.getByRole('switch', { name: 'Matilda', exact: true, checked: false }).waitFor();
    assert.equal(await replies.getAttribute('aria-checked'), 'false');
    released(); await f.page.waitForTimeout(1000);
    await replies.click(); await f.page.getByRole('switch', { name: 'Matilda', exact: true, checked: true }).waitFor();
    assert.equal(await replies.getAttribute('aria-checked'), 'true');
    await f.page.waitForTimeout(1200);
    assert.equal(f.turns.length, 0, 'the disabled batch stayed cleared');
  } finally { released(); await f.close(); }
});

test('a failed handover keeps a written note for the next visit', { timeout: 60000 }, async () => {
  const f = await loveSpotFixture(); let refused = false;
  try {
    await f.page.route('**/api/love-spot/talk', async route => {
      if (route.request().method() === 'POST' && !refused) { refused = true; return route.fulfill({ status: 503, json: { error: 'Test handover failure' } }); }
      return route.fallback();
    });
    await f.open(f.page); await note(f, 'Keep this thought for later');
    await f.waitFor(() => refused, 'the handover was not interrupted', 20000);
    await f.page.waitForTimeout(500);
    assert.equal(f.turns.length, 0);
    await f.page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    await f.open(f.page);
    await f.waitFor(() => f.turns.length === 1, 'the failed note was lost', 20000);
    assert.match(turn(f, 0).text, /Keep this thought for later/);
  } finally { await f.close(); }
});
test('a note stays pending if its handover fails after leaving the board', { timeout: 60000 }, async () => {
  const f = await loveSpotFixture(); let held = false, released: () => void = () => { throw Error('Release resolver missing'); };
  const gate = new Promise<void>(resolve => { released = resolve; });
  try {
    await f.page.route('**/api/love-spot/talk', async route => {
      if (route.request().method() !== 'POST' || held) return route.fallback();
      held = true; await gate;
      await route.fulfill({ status: 503, json: { error: 'Test handover failure' } }).catch(() => {});
    });
    await f.open(f.page); await note(f, 'Keep this thought after I leave');
    await f.waitFor(() => held, 'the handover did not start', 20000);
    await f.page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    released(); await f.page.waitForTimeout(500);
    await f.open(f.page);
    await f.waitFor(() => f.turns.length === 1, 'the note was lost after leaving', 20000);
    assert.match(turn(f, 0).text, /Keep this thought after I leave/);
  } finally { released(); await f.close(); }
});
test('what he writes reaches her with the board and its picture and the main model; her black reply lands clear of everything; the sidebar chat is one and says its origin once', async () => {
  const f = await loveSpotFixture();
  try {
    await f.open(f.page); await note(f, 'The secret is apricot');
    const saved = await f.waitFor(s => s.elements.some(e => e.id === 'love-reply-turn-1' && !e.isDeleted), 'reply did not land on the board', 20000);
    const answer = saved.elements.find(e => e.id === 'love-reply-turn-1'); assert.ok(answer); assert.equal(answer.text, 'I am here with you.'); assert.equal(answer.strokeColor, '#000000');
    assert.equal(f.chats.length, 1); const chat = f.chats[0]; assert.ok(chat); assert.equal(chat.name, 'Love Spot'); assert.equal(chat.cwd, f.directory);
    await f.page.locator('aside [data-thread-id="love-chat"] .thread-title').filter({ hasText: 'Matilda' }).waitFor();
    assert.deepEqual(await f.page.locator('aside [data-thread-id="love-chat"] .thread-link').allInnerTexts(), ['Matilda'], 'the Love Spot group names the origin and its chat names the character');
    assert.equal(turn(f, 0).model, 'sol', 'she answers with the main model'); assert.match(attachmentText(turn(f, 0), 'text'), /"author":"user".*The secret is apricot/s);
    assert.match(attachmentText(turn(f, 0), 'image'), /^data:image\/png;base64,/);
    for (const e of saved.elements.filter(e => !e.isDeleted && unit(e) !== unit(answer))) assert.ok(clear(answer, e), `her reply overlaps ${e.id}`);
    await f.page.reload(); await f.open(f.page); await note(f, 'Do you remember?');
    await f.waitFor(() => f.turns.length === 2, 'the second note was not answered', 20000);
    assert.equal(f.chats.length, 1); assert.match(attachmentText(turn(f, 1), 'text'), /agent.*I am here with you/s, 'the same chat, and she sees her own earlier reply');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a reply reaches the board after navigating away', async () => {
  let client: import('./love-spot-test-types.mts').LoveSpotClient | undefined;
  const f = await loveSpotFixture({ replyDelay: 700, configureClient: value => { client = value; } });
  try {
    await f.open(f.page);
    await Promise.all([
      f.page.waitForResponse(response => response.url().endsWith('/api/love-spot/talk') && response.request().method() === 'POST', { timeout: 20000 }),
      note(f, 'Still here when you return'),
    ]);
    await f.page.getByRole('button', { name: 'Workflows', exact: true }).click();
    await f.waitFor(s => s.elements.some(e => e.text === 'I am here with you.'), 'navigation lost the reply');
    const dot = f.page.locator('.nav-list .love-unread[aria-label="Unread board reply"]');
    await dot.waitFor();
    assert.equal(await dot.innerText(), '');
    assert.ok((await dot.boundingBox())!.width <= 9);
    assert.match(attachmentText(turn(f, 0), 'text'), /Still here when you return/);
    await f.open(f.page); assert.equal(f.chats.length, 1);
    await dot.waitFor({ state: 'detached' });
    assert.ok(client);
    const threadId = 'love-chat';
    const item = { type: 'agentMessage', id: 'chat-answer', text: 'An ordinary chat reply' };
    const chatTurn = { id: 'chat-only', status: 'completed', items: [item] };
    client.emit('event', { type: 'message', data: { method: 'turn/completed', params: { threadId, turn: chatTurn } } });
    await f.waitFor(s => s.elements.some(e => e.text === item.text), 'ordinary reply was not mirrored');
    await f.page.locator('aside [data-thread-id="love-chat"] .thread-dot[data-state="unread"]').waitFor();
    await f.page.getByRole('button', { name: 'Workflows', exact: true }).click();
    assert.equal(await dot.count(), 0, 'an ordinary reply stays on its chat even if copied to the board');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('reading a board answer in the dock clears it in the workspace across reload and leaves later chat replies separate', { timeout: 60000 }, async () => {
  let client: import('./love-spot-test-types.mts').LoveSpotClient | undefined;
  const f = await loveSpotFixture({ replyDelay: 700, configureClient: value => { client = value; } });
  try {
    await f.open(f.page);
    await Promise.all([
      f.page.waitForResponse(response => response.url().endsWith('/api/love-spot/talk') && response.request().method() === 'POST', { timeout: 20000 }),
      note(f, 'A question for the board'),
    ]);
    await f.page.getByRole('button', { name: 'Workflows', exact: true }).click();
    const board = f.page.locator('.nav-list .love-unread');
    const chat = f.page.locator('aside [data-thread-id="love-chat"]');
    await board.waitFor();
    const dock = await f.newPage();
    await board.waitFor();
    await dock.goto(f.url.replace('/#', '/love-spot.html#'));
    await dock.bringToFront();
    await dock.locator('.excalidraw canvas').first().waitFor();
    await board.waitFor({ state: 'detached' });
    await chat.locator('.thread-dot[data-state="idle"]').waitFor();
    await dock.close();
    await f.page.bringToFront();
    await f.page.reload();
    await chat.locator('.thread-dot[data-state="idle"]').waitFor();
    assert.equal(await board.count(), 0);
    assert.ok(client);
    const complete = (id: string) => client!.emit('event', { type: 'message', data: { method: 'turn/completed',
      params: { threadId: 'love-chat', turn: { id, status: 'completed', items: [] } } } });
    complete('turn-1');
    complete('later-chat-reply');
    await chat.locator('.thread-dot[data-state="unread"]').waitFor();
    assert.equal(await board.count(), 0, 'a repeated board completion stays read and a new chat reply only lights its chat');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Matilda recovers from a failed busy poll and answers later board notes', async () => {
  const f = await loveSpotFixture({ replyDelay: 2500 });
  let sawBusy = false, refused = false;
  try {
    await f.page.route('**/api/love-spot/talk', async route => {
      if (route.request().method() !== 'GET') return route.fallback();
      if (sawBusy && !refused) { refused = true; return route.fulfill({ status: 503, json: { error: 'Temporarily disconnected' } }); }
      const response = await route.fetch(), state = await response.json();
      if (state.busy) sawBusy = true;
      await route.fulfill({ response });
    });
    await f.open(f.page); await note(f, 'First thought before the connection wavers');
    await f.waitFor(() => refused, 'the busy poll was not interrupted', 20000);
    await f.waitFor(s => s.elements.some(e => e.id === 'love-reply-turn-1'), 'the first reply was not saved');
    await f.page.getByText('Matilda is writing…', { exact: true }).waitFor({ state: 'hidden', timeout: 8000 });
    await note(f, 'A later thought after reconnecting', { x: 700, y: 560 });
    await f.waitFor(() => f.turns.length === 2, 'a failed poll left later notes blocked', 20000);
    assert.match(attachmentText(turn(f, 1), 'text'), /A later thought after reconnecting/);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

// 27 Oct: a note written just before leaving Love Spot was never answered; the board unmounted and its pending note was lost.
test('a note written just before leaving Love Spot still reaches Matilda once', async () => {
  const f = await loveSpotFixture();
  try {
    await f.open(f.page); await note(f, 'A thought before I leave');
    await f.page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    await f.waitFor(() => f.turns.length === 1, 'the note written before leaving never reached her', 20000);
    assert.match(attachmentText(turn(f, 0), 'text'), /A thought before I leave/);
    await f.open(f.page); await f.page.waitForTimeout(6000);
    assert.equal(f.turns.length, 1, 'returning to the board does not send it again');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

// 5 Nov (CI): leaving while the board was still handing her the note (saving its picture) lost it: the hand-over gave up
// once the board unmounted, and the leave step left the note to that hand-over.
test('a note left while the board is still handing it over reaches Matilda once', async () => {
  const f = await loveSpotFixture();
  try {
    let slow = false, held = 0;
    await f.page.route('**/api/love-spot/picture', async route => { if (slow) { held++; await new Promise(resolve => setTimeout(resolve, 2500)); } await route.continue().catch(() => {}); });
    await f.open(f.page);
    slow = true;
    await note(f, 'Said on the way out');
    await f.waitFor(() => held > 0, 'the hand-over never started', 10000);
    await f.page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    await f.waitFor(() => f.turns.length === 1, 'the note left mid hand-over never reached her', 20000);
    assert.match(attachmentText(turn(f, 0), 'text'), /Said on the way out/);
    slow = false; await f.open(f.page); await f.page.waitForTimeout(6000);
    assert.equal(f.turns.length, 1, 'returning to the board does not send it again');
  } finally { await f.close(); }
});

test('the Matilda replies switch keeps her quiet while he draws, and she answers what waited once it is on', async () => {
  const f = await loveSpotFixture();
  try {
    await f.open(f.page);
    const replies = f.page.getByRole('switch', { name: 'Matilda', exact: true });
    await replies.waitFor();
    assert.equal(await replies.getAttribute('aria-checked'), 'true', 'replies are on by default');
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await f.page.route('**/api/love-spot/matilda', async route => {
      if (route.request().method() === 'POST') await pending;
      await route.fallback();
    });
    try {
      await replies.click();
      assert.equal(await replies.getAttribute('aria-checked'), 'false', 'quiet while the setting is still saving');
    } finally { release(); }
    await note(f, 'Drawing for you, stay quiet');
    await f.page.waitForTimeout(4000);
    assert.equal(f.turns.length, 0, 'with replies off she sends nothing while he draws');
    await f.page.reload(); await f.open(f.page);
    assert.equal(await f.page.getByRole('switch', { name: 'Matilda', exact: true }).getAttribute('aria-checked'), 'false', 'the choice survives a reload');
    await f.page.getByRole('switch', { name: 'Matilda', exact: true }).click();
    await f.waitFor(() => f.turns.length === 1, 'turning replies on did not release the waiting note', 20000);
    assert.match(attachmentText(turn(f, 0), 'text'), /Drawing for you, stay quiet/);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Drawing opens beside the current draft and shares one saved scene with Love Spot', { timeout: 50000 }, async () => {
  const f = await loveSpotFixture();
  const { page } = f;
  try {
    const draft = page.getByRole('textbox', { name: 'Message Elpis', exact: true });
    const text = 'Keep this draft beside the drawing.';
    await draft.fill(text);
    const side = page.getByRole('region', { name: 'Side panel', exact: true });
    await page.getByRole('button', { name: 'Show side panel' }).click();
    await side.getByRole('button', { name: 'Drawing', exact: true }).click();
    const board = side.locator('.excalidraw');
    await board.locator('canvas').first().waitFor();
    const [chat, box] = await Promise.all([draft.boundingBox(), board.boundingBox()]);
    assert.ok(chat && box && chat.x + chat.width <= box.x && box.width >= 400);
    const tools = side.locator('.love-spot-tools');
    assert.ok(await tools.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await tools.getByRole('switch', { name: 'Matilda', exact: true }).click();
    await page.mouse.click(box.x + 185, box.y + 250);
    await page.keyboard.press('r');
    await page.mouse.move(box.x + 185, box.y + 250);
    await page.mouse.down();
    await page.mouse.move(box.x + 290, box.y + 320, { steps: 6 });
    await page.mouse.up();
    const scene = await f.waitFor(s => s.elements.some(e => e.type === 'rectangle' && !e.isDeleted), 'rectangle not saved');
    const id = scene.elements.find(e => e.type === 'rectangle' && !e.isDeleted)?.id;
    assert.ok(id);
    assert.equal(await draft.inputValue(), text);
    await f.open(page);
    assert.equal(await side.locator('.excalidraw').count(), 0, 'only one editor may own the board');
    await page.getByRole('button', { name: 'Back to chat', exact: true }).click();
    await board.locator('canvas').first().waitFor();
    await page.getByRole('button', { name: 'Close Drawing tab', exact: true }).click();
    await side.waitFor({ state: 'hidden' });
    assert.equal(await draft.inputValue(), text);
    assert.ok((await f.scene()).elements.some(e => e.id === id && !e.isDeleted));
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
