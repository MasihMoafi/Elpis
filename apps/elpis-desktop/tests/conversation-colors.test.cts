const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');

type Bounds = { x: number; y: number; width: number; height: number };
type Locator = {
  locator(selector: string): Locator;
  getByRole(role: string, options?: object): Locator;
  filter(options: object): Locator;
  first(): Locator;
  getAttribute(name: string): Promise<string | null>;
  innerText(): Promise<string>;
  count(): Promise<number>;
  click(options?: object): Promise<void>;
  hover(): Promise<void>;
  focus(): Promise<void>;
  press(key: string): Promise<void>;
  waitFor(options?: object): Promise<void>;
  scrollIntoViewIfNeeded(): Promise<void>;
  boundingBox(): Promise<Bounds | null>;
  evaluate<T>(fn: (element: HTMLElement) => T): Promise<T>;
};
type Page = {
  locator(selector: string): Locator;
  getByRole(role: string, options?: object): Locator;
  mouse: { move(x: number, y: number): Promise<void> };
  keyboard: { press(key: string): Promise<void> };
  waitForFunction<T>(fn: (value: T) => boolean, value: T): Promise<void>;
  evaluate<T>(fn: () => T): Promise<Awaited<T>>;
  screenshot(options: object): Promise<void>;
  reload(): Promise<void>;
};
type Fixture = {
  page: Page;
  composer: Locator;
  posts: { path: string }[];
  errors: unknown[];
  open(id: string): Promise<void>;
  shown(): Promise<string | null>;
  close(): Promise<void>;
};
const { fixture, CWD }: { fixture(options: object): Promise<Fixture>; CWD: string } = require('./parity-fixture.cts');

