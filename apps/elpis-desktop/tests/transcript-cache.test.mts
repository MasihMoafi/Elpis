import test from 'node:test';
import assert from 'node:assert/strict';
import { TranscriptCache } from '../lib/transcript-cache.mts';

const transcript = (text: string) => ({ entries: [{ turnId: 'turn', item: { id: 'reply', type: 'agentMessage', text } }], cursor: 'earlier' });
test('transcript cache evicts least recently read chats by count and text budget', () => {
  const cache = new TranscriptCache();
  for (const id of ['a', 'b', 'c', 'd']) cache.set(id, transcript(id));
  assert.equal(cache.get('a')?.cursor, 'earlier');
  cache.set('e', transcript('e'));
  assert.equal(cache.has('b'), false); assert.equal(cache.has('a'), true);
  const large = 'x'.repeat(700000);
  for (const id of ['f', 'g', 'h', 'i']) cache.set(id, transcript(large));
  assert.equal(cache.has('a'), false); assert.equal(cache.has('f'), false);
  assert.equal(cache.get('i')?.entries[0]?.item.text?.length, large.length);
  cache.set('i', transcript('x'.repeat(3 * 1024 * 1024)));
  assert.equal(cache.has('i'), false, 'an oversized active transcript must not survive navigation');
});

test('transcript cache honours custom chat and text budgets for desktop switching', () => {
  const cache = new TranscriptCache({ maxChats: 24, maxChars: 16 * 1024 * 1024 });
  for (let i = 0; i < 12; i++) cache.set(`t-${i}`, transcript('x'.repeat(500_000)));
  assert.equal(cache.has('t-0'), true);
  assert.equal(cache.has('t-11'), true);
});

test('unshown page prefixes share both the transcript entry and text limits', () => {
  const part = transcript('small');
  const cache = new TranscriptCache({ maxChars: 100 });
  cache.set('room', { ...part, held: part.entries });
  assert.deepEqual(cache.get('room')?.held, part.entries);
  cache.set('large', { ...part, held: transcript('x'.repeat(100)).entries });
  assert.equal(cache.has('large'), false);
  cache.set('many', { ...part, held: Array(2000).fill(part.entries[0]) });
  assert.equal(cache.has('many'), false);
  assert.equal(cache.has('room'), true);
});
