const { compileFunction }: typeof import('node:vm') = require('node:vm');
// Settings → General and Notifications: the preference, queue and notification modules app/page.tsx wires in.
// Compiles the real TypeScript modules; no browser, runtime or network.
const test = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { homedir } = require('node:os');
const { createRequire } = require('node:module');
const ts = require('typescript');
const { closeNeedsConfirmation } = require('../desktop/preferences.cts');
type PreferencesModule = typeof import('../lib/preferences');
type FollowUpSettings = { sendShortcut: 'enter' | 'modEnter'; followUp: 'steer' | 'queue' };
// These cases deliberately exercise the real functions with minimal settings and a legacy attachment.
type PreferenceTestApi = Omit<PreferencesModule, 'isSendKey' | 'newChatFolder' | 'followUpChoices' | 'followUpKey' | 'followUpHint' | 'followUpTooltip' | 'followUpSummary'> & {
  isSendKey(event: Parameters<PreferencesModule['isSendKey']>[0], preferences: { sendShortcut: string }): boolean;
  newChatFolder(folder: string, preferences: { defaultFolder: string }): string;
  followUpChoices(preferences: FollowUpSettings): ReturnType<PreferencesModule['followUpChoices']>;
  followUpKey(event: Parameters<PreferencesModule['followUpKey']>[0], preferences: FollowUpSettings): ReturnType<PreferencesModule['followUpKey']>;
  followUpHint(preferences: FollowUpSettings): string;
  followUpTooltip(preferences: FollowUpSettings): string;
  followUpSummary(preferences: FollowUpSettings): string;
};
type FollowUpModule = typeof import('../lib/follow-ups');
type Modules = {
  'lib/preferences.ts': PreferenceTestApi;
  'lib/nav-order.ts': typeof import('../lib/nav-order');
  'lib/shortcuts.ts': typeof import('../lib/shortcuts');
  'lib/use-love-chat-characters.ts': typeof import('../lib/use-love-chat-characters');
  'lib/follow-ups.ts': Omit<FollowUpModule, 'queueFollowUp'> & { queueFollowUp(threadId: string, text: string, attachments?: { id: string; type: string; name: string }[]): boolean };
  'lib/notifications.ts': typeof import('../lib/notifications');
  'components/settings/system-settings.tsx': { ShortcutRecorder(props: { label: string; shortcut: string; onRecord(key: string): void; onRefuse(text: string): void; reserved?: string[] }): { props: { onKeyDown(event: object): void } } };
};
type MockResponse = { ok: boolean; status?: number; json(): Promise<unknown> };
type Notice = { title: string; options: NotificationOptions };
const press = (key: string, code: string, modifiers: Partial<Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>> = {}) =>
  ({ key, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...modifiers });

const root = path.resolve(__dirname, '..');
test('the history shortcut remains a generated copy of its shared source', () => {
  const file = fs.readFileSync(path.join(root, 'lib/history-shortcut.ts'), 'utf8');
  const end = file.indexOf('\n'), header = file.slice(0, end), body = file.slice(end + 1);
  assert.match(header, /sha256=[0-9a-f]{64}$/);
  assert.equal(createHash('sha256').update(body).digest('hex'), header.slice(-64));
  const source = path.join(homedir(), 'Desktop/p/skills/web-dev/behavior/history-shortcut.ts');
  if (fs.existsSync(source)) assert.equal(body, fs.readFileSync(source, 'utf8'), 'run behavior/sync.mjs --write');
});