const thread = (id: string, name: string, active = false) => ({ id, name, preview: name, cwd: CWD, model: 'sol', modelProvider: 'openai', status: { type: active ? 'active' : 'idle' }, desktopAccess: { writable: true, mode: 'direct' } });
const longName = 'Review the complete source evidence and prepare the final implementation report';
const threads = [thread('chat-a', 'Fix the parser'), thread('long-chat', longName), thread('workflow-root', 'Legal review'), thread('workflow-agent', 'Workflows · Evidence', true), thread('love-chat', 'Love Spot')];
const run = { id: 'legal-run', rootThreadId: 'workflow-root', name: 'Legal review', status: 'failed', tasks: [{ id: 'evidence', title: 'Evidence', assignedThreadId: 'workflow-agent', status: 'running' }] };
const row = (page: Page, id: string) => page.locator(`aside.sidebar .thread-row[data-thread-id="${id}"]`);
async function choose(page: Page, id: string, colour: string, waitForSave = true) {
  await row(page, id).locator('.thread-link').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Colour', exact: true }).hover();
  // 1 Nov, Masih: "why color doesn't have a logo?" Like its neighbours, it carries an icon.
  if (await page.getByRole('menuitem', { name: 'Colour', exact: true }).locator('svg').count() < 1) throw new Error('the Colour menu item has no icon');
  await page.getByRole(colour === 'Reset colour' ? 'menuitem' : 'menuitemradio', { name: colour, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Colour', exact: true }).waitFor({ state: 'hidden' });
  if (waitForSave) await page.waitForFunction(({ id, colour }) => document.querySelector(`aside.sidebar .thread-row[data-thread-id="${id}"]`)?.getAttribute('data-conversation-colour') === colour, { id, colour: colour === 'Reset colour' ? null : colour.toLowerCase() });
}
async function open(colorScheme = 'light', sidebarWidth = 256) {
  return fixture({ staticDir: process.env.ELPIS_GEOMETRY_STATIC_DIR, width: sidebarWidth === 200 ? 820 : 1280, height: 900, colorScheme, threads,
    storage: { 'elpis-preferences-v1': JSON.stringify({ sidebarWorkflows: true }), 'elpis-sidebar-width': String(sidebarWidth), 'elpis-sidebar-folds-v1': JSON.stringify({ sections: { workflows: false, love: false }, projects: {} }) },
    routes: { '/api/workflows/history': () => ({ data: [run] }) } });
}
async function expand(page: Page) {
  await row(page, 'workflow-root').getByRole('button', { name: 'Expand agents in Legal review', exact: true }).click();
  await row(page, 'workflow-agent').waitFor();
}

function near(actual: Bounds | null, expected: Bounds | null, label: string) {
  assert.ok(actual && expected);
  for (const key of ['x', 'y', 'width', 'height'] as const) assert.ok(Math.abs(actual[key] - expected[key]) <= 1, `${label}: ${key} moved from ${expected[key]} to ${actual[key]}`);
}
async function unfocus(f: Fixture) { await f.composer.focus(); await f.page.mouse.move(700, 70); }

for (const colorScheme of ['light']) for (const sidebarWidth of [200]) test(`right-click colours tint and persist across conversation rows without moving their actions (${colorScheme}, ${sidebarWidth}px)`, async () => {
  const f = await open(colorScheme, sidebarWidth), { page } = f;
  const choices: [string, string, string][] = [['chat-a', 'Fix the parser', 'Blue'], ['workflow-root', 'Legal review', 'Rose'], ['workflow-agent', 'Evidence', 'Green'], ['love-chat', 'Love Spot', 'Violet']];
  try {
    await f.open('chat-a'); await expand(page);
    const agentMark = await row(page, 'workflow-agent').getByRole('img', { name: /^Agent mark / }).getAttribute('aria-label');
    assert.match(await row(page, 'workflow-agent').locator('.thread-title').getAttribute('title') ?? '', /OpenAI · sol/);
    for (const [id, name, colour] of choices) {
      const target = row(page, id), menu = target.locator('.thread-actions'), link = target.locator('.thread-link');
      await target.scrollIntoViewIfNeeded(); await unfocus(f);
      const before = { menu: await menu.boundingBox(), link: await link.boundingBox(), status: await target.locator('.conversation-state-slot').boundingBox(), background: await target.evaluate(element => getComputedStyle(element).backgroundColor) };
      await target.hover(); near(await menu.boundingBox(), before.menu, `${name}: hover menu`); near(await link.boundingBox(), before.link, `${name}: hover title`);
      await menu.focus(); await page.mouse.move(700, 70); near(await menu.boundingBox(), before.menu, `${name}: focused menu`);
      await menu.press('Enter'); await page.getByRole('menuitem', { name: 'Colour', exact: true }).waitFor();
      near(await menu.boundingBox(), before.menu, `${name}: open menu`);
      await page.keyboard.press('Escape');
      assert.equal(await target.getByRole('button', { name: /^Colour for / }).count(), 0, 'colour has no dedicated row icon');
      assert.equal(await target.getByRole('button', { name: /^(?:Pin |Bookmark |Archive )/ }).count(), 0, 'organization actions stay in the shared menu');
      await choose(page, id, colour); await unfocus(f);
      assert.equal(await target.getAttribute('data-conversation-colour'), colour.toLowerCase());
      assert.equal(await target.evaluate(element => getComputedStyle(element).backgroundColor), before.background, 'the colour leaves the row itself untinted');
      near(await target.locator('.conversation-state-slot').boundingBox(), before.status, `${name}: unchanged automatic status`);
      assert.equal(await f.shown(), 'chat-a', 'assigning colour must not select the target conversation');
    }
    assert.equal(await row(page, 'workflow-agent').getByRole('img', { name: /^Agent mark / }).getAttribute('aria-label'), agentMark);
    assert.equal(await row(page, 'workflow-root').locator('.thread-dot[data-state="working"]').count(), 1, 'the live child’s working status stays separate from manual colour and the saved failure');
    const long = row(page, 'long-chat'); await unfocus(f);
    const title = await long.locator('.thread-title').evaluate(element => ({ width: element.clientWidth, overflow: getComputedStyle(element).textOverflow, clipped: element.scrollWidth > element.clientWidth }));
    assert.ok(title.width >= 60, 'a narrow idle row keeps usable title width'); assert.equal(title.overflow, 'ellipsis'); assert.equal(title.clipped, true);
    await row(page, 'chat-a').locator('.thread-actions').focus(); await page.keyboard.press('Enter');
    for (const name of ['Pin', 'Bookmark', 'Archive']) await page.getByRole('menuitem', { name, exact: true }).waitFor();
    await page.getByRole('menuitem', { name: 'Colour', exact: true }).focus(); await page.keyboard.press('ArrowRight');
    await page.getByRole('menuitemradio', { name: 'Blue', exact: true }).waitFor();
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    if (process.env.ELPIS_PARITY_SHOTS) await page.screenshot({ path: `${process.env.ELPIS_PARITY_SHOTS}/conversation-colours-${colorScheme}.png` });
    await page.reload(); await row(page, 'chat-a').waitFor(); await expand(page);
    for (const [id, , colour] of choices) assert.equal(await row(page, id).getAttribute('data-conversation-colour'), colour.toLowerCase(), 'colour persists after reload');
    await choose(page, 'workflow-root', 'Reset colour');
    assert.equal(await row(page, 'workflow-root').getAttribute('data-conversation-colour'), null);
    assert.equal(await row(page, 'workflow-agent').getAttribute('data-conversation-colour'), 'green', 'reset changes only its own conversation');
    await row(page, 'workflow-agent').locator('.thread-link').click();
    assert.equal(await f.shown(), 'workflow-agent', 'ordinary chat opening still works');
    assert.equal(f.posts.some(post => /\/(?:name|turns|interrupt)$/.test(post.path)), false, 'colours never rename, send to or stop an agent');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a newer conversation colour paints while an earlier save is held and survives its refusal', async () => {
  const f = await open(), { page } = f;
  try {
    await f.open('chat-a');
    await page.evaluate(() => {
      const storage = window.elpisDesktop?.storage;
      if (!storage) throw Error('Desktop storage unavailable');
      const gate = Promise.withResolvers<void>();
      Object.assign(window, { releaseColour: gate.resolve });
      storage.saveItem = async (key, value) => {
        if (key === 'elpis-conversation-colours-v1' && value.includes('blue')) {
          await gate.promise;
          throw Error('First save refused');
        }
        storage.setItem(key, value);
      };
    });
    await choose(page, 'chat-a', 'Blue');
    await choose(page, 'chat-a', 'Green');
    await page.evaluate(() => (window as typeof window & { releaseColour(): void }).releaseColour());
    await page.waitForFunction(key => localStorage.getItem(key)?.includes('green') === true, 'elpis-conversation-colours-v1');
    assert.equal(await row(page, 'chat-a').getAttribute('data-conversation-colour'), 'green');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a failed right-click colour save reports the error and preserves the prior row colour', async () => {
  const f = await open(), { page } = f;
  try {
    await f.open('chat-a');
    await page.evaluate(() => {
      const storage = window.elpisDesktop?.storage;
      if (!storage) throw Error('Desktop storage unavailable');
      storage.saveItem = async () => { throw Error('Disk unavailable'); };
    });
    await choose(page, 'chat-a', 'Blue', false);
    await page.getByRole('alert').filter({ hasText: 'Could not save conversation colour' }).first().waitFor();
    assert.equal(await row(page, 'chat-a').getAttribute('data-conversation-colour'), null);
    assert.equal(await f.shown(), 'chat-a');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

// 3 Nov: an Amber chat came out purple, because the colour tinted the whole row. A chat's colour fills only its circle,
// in exactly the menu's swatch colour, in both themes.
// 4 Nov, Masih: "the colour in chat when you right click and change it, nothing happens." His chats were unread, and an
// unread circle stayed amber. A coloured chat shows its colour unread too; its title stays bold.
test('an unread chat shows its chosen colour in its circle and keeps its bold title', async () => {
  const f = await fixture({ staticDir: process.env.ELPIS_GEOMETRY_STATIC_DIR, width: 1280, height: 900, colorScheme: 'light', threads }), { page } = f;
  try {
    await f.open('long-chat'); await unfocus(f);
    const target = row(page, 'chat-a');
    await target.locator('.thread-link').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Mark as unread/ }).click();
    await target.locator('.thread-dot[data-state="unread"]').waitFor();
    const amber = await target.locator('.thread-dot').evaluate(element => getComputedStyle(element).backgroundColor);
    await choose(page, 'chat-a', 'Blue'); await unfocus(f);
    const dot = target.locator('.conversation-state-slot .thread-dot');
    assert.equal(await dot.getAttribute('data-state'), 'unread', 'the chat is still unread');
    assert.notEqual(await dot.evaluate(element => getComputedStyle(element).backgroundColor), amber, 'the unread circle changed from amber to the chosen colour');
    assert.equal(await target.locator('.thread-title').evaluate(element => getComputedStyle(element).fontWeight), '600', 'unread stays bold');
    await choose(page, 'chat-a', 'Orange');
    const orange = await dot.evaluate(element => getComputedStyle(element).backgroundColor);
    assert.notEqual(orange, amber);
    await dot.click();
    await target.locator('.thread-dot[data-state="idle"]').waitFor();
    assert.equal(await dot.evaluate(element => getComputedStyle(element).borderColor), orange);
    assert.equal(await dot.evaluate(element => getComputedStyle(element).backgroundColor), 'rgba(0, 0, 0, 0)');
    await dot.click();
    await target.locator('.thread-dot[data-state="unread"]').waitFor();
    assert.equal(await dot.evaluate(element => getComputedStyle(element).backgroundColor), orange);
    assert.equal(await f.shown(), 'long-chat');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a working chat and its tab show the saved colour and reset together', async () => {
  const f = await open(), { page } = f;
  try {
    await page.evaluate(() => document.documentElement.setAttribute('data-accent', 'teal'));
    await f.open('chat-a'); await expand(page);
    await row(page, 'workflow-agent').locator('.thread-link').click();
    const target = row(page, 'workflow-agent');
    const tab = page.locator('.task-tab.chat-tab.active');
    const mark = target.locator('.elpis-working-mark');
    await mark.waitFor();
    const original = await mark.evaluate(element => getComputedStyle(element).color);
    await choose(page, 'workflow-agent', 'Amber');
    const amber = await mark.evaluate(element => getComputedStyle(element).color);
    assert.notEqual(amber, original, 'the working indicator changes colour');
    assert.equal(await tab.locator('button[role="tab"] svg').evaluate(element => getComputedStyle(element).color), amber);
    await page.reload(); await expand(page); await mark.waitFor();
    await page.evaluate(() => document.documentElement.setAttribute('data-accent', 'teal'));
    assert.equal(await mark.evaluate(element => getComputedStyle(element).color), amber, 'the colour survives reload');
    await choose(page, 'workflow-agent', 'Reset colour');
    assert.equal(await mark.evaluate(element => getComputedStyle(element).color), original, 'reset restores the working indicator');
    assert.equal(await tab.getAttribute('data-conversation-colour'), null, 'reset clears the tab colour');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
