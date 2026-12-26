import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import type { Page } from 'playwright-core';
import type { Entry } from '../lib/api.ts';
import { mergeLiveItem } from '../lib/live-events.ts';

const { fixture }: typeof import('../tests/parity-fixture.cts') = createRequire(import.meta.url)('../tests/parity-fixture.cts');
const base = path.resolve(process.argv[2]!);
const old: typeof import('../lib/live-events.ts') = await import(pathToFileURL(path.join(base, 'lib/live-events.ts')).href);
const order = ['base', 'new', 'new', 'base', 'base', 'new', 'new', 'base'] as const;
// Compare the same completed work, not just first paint. Keep the reducer separate
// from scheduling, layout, markdown, and the deliberately paced text reveal.
for (const [size, distance] of [[100, 1], [10000, 1], [10000, 200]] as const) {
  const history: Entry[] = Array.from({ length: size }, (_, i) => ({ turnId: `t${i}`, item: { id: 'reply', type: 'agentMessage', text: 'saved' } }));
  const params = { threadId: 'chat', turnId: `t${size - distance}`, itemId: 'reply', delta: 'x' };
  for (const [run, mode] of (['base', 'new', ...order] as const).entries()) {
    const merge = mode === 'base' ? old.mergeLiveItem : mergeLiveItem;
    let rows = history;
    const start = performance.now();
    for (let i = 0; i < 1500; i++) rows = merge(rows, 'item/agentMessage/delta', params, 'chat');
    const elapsed = performance.now() - start;
    assert.equal(rows.length, size);
    assert.equal(rows[size - distance]!.item.text, 'saved' + 'x'.repeat(1500));
    assert.equal(history[size - distance]!.item.text, 'saved');
    if (run >= 2) console.log('merge-ms', mode, size, distance, elapsed.toFixed(2));
  }
}

for (const mode of order) {
  const staticDir = path.join(mode === 'base' ? base : process.cwd(), 'out');
  const f = await fixture({ staticDir, chat: Array.from({ length: 50 }, (_, i) => [`t${i}`, `Prompt ${i}`, `Reply ${i}`]) });
  try {
    const page = f.page as unknown as Page;
    await f.open('chat-a');
    const session = await page.context().newCDPSession(page);
    await session.send('Performance.enable');
    const task = async () => (await session.send('Performance.getMetrics')).metrics.find(m => m.name === 'TaskDuration')!.value;
    const send = (method: string, data: object) => f.emit('message', { method, params: { threadId: 'chat-a', turnId: 'live', ...data } });
    send('turn/started', { turn: { id: 'live' } });
    const item = { type: 'agentMessage', id: 'answer', text: 'Starting', status: 'inProgress' };
    send('item/started', { item });
    const reply = page.locator('.message.agent .markdown').last();
    await reply.getByText('Starting', { exact: true }).waitFor();
    const before = await task();
    const start = performance.now();
    let text = item.text;
    for (let i = 0; i < 120; i++) {
      const delta = ` word${i}`;
      text += delta;
      send('item/agentMessage/delta', { itemId: item.id, delta });
      if (i % 4 === 3) await new Promise(resolve => setTimeout(resolve, 20));
    }
    await reply.getByText(/word119/).waitFor({ timeout: 15000 });
    assert.equal(await reply.innerText(), text);
    send('item/completed', { item: { ...item, text: text + ' finished', status: 'completed' } });
    await reply.getByText(/finished/).waitFor();
    assert.equal(await reply.innerText(), text + ' finished');
    assert.deepEqual(f.errors, []);
    console.log('renderer-ms', mode, ((await task() - before) * 1000).toFixed(1), 'elapsed-ms', (performance.now() - start).toFixed(1));
  } finally {
    await f.close();
  }
}