test('custom chat characters restore independently of the optional theme and fall back safely after deletion', async () => {
  const { characterChoice } = await import('../lib/character-choice.mts');
  const lyra = { id: 'custom-lyra', name: 'Lyra', description: 'Astronomer', personality: 'Explain patiently.', themeId: null, portrait: { builtin: 'elpis' } };
  assert.deepEqual(characterChoice(lyra.id, [lyra]), { selectedCharacter: lyra.id }, 'keep current never supplies a palette patch');
  const themed = { ...lyra, themeId: 'palette-violet' };
  assert.deepEqual(characterChoice(lyra.id, [themed]), { selectedCharacter: lyra.id, selectedPalette: 'palette-violet' });
  assert.deepEqual(characterChoice(lyra.id, [themed], false), { selectedCharacter: lyra.id }, 'theme follows chat off still restores her');
  assert.deepEqual(characterChoice(lyra.id, []), { selectedCharacter: 'elpis' }, 'deleted character returns to Matilda without changing a theme');
  assert.deepEqual(characterChoice('palette-gold', [], false), { selectedCharacter: 'palette-gold' });
});
function loader() {
  const cache = new Map<string, { exports: Record<string, unknown> }>();
  const load = (file: string): Record<string, unknown> => {
    const cached = cache.get(file); if (cached) return cached.exports;
    const module: { exports: Record<string, unknown> } = { exports: {} }; cache.set(file, module);
    const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    const local = (id: string) => {
      if (!id.startsWith('@/')) return createRequire(file)(id);
      const base = path.join(root, id.slice(2));
      const resolved = ['.ts', '.tsx', ''].map(extension => base + extension).find(fs.existsSync);
      if (!resolved) throw Error(`Cannot resolve ${id}`); return load(resolved);
    };
    compileFunction(code, ['require', 'exports', 'module'])(local, module.exports, module);
    // The page opens its session before any request goes out (lib/api.ts); here nothing else would.
    if (file.endsWith(path.join('lib', 'api.ts')) && typeof module.exports.openSession === 'function') module.exports.openSession();
    return module.exports;
  };
  return <K extends keyof Modules>(name: K): Modules[K] => load(path.join(root, name)) as Modules[K];
}
function browser({ focused = true } = {}) {
  const values = new Map<string, string>(), shown: Notice[] = [], posts: { url: string; body: { text?: string } | undefined }[] = [];
  let fetchResult: (count: number) => MockResponse = () => ({ ok: true, json: async () => ({}) });
  Reflect.set(global, 'window', { addEventListener() {}, removeEventListener() {}, focus() {}, localStorage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, String(value)), removeItem: (key: string) => values.delete(key) } });
  Reflect.set(global, 'document', { visibilityState: 'visible', hasFocus: () => focused, querySelector: () => null });
  class FixtureNotification { static permission = 'granted'; title: string; options: NotificationOptions; constructor(title: string, options: NotificationOptions) { this.title = title; this.options = options; shown.push(this); } close() {} }
  Reflect.set(global, 'Notification', FixtureNotification);
  Reflect.set(global, 'AudioContext', class { currentTime = 0; destination = {}; createOscillator() { return { frequency: {}, connect: (node: object) => node, start() {}, stop() {} }; } createGain() { const gain = { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (node: object) => node }; return gain; } });
  Reflect.set(global, 'fetch', async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : undefined }); return fetchResult(posts.length); });
  return { values, shown, posts, setFocus: (value: boolean) => { focused = value; }, respond: (next: (count: number) => MockResponse) => { fetchResult = next; }, denyNotifications: () => { FixtureNotification.permission = 'denied'; } };
}

test('OBSRM: stale saved page and view preserve other preferences and the remaining page order', () => {
  const env = browser(), use = loader();
  const saved = { navOrder: 'customize,observability,loveSpot,canvas,experimentLab', view: 'observability', softWrap: false, defaultFolder: '/work' };
  env.values.set('elpis-preferences-v1', JSON.stringify(saved));
  const loaded = use('lib/preferences.ts').readPreferences();
  const { arrange } = use('lib/nav-order.ts');
  const pages = ['experimentLab', 'canvas', 'loveSpot', 'customize'].map(id => ({ id }));
  const order = () => arrange(pages, loaded.navOrder.split(',')).map(page => page.id);
  assert.deepEqual(order(), ['customize', 'loveSpot', 'canvas', 'experimentLab']);
  assert.equal(loaded.softWrap, false); assert.equal(loaded.defaultFolder, '/work');
  assert.equal(Object.hasOwn(loaded, 'view'), false, 'a retired view cannot be restored from preferences');
  // Negative control: the same saved data must expose a loader which dereferences an unknown page.
  const unsafe = () => loaded.navOrder.split(',').map(id => (pages.find(page => page.id === id) as { id: string }).id);
  assert.throws(unsafe, TypeError, 'this fixture detects an unknown-id loading regression');
  assert.equal(env.values.get('elpis-preferences-v1'), JSON.stringify(saved), 'loading does not rewrite saved data');
});

test('OBSRM: empty, partial, repeated and long legacy orders load through the real preference parser', () => {
  const defaults = ['experimentLab', 'canvas', 'loveSpot', 'customize'];
  const cases = [
    ['', defaults],
    ['observability', defaults],
    ...[0, 2, 4].map(position => {
      const order = ['customize', 'loveSpot', 'canvas', 'experimentLab'];
      const saved = [...order]; saved.splice(position, 0, 'observability'); return [saved.join(','), order];
    }),
    ['loveSpot,observability,loveSpot', ['loveSpot', 'experimentLab', 'canvas', 'customize']],
    [`${'unknown-'.repeat(1000)},customize,${'observability,'.repeat(200)}`, ['customize', 'experimentLab', 'canvas', 'loveSpot']],
    [false, defaults],
  ];
  for (const [navOrder, expected] of cases) {
    const env = browser(), use = loader();
    env.values.set('elpis-preferences-v1', JSON.stringify({ navOrder, view: 'observability' }));
    const loaded = use('lib/preferences.ts').readPreferences();
    const { arrange } = use('lib/nav-order.ts');
    assert.deepEqual(arrange(defaults.map(id => ({ id })), loaded.navOrder.split(',')).map(page => page.id), expected);
    assert.deepEqual(loader()('lib/preferences.ts').readPreferences(), loaded, 'a fresh module after restart reads the same preferences');
  }
});

test('a saved conversation cannot silently select its character for BB', () => {
  browser();
  const { pinnedCharacterId } = loader()('lib/use-love-chat-characters.ts');
  const saved = { selectedCharacter: 'palette-violet', pinnedCharacter: '', loveChatCharacters: JSON.stringify({ older: 'palette-violet' }) };
  assert.equal(pinnedCharacterId(saved), 'elpis', 'a previously restored Violet conversation still opens the original BB');
  assert.equal(pinnedCharacterId({ ...saved, selectedCharacter: 'custom-own' }), 'custom-own', 'a prior independent choice survives the upgrade');
  assert.equal(pinnedCharacterId({ ...saved, pinnedCharacter: 'palette-violet' }), 'palette-violet', 'the picker can explicitly choose Violet');
  assert.equal(pinnedCharacterId({ ...saved, pinnedCharacter: 'custom-own' }), 'custom-own', 'opening Violet leaves a custom pin alone');
});

