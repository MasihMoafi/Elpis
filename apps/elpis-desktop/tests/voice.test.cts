const { test } = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
import type { Locator, Page } from './playwright-types.mts';
type VoiceBody = { source: string; voice: string; version: string; action: string; enabled: boolean; backend: string | null; everyChat?: boolean; model: string | null; text: string; listened: boolean; events: Record<string, number> };
type VoiceFixture = { page: Page & Pick<import('playwright-core').Page, 'clock'>; composer: Locator; posts: { path: string; body: VoiceBody }[]; errors: string[]; open(id: string): Promise<void>; emit(type: string, data: unknown): void; emitLove(data: unknown): void; loveListening(): number; close(): Promise<void> };
type VoiceOptions = { colorScheme?: string; chat?: [string, string, string][]; threads?: object[]; loveScene?: unknown; routes?: Record<string, (body: VoiceBody, url: URL, response: import('node:http').ServerResponse) => unknown> };
const { fixture }: { fixture(options: VoiceOptions): Promise<VoiceFixture> } = require('./parity-fixture.cts');
type FakeVoicePeer = { connectionState: string; onconnectionstatechange?: () => void; samples: number };
type VoiceTest = { mode: string; tracks: MediaStreamTrack[]; peers: FakeVoicePeer[]; resolve: (() => void) | null; channel?: { onmessage(event: { data: string }): void } };
declare global { interface Window { voiceTest: VoiceTest; voiceLaunches: { microphone: number; peers: number } } }
const { chooseOption, controlValue, leaveSettings, openSettings } = require('./controls.cts');
const { assertCollectionIcon } = require('./collection-icon-assertions.cts');
const fs = require('node:fs/promises');
const path = require('node:path');
async function eventually<T>(check: () => T | Promise<T>, ms = 4000): Promise<T> { const end = Date.now() + ms; for (;;) { try { return await check(); } catch (error) { if (Date.now() > end) throw error; await new Promise(resolve => setTimeout(resolve, 50)); } } }

