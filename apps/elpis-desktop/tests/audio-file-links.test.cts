const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { fixture } = require('./parity-fixture.cts');

function silentWav(seconds = 0.5, sampleRate = 8000): Buffer {
  const samples = Math.floor(seconds * sampleRate);
  const dataSize = samples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

test('audio file links play inside Elpis with visible controls and never hand off externally or open the Files preview', async () => {
  const cwd = '/workspace/audio-project', companionCalls: unknown[] = [], audioRequests: string[] = [];
  const formats = ['mp3', 'wav', 'm4a', 'flac', 'ogg', 'opus'];
  const demo = '/tmp/elpis-synthetic-demo.wav';
  const reply = formats.map(ext => `[${ext}](<audio/recording with spaces.${ext}>)`).join(' ') +
    ` [missing](<audio/missing.mp3>) [demo](file://${demo})`;
  const work = [{ id: 'created-audio', type: 'fileChange', status: 'completed', changes: formats.map(ext => ({ path: `audio/created recording.${ext}`, kind: { type: 'add' } })) }];
  const wav = silentWav();
  const f = await fixture({ cwd, chat: [['t1', 'Listen', reply, work], ['t2', 'Continue', 'Ready.']],
    ...(process.env.ELPIS_TEST_STATIC_DIR ? { staticDir: process.env.ELPIS_TEST_STATIC_DIR } : {}),
    routes: {
      '/api/love-spot/companion': (body: unknown) => {
        if (!body) return { pinned: false, music: null, threadId: null };
        companionCalls.push(body);
        return { pinned: true, music: { status: 'Playing' } };
      },
      '/api/files/dir': () => ({ data: formats.map(ext => ({ name: `recording with spaces.${ext}`, dir: false })) }),
    },
  });
  try {
    await f.page.route('**/api/audio/file*', async (route: import('playwright-core').Route) => {
      const reqUrl = new URL(route.request().url());
      const target = reqUrl.searchParams.get('path') || '';
      audioRequests.push(target);
      if (target.endsWith('/missing.mp3')) {
        await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'This audio file is unavailable.' }) });
        return;
      }
      if (route.request().method() === 'HEAD') {
        await route.fulfill({ status: 200, contentType: 'audio/wav', headers: { 'Accept-Ranges': 'bytes', 'Content-Length': String(wav.length) } });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'audio/wav', headers: { 'Accept-Ranges': 'bytes' }, body: wav });
    });
    await f.open('chat-a');
    const links = f.page.locator('.message.agent').first();
    const player = f.page.getByRole('region', { name: 'Audio player' });
    for (const ext of formats) {
      const expectedPath = path.join(cwd, `audio/recording with spaces.${ext}`);
      await links.getByRole('button', { name: ext, exact: true }).click();
      await player.waitFor();
      await f.page.waitForFunction((want: string) => {
        const audio = document.querySelector<HTMLAudioElement>('.local-audio-bar audio');
        return Boolean(audio && decodeURIComponent(audio.src).includes(want));
      }, expectedPath);
    }
    // Verify visible Play/Pause and Stop controls inside Elpis.
    const pauseOrPlay = player.getByRole('button', { name: /^(Pause|Play)$/ });
    await pauseOrPlay.waitFor();
    const stopButton = player.getByRole('button', { name: 'Stop', exact: true });
    await stopButton.waitFor();
    await stopButton.click();
    await player.getByText('Stopped', { exact: true }).waitFor();
    assert.equal(await f.page.getByRole('region', { name: 'File viewer' }).count(), 0);
    // A long list of created files folds after three cards (components/file-cards.tsx); unfold it to reach every one.
    const more = f.page.getByRole('button', { name: /^Show \d+ more files$/ });
    if (await more.count()) await more.click();
    for (const ext of formats) {
      const expectedPath = path.join(cwd, `audio/created recording.${ext}`);
      await f.page.getByRole('button', { name: `Open created recording.${ext}`, exact: true }).click();
      await f.page.waitForFunction((want: string) => {
        const audio = document.querySelector<HTMLAudioElement>('.local-audio-bar audio');
        return Boolean(audio && decodeURIComponent(audio.src).includes(want));
      }, expectedPath);
    }
    await f.page.getByRole('button', { name: 'Show side panel' }).click();
    const side = f.page.getByRole('region', { name: 'Side panel' });
    await side.getByRole('button', { name: 'New side panel tab', exact: true }).click();
    await f.page.getByRole('menuitem', { name: 'Files', exact: true }).click();
    const tree = side.getByRole('tree', { name: 'Project files' });
    for (const ext of formats) {
      const expectedPath = path.join(cwd, `recording with spaces.${ext}`);
      await tree.getByRole('treeitem', { name: `recording with spaces.${ext}`, exact: true }).click();
      await f.page.waitForFunction((want: string) => {
        const audio = document.querySelector<HTMLAudioElement>('.local-audio-bar audio');
        return Boolean(audio && decodeURIComponent(audio.src).includes(want));
      }, expectedPath);
    }
    assert.equal(await f.page.getByRole('region', { name: 'File viewer' }).count(), 0);
    await links.getByRole('button', { name: 'demo', exact: true }).click();
    await f.page.waitForFunction((want: string) => {
      const audio = document.querySelector<HTMLAudioElement>('.local-audio-bar audio');
      return Boolean(audio && decodeURIComponent(audio.src).includes(want));
    }, demo);
    await links.getByRole('button', { name: 'missing', exact: true }).click();
    await links.getByRole('alert').filter({ hasText: 'This audio file is unavailable.' }).waitFor();
    assert.deepEqual(companionCalls, [], 'local audio playback must never hand off to an external player via companion');
    assert.ok(audioRequests.some(req => req.endsWith('.flac')), 'FLAC links stream through /api/audio/file');
    assert.deepEqual(f.errors, []);
    if (process.env.ELPIS_AUDIO_SHOT) await f.page.screenshot({ path: process.env.ELPIS_AUDIO_SHOT });
  } finally { await f.close(); }
});
