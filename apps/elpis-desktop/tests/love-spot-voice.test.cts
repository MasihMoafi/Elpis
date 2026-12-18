import type { ServerResponse } from 'node:http';
import type { Page } from 'playwright-core';
import type { LoveSpotFixture, LoveSpotOptions } from './love-spot-test-types.mts';

type VoiceWindow = typeof window & {
  voiceLaunches: { microphone: number; peers: number };
  voiceProof: { NativePeer: typeof RTCPeerConnection; remotes: RTCPeerConnection[]; outputs: { context: AudioContext; gain: GainNode }[]; channel?: RTCDataChannel };
};
type ParityFixture = { page: Page; errors: string[]; open(id: string): Promise<void>; close(): Promise<void> };
type ParityOptions = { routes: Record<string, (body: { sdp: string }, url: URL, response: ServerResponse) => Promise<unknown>> };
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs/promises') = require('node:fs/promises');
const path: typeof import('node:path') = require('node:path');
const { fixture }: { fixture(options: ParityOptions): Promise<ParityFixture> } = require('./parity-fixture.cts');
const { loveSpotFixture }: { loveSpotFixture(options: LoveSpotOptions): Promise<LoveSpotFixture> } = require('./love-spot-fixture.cts');

async function loopback(page: Page, offer: string) {
  return page.evaluate(async offer => {
    const proof = (window as VoiceWindow).voiceProof;
    const remote = new proof.NativePeer(); proof.remotes.push(remote);
    const context = new AudioContext(), oscillator = context.createOscillator(), gain = context.createGain(), sink = context.createMediaStreamDestination();
    gain.gain.value = 0; oscillator.connect(gain).connect(sink); oscillator.start(); await context.resume();
    proof.outputs.push({ context, gain });
    const track = sink.stream.getAudioTracks()[0]; if (!track) throw Error('No audio track'); remote.addTrack(track, sink.stream);
    remote.ondatachannel = event => { proof.channel = event.channel; };
    await remote.setRemoteDescription({ type: 'offer', sdp: offer }); await remote.setLocalDescription(await remote.createAnswer());
    if (remote.iceGatheringState !== 'complete') await new Promise<void>(resolve => remote.addEventListener('icegatheringstatechange', () => { if (remote.iceGatheringState === 'complete') resolve(); }));
    if (!remote.localDescription) throw Error('No local description'); return remote.localDescription.sdp;
  }, offer);
}

