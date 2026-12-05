import test from 'node:test';
import assert from 'node:assert/strict';
import { readDraft, readDraftMentions, writeDraft } from '../lib/drafts.ts';

function storage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) };
}

test('drafts recover exact multiline text independently for each chat and new chat', () => {
  const window = storage();
  const value = 'First line\n\nمتن فارسی — unsent instructions';
  assert.equal(writeDraft('new', value, window), true);
  assert.equal(writeDraft('chat-a', 'Continue reviewing', window), true);
  assert.equal(writeDraft('chat-b', 'Do not send yet', window), true);
  assert.equal(readDraft('new', window), value);
  assert.equal(readDraft('chat-a', window), 'Continue reviewing');
  assert.equal(readDraft('chat-b', window), 'Do not send yet');
  assert.equal(writeDraft('chat-a', '', window), true);
  assert.equal(readDraft('chat-a', window), '');
  assert.equal(readDraft('chat-b', window), 'Do not send yet');
  assert.equal(readDraft('new', window), value);
  assert.equal(readDraft('chat-b', storage()), '', 'another window has no access to this window draft store');
});

test('storage failures are reported without throwing or claiming that the draft was saved', () => {
  const denied = { getItem() { throw new Error('Denied'); }, setItem() { throw new Error('Quota exceeded'); }, removeItem() { throw new Error('Denied'); } };
  assert.equal(readDraft('new', denied), '');
  assert.equal(writeDraft('new', 'Keep in memory', denied), false);
  assert.equal(writeDraft('new', '', denied), false);
});

test('drafts recover typed references independently and clear them with the text', () => {
  const store = storage();
  const skill = { name: 'writer', path: '/skills/writer/SKILL.md', kind: 'skill' as const };
  const plugin = { name: 'Art', path: 'plugin://art@catalog' };
  assert.equal(writeDraft('a', 'use @writer', store, [skill]), true);
  assert.equal(writeDraft('b', 'use @Art', store, [plugin]), true);
  assert.deepEqual(readDraftMentions('a', store), [skill]);
  assert.deepEqual(readDraftMentions('b', store), [plugin]);
  assert.equal(readDraft('a', store), 'use @writer');
  assert.equal(writeDraft('a', '', store), true);
  assert.deepEqual(readDraftMentions('a', store), []);
  assert.deepEqual(readDraftMentions('b', store), [plugin]);
  store.setItem('elpis-draft-v1:old', 'legacy text');
  assert.equal(readDraft('old', store), 'legacy text');
  assert.deepEqual(readDraftMentions('old', store), []);
  store.setItem('elpis-draft-v2:old', 'corrupt');
  assert.equal(readDraft('old', store), 'legacy text', 'a damaged new record preserves the old draft');
});

test('edited or malformed saved references cannot attach a different mention', () => {
  const store = storage();
  const skill = { name: 'writer', path: '/skills/writer/SKILL.md', kind: 'skill' as const };
  assert.equal(writeDraft('a', '@writerly', store, [skill]), true);
  assert.deepEqual(readDraftMentions('a', store), []);
  store.setItem('elpis-draft-v2:bad', JSON.stringify({ text: '@writer', mentions: [{ name: 'writer', path: 3 }] }));
  assert.deepEqual(readDraftMentions('bad', store), []);
});
