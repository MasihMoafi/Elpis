const { compileFunction }: typeof import('node:vm') = require('node:vm');
const { test } = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const React = require('react');
const ts = require('@typescript/typescript6');

type AudioContext = { active: string | null; paused: boolean; play(id: string, text: string): Promise<void>; pause(): void; resume(): void; stop(): void; speed: number; setSpeed(speed: number): void; error: { message: string } | null };
type StreamPlayer = (audio: HTMLAudioElement, url: string, signal: AbortSignal, response?: Promise<Response>,
  shouldPlay?: () => boolean, next?: (complete?: Blob) => Promise<Response | undefined>) => Promise<void>;
function fixture(streamPlayer?: StreamPlayer, preferredSpeed?: number) {
  const slots: unknown[] = [], effects: (() => void)[] = [], listeners = new Map<string, () => void>(); let cursor = 0, available = true;
  const hooks = { ...React,
    useState(initial: unknown) { const key = cursor++; if (!(key in slots)) slots[key] = typeof initial === 'function' ? initial() : initial; return [slots[key], (next: unknown) => { slots[key] = typeof next === 'function' ? next(slots[key]) : next; }]; },
    useRef(initial: unknown) { const key = cursor++; if (!(key in slots)) slots[key] = { current: initial }; return slots[key]; },
    useEffect(effect: () => void) { cursor++; effects.push(effect); },
  };
  const source = fs.readFileSync(path.join(__dirname, '../components/read-aloud.tsx'), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} as { ReadAloud(options: { enabled: boolean; children: null; matilda: boolean }): { props: { value: AudioContext | null } } } };
  let ticket = 0;
  const imports = (id: string): unknown => id === './read-aloud-text.ts' ? helpers() : id === 'react' ? hooks : id === '@/lib/api' ? {
    sessionReady: async () => {}, api: async (url: string) => url.endsWith('/prepare')
      ? { url: `/api/read-aloud/audio/11111111-1111-4111-8111-${String(++ticket).padStart(12, '0')}` }
      : { available, streaming: !!streamPlayer, nativeTempo: preferredSpeed !== undefined, preferredSpeed },
  }
    : id === '@/lib/projects' ? { appStorage: () => global.localStorage }
    : id === '@/lib/matilda-speech' ? { useMatildaSpeech: () => ({ muted: false, pending: false }) }
    : id === '@/lib/remote-audio' ? { playRemoteAudio: () => ({}) }
    : id === '@/lib/streaming-audio' ? { playStreamingAudio: streamPlayer ?? (() => { throw Error('This fixture uses the nonstreaming provider'); }) }
    : id === '@/lib/love-spot-audio' ? { READ_ALOUD_AUDIO: { available: false } }
    : id === '@/lib/error-text.mts' ? { errorText: (error: { message?: string } | null, fallback: string) => error?.message || fallback } : require(id);
  const helpers = () => {
    const text = fs.readFileSync(path.join(__dirname, '../components/read-aloud-text.ts'), 'utf8');
    const compiled = ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const helper = { exports: {} };
    compileFunction(compiled, ['require', 'module', 'exports'])(imports, helper, helper.exports);
    return helper.exports;
  };
  compileFunction(code, ['require', 'module', 'exports'])(imports, module, module.exports);
  const previousWindow = global.window;
  Reflect.set(global, 'window', { addEventListener: (name: string, callback: () => void) => listeners.set(name, callback), removeEventListener: (name: string) => listeners.delete(name) });
  return {
    render(matilda = false) { cursor = 0; return module.exports.ReadAloud({ enabled: true, children: null, matilda }); },
    start() { for (const effect of effects.splice(0)) effect(); },
    setAvailable(value: boolean) { available = value; },
    notify() { listeners.get('elpis-read-aloud-settings')?.(); },
    dispose() { global.window = previousWindow; },
  };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('read aloud displays the API error instead of a generic message or retry', async () => {
  const view = fixture(), originalFetch = global.fetch, originalAudio = global.Audio, requests: (RequestInfo | URL)[] = [];
  Reflect.set(global, 'Audio', class { pause() {} removeAttribute() {} });
  Reflect.set(global, 'fetch', async (url: RequestInfo | URL) => { requests.push(url); return { ok: false, json: async () => ({ error: 'Read aloud API rejected the provider key.' }) }; });
  try {
    view.render(); view.start(); await tick();
    const value = view.render().props.value; assert.ok(value); void value.play('reply', 'Hello.'); await tick(); await tick();
    const error = view.render().props.value?.error; assert.ok(error); assert.match(error.message, /rejected the provider key/);
    assert.deepEqual(requests, ['/api/read-aloud']);
  } finally { view.dispose(); global.fetch = originalFetch; global.Audio = originalAudio; }
});

test('read aloud refreshes availability after its source is changed in settings', async () => {
  const view = fixture();
  try {
    view.render(); view.start(); await tick(); assert.ok(view.render().props.value);
    view.setAvailable(false); view.notify(); await tick();
    assert.equal(view.render().props.value, null);
  } finally { view.dispose(); }
});