test('each Love Spot chat keeps its character: the newest takes the current one, older ones were Matilda', () => {
  browser(); const { assignCharacters, speaksAsMatilda } = loader()('lib/use-love-chat-characters.ts');
  const chats = [{ id: 'first', createdAt: 1 }, { id: 'second', createdAt: 2 }];
  const assigned = assignCharacters(chats, {}, 'palette-gold');
  assert.deepEqual(assigned, { first: 'elpis', second: 'palette-gold' });
  const preferences = { loveChatCharacters: JSON.stringify(assigned), selectedCharacter: 'custom-own', selectedPalette: 'elpis' };
  assert.equal(speaksAsMatilda(preferences, 'first'), true);
  assert.equal(speaksAsMatilda(preferences, 'second'), false);
  assert.equal(speaksAsMatilda(preferences), false);
  assert.equal(speaksAsMatilda({ ...preferences, selectedCharacter: 'elpis' }), true);
  assert.equal(assignCharacters(chats, assigned, 'palette-rose'), null);
  assert.equal(assignCharacters([...chats, { id: 'third', createdAt: 3 }], assigned, 'palette-rose')?.third, 'palette-rose');
});

test('page and theme shortcuts work from the message box and leave the browser and terminal their own keys', () => {
  browser(); const shortcuts = loader()('lib/shortcuts.ts');
  const ctrl = { ctrlKey: true };
  for (const [key, id] of [['L', 'go-loveSpot'], ['E', 'go-mother'], ['G', 'go-canvas'], ['U', 'go-customize'], ['O', 'go-observability']] as const) {
    assert.deepEqual(shortcuts.shortcutFor(press(key.toLowerCase(), `Key${key}`, ctrl), true), { id });
    assert.equal(shortcuts.shortcutInScope(id, 'chat', false, false), true);
    assert.equal(shortcuts.shortcutInScope(id, 'chat', false, true), false);
  }
  assert.deepEqual(shortcuts.shortcutFor(press('L', 'KeyL', { ctrlKey: true, shiftKey: true }), false), { id: 'theme' });
});

test('custom app shortcuts replace defaults, disable, reset and reload without changing typing or native gestures', () => {
  browser(); const use = loader();
  const preferences = use('lib/preferences.ts'), shortcuts = use('lib/shortcuts.ts');
  const original = press(',', 'Comma', { ctrlKey: true });
  const custom = press('y', 'KeyY', { ctrlKey: true, altKey: true });
  assert.deepEqual(shortcuts.shortcutFor(original, true), { id: 'settings' });
  preferences.savePreferences({ shortcutBindings: JSON.stringify({ settings: 'Ctrl+Alt+Y', search: '' }) });
  assert.deepEqual(shortcuts.shortcutFor(custom, true), { id: 'settings' });
  assert.equal(shortcuts.shortcutFor(original, false), null);
  assert.equal(shortcuts.shortcutFor(press('K', 'KeyK', { ctrlKey: true, shiftKey: true }), false), null);
  assert.equal(shortcuts.shortcutConflict('settings', 'Ctrl+N', preferences.readPreferences()), 'New chat');
  assert.equal(shortcuts.shortcutConflict('settings', 'Shift+Super+N', preferences.readPreferences()), 'New Session in New Window');
  assert.equal(shortcuts.shortcutConflict('settings', 'Alt+Left', preferences.readPreferences()), 'Back to the previous chat or page');
  assert.equal(loader()('lib/shortcuts.ts').configuredShortcuts(preferences.readPreferences()).find(item => item.id === 'settings')?.keys[0], 'Ctrl+Alt+Y');
  assert.deepEqual(shortcuts.shortcutFor(press('z', 'KeyZ', { ctrlKey: true }), true), null, 'typing keeps native undo');
  assert.deepEqual(shortcuts.shortcutFor(press('1', 'Digit1', { altKey: true }), false), { id: 'go-to-chat', index: 0 });
  for (const saved of ['{broken', '[]', 'null', '{"obsolete":"Ctrl+Y","settings":42}']) {
    preferences.savePreferences({ shortcutBindings: saved });
    assert.deepEqual(shortcuts.shortcutFor(original, false), { id: 'settings' });
  }
  preferences.savePreferences({ shortcutBindings: '{}' });
  assert.deepEqual(shortcuts.shortcutFor(original, false), { id: 'settings' });
  assert.equal(shortcuts.shortcutFor(custom, false), null);
  assert.equal(shortcuts.keyCombination(press('{', 'BracketLeft', { ctrlKey: true, shiftKey: true })), 'Ctrl+Shift+[');
  assert.equal(shortcuts.keyCombination(press('Control', 'ControlLeft', { ctrlKey: true })), null);
});

