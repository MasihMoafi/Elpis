// 5–7 Nov, Masih: "we added new characters that should change with the theme." Every built-in
// palette has its own character in the pixel style he chose (lib/theme-characters.ts); Elpis keeps Matilda.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loveSpotFixture } = require('./love-spot-fixture.cts');
const { openSettings, leaveSettings, chooseOption, untilTrue } = require('./controls.cts');

const ALL_CHARACTERS = [
  ['palette-plum', 'Punk rocker'],
  ['palette-midnight', 'Detective'],
  ['palette-paper', 'Ice'],
  ['palette-teal', 'Teal'],
  ['palette-gold', 'Gold'],
  ['palette-violet', 'Violet'],
  ['palette-coral', 'Coral'],
  ['palette-green', 'Green'],
  ['palette-blue', 'Blue'],
  ['palette-rose', 'Rose'],
  ['palette-ink', 'Ink'],
];

test('the portrait follows Appearance until a character is chosen in Love Spot, where all 11 characters and Matilda keep the current palette', async () => {
  const f = await loveSpotFixture();
  try {
    const { page } = f;
    const pin = page.locator('.title-bar').getByRole('button', { name: 'Pin Matilda' });
    await pin.waitFor();
    const character = () => pin.locator('img[data-character]').getAttribute('data-character').catch(() => null);
    // Negative: the Elpis palette is Matilda herself.
    assert.equal(await pin.locator('img[data-character]').count(), 0, 'Elpis shows Matilda');
    const backgrounds = () => page.locator('html').evaluate((root: HTMLElement) =>
      ['light', 'dark'].map(mode => root.style.getPropertyValue(`--palette-${mode}-background`).trim()));
    const ice = ['#f7f8fa', '#101215'];
    for (const [palette, name] of ALL_CHARACTERS.slice(0, 3)) {
      await openSettings(page);
      await page.getByRole('tab', { name: 'Appearance', exact: true }).click();
      await chooseOption(page.getByLabel('Theme palette', { exact: true }), palette);
      await leaveSettings(page);
      await page.waitForFunction((name: string) => document.querySelector('.title-bar img[data-character]')?.getAttribute('data-character') === name, name);
      assert.equal(await character(), name);
      assert.ok(await pin.locator('img[data-character]').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), `${name}'s picture loads`);
      if (name === 'Ice') assert.deepEqual(await backgrounds(), ice, 'Ice carries Silver colours with her portrait');
    }
    // Pinned, her big face is the character too.
    await pin.click();
    const pinned = page.locator('section[aria-label="Pinned Matilda"]'); await pinned.waitFor();
    assert.equal(await pinned.locator('img[data-character]').getAttribute('data-character'), 'Ice');
    assert.equal(await pinned.locator('.matilda-avatar-light, .matilda-avatar-dark').count(), 0, 'no Matilda portrait under her');

    // Open Love Spot and switch through all 11 characters + Matilda using Love Spot's Character selector.
    await f.open(page);
    const picker = page.locator('.love-spot-tools').getByRole('button', { name: 'Character', exact: true });
    await picker.waitFor();
    for (const [palette, name] of ALL_CHARACTERS) {
      await picker.click();
      const item = page.locator(`[data-character-id="${palette}"]`);
      await item.waitFor();
      await item.click();
      await page.waitForFunction((expected: string) => document.querySelector('section[aria-label="Pinned Matilda"] img[data-character]')?.getAttribute('data-character') === expected, name);
      assert.equal(await pinned.locator('img[data-character]').getAttribute('data-character'), name);
      assert.deepEqual(await backgrounds(), ice, `${name} keeps the Ice palette`);
      assert.ok(await pinned.locator('img[data-character]').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), `${name}'s picture loads in Love Spot`);
    }

    // Selecting Matilda in Love Spot returns to the default Matilda portrait.
    await picker.click();
    await page.locator('[data-character-id="elpis"]').click();
    await page.waitForFunction(() => !document.querySelector('section[aria-label="Pinned Matilda"] img[data-character]'));
    assert.equal(await pinned.locator('img[data-character]').count(), 0, 'Matilda default restored from Love Spot');

    assert.deepEqual(await backgrounds(), ice, 'restoring Matilda keeps the Ice palette');
    await pinned.locator('.matilda-face').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Hide', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.title-bar img[data-character]'));
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Violet and then Matilda survive reload without replacing a custom palette', async () => {
  const { fixture } = require('./parity-fixture.cts');
  const { STARTER_THEME } = require('../lib/theme-palettes.ts');
  const theme = {
    ...STARTER_THEME, id: 'custom-harbour', name: 'Harbour',
    light: { ...STARTER_THEME.light, accent: '#274860' },
    dark: { ...STARTER_THEME.dark, accent: '#a0d4f9' },
  };
  const f = await fixture({
    routes: { '/api/characters': () => ({ characters: [] }) },
    storage: { 'elpis-preferences-v1': JSON.stringify({ selectedPalette: theme.id, customThemes: JSON.stringify([theme]) }) },
  });
  try {
    const { page } = f;
    const title = page.locator('.title-bar');
    const picker = title.getByRole('button', { name: 'Character', exact: true });
    const checkPalette = async () => {
      const accents = await page.locator('html').evaluate((root: HTMLElement) =>
        ['light', 'dark'].map(mode => root.style.getPropertyValue(`--palette-${mode}-accent`).trim()));
      assert.deepEqual(accents, [theme.light.accent, theme.dark.accent]);
    };
    await picker.waitFor();
    await checkPalette();
    for (const [id, portrait] of [['palette-violet', 'img[data-character="Violet"]'], ['elpis', '.matilda-avatar-light']]) {
      await picker.click();
      await page.locator(`[data-matilda-character-menu] [data-character-id="${id}"]`).click();
      const face = title.locator(`.matilda-pin ${portrait}`);
      await face.waitFor();
      await checkPalette();
      await page.reload();
      await page.locator('.startup-splash').waitFor({ state: 'detached' });
      await face.waitFor();
      await checkPalette();
      await picker.click();
      const current = page.locator('[data-matilda-character-menu] [aria-current="true"]');
      assert.equal(await current.getAttribute('data-character-id'), id);
      await page.keyboard.press('Escape');
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

for (const colorScheme of ['light', 'dark']) test(`characters can be selected beside pinned Matilda without leaving the chat (${colorScheme})`, async () => {
  const f = await loveSpotFixture({ colorScheme });
  try {
    const { page } = f;
    await page.getByRole('button', { name: 'Pin Matilda', exact: true }).click();
    const pinned = page.getByRole('region', { name: 'Pinned Matilda', exact: true });
    await pinned.waitFor();
    const place = await pinned.boundingBox();
    await pinned.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
    const draft = page.getByRole('textbox', { name: 'Message Matilda', exact: true });
    await draft.fill('Keep this draft while I choose');
    const picker = pinned.getByRole('button', { name: 'Character', exact: true });
    await picker.waitFor();
    for (const [palette, name] of ALL_CHARACTERS.filter((_, index, all) => index === 0 || index === all.length - 1)) {
      await picker.focus();
      await page.keyboard.press('Enter');
      const menu = page.locator('[data-matilda-character-menu]');
      await menu.waitFor();
      const selected = menu.locator('[aria-current="true"]');
      assert.equal(await selected.count(), 1, 'one character is visibly chosen');
      assert.equal(await selected.getAttribute('data-character-id'), palette === 'palette-plum' ? 'elpis' : 'palette-plum');
      assert.equal(await menu.locator('svg').count(), 0, 'portraits replace the tick column');
      assert.equal(await menu.locator('[data-character-id]').count(), ALL_CHARACTERS.length + 1, 'every character and Matilda');
      assert.equal(await menu.locator('[data-character-id]:not(:has(img))').count(), 0, 'every character keeps its portrait');
      const selectedStyle = await selected.evaluate((row: HTMLElement) => {
        const style = getComputedStyle(row);
        return { weight: Number(style.fontWeight), background: style.backgroundColor };
      });
      assert.ok(selectedStyle.weight >= 600, 'chosen name is bold');
      assert.notEqual(selectedStyle.background, 'rgba(0, 0, 0, 0)', 'chosen row has a tint');
      assert.ok(await menu.locator('[data-character-id]:not([aria-current])').first().evaluate((row: HTMLElement) => Number(getComputedStyle(row).fontWeight) < 600), 'other names keep normal weight');
      const bounds = await menu.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 1440 && bounds.y + bounds.height <= 960, 'picker fits in the window');
      await menu.locator(`[data-character-id="${palette}"]`).click();
      await page.waitForFunction((expected: string) => document.querySelector('.matilda-face img[data-character]')?.getAttribute('data-character') === expected, name);
      assert.equal(await draft.inputValue(), 'Keep this draft while I choose');
      assert.equal(await draft.isVisible(), true, 'choosing a character keeps the mini chat open');
      assert.deepEqual(await pinned.boundingBox(), place, 'choosing a character keeps her place');
      assert.ok(await pinned.locator('.matilda-face img[data-character]').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0));
    }
    await picker.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    assert.equal(await draft.isVisible(), true, 'Escape closes only the character menu');
    // The menu gives the focus back once it has closed, a frame after Escape (Base UI's FloatingFocusManager).
    await untilTrue(() => picker.evaluate((button: HTMLElement) => button === document.activeElement), 'menu returns focus to its button');

    await page.reload();
    await pinned.waitFor();
    assert.equal(await pinned.locator('.matilda-face img[data-character]').getAttribute('data-character'), 'Ink', 'choice survives reload');
    await picker.focus();
    await page.keyboard.press('Enter');
    await page.locator('[data-matilda-character-menu] [data-character-id="elpis"]').click();
    await page.waitForFunction(() => !document.querySelector('.matilda-face img[data-character]'));
    assert.equal(await pinned.locator('.matilda-face .matilda-avatar-light').count() > 0, true, 'Matilda can be restored');
    await pinned.getByRole('button', { name: 'Unpin Matilda', exact: true }).focus();
    await page.keyboard.press('Enter');
    const titlePicker = page.locator('.title-bar').getByRole('button', { name: 'Character', exact: true });
    await titlePicker.click();
    await page.locator('[data-matilda-character-menu] [data-character-id="palette-paper"]').click();
    await page.waitForFunction(() => document.querySelector('.title-bar .matilda-pin img[data-character]')?.getAttribute('data-character') === 'Ice');
    assert.equal(f.turns.length, 0, 'choosing a character never sends the draft');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('the character picker offers existing characters without a creation action', async () => {
  const f = await loveSpotFixture();
  try {
    const { page } = f;
    await page.locator('.title-bar').getByRole('button', { name: 'Character', exact: true }).click();
    const menu = page.locator('[data-matilda-character-menu]');
    await menu.waitFor();
    assert.equal(await menu.getByRole('menuitem', { name: 'Create your own', exact: true }).count(), 0);
    assert.ok(await menu.locator('[data-character-id="elpis"]').count());
    await menu.locator('[data-character-id="palette-paper"]').click();
    await page.waitForFunction(() => document.querySelector('.title-bar .matilda-pin img[data-character]')?.getAttribute('data-character') === 'Ice');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

for (const [savedFollow, state] of [
  [undefined, 'unset'],
  [false, 'disabled'],
  [true, 'enabled'],
] as const) test(`reopening Violet restores her conversation with theme following ${state}`, async () => {
  const { fixture, CWD } = require('./parity-fixture.cts');
  const { BUILT_IN_THEMES } = require('../lib/theme-palettes.ts');
  const threads = ['chat-a', 'chat-b'].map(id => ({ id, name: 'Love Spot', cwd: CWD, status: { type: 'idle' } }));
  const preferences = {
    selectedPalette: 'palette-paper',
    loveChatCharacters: JSON.stringify({ 'chat-a': 'palette-violet', 'chat-b': 'palette-gold' }),
    ...(savedFollow === undefined ? {} : { themeFollowsLoveChat: savedFollow }),
  };
  const f = await fixture({
    threads,
    chat: [['one', 'Where shall we meet?', 'At the library.']],
    storage: { 'elpis-preferences-v1': JSON.stringify(preferences) },
    routes: {
      '/api/characters': () => ({ characters: [] }),
      '/api/threads/chat-b': () => ({
        thread: threads[1], nextCursor: null,
        data: [{ turnId: 'two', item: { id: 'other-reply', type: 'agentMessage', text: 'Bring the sketchbook.' } }],
      }),
    },
  });
  try {
    const { page } = f;
    const violet = ['chat-a', 'Violet', 'At the library.', 'palette-violet'];
    const gold = ['chat-b', 'Gold', 'Bring the sketchbook.', 'palette-gold'];
    const followSwitch = page.getByRole('switch', { name: 'Change the theme with the Love Spot chat', exact: true });
    const checkChat = async ([id, name, text, palette]: string[], follow: boolean) => {
      await f.open(id);
      await page.locator(`.title-bar .matilda-pin img[data-character="${name}"]`).waitFor();
      const reply = page.locator('.message.agent:visible').filter({ hasText: text });
      assert.equal(await reply.locator('.speaker').innerText(), name);
      assert.equal(await page.locator('.message.agent:visible').count(), 1);
      const expected = BUILT_IN_THEMES.find((theme: { id: string }) => theme.id === (follow ? palette : preferences.selectedPalette));
      const accent = await page.locator('html').evaluate((root: HTMLElement) => root.style.getPropertyValue('--palette-light-accent').trim());
      assert.equal(accent, expected.light.accent, `${name} opens with ${expected.name} colours`);
    };
    const follow = savedFollow ?? false;
    await checkChat(violet, follow);
    await checkChat(gold, follow);
    await page.reload();
    await openSettings(page, 'General');
    assert.equal(await followSwitch.getAttribute('aria-checked'), String(follow));
    await leaveSettings(page);
    await checkChat(violet, follow);

    if (savedFollow === false) {
      await openSettings(page, 'General');
      await followSwitch.click();
      await leaveSettings(page);
      await page.reload();
      await openSettings(page, 'General');
      assert.equal(await followSwitch.getAttribute('aria-checked'), 'true', 'opting in survives reload');
      await leaveSettings(page);
      await checkChat(gold, true);
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

for (const [saved, name, next] of [
  ['palette-paper', 'Ice', 'elpis'],
  ['elpis', 'Matilda', 'palette-paper'],
  ['', 'Matilda', 'palette-paper'],
]) test(`chat keeps the portrait of ${saved || 'a worker nicknamed Matilda'} when the companion changes`, async () => {
  const { fixture, CWD } = require('./parity-fixture.cts');
  const f = await fixture({
    threads: [{ id: 'chat-a', name: saved ? 'Love Spot' : 'Review', agentNickname: saved ? null : name, cwd: CWD, status: { type: 'idle' } }],
    chat: [['one', 'Question', 'A saved reply']],
    routes: { '/api/characters': () => ({ characters: [] }) },
    storage: { 'elpis-preferences-v1': JSON.stringify({ loveChatCharacters: JSON.stringify(saved ? { 'chat-a': saved } : {}) }) },
  });
  try {
    const { page } = f;
    await f.open('chat-a');
    const row = page.locator('.thread-row[data-thread-id="chat-a"] .thread-title');
    assert.equal(await row.innerText(), saved ? name : 'Review');
    const title = page.locator('.title-bar');
    await title.getByRole('button', { name: 'Character', exact: true }).click();
    await page.locator(`[data-matilda-character-menu] [data-character-id="${next}"]`).click();
    if (next === 'palette-paper') await title.locator('img[data-character="Ice"]').waitFor();
    else await title.locator('img[data-character]').waitFor({ state: 'detached' });
    const reply = page.locator('.message.agent').filter({ hasText: 'A saved reply' });
    assert.equal(await reply.locator('.speaker').innerText(), name);
    if (saved) {
      const portrait = reply.locator('img:visible');
      assert.equal(await portrait.getAttribute('alt'), name);
      assert.equal(await portrait.getAttribute('data-character'), saved === 'elpis' ? null : name);
    } else assert.equal(await reply.locator('img').count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('the floating portrait follows Violet without redirecting BB or Outreach messages', async () => {
  const { fixture, CWD } = require('./parity-fixture.cts');
  const sent: { profile: string; text: string; persona?: string; portrait?: string }[] = [];
  const f = await fixture({
    threads: [{ id: 'chat-a', name: 'Love Spot', cwd: CWD, status: { type: 'idle' } }],
    chat: [['saved', 'A question for Violet', 'Violet’s saved answer.']],
    storage: { 'elpis-preferences-v1': JSON.stringify({
      selectedCharacter: 'palette-violet', loveChatCharacters: JSON.stringify({ 'chat-a': 'palette-violet' }),
    }) },
    routes: {
      '/api/characters': () => ({ characters: [] }),
      '/api/love-spot/companion': () => ({ pinned: true, threadId: 'original-bb', favorite: null, music: null, reason: '' }),
      '/api/love-spot/voice/settings': () => ({ muted: true, enabled: false }),
      '/api/love-spot/talk': (body: { text: string } | null, url: URL) => {
        const profile = url.searchParams.get('profile') ?? 'bb';
        if (body) sent.push({ profile, ...body });
        const text = profile === 'bb' ? 'Earlier reflection.' : 'Earlier follow-up.';
        const recent = sent.find(item => item.profile === profile);
        return { busy: false, thread: { id: profile === 'bb' ? 'original-bb' : 'outreach' },
          entries: [
            { turnId: 'earlier', item: { id: 'answer', type: 'agentMessage', text } },
            ...(recent ? [
              { turnId: 'new', item: { id: 'prompt', type: 'userMessage', content: [{ type: 'text', text: recent.text }] } },
              { turnId: 'new', item: { id: 'reply', type: 'agentMessage', text: profile === 'bb' ? 'Reflection ready.' : 'Follow-up ready.' } },
            ] : []),
          ] };
      },
    },
  });
  try {
    await f.open('chat-a');
    const page: import('playwright-core').Page = f.page;
    const violet = page.locator('.message.agent:visible').filter({ hasText: 'Violet’s saved answer.' });
    await violet.locator('img[data-character="Violet"]').waitFor();
    const alignment = await violet.evaluate(row => {
      const portrait = row.querySelector('[data-slot="message-avatar"]')!.getBoundingClientRect();
      const bubble = row.querySelector('[data-slot="bubble"]')!.getBoundingClientRect();
      return [Math.round(bubble.left - portrait.right), Math.round(Math.abs(portrait.bottom - bubble.bottom))];
    });
    assert.deepEqual(alignment, [12, 0], 'only Violet has a portrait, outside the lower left of her bubble');
    assert.equal(await page.locator('.message.user [data-slot="message-avatar"]').count(), 0);
    const pin = page.getByRole('region', { name: 'Pinned Matilda' });
    await pin.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
    const bb = pin.getByRole('dialog', { name: 'Small chat with Matilda' });
    await bb.getByText('Earlier reflection.').waitFor();
    const portrait = pin.locator('.matilda-face img[data-character="Violet"]');
    await portrait.waitFor();
    assert.equal(await pin.locator('.matilda-face .matilda-avatar-light, .matilda-face .matilda-avatar-dark').count(), 0);
    await bb.getByRole('textbox').fill('Review my reflection');
    await bb.getByRole('button', { name: 'Send to Matilda' }).click();
    await bb.getByText('Reflection ready.').waitFor();
    assert.equal(sent[0]?.profile, 'bb');
    assert.match(sent[0]?.persona ?? '', /White Book/);
    assert.equal(sent[0]?.portrait, undefined);
    await pin.getByRole('button', { name: 'Chat with Matilda', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Open Outreach', exact: true }).click();
    const outreach = pin.getByRole('dialog', { name: 'Small chat with Outreach' });
    await outreach.getByText('Earlier follow-up.').waitFor();
    await page.getByRole('button', { name: 'Chat with Outreach' }).locator('.matilda-outreach-face').waitFor();
    assert.equal(await outreach.getByRole('log').getByRole('img').count(), 0);
    await outreach.getByRole('textbox').fill('Review the next contact');
    await outreach.getByRole('button', { name: 'Send to Outreach' }).click();
    await outreach.getByText('Follow-up ready.').waitFor();
    assert.equal(sent[1]?.profile, 'outreach');
    assert.equal(sent[1]?.persona, undefined);
    assert.equal(sent[1]?.portrait, undefined);
    await pin.getByRole('button', { name: 'Chat with Outreach', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Open Matilda', exact: true }).click();
    await bb.getByText('Reflection ready.').waitFor();
    assert.equal(await bb.getByText('Follow-up ready.').count(), 0);
    await portrait.waitFor();
    assert.equal(await pin.locator('.matilda-outreach-face').count(), 0);
    assert.equal(await violet.locator('.speaker').innerText(), 'Violet');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