for (const colorScheme of ['light'] as const) test(`Love Spot hides unavailable audio and keeps board text, persona and chat replies working (${colorScheme})`, async () => {
  const posts: string[] = [], voiceSettingsReads: string[] = [];
  const f = await loveSpotFixture({ colorScheme, configureClient: client => { client.voiceStatus = async () => ({ available: false }); } });
  try {
    const { page } = f;
    page.on('request', request => {
      const route = new URL(request.url()).pathname;
      if (request.method() === 'POST') posts.push(route);
      if (request.method() === 'GET' && route === '/api/love-spot/voice/settings') voiceSettingsReads.push(route);
    });
    await page.addInitScript(() => {
      (window as VoiceWindow).voiceLaunches = { microphone: 0, peers: 0 };
      Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async () => { (window as VoiceWindow).voiceLaunches.microphone++; throw new Error('Unavailable audio must not capture a microphone'); } } });
      Object.defineProperty(window, 'RTCPeerConnection', { value: class { constructor() { (window as VoiceWindow).voiceLaunches.peers++; throw new Error('Unavailable audio must not start a peer'); } } });
    });
    await page.reload();
    await f.open(page);
    assert.equal(await page.getByRole('group', { name: "Matilda's voice" }).count(), 0);
    assert.equal(await page.getByRole('switch', { name: 'Read replies aloud', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Voice unavailable', exact: true }).count(), 0);
    const bounds = await page.locator('.excalidraw').boundingBox();
    assert.ok(bounds);
    await page.mouse.click(bounds.x + 450, bounds.y + 300); await page.keyboard.press('t');
    await page.mouse.click(bounds.x + 450, bounds.y + 300); await page.keyboard.type('Keep our text conversation.'); await page.keyboard.press('Escape');
    const scene = await f.waitFor(scene => scene.elements.some(element => element.id === 'love-reply-turn-1' && !element.isDeleted), 'text-only Matilda did not reply', 20000);
    assert.ok(scene.elements.some(element => element.text === 'Keep our text conversation.'));
    assert.ok(scene.elements.some(element => element.text === 'I am here with you.'));
    const turn = f.turns[0]; assert.ok(turn); const persona = turn.attachments.find(item => item.name === 'Who you are.txt'); assert.ok(persona?.text); assert.match(persona.text, /Matilda/);
    assert.ok(voiceSettingsReads.length > 0, 'runtime availability is checked before voice is offered');
    await page.locator('aside [data-thread-id="love-chat"] .thread-link').click();
    const reply = page.locator('.message.agent').filter({ hasText: 'I am here with you.' });
    await reply.waitFor(); await reply.hover();
    assert.equal(await reply.getByRole('button', { name: 'Read aloud', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Voice unavailable', exact: true }).count(), 0, 'linked Love Spot chats hide unavailable Voice too');
    assert.equal(posts.filter(route => /\/voice(?:\/|$)/.test(route)).length, 0, 'the board, saved Voice-on preference and chat must not launch or warm audio');
    assert.deepEqual(await page.evaluate(() => (window as VoiceWindow).voiceLaunches), { microphone: 0, peers: 0 });
    assert.ok(process.env.HOME); const shots = path.join(process.env.HOME, '.cache/elpis-shots'); await fs.mkdir(shots, { recursive: true });
    await page.screenshot({ path: path.join(shots, `lovevoice-${colorScheme}.png`) });
    for (const width of [820, 1600]) {
      await page.setViewportSize({ width, height: 900 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      assert.equal(overflow, false, `voice controls stay within ${width}px`);
      await page.screenshot({ path: path.join(shots, `lovevoice-${colorScheme}-${width}.png`) });
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('two board windows can still load a drawing and change the pinned chat mute', async () => {
  const f = await loveSpotFixture({ configureClient: client => { client.voiceStatus = async () => ({ available: false }); } });
  try {
    const { page } = f;
    await f.open(page);
    const other = await f.newPage();
    await f.open(other);
    await page.getByRole('button', { name: 'Pin Matilda', exact: true }).click();
    await page.getByRole('button', { name: 'Chat with Matilda', exact: true }).click();
    const mini = page.getByRole('dialog', { name: 'Small chat with Matilda' });
    const speaking = (on: boolean) => mini.locator(`button[aria-label="Speak Matilda's replies"][aria-pressed="${on}"]:enabled`);
    await speaking(true).waitFor();
    for (const enabled of [false, true]) {
      await other.evaluate(async enabled => {
        const response = await fetch('/api/love-spot/voice/settings', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
        });
        if (!response.ok) throw Error('Could not change the mute in the other window');
      }, enabled);
      await speaking(enabled).waitFor();
    }
    await f.draw(other);
    await f.waitFor(scene => scene.elements.some(item => item.type === 'rectangle'), 'the second window could not save');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

// Defined only while subscription speech is reliable: a skipped test fails the renderer gate (scripts/renderer-artifact-gate.mts).
for (const sound of [true, false]) test(`Read aloud verifies actual sound before completion (sound=${sound})`, async () => {
  const streams = new Set<ServerResponse>();
  let ready = 0;
  const f = await fixture({ routes: {
    '/api/read-aloud': async () => ({ source: 'chatgpt', voice: 'sol', revision: 'sol-1', available: true }),
    '/api/voice/read-aloud/ready': async () => { ready++; return { ok: true }; },
    '/api/voice/read-aloud': async (body, _url, response) => {
      const sdp = await loopback(f.page, body.sdp);
      await f.page.evaluate(sound => { const output = (window as VoiceWindow).voiceProof.outputs.at(-1); if (!output) throw Error('No voice output'); output.gain.gain.value = sound ? 0.1 : 0; }, sound);
      response.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      for (const event of [{ type: 'session', id: 'audio-proof' }, { type: 'sdp', sdp }, { type: 'complete' }]) response.write(JSON.stringify(event) + '\n');
      streams.add(response); response.on('close', () => streams.delete(response));
    },
  } });
  try {
    const { page } = f;
    await page.evaluate(() => {
      (window as VoiceWindow).voiceProof = { NativePeer: RTCPeerConnection, remotes: [], outputs: [] };
      // The desktop reported zero energy even while decoded samples were audible.
      window.RTCPeerConnection = class extends RTCPeerConnection {
        override async getStats(selector?: MediaStreamTrack | null) {
          const report = await super.getStats(selector);
          for (const row of report.values()) if (row.type === 'inbound-rtp') row.totalAudioEnergy = 0;
          return report;
        }
      };
    });
    await f.open('chat-a');
    if (!sound) await page.clock.install();
    const reply = page.locator('.message.agent').last();
    await reply.hover(); await reply.getByRole('button', { name: 'Read aloud', exact: true }).click();
    await page.waitForFunction(() => (window as VoiceWindow).voiceProof.channel?.readyState === 'open');
    assert.equal(ready, 0, 'a connected transport is not yet a listening voice session');
    const sent = page.waitForRequest(request => request.url().endsWith('/api/voice/read-aloud/ready'));
    await page.evaluate(() => {
      const channel = (window as VoiceWindow).voiceProof.channel!;
      for (let i = 0; i < 2; i++) channel.send(JSON.stringify({ type: 'session.started' }));
    });
    await sent;
    if (sound) {
      await f.open('chat-b');
      const controls = page.locator('.title-bar-actions');
      await controls.getByRole('button', { name: 'Stop reading aloud', exact: true }).waitFor();
      assert.equal(await controls.getByRole('button', { name: 'Pause reading aloud' }).count(), 0);
      assert.equal(await page.evaluate(() => (window as VoiceWindow).voiceProof.remotes[0]?.connectionState), 'connected');
      await f.open('chat-a');
      await reply.getByRole('button', { name: 'Read aloud', exact: true }).waitFor({ timeout: 6000 });
      assert.equal(await reply.getByRole('alert').count(), 0);
    } else {
      await page.clock.fastForward(16000);
      await reply.getByRole('alert').filter({ hasText: 'no audible audio' }).waitFor();
    }
    assert.equal(ready, 1);
    assert.deepEqual(f.errors, []);
  } finally { for (const response of streams) response.end(); await f.close(); }
});