test('focused text keeps native undo and redo even when app bindings conflict', () => {
  browser(); const use = loader();
  const preferences = use('lib/preferences.ts'), shortcuts = use('lib/shortcuts.ts');
  preferences.savePreferences({ shortcutBindings: JSON.stringify({ archive: 'Ctrl+Z', settings: 'Ctrl+Shift+Z', 'new-chat': 'Ctrl+Y', rename: 'Ctrl+Alt+Y' }) });
  for (const event of [
    press('z', 'KeyZ', { ctrlKey: true }),
    press('Z', 'KeyZ', { ctrlKey: true, shiftKey: true }),
    press('y', 'KeyY', { ctrlKey: true }),
    press('ظ', 'KeyZ', { ctrlKey: true }),
    press('ظ', 'KeyZ', { ctrlKey: true, shiftKey: true }),
    press('\u0652', 'KeyZ', { ctrlKey: true, shiftKey: true }),
    press('~', 'KeyZ', { ctrlKey: true, shiftKey: true }),
    press('غ', 'KeyY', { ctrlKey: true }),
  ]) assert.equal(shortcuts.shortcutFor(event, true), null, 'the focused editor owns undo and redo');
  assert.deepEqual(shortcuts.shortcutFor(press('y', 'KeyY', { ctrlKey: true }), false), { id: 'new-chat' });
  assert.deepEqual(shortcuts.shortcutFor(press('y', 'KeyY', { ctrlKey: true }), true, 'none'), { id: 'new-chat' }, 'a checkbox is not a text editor');
  assert.deepEqual(shortcuts.shortcutFor(press('y', 'KeyY', { ctrlKey: true }), true, 'read-only'), { id: 'new-chat' }, 'a read-only field cannot undo an edit');
  assert.deepEqual(shortcuts.shortcutFor(press('y', 'KeyY', { ctrlKey: true, altKey: true }), true), { id: 'rename' });
  assert.equal(shortcuts.shortcutFor({ ...press('z', 'KeyZ', { ctrlKey: true }), defaultPrevented: true }, false), null, 'a focused component already handled the key');
  assert.equal(shortcuts.shortcutFor({ ...press('z', 'KeyZ', { ctrlKey: true }), isComposing: true }, false), null, 'an input method owns unfinished composition');
  preferences.savePreferences({ shortcutBindings: '{}' });
  assert.deepEqual(shortcuts.shortcutFor(press('ظ', 'KeyZ', { ctrlKey: true }), false), { id: 'undo-delete' });
  // Outside a text field the shared rule's redo keys redo the last chat action; inside one they stay the field's.
  for (const event of [press('Z', 'KeyZ', { ctrlKey: true, shiftKey: true }), press('y', 'KeyY', { ctrlKey: true }), press('ظ', 'KeyZ', { ctrlKey: true, shiftKey: true })]) {
    assert.deepEqual(shortcuts.shortcutFor(event, false), { id: 'redo-chat' });
    assert.equal(shortcuts.shortcutFor(event, true), null);
  }
});

test('shortcut search preserves native text keys across keyboard layouts', () => {
  browser(); const use = loader();
  const preferences = use('lib/preferences.ts'), shortcuts = use('lib/shortcuts.ts');
  const ctrl = { ctrlKey: true };
  for (const event of [press('z', 'KeyZ', ctrl), press('Z', 'KeyZ', { ...ctrl, shiftKey: true }), press('y', 'KeyY', ctrl), press('ظ', 'KeyZ', ctrl), press('غ', 'KeyY', ctrl), press('ر', 'KeyV', ctrl)]) {
    assert.equal(shortcuts.shortcutSearchKey(event), null, 'search keeps native editing keys');
  }
  assert.equal(shortcuts.shortcutSearchKey(press('K', 'KeyK', { ...ctrl, shiftKey: true })), 'Ctrl+Shift+K');
  assert.deepEqual(shortcuts.shortcutFor(press(';', 'KeyZ', ctrl), true), { id: 'side-chat' }, 'Dvorak punctuation is not Persian undo');
  assert.equal(shortcuts.isNativeTextShortcut(press('z', 'KeyZ', { metaKey: true }), { platform: 'MacIntel' }), true);
  assert.equal(shortcuts.isNativeTextShortcut(press('z', 'KeyZ', ctrl), { platform: 'MacIntel' }), false);
  assert.equal(shortcuts.isNativeTextShortcut(press('y', 'KeyY', { metaKey: true }), { platform: 'MacIntel' }), false);
  preferences.savePreferences({ shortcutBindings: JSON.stringify({ search: 'Ctrl+V' }) });
  assert.equal(shortcuts.shortcutFor(press('ر', 'KeyV', ctrl), true), null, 'a custom binding does not steal paste');
  assert.deepEqual(shortcuts.shortcutFor(press('v', 'KeyV', ctrl), false), { id: 'search' });
  assert.equal(shortcuts.isNativeTextShortcut(press('w', 'KeyZ', ctrl)), false, 'Latin AZERTY W is not undo');
  assert.deepEqual(shortcuts.shortcutFor(press('w', 'KeyZ', ctrl), true), { id: 'close-tab' });
  preferences.savePreferences({ shortcutBindings: JSON.stringify({ settings: 'Ctrl+Super+Y' }) });
  assert.deepEqual(shortcuts.shortcutFor(press('y', 'KeyY', { ctrlKey: true, metaKey: true }), true), { id: 'settings' });
  preferences.savePreferences({ shortcutBindings: JSON.stringify({ settings: 'Super+Y' }) });
  assert.deepEqual(shortcuts.shortcutFor(press('y', 'KeyY', { metaKey: true }), true), { id: 'settings' }, 'Super+Y remains available on Linux');
});