test('read aloud plays an MP3 response through the shared audio player', async () => {
  const view = fixture(), originalFetch = global.fetch, originalAudio = global.Audio;
  const create = URL.createObjectURL, revoke = URL.revokeObjectURL, blobs: string[] = [], played: string[] = [];
  URL.createObjectURL = blob => { assert.ok(blob instanceof Blob); blobs.push(blob.type); return 'blob:fixture'; };
  URL.revokeObjectURL = () => {};
  Reflect.set(global, 'Audio', class { declare src: string; declare onended: (() => void) | undefined; pause() {} removeAttribute() {} play() { played.push(this.src); queueMicrotask(() => this.onended?.()); return Promise.resolve(); } });
  const requests: unknown[] = [];
  global.fetch = async (_url, init) => {
    if (typeof init?.body !== 'string') throw Error('Expected a speech request body');
    requests.push(JSON.parse(init.body));
    return new Response(Buffer.from('ID3-test-mp3'), { headers: { 'content-type': 'audio/mpeg' } });
  };
  try {
    view.render(); view.start(); await tick(); const value = view.render().props.value; assert.ok(value); void value.play('reply', 'Hello.'); await tick(); await tick();
    assert.deepEqual(blobs, ['audio/mpeg']);
    assert.deepEqual(played, ['blob:fixture']);
    await view.render(true).props.value!.play('reply', 'Hello.');
    await view.render(true).props.value!.play('reply', 'Hello.');
    assert.deepEqual(requests, [{ text: 'Hello.' }], 'the same selected voice reuses the same clip across faces');
    assert.equal(view.render().props.value?.error, null);
  } finally { view.dispose(); global.fetch = originalFetch; global.Audio = originalAudio; URL.createObjectURL = create; URL.revokeObjectURL = revoke; }
});

test('pausing a reply resumes the same audio position, and stop still cancels it', async () => {
  const view = fixture(), originalFetch = global.fetch, originalAudio = global.Audio;
  const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
  let audio: { src: string; currentTime: number; playCount: number; paused: boolean; onended?: () => void } | undefined;
  URL.createObjectURL = () => 'blob:fixture'; URL.revokeObjectURL = () => {};
  Reflect.set(global, 'Audio', class {
    src = ''; currentTime = 0; playCount = 0; paused = false; onended?: () => void;
    constructor() { audio = this; }
    pause() { this.paused = true; }
    play() { this.paused = false; this.playCount++; return Promise.resolve(); }
    getAttribute(name: string) { return name === 'src' ? this.src : null; }
    removeAttribute(name: string) { if (name === 'src') this.src = ''; }
  });
  global.fetch = async () => new Response('audio', { headers: { 'content-type': 'audio/mpeg' } });
  try {
    view.render(); view.start(); await tick();
    const done = view.render().props.value!.play('reply', 'One two three.');
    await tick(); await tick(); assert.ok(audio); audio.currentTime = 1.25;
    view.render().props.value!.pause();
    assert.equal(view.render().props.value!.active, 'reply');
    assert.equal(view.render().props.value!.paused, true);
    assert.equal(audio.paused, true);
    view.render().props.value!.resume();
    assert.equal(audio.currentTime, 1.25);
    assert.equal(audio.playCount, 2);
    assert.equal(view.render().props.value!.paused, false);
    view.render().props.value!.pause(); view.render().props.value!.stop(); await done;
    assert.equal(view.render().props.value!.active, null);
  } finally { view.dispose(); global.fetch = originalFetch; global.Audio = originalAudio; URL.createObjectURL = create; URL.revokeObjectURL = revoke; }
});

test('pausing while the streaming voice is preparing waits for resume before playing', async () => {
  const originalFetch = global.fetch, originalAudio = global.Audio;
  let supply: (response: Response) => void = () => {}, played = 0;
  const response = new Promise<Response>(resolve => { supply = resolve; });
  const view = fixture(async (audio, _url, signal, prefetched, shouldPlay) => {
    await prefetched;
    audio.src = 'blob:stream';
    if (shouldPlay?.()) await audio.play();
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  });
  Reflect.set(global, 'Audio', class {
    src = '';
    pause() {}
    play() { played++; return Promise.resolve(); }
    getAttribute(name: string) { return name === 'src' ? this.src : null; }
    removeAttribute(name: string) { if (name === 'src') this.src = ''; }
  });
  global.fetch = async (_url, options) => options?.method === 'DELETE' ? new Response(null, { status: 204 }) : response;
  try {
    view.render(); view.start(); await tick();
    const done = view.render().props.value!.play('reply', 'The beginning must wait.');
    await tick();
    view.render().props.value!.pause();
    supply(new Response('audio')); await tick();
    assert.equal(played, 0);
    assert.equal(view.render().props.value!.paused, true);
    view.render().props.value!.resume();
    assert.equal(played, 1);
    view.render().props.value!.stop(); await done;
  } finally { supply(new Response('audio')); view.render().props.value?.stop(); view.dispose(); global.fetch = originalFetch; global.Audio = originalAudio; }
});

