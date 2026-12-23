const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { FACE_DATA_URL } = require('../bridge/matilda-face.cts');

type Stream = import('node:http').ServerResponse;
type Page = import('playwright-core').Page;

// Exercise the real media element and decoded-sound monitor with a quiet, generated test tone.
// The stand-in owns only signaling and the remote track. It never uses an account or microphone.
type PeerMode = boolean | "quiet" | "updated" | "handoff";
function voicePeer(mode: PeerMode) {
  const quiet = typeof mode === "string";
  const background = mode === true;
  const sampleOutgoing = window.setInterval.bind(window);
  // A background tab can sample incoming sound less often than the service starts speaking.
  if (background) {
    window.setInterval = ((callback: TimerHandler, delay = 0, ...args: unknown[]) =>
      sampleOutgoing(callback, Math.max(delay, 900), ...args)) as typeof window.setInterval;
  }
  Object.defineProperty(window, 'RTCPeerConnection', { value: class {
    iceGatheringState = 'complete';
    connectionState = 'connected';
    localDescription = { sdp: 'test offer' };
    channel = { onmessage: (_: MessageEvent) => {} };
    ontrack?: (e: { track: MediaStreamTrack }) => void;
    sound = new AudioContext();
    gain = this.sound.createGain();
    addTransceiver(track: MediaStreamTrack) {
      // Once the service is speaking, the application must keep its outgoing track silent.
      const meter = this.sound.createAnalyser();
      this.sound.createMediaStreamSource(new MediaStream([track])).connect(meter);
      const samples = new Float32Array(meter.fftSize);
      let firstSound = 0, lastSound = 0;
      const check = sampleOutgoing(() => {
        if (this.sound.state === 'closed') return clearInterval(check);
        meter.getFloatTimeDomainData(samples);
        if (samples.some(value => Math.abs(value) > 0.003)) {
          if (!quiet) throw Error('A cue interrupted active speech.');
          lastSound = this.sound.currentTime;
          firstSound ||= lastSound;
        } else if (firstSound && this.sound.currentTime - lastSound > 0.15) {
          // A turn-taking voice waits for the prompt to end before it speaks.
          clearInterval(check);
          if (lastSound - firstSound > 0.85) throw Error('Read aloud sent a long spoken prompt.');
          this.gain.gain.value = 0.02;
        }
      }, 20);
    }
    createDataChannel() { return this.channel; }
    async createOffer() { return this.localDescription; }
    async setLocalDescription() {}
    async setRemoteDescription() {
      const out = this.sound.createMediaStreamDestination(), tone = this.sound.createOscillator(), gain = this.gain;
      gain.gain.value = quiet ? 0 : 0.02;
      tone.connect(gain).connect(out);
      tone.start();
      await this.sound.resume();
      this.ontrack?.({ track: out.stream.getAudioTracks()[0]! });
      const notify = (type: string) => this.channel.onmessage(new MessageEvent('message', { data: JSON.stringify({ type }) }));
      notify(mode === 'updated' ? 'session.updated' : 'session.started');
      if (mode === 'handoff') {
        // The channel is independent of the bridge. Request a handoff after the text was queued.
        window.addEventListener('simulate-handoff', () => notify('delegation.created'), { once: true });
      }
      if (quiet) {
        this.channel.onmessage(new MessageEvent('message', {
          data: JSON.stringify({ type: 'output_transcript.added', item: { text: '' } }),
        }));
        return;
      }
      this.channel.onmessage(new MessageEvent('message', { data: JSON.stringify({ type: 'session.context.appended' }) }));
      if (!background) this.channel.onmessage(new MessageEvent('message', { data: JSON.stringify({ type: 'delegation.created' }) }));
    }
    close() { void this.sound.close(); }
  } });
}