test('deleted-chat undo stays in chat or the focused chat sidebar', () => {
  browser(); const shortcuts = loader()('lib/shortcuts.ts');
  assert.equal(shortcuts.shortcutInScope('undo-delete', 'chat', false), true);
  assert.equal(shortcuts.shortcutInScope('undo-delete', 'loveSpot', true), true);
  assert.equal(shortcuts.shortcutInScope('undo-delete', 'loveSpot', false), false);
  assert.equal(shortcuts.shortcutInScope('undo-delete', 'canvas', false), false);
  assert.equal(shortcuts.shortcutInScope('undo-delete', 'chat', false, true), false, 'the focused side panel keeps its own history');
  assert.equal(shortcuts.shortcutInScope('undo-delete', 'chat', true, true), false, 'a focused menu owns its keys even if opened from the sidebar');
  assert.equal(shortcuts.shortcutInScope('redo-chat', 'chat', false), true);
  assert.equal(shortcuts.shortcutInScope('redo-chat', 'canvas', false), false, 'Workflows keeps its own redo');
  assert.equal(shortcuts.shortcutInScope('new-chat', 'loveSpot', false), true);
});

test('app and Quick Entry share recording without triggering the old shortcut; Quick Entry keeps its reserved keys', () => {
  browser(); const use = loader(), { ShortcutRecorder } = use('components/settings/system-settings.tsx');
  const recorded: string[] = [], refused: string[] = [], calls: string[] = [];
  const props = { label: 'Test shortcut', shortcut: '', onRecord: (key: string) => recorded.push(key), onRefuse: (text: string) => refused.push(text) };
  const press = (overrides = {}) => ({ code: 'KeyN', key: 'n', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false,
    preventDefault: () => calls.push('prevent'), stopPropagation: () => calls.push('stop'),
    nativeEvent: { stopImmediatePropagation: () => calls.push('immediate') }, ...overrides });
  ShortcutRecorder(props).props.onKeyDown(press());
  assert.equal(recorded.length, 0); assert.ok(refused[0]); assert.match(refused[0], /reserved/);
  ShortcutRecorder({ ...props, reserved: [] }).props.onKeyDown(press());
  assert.deepEqual(recorded, ['Ctrl+N']); assert.deepEqual(calls.slice(-3), ['prevent', 'stop', 'immediate']);
  const before = calls.length;
  ShortcutRecorder(props).props.onKeyDown(press({ code: 'Tab', key: 'Tab', ctrlKey: false }));
  assert.equal(calls.length, before, 'plain Tab leaves the recorder');
});

test('preferences keep valid choices on this device, and the desktop reads the same close setting', () => {
  const env = browser(), use = loader();
  const { readPreferences, savePreferences, DEFAULT_PREFERENCES, PREFERENCES_KEY } = use('lib/preferences.ts');
  assert.deepEqual(readPreferences(), DEFAULT_PREFERENCES);
  savePreferences({ sendShortcut: 'modEnter', confirmClose: true, defaultFolder: '/work' });
  const savedValue = env.values.get(PREFERENCES_KEY); assert.ok(savedValue); const saved = JSON.parse(savedValue);
  assert.equal(saved.sendShortcut, 'modEnter'); assert.equal(saved.defaultFolder, '/work');
  assert.equal(closeNeedsConfirmation({ read: () => Object.fromEntries(env.values) }), true);
  env.values.set(PREFERENCES_KEY, JSON.stringify({ sendShortcut: 'always', followUp: 'queue', defaultFolder: 'relative', showContextUsage: 'yes' }));
  const fresh = loader()('lib/preferences.ts').readPreferences();
  assert.deepEqual([fresh.sendShortcut, fresh.followUp, fresh.defaultFolder, fresh.showContextUsage], ['enter', 'queue', '', true], 'unknown or unsafe values fall back to defaults (the context ring is on by default, as in the ChatGPT app)');
  env.values.set(PREFERENCES_KEY, JSON.stringify({ accent: 'chartreuse', profileName: `  ${'M'.repeat(60)}  ` }));
  const recovered = loader()('lib/preferences.ts').readPreferences();
  assert.equal(recovered.accent, 'amber', 'an unknown saved accent recovers to the default');
  assert.equal(recovered.profileName, 'M'.repeat(40), 'the name is trimmed and kept to 40 characters');
  savePreferences({ profileName: 'Masih' });
  const renamed = env.values.get(PREFERENCES_KEY); assert.ok(renamed); assert.equal(JSON.parse(renamed).profileName, 'Masih', 'a new name is saved');
});