for (const colorScheme of ['light']) test(`Settings → Voice saves a catalog choice and keeps handoffs private (${colorScheme})`, async () => {
  let voice = 'cove';
  const handoff = '<realtime_delegation><input>Internal voice request</input><transcript_delta>private handoff</transcript_delta></realtime_delegation>';
  const f = await fixture({ colorScheme, chat: [['voice', handoff, 'A normal reply.'], ['typed', 'Keep my typed message.', 'Another reply.']], routes: {
    '/api/voice': () => ({ available: true, voices: ['cove', 'arbor'], voice }),
    '/api/voice/choice': body => { voice = body.voice; return { available: true, voices: ['cove', 'arbor'], voice }; },
    '/api/mcp': () => ({ version: '1', write: { available: true }, servers: [{ name: 'whispertype', enabled: true, whispertype: { backend: 'local', model: null } }] }),
    '/api/tools/transcription': () => ({ available: true, label: 'Local WhisperType' }),
  } });
  try {
    const { page } = f;
    await f.open('chat-a');
    assert.equal(await page.locator('.message.user').count(), 1);
    await page.getByText('Keep my typed message.', { exact: true }).waitFor();
    await openSettings(page, 'Voice');
    const choice = page.getByRole('combobox', { name: 'Voice for calls and reading', exact: true });
    await choice.click(); await page.getByRole('option', { name: 'Arbor', exact: true }).click();
    await page.getByText('Voice saved.', { exact: true }).waitFor();
    const chosen = f.posts.find(row => row.path === '/api/voice/choice'); assert.ok(chosen); assert.equal(chosen.body.voice, 'arbor');
    await page.reload();
    await openSettings(page, 'Voice');
    await page.getByRole('combobox', { name: 'Voice for calls and reading' }).filter({ hasText: 'Arbor' }).waitFor();
    assert.equal(await page.getByRole('textbox', { name: 'OpenRouter transcription model', exact: true }).isVisible(), false);
    for (const width of [1262, 760]) {
      await page.setViewportSize({ width, height: 1000 });
      const bounds = await choice.boundingBox(); assert.ok(bounds); assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
      if (process.env.ELPIS_VOICE_SHOTS) {
        await fs.mkdir(process.env.ELPIS_VOICE_SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(process.env.ELPIS_VOICE_SHOTS, `voice-${colorScheme}-${width}.png`) });
      }
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('one Settings choice follows the active reader through two voice changes and a reload', async () => {
  let reader: { source: string; voice: string | null } = { source: 'local', voice: null };
  let call = 'juniper';
  const voices = ['sol', 'juniper', 'cove'];
  const f = await fixture({ routes: {
    '/api/voice': () => ({ available: true, voices, voice: call }),
    '/api/voice/choice': body => {
      call = body.voice;
      reader = { source: 'chatgpt', voice: call };
      return { available: true, voices, voice: call };
    },
    '/api/read-aloud': () => ({ ...reader, available: true, localAvailable: true, hasJessica: true }),
    '/api/read-aloud/settings': body => {
      reader = { source: body.source, voice: body.voice };
      return { ...reader, model: null };
    },
    '/api/mcp': () => ({ version: '1', write: { available: true }, servers: [] }),
    '/api/tools/transcription': () => ({ available: false }),
  } });
  try {
    await openSettings(f.page, 'Voice');
    const picker = f.page.getByRole('combobox', { name: 'Voice for calls and reading', exact: true });
    await picker.filter({ hasText: 'Installed reader' }).waitFor();
    for (const voice of ['juniper', 'sol', 'af_jessica', 'cove']) {
      await chooseOption(picker, voice);
      await eventually(async () => {
        assert.equal(reader.voice, voice);
        assert.equal(await controlValue(picker), voice);
        assert.equal(call, voice === 'af_jessica' ? 'sol' : voice);
      });
    }
    assert.deepEqual(f.posts.filter(row => row.path === '/api/voice/choice').map(row => row.body.voice), ['juniper', 'sol', 'cove']);
    assert.deepEqual(f.posts.filter(row => row.path === '/api/read-aloud/settings').map(row => row.body), [
      { source: 'local', model: null, voice: 'af_jessica' },
    ]);
    await f.page.reload();
    await openSettings(f.page, 'Voice');
    await picker.filter({ hasText: 'Cove' }).waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('ChatGPT text reading stays selected when a different call voice is saved', async () => {
  let call = 'juniper', reading = 'af_jessica';
  const status = () => ({ available: true, voices: ['sol', 'juniper'], voice: call });
  const f = await fixture({ routes: {
    '/api/voice': status,
    '/api/voice/choice': body => {
      assert.deepEqual(body, { voice: 'sol', callsOnly: true });
      call = body.voice;
      return status();
    },
    '/api/read-aloud': () => ({
      source: 'local', voice: reading, available: true, localAvailable: true, hasJessica: true, hasChatGPTReader: true,
    }),
    '/api/read-aloud/settings': body => {
      assert.deepEqual(body, { source: 'local', model: null, voice: 'af_ChatGPT' });
      reading = body.voice;
      return body;
    },
    '/api/mcp': () => ({ version: '1', write: { available: true }, servers: [] }),
    '/api/tools/transcription': () => ({ available: false }),
  } });
  try {
    await openSettings(f.page, 'Voice');
    const picker = (name: string) => f.page.getByRole('combobox', { name, exact: true });
    const read = picker('Read Aloud'), calls = picker('Voice calls');
    await calls.waitFor();
    await chooseOption(read, 'af_ChatGPT');
    await eventually(async () => assert.equal(reading, 'af_ChatGPT'));
    assert.equal(call, 'juniper');
    await chooseOption(calls, 'sol');
    await eventually(async () => assert.equal(call, 'sol'));
    await f.page.reload();
    await openSettings(f.page, 'Voice');
    await calls.waitFor();
    assert.equal(await controlValue(calls), 'sol');
    assert.equal(await controlValue(read), 'af_ChatGPT');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Dictate with changes the open composer without recording, sending or switching chats', async () => {
  let version = 0, catalogs = 0;
  let voice: { backend: string | null; model: string | null; everyChat: boolean } = { backend: null, model: null, everyChat: false };
  const f = await fixture({ routes: {
    '/api/voice': () => ({ available: false }),
    '/api/mcp': body => {
      if (body) {
        assert.equal(body.version, String(version++));
        assert.equal(body.action, 'whispertype');
        assert.equal(typeof body.everyChat, 'boolean');
        voice = { backend: body.backend, model: body.model, everyChat: !!body.everyChat };
      }
      return { version: String(version), write: { available: true }, servers: [{ name: 'whispertype', enabled: false, whispertype: voice }] };
    },
    '/api/tools/transcription': () => voice.everyChat
      ? { available: true, backend: voice.backend, label: voice.backend === 'codex' ? 'ChatGPT sign-in' : 'OpenRouter' }
      : { available: false, reason: 'Missing provider transcription' },
    '/api/models': (_body, url) => {
      if (url.searchParams.get('outputModality') !== 'transcription') return { data: [] };
      catalogs++;
      return { data: [{ id: 'openai/whisper', model: 'openai/whisper', displayName: 'Audio model' }] };
    },
  } });
  try {
    const { page } = f;
    await f.open('chat-a');
    await f.composer.fill('Preserve this draft');
    const mic = page.getByRole('button', { name: 'Dictate message', exact: true });
    const save = page.getByRole('button', { name: 'Save transcription settings' });
    const routes = page.getByRole('radiogroup', { name: 'Dictate with' });
    await eventually(async () => assert.equal(await mic.getAttribute('title'), 'Missing provider transcription'));
    for (const [choice, title] of [['ChatGPT', 'ChatGPT sign-in'], ['OpenRouter', 'OpenRouter'], ['Per chat', 'Missing provider transcription']] as const) {
      await openSettings(page, 'Voice');
      await routes.getByRole('radio', { name: choice, exact: true }).click();
      if (choice === 'ChatGPT') assert.equal(catalogs, 0);
      if (choice === 'OpenRouter') {
        assert.equal(await save.isDisabled(), true);
        await chooseOption(page.getByRole('combobox', { name: 'OpenRouter transcription model', exact: true }), 'openai/whisper');
      }
      await save.click();
      await page.getByText('Transcription settings saved.', { exact: true }).waitFor();
      await leaveSettings(page);
      await eventually(async () => assert.ok((await mic.getAttribute('title'))?.includes(title)));
      assert.equal(await f.composer.inputValue(), 'Preserve this draft');
    }
    assert.deepEqual(voice, { backend: null, model: 'openai/whisper', everyChat: false });
    assert.equal(f.posts.some(post => post.path === '/api/tools/transcription'), false);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Voice lets a user choose and save a public Whisper model while dictation still needs a key', async () => {
  let selected: string | null = 'audio/first';
  const f = await fixture({ colorScheme: 'dark', routes: {
    '/api/voice': () => ({ available: false }),
    '/api/tools/transcription': () => ({ available: false, reason: 'Add one OpenRouter API key under Models & accounts.' }),
    '/api/mcp': body => {
      if (body) selected = body.model;
      return { version: selected, write: { available: true }, servers: [
        { name: 'whispertype', whispertype: { backend: 'openrouter', everyChat: true, model: selected } },
      ] };
    },
    '/api/models': (_body, url) => url.searchParams.get('provider') === 'openrouter' && url.searchParams.get('outputModality') === 'transcription'
      ? { data: [{ id: 'vendor/whisper-large-v3', model: 'vendor/whisper-large-v3', displayName: 'Whisper Large V3' }] }
      : { data: [] },
  } });
  try {
    const { page } = f;
    await openSettings(page, 'Voice');
    const form = page.getByRole('form', { name: 'Transcription settings' });
    const save = form.getByRole('button', { name: 'Save transcription settings' });
    const model = form.getByRole('combobox', { name: 'OpenRouter transcription model', exact: true });
    const warning = form.getByText('API key needed', { exact: true });
    await warning.waitFor();
    assert.match(await form.innerText(), /Add your OpenRouter API key in Models & accounts/);
    await form.getByText('Used for dictation in every chat.', { exact: true }).waitFor();
    await chooseOption(model, 'vendor/whisper-large-v3');
    assert.equal(await save.isEnabled(), true);
    for (const width of [1240, 545]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'no clipped dictation fields');
      const field = await model.boundingBox(), action = await save.boundingBox();
      assert.ok(field && action && field.x >= 0 && field.x + field.width <= width + 1);
      if (width === 1240) assert.ok(Math.abs(field.x + field.width - action.x - action.width) <= 1, 'aligned right edges');
      if (process.env.ELPIS_VOICE_SHOTS) {
        await fs.mkdir(process.env.ELPIS_VOICE_SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(process.env.ELPIS_VOICE_SHOTS, `voice-missing-key-${width}.png`) });
      }
    }
    await save.click();
    await form.getByText('Transcription settings saved.', { exact: true }).waitFor();
    assert.equal(selected, 'vendor/whisper-large-v3');
    await page.setViewportSize({ width: 1240, height: 900 });
    await page.reload();
    await openSettings(page, 'Voice');
    await warning.waitFor();
    assert.equal(await controlValue(model), 'vendor/whisper-large-v3');
    assert.doesNotMatch(await form.innerText(), /Configured|OPENROUTER_API_KEY|ELPIS_/);
    assert.equal(f.posts.some(post => post.path === '/api/tools/transcription'), false);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Voice distinguishes a catalog outage from missing credentials and recovers before a refused save', async () => {
  const catalog = Promise.withResolvers<void>();
  const saving = Promise.withResolvers<void>();
  const requestId = 'ea8e53c0-691e-4386-8094-5c31d44e6516';
  let catalogAvailable = false;
  const f = await fixture({ colorScheme: 'dark', routes: {
    '/api/voice': () => ({ available: true, voices: ['ember', 'maple'], voice: 'ember' }),
    '/api/tools/transcription': () => ({ available: true, backend: 'codex', label: 'ChatGPT sign-in (cloud)' }),
    '/api/mcp': async body => {
      if (body) {
        await saving.promise;
        return { __http: 409, error: 'Backend refused the write' };
      }
      return { version: 'v1', write: { available: true }, servers: [
        { name: 'whispertype', whispertype: { backend: 'codex', everyChat: true, model: null } },
      ] };
    },
    '/api/models': async (_body, url, response) => {
      if (url.searchParams.get('outputModality') !== 'transcription') return { data: [] };
      await catalog.promise;
      if (catalogAvailable) return { data: [{ id: 'openai/whisper-1', model: 'openai/whisper-1', displayName: 'Audio model' }] };
      response.writeHead(502, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({
        error: 'OpenRouter audio catalog temporarily unavailable.',
        code: 'ELPIS_REQUEST_FAILED', requestId,
      }));
    },
  } });
  try {
    const { page } = f;
    await openSettings(page, 'Voice');
    const panel = page.getByRole('tabpanel', { name: 'Voice', exact: true });
    const form = panel.getByRole('form', { name: 'Transcription settings' });
    const router = form.getByRole('radio', { name: 'OpenRouter' });
    const gpt = form.getByRole('radio', { name: 'ChatGPT' });
    const save = form.getByRole('button', { name: 'Save transcription settings' });
    const model = form.getByRole('combobox', { name: 'OpenRouter transcription model', exact: true });
    await form.getByText('Configured', { exact: true }).waitFor();
    await router.click();
    assert.equal(await router.getAttribute('aria-checked'), 'true');
    await form.getByText('Model needed', { exact: true }).waitFor();
    await form.getByText('Loading Whisper models…', { exact: true }).waitFor();
    assert.doesNotMatch(await form.innerText(), /Configured|ChatGPT sign-in/);
    catalog.resolve();
    await form.getByRole('status').filter({ hasText: 'Couldn’t load Whisper models.' }).waitFor();
    assert.doesNotMatch(await form.innerText(), /Configured|ChatGPT sign-in|API key needed|temporarily unavailable|ELPIS_|ea8e53c0/);
    assert.ok(await save.isDisabled() && await model.isDisabled());
    await form.getByText('Technical details', { exact: true }).press('Enter');
    await form.getByText(requestId, { exact: false }).waitFor();
    assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'long diagnostics wrap');
    await gpt.click();
    await form.getByText('Configured', { exact: true }).waitFor();
    assert.doesNotMatch(await form.innerText(), /API key needed|OPENROUTER_API_KEY/);
    catalogAvailable = true;
    await router.click();
    await form.getByText('Model needed', { exact: true }).waitFor();
    await chooseOption(model, 'openai/whisper-1');
    await form.getByText('Not saved', { exact: true }).waitFor();
    await save.click();
    await form.getByRole('status').filter({ hasText: 'Saving…' }).waitFor();
    assert.equal(await router.getAttribute('aria-checked'), 'true');
    assert.equal(await save.isDisabled(), true);
    saving.resolve();
    await form.getByRole('alert').filter({ hasText: 'Couldn’t save dictation' }).waitFor();
    await form.getByText('Configured', { exact: true }).waitFor();
    assert.equal(await gpt.getAttribute('aria-checked'), 'true');
    assert.doesNotMatch(await form.innerText(), /Backend refused/);
    assert.equal(f.posts.filter(post => post.path === '/api/mcp').length, 1);
    assert.equal(f.posts.some(post => post.path === '/api/tools/transcription'), false);
    assert.deepEqual(f.errors, []);
  } finally { catalog.resolve(); saving.resolve(); await f.close(); }
});

test('the voice picker shows Maple while saving and restores the previous voice after a refused change', async () => {
  const saving = Promise.withResolvers<void>();
  const failing = Promise.withResolvers<void>();
  let voice = 'ember';
  const voices = ['ember', 'maple'];
  const f = await fixture({ routes: {
    '/api/voice': () => ({ available: true, voices, voice }),
    '/api/voice/choice': async body => {
      if (body.voice === 'ember') {
        await failing.promise;
        return { __http: 503, error: 'Unexpected backend response' };
      }
      await saving.promise;
      voice = body.voice;
      return { available: true, voices, voice };
    },
    '/api/mcp': () => ({ version: 'v1', servers: [], write: { available: false } }),
    '/api/tools/transcription': () => ({ available: false }),
  } });
  try {
    const { page } = f;
    await openSettings(page, 'Voice');
    const panel = page.getByRole('tabpanel', { name: 'Voice', exact: true });
    const choice = panel.getByRole('combobox', { name: 'Voice for calls and reading', exact: true });
    await choice.filter({ hasText: 'Ember' }).waitFor();
    await chooseOption(choice, 'maple');
    assert.equal(await controlValue(choice), 'maple');
    assert.equal(await choice.innerText(), 'Maple');
    assert.equal(await choice.getAttribute('aria-busy'), 'true');
    assert.equal(voice, 'ember');
    saving.resolve();
    await panel.getByText('Voice saved.', { exact: true }).waitFor();
    await chooseOption(choice, 'ember');
    assert.equal(await controlValue(choice), 'ember');
    failing.resolve();
    await panel.getByRole('alert').filter({ hasText: 'Couldn’t update the voice' }).waitFor();
    assert.equal(await controlValue(choice), 'maple');
    assert.equal(await choice.isEnabled(), true);
    assert.doesNotMatch(await panel.innerText(), /Unexpected backend response|Voice saved/);
    assert.deepEqual(f.errors, []);
  } finally { saving.resolve(); failing.resolve(); await f.close(); }
});

test('Voice refreshes account and MCP setup while preserving unsaved transcription fields', async () => {
  let version = 1, enabled = false, signedIn = false, catalogFailed = true, selectedVoice = 'cove';
  let releaseVoice: (() => void) | undefined, releaseStatus: (() => void) | undefined; let voiceStarted: () => void = () => { throw Error('Voice start is unavailable'); };
  const voiceHeld = new Promise<void>(resolve => { voiceStarted = resolve; }), voiceGate = new Promise<void>(resolve => { releaseVoice = resolve; });
  let transcription: { backend: string | null; model: string | null } = { backend: 'local', model: null };
  const config = () => ({ version: `m${version}`, write: { available: true }, servers: [{ name: 'whispertype', enabled, transport: 'stdio', command: 'whispertype-mcp', url: null, credentials: [], whispertype: transcription }] });
  const f = await fixture({ routes: {
    '/api/voice': () => ({ available: signedIn, voices: signedIn ? ['cove', 'arbor'] : [], voice: selectedVoice }),
    '/api/voice/choice': async body => { selectedVoice = body.voice; const result = { available: signedIn, voices: ['cove', 'arbor'], voice: selectedVoice }; voiceStarted(); await voiceGate; return result; },
    '/api/models': (_body, url) => url.searchParams.get('outputModality') === 'transcription'
      ? catalogFailed ? { __http: 503, error: 'Audio catalog temporarily unavailable' } : { data: [{ id: 'catalog/whisper', model: 'catalog/whisper', displayName: 'Recovered Whisper model' }] }
      : { data: [{ id: 'sol', model: 'sol', displayName: 'GPT-6.1-Sol' }] },
    '/api/mcp': body => {
      if (body) {
        if (body.version !== `m${version}`) return { __http: 409, error: 'Configuration changed' };
        if (body.action === 'enable') enabled = body.enabled;
        if (body.action === 'whispertype') transcription = { backend: body.backend, model: body.model };
        version++;
      }
      return config();
    },
    '/api/tools/transcription': () => ({ available: enabled, reason: enabled ? '' : 'WhisperType is disabled.' }),
  } });
  try {
    const { page } = f;
    await openSettings(page, 'Voice');
    const panel = page.getByRole('tabpanel', { name: 'Voice', exact: true });
    const voice = panel.getByRole('combobox', { name: 'Voice for calls and reading', exact: true });
    await panel.getByText('WhisperType is disabled.', { exact: true }).waitFor();
    assert.equal(await voice.isDisabled(), true);
    await panel.getByText('Advanced: transcription', { exact: true }).click();
    await panel.getByRole('status').filter({ hasText: 'Couldn’t load Whisper models.' }).waitFor();
    assert.doesNotMatch(await panel.innerText(), /Audio catalog temporarily unavailable/);
    await panel.getByText('Technical details', { exact: true }).click();
    await panel.getByText('Audio catalog temporarily unavailable', { exact: true }).waitFor();
    await panel.getByText('Advanced: custom model', { exact: true }).click();
    const model = panel.getByRole('textbox', { name: 'Custom OpenRouter transcription model', exact: true });
    await model.fill('my/unsaved-audio-model');
    signedIn = true; catalogFailed = false; f.emit('account', { method: 'account/updated' });
    await eventually(async () => assert.equal(await voice.isEnabled(), true, 'account changes refresh the visible Voice settings'));
    assert.equal(await model.inputValue(), 'my/unsaved-audio-model');
    await panel.getByRole('combobox', { name: 'OpenRouter transcription model', exact: true }).click();
    await page.getByRole('option', { name: 'Recovered Whisper model', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await voice.click(); await page.getByRole('option', { name: 'Arbor', exact: true }).waitFor(); await page.keyboard.press('Escape');
    await voice.focus();
    const typedChoice = page.waitForRequest(request => new URL(request.url()).pathname === '/api/voice/choice');
    await voice.press('a'); await typedChoice; await voiceHeld;
    signedIn = false; f.emit('account', { method: 'account/updated' });
    await voice.filter({ hasText: 'Unavailable' }).waitFor();
    assert.ok(releaseVoice); releaseVoice();
    await panel.getByText('Voice saved.', { exact: true }).waitFor();
    assert.equal(await voice.isDisabled(), true, 'a delayed save cannot restore an obsolete signed-in snapshot');
    signedIn = true; f.emit('account', { method: 'account/updated' });
    await eventually(async () => assert.equal(await voice.isEnabled(), true));
    await page.getByRole('tab', { name: 'MCP servers', exact: true }).click();
    const mcp = page.getByRole('tabpanel', { name: 'MCP servers', exact: true });
    await mcp.getByRole('switch', { name: 'Enable whispertype', exact: true }).click();
    await eventually(async () => assert.equal(await mcp.getByRole('switch', { name: 'Enable whispertype', exact: true }).getAttribute('aria-checked'), 'true'));
    // A second config writer changes a clean field while this form's model remains unsaved.
    transcription = { backend: 'codex', model: 'another/saved-model' }; version++;
    await mcp.getByRole('button', { name: 'Open Voice settings', exact: true }).click();
    await panel.getByText('Configured', { exact: true }).waitFor();
    await eventually(async () => assert.equal(await controlValue(panel.getByRole('combobox', { name: 'Fallback transcription engine', exact: true })), 'codex'));
    assert.equal(await model.inputValue(), 'my/unsaved-audio-model', 'setup refresh keeps the edited field');
    const savedVersion = `m${version}`;
    await panel.getByRole('button', { name: 'Save transcription settings', exact: true }).click();
    await panel.getByText('Transcription settings saved.', { exact: true }).waitFor();
    const firstSave = f.posts.filter(post => post.path === '/api/mcp').at(-1); assert.ok(firstSave); assert.deepEqual(firstSave.body, { version: savedVersion, name: 'whispertype', action: 'whispertype', backend: 'codex', model: 'my/unsaved-audio-model' });
    transcription = { backend: 'local', model: 'latest/saved-model' }; version++;
    await page.getByRole('tab', { name: 'General', exact: true }).click();
    await page.getByRole('tab', { name: 'Voice', exact: true }).click();
    await eventually(async () => assert.equal(await model.inputValue(), 'latest/saved-model', 'a clean field follows the refreshed config'));
    let holdStatus = false, statusStarted: () => void = () => { throw Error('Status start is unavailable'); };
    const statusHeld = new Promise<void>(resolve => { statusStarted = resolve; }), statusGate = new Promise<void>(resolve => { releaseStatus = resolve; });
    await page.route('**/api/mcp', async route => {
      if (route.request().method() === 'POST' && route.request().postDataJSON().model === 'delayed/save-model') holdStatus = true;
      await route.fallback();
    });
    await page.route('**/api/tools/transcription', async route => {
      if (holdStatus) { holdStatus = false; statusStarted(); await statusGate; }
      await route.fallback();
    });
    await model.fill('delayed/save-model');
    const saveAcknowledged = page.waitForResponse(response => new URL(response.url()).pathname === '/api/mcp' && response.request().method() === 'POST');
    await panel.getByRole('button', { name: 'Save transcription settings', exact: true }).click();
    const savedReply = await saveAcknowledged;
    assert.equal(savedReply.status(), 200, `the delayed save must be accepted before its status read: ${await savedReply.text()}`);
    await statusHeld;
    transcription = { backend: 'openrouter', model: 'newer/after-save' }; version++;
    await page.getByRole('tab', { name: 'General', exact: true }).click();
    await page.getByRole('tab', { name: 'Voice', exact: true }).click();
    await eventually(async () => assert.equal(await controlValue(panel.getByRole('combobox', { name: 'Fallback transcription engine', exact: true })), 'openrouter'));
    assert.ok(releaseStatus); releaseStatus();
    await panel.getByText('Transcription settings saved.', { exact: true }).waitFor().catch(async error => {
      throw new Error(`${error.message}\nVoice after releasing the saved status: ${await panel.innerText()}\nLatest MCP write: ${JSON.stringify(f.posts.filter(post => post.path === '/api/mcp').at(-1))}`);
    });
    assert.equal(await model.inputValue(), 'newer/after-save', 'a delayed save cannot replace a newer activation snapshot');
    await model.fill('saved/after-race');
    const currentVersion = `m${version}`;
    await panel.getByRole('button', { name: 'Save transcription settings', exact: true }).click();
    await panel.getByText('Transcription settings saved.', { exact: true }).waitFor();
    const latestSave = f.posts.filter(post => post.path === '/api/mcp').at(-1); assert.ok(latestSave); assert.equal(latestSave.body.version, currentVersion, 'the next save uses the newer config version');
    await model.evaluate(input => {
      const autofill = input.closest('form')?.elements.namedItem('transcriptionModel');
      if (!(autofill instanceof HTMLInputElement) || autofill.type === 'hidden') throw Error('Transcription model cannot receive autofill');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (!setter) throw Error('Input setter is missing');
      setter.call(autofill, 'catalog/whisper');
      autofill.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await eventually(async () => assert.equal(await model.inputValue(), 'catalog/whisper', 'native autofill still edits the shared select'));
    assert.deepEqual(f.errors, []);
  } finally { releaseVoice?.(); releaseStatus?.(); await f.close(); }
});

test('voice controls release the microphone after denial, cancelled startup, mute, End and navigation', async () => {
  const streams = new Set<import('node:http').ServerResponse>();
  const f = await fixture({ routes: { '/api/voice': (input, _url, response) => {
    if (!input) return { available: true };
    response.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    response.write(JSON.stringify({ type: 'sdp', sdp: 'test answer' }) + '\n');
    streams.add(response); response.on('close', () => streams.delete(response));
  } } });
  try {
    const { page } = f; page.setDefaultTimeout(5000);
    await page.clock.install();
    await page.addInitScript(() => {
      window.voiceTest = { mode: 'deny', tracks: [], peers: [], resolve: null };
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
        const test = window.voiceTest;
        if (test.mode === 'deny') throw new DOMException('Denied', 'NotAllowedError');
        if (test.mode === 'pending') await new Promise<void>(resolve => { test.resolve = resolve; });
        const context = new AudioContext(), stream = context.createMediaStreamDestination().stream;
        const track = stream.getAudioTracks()[0]; if (!track) throw Error('Audio track is missing'); test.tracks.push(track); return stream;
      } });
      Reflect.set(window, 'RTCPeerConnection', class {
        iceGatheringState = 'complete'; connectionState = 'new'; localDescription: RTCSessionDescriptionInit | null = null; declare onconnectionstatechange?: () => void;
        samples = 0;
        async getStats() { this.samples++; return new Map(); }
        constructor() { window.voiceTest.peers.push(this); }
        addTrack() {} createDataChannel() { const channel = {} as { onmessage(event: { data: string }): void }; window.voiceTest.channel = channel; return channel; } async createOffer() { return { type: 'offer', sdp: 'v=0\r\ntest offer' }; }
        async setLocalDescription(value: RTCSessionDescriptionInit) { this.localDescription = value; }
        async setRemoteDescription() { this.connectionState = 'connected'; this.onconnectionstatechange?.(); }
        close() { this.connectionState = 'closed'; }
      });
    });
    await page.reload(); await f.open('chat-a');
    const start = page.getByRole('button', { name: 'Start voice chat', exact: true });
    const box = page.locator('form.composer');
    const dictation = page.getByRole('button', { name: 'Dictate message', exact: true });
    await dictation.waitFor();
    await f.composer.fill('Unsent draft — سلام');
    const height = await box.evaluate(el => el.offsetHeight);
    const stable = async () => {
      assert.equal(await box.evaluate(el => el.offsetHeight), height, 'voice keeps the writing area steady');
      assert.equal(await dictation.count(), 0, 'only the call owns the microphone');
      assert.equal(await page.getByRole('button', { name: 'Hide chat box' }).count(), 0);
    };
    await start.click(); await page.getByRole('alert').filter({ hasText: 'Microphone access was denied' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'End voice chat' }).count(), 0);
    assert.equal(f.posts.filter(row => row.path === '/api/voice').length, 0, 'permission denial must not create a call');
    await page.evaluate(() => { window.voiceTest.mode = 'pending'; });
    await start.click();
    await page.getByRole('status').filter({ hasText: 'Connecting' }).waitFor();
    await stable();
    await page.getByRole('button', { name: 'End voice chat' }).click();
    await page.evaluate(() => { const resolve = window.voiceTest.resolve; if (!resolve) throw Error('Microphone release is unavailable'); resolve(); });
    await page.waitForFunction(() => window.voiceTest.tracks.length === 1 && window.voiceTest.tracks[0]?.readyState === 'ended');
    assert.equal(f.posts.filter(row => row.path === '/api/voice').length, 0, 'late microphone access must not create a call');
    await page.evaluate(() => { window.voiceTest.mode = 'allow'; });
    await start.click();
    const status = page.getByRole('status').filter({ hasText: /Listening|Hearing you|Working on it|Speaking|Muted/ });
    await status.filter({ hasText: 'Listening' }).waitFor();
    await assertCollectionIcon(page.getByRole('button', { name: 'Mute microphone', exact: true }).locator('svg'), 'mic', 'Voice call unmuted control');
    const said = (type: string) => page.evaluate(type => { const channel = window.voiceTest.channel; if (!channel) throw Error('Voice channel is unavailable'); channel.onmessage({ data: JSON.stringify({ type }) }); }, type);
    await stable();
    const speak = (body: object) => page.evaluate(event => {
      window.voiceTest.channel?.onmessage({ data: JSON.stringify(event) });
    }, body);
    const chat = page.locator('.chat-content');
    await speak({ type: 'input_transcript.added', item: { text: 'Can you hear me' } });
    await status.filter({ hasText: 'Hearing you' }).waitFor();
    await chat.getByText('Can you hear me', { exact: true }).waitFor();
    await said('delegation.created'); await status.filter({ hasText: 'Working on it' }).waitFor();
    await speak({ type: 'output_transcript.added', item: { text: 'بله' } });
    await status.filter({ hasText: 'Speaking' }).waitFor();
    await chat.getByText('بله', { exact: true }).waitFor();
    const final = { type: 'turn.done', turn: { id: 'one', role: 'user', transcript: 'Can you hear me?' } };
    await speak(final);
    await speak(final);
    await speak({ type: 'turn.done', turn: { id: 'two', role: 'assistant', transcript: 'بله، می‌شنوم.' } });
    await chat.getByText('Can you hear me?', { exact: true }).waitFor();
    assert.equal(await chat.getByText('Can you hear me', { exact: true }).count(), 0);
    await stable();
    await status.filter({ hasText: 'Listening' }).waitFor({ timeout: 4000 });
    // An error the call itself reports is read out to the person, not swallowed behind "Listening".
    await page.evaluate(() => { const channel = window.voiceTest.channel; if (!channel) throw Error('Voice channel is unavailable'); channel.onmessage({ data: JSON.stringify({ type: 'error', error: { message: 'Voice limit reached for now.' } }) }); });
    await page.getByRole('alert').filter({ hasText: 'Voice limit reached for now.' }).waitFor();
    // Masih, 23 Oct: icons "shouldn't misconfigure ... with size": the call's buttons are the size of dictation's and share its row.
    const sizes = await page.evaluate(() => ['Mute microphone', 'End voice chat'].map(name => { const button = document.querySelector(`button[aria-label="${name}"]`); if (!button) throw Error('Voice button is missing'); const b = button.getBoundingClientRect(), d = document.querySelector('button[aria-label^="Dictate"], button[aria-label*="ictat"]')?.getBoundingClientRect(); return { name, w: b.width, h: b.height, dw: d?.width, dh: d?.height, top: b.top, dtop: d?.top }; }));
    for (const s of sizes) { assert.ok(s.dw, 'dictation button found'); assert.ok(s.dh !== undefined && s.dtop !== undefined); assert.equal(Math.round(s.w), Math.round(s.dw), `${s.name} has the width of dictation's button`); assert.equal(Math.round(s.h), Math.round(s.dh), `${s.name} has its height`); assert.ok(Math.abs(s.top - s.dtop) <= 2, `${s.name} sits on dictation's row`); }
    await page.getByRole('button', { name: 'Mute microphone', exact: true }).click();
    assert.equal(await page.evaluate(() => { const track = window.voiceTest.tracks.at(-1); if (!track) throw Error('Audio track is missing'); return track.enabled; }), false);
    await page.getByRole('button', { name: 'Unmute microphone', exact: true }).click();
    assert.equal(await page.evaluate(() => { const track = window.voiceTest.tracks.at(-1); if (!track) throw Error('Audio track is missing'); return track.enabled; }), true);
    await page.getByRole('button', { name: 'End voice chat' }).click();
    await page.waitForFunction(() => window.voiceTest.tracks.every(track => track.readyState === 'ended') && window.voiceTest.peers.every(peer => peer.connectionState === 'closed'));
    await dictation.waitFor();
    await chat.getByText('بله، می‌شنوم.', { exact: true }).waitFor();
    assert.equal(await f.composer.inputValue(), 'Unsent draft — سلام');
    assert.equal(await box.evaluate(el => el.offsetHeight), height);
    await f.composer.press('Enter');
    await chat.getByText('Unsent draft — سلام', { exact: true }).waitFor();
    const sequence = await chat.innerText();
    assert.ok(sequence.includes('بله، می‌شنوم.') && sequence.indexOf('بله، می‌شنوم.') < sequence.indexOf('Unsent draft'),
      'a newly typed message follows the voice exchange even before it has a timestamp');
    // Ending leaves one report of what the call heard and sent, with kinds and counts only.
    await eventually(() => { const sent = f.posts.filter(row => row.path === '/api/voice/report'); assert.ok(sent.length >= 1, 'the call reported itself'); const last = sent.at(-1); assert.ok(last); assert.equal(last.body.listened, true); assert.equal(last.body.events['input_transcript.added'], 1); assert.equal(last.body.events['output_transcript.added'], 1); assert.deepEqual(Object.keys(last.body).sort(), ['error', 'events', 'inboundBytes', 'inboundEnergy', 'inboundPackets', 'listened', 'micEnergy', 'seconds']); });
    const connection = (state: RTCPeerConnectionState) => page.evaluate(state => {
      const peer = window.voiceTest.peers.at(-1);
      if (!peer?.onconnectionstatechange) throw Error('No active voice peer');
      peer.connectionState = state;
      peer.onconnectionstatechange();
    }, state);
    const reconnecting = page.getByRole('status').filter({ hasText: 'Reconnecting' });
    const disconnected = page.getByRole('alert').filter({ hasText: 'Voice disconnected' });
    const released = () => page.waitForFunction(() => window.voiceTest.tracks.every(track => track.readyState === 'ended') &&
      window.voiceTest.peers.every(peer => peer.connectionState === 'closed'));
    await start.click(); await status.filter({ hasText: 'Listening' }).waitFor();
    const calls = () => f.posts.filter(row => row.path === '/api/voice').length;
    const beforeDrop = calls();
    await connection('disconnected'); await reconnecting.waitFor();
    await page.getByRole('button', { name: 'Mute microphone', exact: true }).click();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    const previousSamples = await page.evaluate(() => window.voiceTest.peers.at(-1)?.samples);
    assert.ok(previousSamples !== undefined);
    await connection('connected'); await page.clock.fastForward(11000);
    assert.deepEqual(await page.evaluate(() => {
      const call = window.voiceTest;
      return [call.peers.length, call.peers.at(-1)?.samples, call.tracks.at(-1)?.enabled];
    }), [2, previousSamples + 1, false], 'one peer and one stats sampler for the recovered call, microphone still muted');
    await page.clock.resume(); await status.filter({ hasText: 'Muted' }).waitFor();
    assert.equal(calls(), beforeDrop, 'recovery never starts another voice request');
    await connection('disconnected'); await reconnecting.waitFor();
    await page.getByRole('button', { name: 'End voice chat' }).click();
    await released(); await page.clock.fastForward(11000);
    assert.equal(await disconnected.count(), 0, 'ending during recovery cancels the timeout');
    await start.click(); await status.filter({ hasText: 'Listening' }).waitFor();
    await connection('disconnected'); await reconnecting.waitFor();
    await page.clock.fastForward(6000); await connection('disconnected');
    await page.clock.fastForward(5000);
    await disconnected.waitFor(); await released();
    assert.equal(calls(), beforeDrop + 1, 'repeated disconnects cannot extend recovery or start another call');
    await start.click(); await status.filter({ hasText: 'Listening' }).waitFor();
    await connection('failed'); await disconnected.waitFor(); await released();
    await start.click(); await page.getByRole('button', { name: 'Mute microphone', exact: true }).waitFor();
    // A saved Plan icon alone selects the custom layout even when the pill is hidden.
    // Exercise it with the connected call's two buttons in place of Voice and Dictate.
    await status.filter({ hasText: 'Listening' }).waitFor();
    const bar = page.getByRole('group', { name: 'Chat controls', exact: true });
    const menu = page.getByRole('menu', { name: 'Chat controls', exact: true });
    await bar.getByRole('button', { name: 'Add files and more' }).click();
    await page.getByRole('menuitem', { name: /Plan mode/ }).click();
    const plan = bar.getByRole('button', { name: 'Turn plan mode off', exact: true });
    await plan.waitFor();
    await bar.press('Shift+F10');
    await menu.getByRole('menuitem', { name: 'Show labels', exact: true }).click();
    const labels = page.getByRole('menu', { name: 'Show labels', exact: true });
    await labels.getByRole('menuitemcheckbox', { name: 'Plan mode', checked: true, exact: true }).click();
    await page.keyboard.press('Escape');
    await labels.waitFor({ state: 'hidden' });
    await menu.getByRole('menuitemcheckbox', { name: 'Plan mode', checked: true, exact: true }).click();
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await plan.waitFor({ state: 'detached' });
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    for (const width of [viewport.width, 390, viewport.width]) {
      await page.setViewportSize({ ...viewport, width });
      const names = ['Mute microphone', 'End voice chat'];
      if (await bar.getByRole('button', { name: 'Stop response' }).isVisible()) names.push('Stop response');
      const buttons = names.map(name => bar.getByRole('button', { name, exact: true }));
      buttons.push(bar.getByRole('button', { name: /^Send (message|follow-up)$/ }));
      const frame = await box.boundingBox();
      assert.ok(frame);
      const row = await bar.boundingBox();
      assert.ok(row);
      let previous;
      for (const button of buttons) {
        const rect = await button.boundingBox();
        assert.ok(rect);
        assert.ok(Math.abs(rect.y + rect.height / 2 - row.y - row.height / 2) <= 0.5, `one row during call at ${width}px`);
        if (previous) {
          const gap = rect.x - previous.x - previous.width;
          assert.ok(Math.abs(rect.y - previous.y) < 1 && gap >= -0.5 && gap <= 14.5, `call actions together at ${width}px`);
        }
        previous = rect;
      }
      assert.ok(previous && Math.abs(frame.x + frame.width - previous.x - previous.width - 9) <= 1, `Send at right edge at ${width}px`);
      assert.equal(await dictation.count(), 0);
    }
    await f.open('chat-b');
    await page.waitForFunction(() => window.voiceTest.tracks.every(track => track.readyState === 'ended') && window.voiceTest.peers.every(peer => peer.connectionState === 'closed'));
    const deadline = Date.now() + 1500;
    while (streams.size && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(streams.size, 0, 'the native owner stream must close on End and navigation');
    assert.equal(await chat.getByText('Can you hear me?', { exact: true }).count(), 0, 'speech stays with its chat');
    assert.deepEqual(f.errors, []);
  } finally { for (const stream of streams) stream.end(); await f.close(); }
});

test('Love Spot preserves typed messages and live replies without starting automatic audio, including a saved Voice-on preference', async () => {
  for (const enabled of [true, false]) {
    const f = await fixture({ threads: [{ id: 'chat-a', name: 'Love Spot', model: 'sol', modelProvider: 'openai', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } }], routes: {
      '/api/love-spot/talk': () => ({ thread: { id: 'chat-a' } }),
      '/api/voice': () => ({ available: true }),
      '/api/love-spot/voice/settings': () => ({ enabled, available: true }),
    } });
    try {
      const { page } = f; await f.open('chat-a');
      // Live voice came back to Love Spot on 30 Oct (2529d1fc4, "restore voice"); offering it starts nothing by itself.
      assert.equal(await page.getByRole('button', { name: 'Voice unavailable', exact: true }).count(), 0, 'Love Spot shows no dead audio control');
      await page.getByRole('button', { name: 'Start voice chat', exact: true }).waitFor();
      await f.composer.fill('Please reply in text.'); await f.composer.press('Enter');
      await eventually(() => assert.ok(f.posts.some(row => row.path === '/api/threads/chat-a/turns' && row.body.text === 'Please reply in text.')));
      const requests = () => f.posts.filter(row => /voice/.test(row.path));
      assert.equal(requests().length, 0, 'history and typed requests do not start audio');
      const emit = (method: string, params: object) => f.emit('message', { method, params: { threadId: 'chat-a', turnId: 't-new', ...params } });
      emit('turn/started', { turn: { id: 't-new' } });
      emit('item/started', { item: { id: 'thinking', type: 'agentMessage', phase: 'commentary', text: '' } });
      emit('item/agentMessage/delta', { itemId: 'thinking', delta: 'Checking things.' });
      await page.getByText('Checking things.', { exact: true }).waitFor(); assert.equal(requests().length, 0, 'commentary stays quiet');
      emit('item/started', { item: { id: 'live-reply', type: 'agentMessage', phase: 'final_answer', text: '' } });
      emit('item/agentMessage/delta', { itemId: 'live-reply', delta: 'Hello Masih. ' });
      const reply = page.locator('.message.agent').filter({ hasText: 'Hello Masih.' });
      await reply.waitFor();
      await reply.hover(); assert.equal(await reply.getByRole('button', { name: 'Read aloud', exact: true }).count(), 0);
      emit('item/agentMessage/delta', { itemId: 'live-reply', delta: 'Still here.' });
      await page.getByText('Hello Masih. Still here.', { exact: true }).waitFor();
      emit('turn/completed', { turn: { id: 't-new', status: 'completed', items: [{ id: 'live-reply', type: 'agentMessage', phase: 'final_answer', text: 'Hello Masih. Still here.' }] } });
      await page.getByRole('button', { name: 'Stop response', exact: true }).waitFor({ state: 'hidden' });
      assert.equal(requests().length, 0, 'a saved Voice-on preference, deltas and completion cannot start unavailable audio');
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  }
});

// Rewritten 1 Nov for current behaviour. Live voice came back to chats on 30 Oct (2529d1fc4, "restore voice"), so a
// Love Spot origin no longer gates the chat composer; Love Spot itself lost its voice-call button on 1 Nov (1907e7a15,
// Masih: "I don't want the voice button for matilda"). Read aloud still follows its own switch (READ_ALOUD_AUDIO, off).
test('Love Spot origin discovery: chats offer voice without launching it, Love Spot has no voice-call button, read aloud follows its switch', async () => {
  const threads = [['chat-a', 'Review'], ['chat-b', 'Other chat'], ['chat-c', 'Love Spot']].map(([id, name]) => ({ id, name, model: 'sol', modelProvider: 'openai', status: { type: 'idle' }, desktopAccess: { writable: true, mode: 'direct' } }));
  const f = await fixture({ threads, loveScene: null, routes: {
    '/api/voice': () => ({ available: true }),
    '/api/love-spot/voice/settings': () => ({ enabled: true, available: true }),
    '/api/threads/chat-b': () => ({ thread: threads[1], data: [{ turnId: 'other-turn', item: { id: 'other-answer', type: 'agentMessage', text: 'Ordinary text to read.' }, completedAtMs: Date.now() }], nextCursor: null }),
  } });
  try {
    const { page } = f;
    await page.evaluate(() => {
      window.voiceLaunches = { microphone: 0, peers: 0 };
      const microphone = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices), Peer = RTCPeerConnection;
      navigator.mediaDevices.getUserMedia = (...args: Parameters<typeof navigator.mediaDevices.getUserMedia>) => { window.voiceLaunches.microphone++; return microphone(...args); };
      window.RTCPeerConnection = class extends Peer { constructor(...args: ConstructorParameters<typeof Peer>) { super(...args); window.voiceLaunches.peers++; } };
    });
    const start = page.getByRole('button', { name: 'Start voice chat', exact: true });
    const noReadAloud = async (where: string) => {
      const reply = page.locator('.message.agent').last();
      if (await reply.count()) { await reply.hover(); assert.equal(await reply.getByRole('button', { name: 'Read aloud', exact: true }).count(), 0, `read aloud stays off by its switch: ${where}`); }
    };
    await eventually(() => assert.equal(f.loveListening(), 1));
    // Before, after and despite Love Spot's scene: every chat, its named Love Spot chat and a chat the scene claims
    // offer the voice call, with no dead "Voice unavailable" control.
    for (const scene of [null, { elements: [{ id: 'review-card', customData: { loveAgent: { name: 'Review', threadId: 'chat-a' } } }] }, 'error']) {
      if (scene === 'error') f.emitLove({ type: 'error', message: 'The scene is unavailable.' }); else if (scene) f.emitLove({ type: 'scene', scene });
      for (const id of ['chat-a', 'chat-b', 'chat-c']) {
        await f.open(id);
        await start.waitFor();
        assert.equal(await page.getByRole('button', { name: 'Voice unavailable', exact: true }).count(), 0, `${id} shows no dead audio control`);
        await noReadAloud(id);
      }
    }
    // Offering the call starts nothing by itself.
    assert.deepEqual(await page.evaluate(() => window.voiceLaunches), { microphone: 0, peers: 0 });
    assert.equal(f.posts.filter(row => /voice/.test(row.path)).length, 0, 'opening chats never warms or launches audio');

    // Love Spot's own bar has no voice-call button; dictation for notes stays.
    await page.locator('aside.sidebar nav[aria-label="Workspace"]').getByRole('button', { name: 'Love Spot', exact: true }).click();
    await page.getByRole('group', { name: 'Voice note' }).waitFor();
    assert.equal(await start.count(), 0, 'Love Spot has no voice-call button');
    assert.equal(await page.getByRole('button', { name: 'Voice unavailable', exact: true }).count(), 0);
    assert.equal(await page.getByRole('switch', { name: 'Read replies aloud', exact: true }).count(), 0, 'Love Spot read aloud follows its switch: off');
    assert.deepEqual(await page.evaluate(() => window.voiceLaunches), { microphone: 0, peers: 0 });
    assert.equal(f.posts.filter(row => /\/api\/voice/.test(row.path)).length, 0, 'Love Spot does not launch chat audio');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