async function waitForReads(condition: () => boolean) {
  const end = Date.now() + 5000;
  while (!condition() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(condition(), 'reading did not arrive');
}

async function reader(mode: PeerMode = false) {
  let pinned = false, number = 0, muted = false, busy = false;
  const entries: { turnId: string; item: object }[] = [], sessions: Stream[] = [], words: string[] = [], ends: string[] = [];
  const voice = () => ({ muted, available: false, enabled: false });
  const conversation = () => ({ entries, busy, voice: voice(), thread: { id: 'pin' } });
  const event = (type: string, extra = {}) => sessions.at(-1)!.write(JSON.stringify({ type, ...extra }) + '\n');
  const f = await fixture({ chat: [['t1', 'Listen.', 'Manual reply.']], routes: {
    '/api/read-aloud': () => ({ source: 'chatgpt', voice: 'juniper', revision: 'juniper', available: true }),
    '/api/love-spot/companion': (body: { action?: string } | null) => {
      if (body?.action === 'pin') pinned = true;
      return { pinned, face: FACE_DATA_URL, threadId: 'pin', favorite: null, music: null, reason: '' };
    },
    '/api/love-spot/voice/settings': (body: { enabled?: boolean } | null) => {
      if (typeof body?.enabled === 'boolean') muted = !body.enabled;
      return voice();
    },
    '/api/love-spot/talk': (body: { text: string } | null) => {
      if (body) {
        busy = true;
        const turnId = String(++number);
        entries.push({ turnId, item: { id: 'q' + turnId, type: 'userMessage', content: [{ type: 'text', text: body.text }] } });
      }
      return conversation();
    },
    '/api/voice/read-aloud/warm': () => ({ ok: true }),
    '/api/voice/read-aloud': (body: { text: string }, _: URL, res: Stream) => {
      sessions.push(res);
      words.push(body.text);
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      event('session', { id: String(sessions.length) });
      event('sdp', { sdp: 'test answer' });
    },
    '/api/voice/read-aloud/ready': () => { event('cue'); return { ok: true }; },
    '/api/voice/read-aloud/more': (body: { id: string; done?: boolean; text: string }) => {
      if (body.done) ends.push(body.id);
      else { words.push(body.text.trim()); event('cue'); }
      return { ok: true };
    },
  } });
  const page: Page = f.page;
  await page.addInitScript(voicePeer, mode);
  await page.reload();
  await f.open('chat-a');
  return {
    ...f, page, words, sessions, ends, event,
    reply(text: string, last = true) {
      const turnId = String(number);
      if (entries.at(-1)?.item && 'text' in entries.at(-1)!.item) entries.pop();
      entries.push({ turnId, item: { id: 'a' + turnId, type: 'agentMessage', text } });
      busy = !last;
      f.emitLoveTalk(conversation());
    },
    close: async () => { for (const stream of sessions) stream.end(); await f.close(); },
  };
}

test('the pin reuses its own call for a growing second reply and releases it on mute', async (t: import('node:test').TestContext) => {
  const f = await reader();
  t.after(f.close);
  const page: Page = f.page;
  await page.getByRole('button', { name: 'Pin Matilda', exact: true }).click();
  await page.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
  const mini = page.getByRole('dialog', { name: 'Small chat with Matilda' });
  async function ask(text: string) {
    await mini.getByRole('textbox', { name: 'Message Matilda' }).fill(text);
    const sent = page.waitForResponse(r => r.url().endsWith('/api/love-spot/talk') && r.request().method() === 'POST');
    await mini.getByRole('button', { name: 'Send to Matilda' }).click();
    await sent;
    await mini.getByText('Matilda is replying…').waitFor();
  }
  await ask('First question');
  const prepared = () => f.posts.filter((post: { path: string; body: { threadId?: string } }) =>
    post.path === '/api/voice/read-aloud/warm' && post.body.threadId === 'pin');
  await waitForReads(() => prepared().length > 0);
  assert.equal(f.sessions.length, 0, 'warming must not activate live speech');
  f.reply('First answer.');
  await waitForReads(() => f.ends.length === 1);
  f.event('complete');
  await page.waitForTimeout(2100);
  await ask('Next question');
  f.reply('Second answer.', false);
  await waitForReads(() => f.words.length === 2);
  assert.equal(f.sessions.length, 1, 'same thread and voice reuse the connected reader');
  assert.deepEqual(f.ends, ['1']);
  f.reply('Second answer. Last words.');
  await waitForReads(() => f.ends.length === 2);
  assert.deepEqual(f.words, ['First answer.', 'Second answer.', 'Last words.']);
  assert.deepEqual(f.ends, ['1', '1']);
  assert.equal(prepared().length, 1, 'a retained connection needs no new private thread');
  await mini.getByRole('button', { name: "Speak Matilda's replies" }).click();
  await waitForReads(() => f.sessions[0]!.destroyed);
  assert.deepEqual(f.errors, []);
});

for (const [mode, name] of [
  ['quiet', 'a silent ChatGPT stream starts from the bridge cue without a second acknowledgement'],
  ['updated', 'a session update confirms the connected reader when the start event was missed'],
  ['handoff', 'a handoff cannot silence an accepted passage or cause a second delivery'],
] as const) test(name, async (t: import('node:test').TestContext) => {
  const f = await reader(mode);
  t.after(f.close);
  const page: Page = f.page;
  const reply = page.locator('.message.agent').filter({ hasText: 'Manual reply.' }).first();
  await reply.getByRole('button', { name: 'Read aloud', exact: true }).click();
  if (mode === 'handoff') {
    await waitForReads(() => f.posts.some((post: { path: string }) => post.path === '/api/voice/read-aloud/ready'));
    await page.waitForTimeout(150);
    await page.evaluate(() => window.dispatchEvent(new Event('simulate-handoff')));
  }
  await page.waitForFunction(() => performance.getEntriesByName('Read aloud first audio').length === 1,
    undefined, { timeout: 6000 });
  assert.equal(f.sessions.length, 1);
  assert.deepEqual(f.words, ['Manual reply.']);
  await reply.getByRole('button', { name: 'Stop', exact: true }).click();
  await waitForReads(() => f.sessions[0]!.destroyed);
  assert.deepEqual(f.errors, []);
});

test('background reading avoids extra cues and repeated deliveries', async (t: import('node:test').TestContext) => {
  const f = await reader(true);
  t.after(f.close);
  const page: Page = f.page;
  const reply = page.locator('.message.agent').filter({ hasText: 'Manual reply.' }).first();
  const play = reply.getByRole('button', { name: 'Read aloud', exact: true });
  const start = () => play.click();
  const done = async () => {
    await reply.getByRole('button', { name: 'Stop', exact: true }).waitFor();
    f.event('complete');
    await play.waitFor();
  };
  await start();
  await waitForReads(() => f.words.length === 1);
  await done();
  await start();
  await waitForReads(() => f.words.length === 2);
  await done();
  assert.equal(f.sessions.length, 1);
  assert.deepEqual(f.words, ['Manual reply.', 'Manual reply.']);
  let attempts = 0;
  await page.route('**/api/voice/read-aloud/more', route => {
    assert.ok(route.request().headers()['idempotency-key']);
    attempts++;
    return route.fulfill({ status: 503, json: { error: 'Delivery uncertain.' } });
  });
  await start();
  await reply.getByRole('alert').filter({ hasText: 'Delivery uncertain.' }).waitFor();
  assert.equal(attempts, 1);
  assert.equal(f.sessions.length, 1);
  assert.deepEqual(f.errors, []);
});