test('send shortcut, hint and new-chat folder follow the saved preferences', () => {
  browser();
  const { isSendKey, newChatFolder } = loader()('lib/preferences.ts');
  const key = (extra = {}) => ({ key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, nativeEvent: { isComposing: false }, ...extra });
  const enter = { sendShortcut: 'enter' }, mod = { sendShortcut: 'modEnter' };
  assert.equal(isSendKey(key(), enter), true);
  assert.equal(isSendKey(key({ altKey: true }), enter), false, 'a queue shortcut cannot submit an idle draft');
  assert.equal(isSendKey(key({ shiftKey: true }), enter), false);
  assert.equal(isSendKey(key({ nativeEvent: { isComposing: true } }), enter), false);
  assert.equal(isSendKey(key(), mod), false, 'Enter inserts a new line when Ctrl+Enter sends');
  assert.equal(isSendKey(key({ ctrlKey: true }), mod), true);
  assert.equal(isSendKey(key({ metaKey: true }), mod), true);
  assert.equal(isSendKey(key({ key: 'a', ctrlKey: true }), mod), false);
  assert.equal(newChatFolder(' /project ', { defaultFolder: '/default' }), '/project');
  assert.equal(newChatFolder('', { defaultFolder: '/default' }), '/default');
  assert.equal(newChatFolder('', { defaultFolder: '' }), '');
});

test('the follow-up hint, tooltip and summary name the keys that followUpKey really acts on, under every setting', () => {
  browser();
  const { followUpChoices, followUpHint, followUpTooltip, followUpSummary, followUpKey } = loader()('lib/preferences.ts');
  const press = { 'Enter': {}, 'Ctrl+Enter': { ctrlKey: true }, 'Ctrl+Shift+Enter': { ctrlKey: true, shiftKey: true } };
  const key = (extra = {}) => ({ key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, nativeEvent: { isComposing: false }, ...extra });
  const texts: Record<string, string[]> = {};
  for (const sendShortcut of ['enter', 'modEnter'] as const) for (const followUp of ['steer', 'queue'] as const) {
    const settings = { sendShortcut, followUp };
    const altN = { key: 'n', altKey: true };
    for (const shortcut of [altN, { ...altN, code: 'KeyN', key: 'د' }, { altKey: true }]) {
      assert.equal(followUpKey(key(shortcut), settings), 'queue');
      for (const extra of [{ ctrlKey: true }, { shiftKey: true }, { metaKey: true }, { repeat: true }, { nativeEvent: { isComposing: true } }])
        assert.equal(followUpKey(key({ ...shortcut, ...extra }), settings), null);
    }
    for (const choice of followUpChoices(settings)) assert.equal(followUpKey(key(press[choice.keys as keyof typeof press]), settings), choice.follow, `${sendShortcut}/${followUp}: ${choice.keys} is ${choice.label}`);
    texts[`${sendShortcut}/${followUp}`] = [followUpHint(settings), followUpTooltip(settings), followUpSummary(settings)];
  }
  assert.deepEqual(texts['enter/steer'], ['Enter to send, Ctrl+Enter or Alt+Enter to queue for later', 'Send (Enter)\nQueue for later (Ctrl+Enter or Alt+Enter)', 'While Elpis runs, Enter sends the message into the current run and Ctrl+Enter or Alt+Enter queues it for later.']);
  assert.deepEqual(texts['enter/queue'], ['Enter or Alt+Enter to queue for later, Ctrl+Enter to send now', 'Queue for later (Enter or Alt+Enter)\nSend now (Ctrl+Enter)', 'While Elpis runs, Enter or Alt+Enter queues the message for later and Ctrl+Enter sends it into the current run.']);
  assert.deepEqual(texts['modEnter/steer'], ['Ctrl+Enter to send, Ctrl+Shift+Enter or Alt+Enter to queue for later', 'Send (Ctrl+Enter)\nQueue for later (Ctrl+Shift+Enter or Alt+Enter)', 'While Elpis runs, Ctrl+Enter sends the message into the current run and Ctrl+Shift+Enter or Alt+Enter queues it for later.']);
});

test('queued follow-ups wait for a completed turn, survive stops and failures, and steer only when chosen', async () => {
  const env = browser(), use = loader();
  const { savePreferences } = use('lib/preferences.ts');
  const { queueFollowUp, sendQueuedFollowUp, sendFollowUpNow } = use('lib/follow-ups.ts');
  assert.equal(queueFollowUp('T', 'steered instead'), false, 'Steer is the default');
  savePreferences({ followUp: 'queue' });
  assert.equal(queueFollowUp('T', 'first', [{ id: 'a', type: 'text', name: 'notes.txt' }]), true);
  assert.equal(queueFollowUp('T', 'second'), true);
  await sendQueuedFollowUp('turn/completed', { threadId: 'T', turn: { status: 'interrupted' } });
  await sendQueuedFollowUp('turn/started', { threadId: 'T', turn: { status: 'completed' } });
  assert.deepEqual([...env.posts], [], 'a stopped turn sends nothing');
  env.respond(count => count === 1 ? { ok: false, status: 409, json: async () => ({ error: 'This conversation is running. Use Steer with its active turn ID.' }) } : { ok: true, json: async () => ({ turn: { id: 'next' } }) });
  await sendQueuedFollowUp('turn/completed', { threadId: 'T', turn: { status: 'completed' } });
  assert.deepEqual(env.posts.map(post => [post.url, post.body]), [
    ['/api/threads/T/turns', { text: 'first', attachments: [{ id: 'a', type: 'text', name: 'notes.txt' }] }],
    ['/api/threads/T/turns', { text: 'first', attachments: [{ id: 'a', type: 'text', name: 'notes.txt' }] }],
  ], 'a just-finished thread is retried, once per 409');
  env.respond(() => ({ ok: false, status: 502, json: async () => ({ error: 'Elpis rejected the operation' }) }));
  await assert.rejects(sendQueuedFollowUp('turn/completed', { threadId: 'T', turn: { status: 'completed' } }), /rejected/);
  env.respond(() => ({ ok: true, json: async () => ({}) }));
  await sendFollowUpNow('T', 'missing-id', 'turn-1');
  assert.equal(env.posts.length, 3, 'unknown queue entries send nothing');
});