test('streaming generates a bounded next queue before playback ends and Stop aborts every fetch', async () => {
  const originalFetch = global.fetch, originalAudio = global.Audio;
  const requests: AbortSignal[] = [], consumed: string[] = [];
  const playing: HTMLAudioElement[] = [];
  const view = fixture(async (audio, url, signal, response) => {
    assert.ok(response, 'playback reuses the request started during preparation');
    assert.equal((await response).status, 200); consumed.push(url);
    playing.push(audio);
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  }, 1.3);
  Reflect.set(global, 'Audio', class { pause() {} removeAttribute() {} });
  global.fetch = async (_url, options) => {
    if (options?.method === 'DELETE') return new Response(null, { status: 204 });
    requests.push(options!.signal!); return new Response('audio');
  };
  try {
    view.render(); view.start(); await tick();
    const value = view.render().props.value!;
    const done = value.play('reply', Array.from({ length: 6 }, (_, i) => `Sentence ${i} ${'word '.repeat(55)}.`).join(' '));
    await tick(); await tick();
    assert.equal(consumed.length, 1, 'only the first piece is playing');
    assert.equal(value.speed, 1.3);
    assert.equal(playing[0]!.playbackRate, 1, 'the source already generated this clip at the saved speed');
    value.setSpeed(1.5);
    assert.equal(playing[0]!.playbackRate, 1.5 / 1.3, 'a speed change applies immediately to the current clip');
    assert.equal(requests.length, 3, 'the next two pieces are already generating, without fetching the whole reply');
    value.stop(); await done;
    assert.ok(requests.every(signal => signal.aborted), 'Stop cancels playing and prefetched synthesis');
    assert.equal(view.render().props.value?.error, null);
  } finally { view.render().props.value?.stop(); view.dispose(); global.fetch = originalFetch; global.Audio = originalAudio; }
});

test('one stream receives the opening before its tail and keeps later requests in order', async () => {
  const originalFetch = global.fetch, originalAudio = global.Audio;
  const opening = Promise.withResolvers<Response>();
  const body = new TransformStream<Uint8Array, Uint8Array>();
  const writer = body.writable.getWriter();
  const received: string[] = [];
  let requests = 0, players = 0;
  const view = fixture(async (_audio, _url, _signal, response, _shouldPlay, next) => {
    players++;
    const first = (await response)!.body!.getReader();
    const decode = new TextDecoder();
    for (;;) {
      const { value, done } = await first.read();
      if (done) break;
      received.push(decode.decode(value));
    }
    let following = await next?.();
    while (following) {
      received.push(await following.text());
      following = await next?.();
    }
  });
  Reflect.set(global, 'Audio', class { pause() {} removeAttribute() {} });
  global.fetch = async (_url, options) => {
    if (options?.method === 'DELETE') return new Response(null, { status: 204 });
    return ++requests === 1 ? opening.promise : new Response(String(requests));
  };
  try {
    view.render(); view.start(); await tick();
    const value = view.render().props.value!;
    const done = value.play('reply', ['A', 'B', 'C', 'D'].map(name => name + ' word'.repeat(40) + '.').join(' '));
    await tick();
    assert.equal(requests, 1, 'later passages cannot overtake the opening');
    opening.resolve(new Response(body.readable));
    await writer.write(new TextEncoder().encode('first')); await tick();
    assert.deepEqual(received, ['first']);
    assert.equal(requests, 3, 'prefetch continues before the opening finishes');
    await writer.write(new TextEncoder().encode('tail'));
    await writer.close(); await done;
    assert.deepEqual(received, ['first', 'tail', '2', '3', '4']);
    assert.equal(players, 1);
    assert.equal(view.render().props.value?.error, null);
  } finally { view.render().props.value?.stop(); view.dispose(); global.fetch = originalFetch; global.Audio = originalAudio; }
});

test('a failed prefetched piece reports its error when reached and cleans up the reading', async () => {
  const originalFetch = global.fetch, originalAudio = global.Audio;
  let fetched = 0, played = 0, release = () => {};
  const view = fixture(async (_audio, _url, _signal, response) => {
    await response;
    played++;
    if (played === 1) await new Promise<void>(resolve => { release = resolve; });
  });
  Reflect.set(global, 'Audio', class { pause() {} removeAttribute() {} });
  global.fetch = async (_url, options) => {
    if (options?.method === 'DELETE') return new Response(null, { status: 204 });
    if (++fetched === 2) throw new Error('Local synthesis interrupted.');
    return new Response('audio');
  };
  try {
    view.render(); view.start(); await tick();
    const value = view.render().props.value!;
    const done = value.play('reply', `First ${'word '.repeat(50)}. Second ${'word '.repeat(50)}.`);
    await tick(); await tick();
    assert.equal(fetched, 2); assert.equal(played, 1);
    release(); await done;
    assert.match(view.render().props.value?.error?.message ?? '', /Local synthesis interrupted/);
  } finally { release(); view.render().props.value?.stop(); view.dispose(); global.fetch = originalFetch; global.Audio = originalAudio; }
});
