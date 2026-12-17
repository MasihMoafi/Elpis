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

test('writes keep the legacy draft current and ignore references from another version of the text', () => {
  const store = storage();
  const skill = { name: 'writer', path: '/skills/writer/SKILL.md', kind: 'skill' as const };
  store.setItem('elpis-draft-v1:a', 'Saved before launch');
  assert.equal(writeDraft('a', 'Edited during sign-in\nKeep this draft', store), true);
  assert.equal(store.getItem('elpis-draft-v1:a'), 'Edited during sign-in\nKeep this draft');
  assert.equal(writeDraft('a', 'use @writer', store, [skill]), true);
  store.setItem('elpis-draft-v1:a', 'legacy client edited @writer');
  assert.equal(readDraft('a', store), 'legacy client edited @writer');
  assert.deepEqual(readDraftMentions('a', store), [], 'an unmatched metadata record cannot attach old refs');
  assert.equal(writeDraft('b', 'other @writer', store, [skill]), true);
  assert.deepEqual(readDraftMentions('b', store), [skill]);
});

test('interrupted writes and clears retain recoverable text and never attach stale metadata', () => {
  const base = storage();
  const skill = { name: 'writer', path: '/skills/writer/SKILL.md', kind: 'skill' as const };
  assert.equal(writeDraft('a', 'old @writer', base, [skill]), true);
  let blocked = 'elpis-draft-v2:a';
  const failing = { ...base, setItem(key: string, value: string) { if (key === blocked) throw Error('denied'); base.setItem(key, value); },
    removeItem(key: string) { if (key === blocked) throw Error('denied'); base.removeItem(key); } };
  assert.equal(writeDraft('a', 'new @writer', failing, [skill]), false);
  assert.equal(readDraft('a', base), 'new @writer');
  assert.deepEqual(readDraftMentions('a', base), [], 'failed metadata write must not carry old bindings');
  assert.equal(writeDraft('a', '', failing), false);
  assert.equal(readDraft('a', base), 'new @writer', 'the clear cannot delete text when metadata deletion failed');
  blocked = 'elpis-draft-v1:a';
  assert.equal(writeDraft('a', '', failing), false);
  assert.equal(readDraft('a', base), 'new @writer', 'failed text deletion leaves the text available');
  assert.deepEqual(readDraftMentions('a', base), []);
  const metadataUnavailable = { ...base, getItem(key: string) { if (key === 'elpis-draft-v2:a') throw Error('denied'); return base.getItem(key); } };
  assert.equal(readDraft('a', metadataUnavailable), 'new @writer', 'an unreadable metadata key cannot hide the saved text');
});

test('a failed metadata rewrite cannot restore another reference with the same visible name', () => {
  const base = storage();
  const first = { name: 'design', path: 'plugin://design@first' };
  const second = { name: 'design', path: 'plugin://design@second' };
  assert.equal(writeDraft('a', 'use @design', base, [first]), true);
  const failing = { ...base, setItem(key: string, value: string) {
    if (key === 'elpis-draft-v2:a') throw Error('denied');
    base.setItem(key, value);
  } };
  assert.equal(writeDraft('a', 'use @design', failing, [second]), false);
  assert.equal(readDraft('a', base), 'use @design');
  assert.deepEqual(readDraftMentions('a', base), []);
});

test('an existing v2-only draft created by an earlier release remains recoverable', () => {
  const store = storage();
  const skill = { name: 'writer', path: '/skills/writer/SKILL.md', kind: 'skill' as const };
  store.setItem('elpis-draft-v2:old', JSON.stringify({ text: 'use @writer', mentions: [skill] }));
  assert.equal(readDraft('old', store), 'use @writer');
  assert.deepEqual(readDraftMentions('old', store), [skill]);
});

test('a stale mirrored record does not resurrect a cleared draft', () => {
  const store = storage();
  const skill = { name: 'writer', path: '/skills/writer/SKILL.md', kind: 'skill' as const };
  assert.equal(writeDraft('a', 'use @writer', store, [skill]), true);
  store.removeItem('elpis-draft-v1:a');
  assert.equal(readDraft('a', store), '');
  assert.deepEqual(readDraftMentions('a', store), []);
});

test('plain typing saves once and retiring a reference cannot reattach it on the next launch', () => {
  const base = storage();
  const writes: string[] = [];
  const store = { ...base, setItem(key: string, value: string) { writes.push(key); base.setItem(key, value); } };
  assert.equal(writeDraft('a', 'یک', store, []), true);
  assert.deepEqual(writes, ['elpis-draft-v1:a']);
  const skill = { name: 'design', path: 'plugin://design@old' };
  const draft = 'use @design';
  assert.equal(writeDraft('a', draft, store, [skill]), true);
  assert.deepEqual(readDraftMentions('a', store), [skill]);
  assert.equal(writeDraft('a', draft, store, []), true);
  assert.equal(readDraft('a', store), draft);
  assert.deepEqual(readDraftMentions('a', store), []);
  assert.equal(store.getItem('elpis-draft-v2:a'), null);
});