test('a queued message sent now steers the running turn; another chat finishing leaves it queued', async () => {
  const env = browser(), use = loader();
  use('lib/preferences.ts').savePreferences({ followUp: 'queue' });
  const queue = use('lib/follow-ups.ts');
  Object.defineProperty(globalThis.crypto, 'randomUUID', { value: () => 'queued-1', configurable: true });
  try { queue.queueFollowUp('R', 'now please'); } finally { Reflect.deleteProperty(globalThis.crypto, 'randomUUID'); }
  await queue.sendQueuedFollowUp('turn/completed', { threadId: 'other', turn: { status: 'completed' } });
  assert.equal(env.posts.length, 0);
  await queue.sendFollowUpNow('R', 'queued-1', 'turn-9');
  assert.deepEqual(env.posts.map(post => [post.url, post.body]), [['/api/threads/R/steer', { text: 'now please', expectedTurnId: 'turn-9' }]]);
  await queue.sendQueuedFollowUp('turn/completed', { threadId: 'R', turn: { status: 'completed' } });
  assert.equal(env.posts.length, 1, 'a message sent now is not sent again');
});

test('notifications follow the turn and input choices, skip agents and stopped turns, and notify once', () => {
  const env = browser({ focused: false }), use = loader();
  const { savePreferences } = use('lib/preferences.ts');
  const { notifyRuntimeEvent, notifyApproval } = use('lib/notifications.ts');
  const threads = [{ id: 'root', name: 'Fix the parser' }, { id: 'child', name: 'Check docs', parentThreadId: 'root' }];
  const done = (threadId: string, id: string, status = 'completed') => notifyRuntimeEvent('turn/completed', { threadId, turn: { id, status } }, threads);
  done('root', 't1'); done('root', 't1');
  done('child', 't2'); done('root', 't3', 'interrupted'); done('unknown', 't4');
  assert.deepEqual(env.shown.map(item => [item.title, item.options.body, item.options.silent]), [['Elpis finished', 'Fix the parser', true]]);
  env.setFocus(true); done('root', 't5');
  assert.equal(env.shown.length, 1, 'Only when unfocused stays quiet while you look at Elpis');
  savePreferences({ turnNotifications: 'always' }); done('root', 't6', 'failed');
  assert.equal(env.shown.at(-1)?.title, 'Elpis stopped with an error');
  savePreferences({ turnNotifications: 'never' }); env.setFocus(false); done('root', 't7');
  assert.equal(env.shown.length, 2);
  const approval = { id: 'a1', ownerThreadId: 'root', method: 'item/commandExecution/requestApproval', params: { threadId: 'root', reason: 'Run the tests' } };
  notifyApproval(approval, threads); notifyApproval(approval, threads);
  assert.deepEqual([env.shown.length, env.shown.at(-1)?.title, env.shown.at(-1)?.options.body], [3, 'Elpis needs your approval', 'Fix the parser · Run the tests']);
  savePreferences({ inputNotifications: false });
  notifyApproval({ ...approval, id: 'a2' }, threads);
  assert.equal(env.shown.length, 3);
  env.denyNotifications();
  savePreferences({ turnNotifications: 'always' }); done('root', 't8');
  assert.equal(env.shown.length, 3, 'nothing is shown without permission');
});

test('a chat that answers on its own after its background jobs end notifies once, for the turn the person started', () => {
  const env = browser({ focused: false }), use = loader();
  const { notifyRuntimeEvent } = use('lib/notifications.ts');
  const threads = [{ id: 'hermes', name: 'Hermes' }];
  const event = (method: string, params: object) => notifyRuntimeEvent(method, { threadId: 'hermes', ...params }, threads);
  event('turn/started', { turn: { id: 'asked', status: 'inProgress' } });
  event('item/started', { turnId: 'asked', item: { type: 'userMessage' } });
  event('turn/completed', { turn: { id: 'asked', status: 'completed' } });
  for (const id of ['job-1', 'job-2', 'job-3']) {
    event('turn/started', { turn: { id, status: 'inProgress' } });
    event('item/started', { turnId: id, item: { type: 'agentMessage' } });
    event('turn/completed', { turn: { id, status: 'completed' } });
  }
  assert.deepEqual(env.shown.map(item => item.title), ['Elpis finished'], 'Claude\'s own follow-up turns stay silent');
  event('turn/completed', { turn: { id: 'running-before-the-window-opened', status: 'completed' } });
  assert.equal(env.shown.length, 2, 'a turn whose start this window did not see still notifies');
});

test('queued follow-ups survive a reload or restart and still wait for a completed turn (R4)', async () => {
  const env = browser();
  const before = loader();
  before('lib/preferences.ts').savePreferences({ followUp: 'queue' });
  assert.equal(before('lib/follow-ups.ts').queueFollowUp('T', 'keep me through a restart'), true);
  const after = loader();
  const { queuedFollowUps, sendQueuedFollowUp } = after('lib/follow-ups.ts');
  assert.deepEqual(queuedFollowUps('T').map(item => item.text), ['keep me through a restart'], 'the restarted app still holds the queue');
  assert.deepEqual([...env.posts], [], 'restoring the queue sends nothing by itself');
  env.respond(() => ({ ok: true, json: async () => ({ turn: { id: 'after-restart' } }) }));
  await sendQueuedFollowUp('turn/completed', { threadId: 'T', turn: { status: 'completed' } });
  assert.deepEqual(env.posts.map(post => post.body?.text), ['keep me through a restart']);
  assert.deepEqual(loader()('lib/follow-ups.ts').queuedFollowUps('T'), [], 'a sent message is not restored again');
  env.values.set('elpis-follow-ups-v1', '{"T":[{"text":42}]}');
  assert.deepEqual(loader()('lib/follow-ups.ts').queuedFollowUps('T'), [], 'a damaged saved queue is ignored, not sent');
});

test('saved character identity controls portraits and automatic voice even when names collide', () => {
  browser();
  const { conversationSpeaker } = loader()('lib/use-love-chat-characters.ts');
  const custom = { id: 'custom-copy', name: 'Matilda', portrait: { url: 'saved.png' }, themeId: null, personality: '', description: '' };
  const saved = { ice: 'palette-paper', original: 'elpis', copy: custom.id };
  const speaker = (id: string, name = 'Love Spot') => conversationSpeaker({ id, name }, saved, [custom]);
  assert.equal(speaker('ice').name, 'Ice');
  assert.equal(speaker('ice').kind, 'character');
  assert.equal(speaker('ice', 'Renamed chat').kind, 'character');
  assert.deepEqual(speaker('original'), { kind: 'matilda', name: 'Matilda' });
  assert.deepEqual(speaker('copy'), { kind: 'character', name: 'Matilda', image: 'saved.png' });
  assert.equal(conversationSpeaker({ id: 'copy', name: 'Love Spot' }, saved, []).kind, 'character');
  assert.deepEqual(conversationSpeaker({ id: 'worker', agentNickname: 'Matilda' }, saved, []), { kind: 'agent', name: 'Matilda' });
  assert.equal(speaker('legacy', 'Love Spot · Writer').name, 'Writer');
  assert.equal(speaker('legacy', 'Love Spot · Matilda').kind, 'matilda');
});

test('a missing acknowledgement survives a restart and no later completion retries it automatically', async () => {
  const env = browser(), use = loader();
  use('lib/preferences.ts').savePreferences({ followUp: 'queue' });
  const queue = use('lib/follow-ups.ts');
  queue.queueFollowUp('T', 'check before repeating');
  queue.queueFollowUp('T', 'next');
  const completion = (id: string) => ({ threadId: 'T', turn: { id, status: 'completed' } });
  await assert.rejects(queue.sendQueuedFollowUp('turn/completed', completion('original')), /did not acknowledge/);
  const reopened = loader()('lib/follow-ups.ts');
  await reopened.sendQueuedFollowUp('turn/completed', completion('late'));
  assert.deepEqual(env.posts.map(post => post.body?.text), ['check before repeating']);
  const [unconfirmed] = reopened.queuedFollowUps('T');
  assert.ok(unconfirmed?.unconfirmed);
  env.respond(() => ({ ok: true, json: async () => ({ turn: { id: 'retry' } }) }));
  await reopened.sendFollowUpNow('T', unconfirmed.id);
  assert.deepEqual(reopened.queuedFollowUps('T').map(item => item.text), ['next']);
  assert.deepEqual(env.posts.map(post => post.body?.text), ['check before repeating', 'check before repeating']);
});

test('a queued turn that finishes before its acknowledgement releases exactly one more message', async () => {
  const env = browser(), use = loader();
  use('lib/preferences.ts').savePreferences({ followUp: 'queue' });
  const queue = use('lib/follow-ups.ts');
  for (const text of ['one', 'two', 'three']) queue.queueFollowUp('T', text);
  const finish = (id: string) => queue.sendQueuedFollowUp('turn/completed', { threadId: 'T', turn: { id, status: 'completed' } });
  env.respond(count => ({ ok: true, json: async () => {
    if (count === 1) await finish('one');
    return { turn: { id: count === 1 ? 'one' : 'two' } };
  } }));
  await finish('previous');
  assert.deepEqual(env.posts.map(post => post.body?.text), ['one', 'two']);
  assert.deepEqual(queue.queuedFollowUps('T').map(item => item.text), ['three']);
});
