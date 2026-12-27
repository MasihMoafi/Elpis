import test from 'node:test';
import assert from 'node:assert/strict';
import { entryKey, excludeEarlierPrompts, rememberSubmittedMessages, submittedContent, withSubmittedMessages } from '../lib/submitted-messages.ts';
import { PORTRAIT_INSTRUCTIONS } from '../bridge/matilda-face.cts';

test('the recorded Matilda message replaces its pending copy after automatic portrait instructions are added', () => {
  const content = [{ type: 'text', text: 'Keep the taller composer. ' }];
  const recorded = { turnId: 'live-turn', item: { id: 'recorded', type: 'userMessage', content: [
    ...content, ...submittedContent('', [{ id: 'portrait', mimeType: 'text/plain', type: 'text', name: 'Reply portrait.txt', text: PORTRAIT_INSTRUCTIONS }]),
  ] } };
  const sent = { key: 'pending', scope: 'matilda', content, previousKeys: [], newTurn: false };
  const shown = withSubmittedMessages([recorded], [sent], 'matilda');
  assert.equal(shown.length, 1, 'one send produces one visible message');
  assert.equal(shown[0]?.item.id, 'recorded', 'keep the complete canonical item and its attachment');
  const remembered = rememberSubmittedMessages([recorded], [sent], 'matilda');
  assert.equal(remembered[0]?.recorded, entryKey(recorded));
  assert.equal(withSubmittedMessages([recorded], remembered, 'matilda').length, 1);
});

test('an ordinary attachment with the same portrait filename cannot consume a different pending message', () => {
  const content = [{ type: 'text', text: 'Keep the taller composer. ' }];
  const recorded = { turnId: 'live-turn', item: { id: 'different', type: 'userMessage', content: [
    ...content, ...submittedContent('', [{ id: 'portrait', mimeType: 'text/plain', type: 'text', name: 'Reply portrait.txt', text: 'My own different document.' }]),
  ] } };
  const sent = { key: 'pending', scope: 'matilda', content, previousKeys: [], newTurn: false };
  assert.equal(withSubmittedMessages([recorded], [sent], 'matilda').length, 2);
  assert.equal(rememberSubmittedMessages([recorded], [sent], 'matilda')[0]?.recorded, undefined);
});

const entry = (turnId: string, id: string, text: string) => ({ turnId, item: { id, type: 'userMessage', content: [{ type: 'text', text }] } });
const sent = (patch = {}) => ({ key: 'local', scope: 'chat', content: submittedContent('Again', []), previousKeys: [], newTurn: true, ...patch });

test('a submission is immediate, excludes old identical prompts, and keeps its keys on the recorded echo', () => {
  const old = entry('old-turn', 'old-user', 'Again'), pending = sent({ previousKeys: [entryKey(old)] });
  assert.equal(withSubmittedMessages([old], [pending], 'chat').length, 2);
  const echo = entry('new-turn', 'new-user', 'Again');
  const result = withSubmittedMessages([old, echo], [pending], 'chat');
  assert.equal(result.length, 2);
  assert.equal(result[1]?.clientKey, 'local'); assert.equal(result[1]?.clientTurnKey, 'local');
  assert.equal(result[1]?.item, echo.item);
  assert.deepEqual(withSubmittedMessages([old], [pending], 'other-chat'), [old]);
  assert.deepEqual(withSubmittedMessages([old], [{ ...pending, failed: true }], 'chat'), [old]);
});

test('early work and history echoes keep the submitted turn identity, including an echo before HTTP acknowledgement', () => {
  const work = { turnId: 'real-turn', item: { id: 'answer', type: 'agentMessage', text: 'Working' } };
  const pending = sent({ turnId: 'real-turn' });
  const before = withSubmittedMessages([work], [pending], 'chat');
  assert.equal(before[0]?.clientPending, true); assert.equal(before[1]?.clientTurnKey, 'local');
  const echo = entry('real-turn', 'real-user', 'Again');
  const after = withSubmittedMessages([echo, work], [pending], 'chat');
  assert.equal(after.length, 2); assert.equal(after[0]?.clientKey, before[0]?.clientKey);
  assert.equal(after[1]?.clientTurnKey, before[1]?.clientTurnKey);
  assert.equal(withSubmittedMessages([echo], [sent()], 'chat')[0]?.clientKey, 'local');
  const unrelated = entry('other-turn', 'other-user', 'Again');
  assert.equal(withSubmittedMessages([unrelated], [pending], 'chat').length, 2, 'an acknowledged turn cannot consume another client’s identical prompt');
});

test('steering keeps the existing turn identity and repeated prompts each reconcile once', () => {
  const first = entry('active', 'first', 'Again'), second = entry('active', 'second', 'Again');
  const result = withSubmittedMessages([first, second], [sent({ turnId: 'active', newTurn: false }), sent({ key: 'local-2', turnId: 'active', newTurn: false })], 'chat');
  assert.deepEqual(result.map(item => item.clientKey), ['local', 'local-2']);
  assert.equal(result.some(item => item.clientTurnKey), false);
  assert.equal(withSubmittedMessages([first], [sent({ failed: true })], 'chat').length, 1, 'a refused HTTP request never hides an item the engine already recorded');
});

test('text files and image-only sends reconcile against recorded attachment content', () => {
  const content = submittedContent('', [{ id: 'file', name: 'guide.txt', type: 'text', mimeType: 'text/plain', text: 'Planted text' }, { id: 'pic', name: 'pic.png', type: 'image', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA==' }]);
  const echo = { turnId: 'turn', item: { id: 'user', type: 'userMessage', content: [content[0] ?? (() => { throw new Error('Missing attachment'); })(), { type: 'localImage', path: '/recorded/image.png' }] } };
  assert.equal(withSubmittedMessages([echo], [sent({ content })], 'chat').length, 1);
  assert.equal(withSubmittedMessages([entry('turn', 'wrong', '')], [sent({ content })], 'chat').length, 2, 'an empty message cannot consume attached files');
});

test('a pasted picture owns its preview even if an identical caption arrives before decoding', () => {
  const file = new File(['preview'], 'picture.png', { type: 'image/png' });
  const other = entry('other', 'caption', 'Again');
  for (const state of ['preparing', 'failed'] as const) {
    const pendingImages = { files: [file], state };
    const draft = { ...sent(), pendingImages, failed: state === 'failed' };
    const remembered = rememberSubmittedMessages([other], [draft], 'chat');
    assert.equal(remembered[0]?.recorded, undefined);
    const rows = withSubmittedMessages([other], remembered, 'chat');
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.item, other.item);
    assert.equal(rows[1]?.pendingImages?.files[0], file);
    assert.equal(rows[1]?.pendingImages?.state, state);
    assert.equal(rows[1]?.clientPending, true);
    assert.deepEqual(withSubmittedMessages([], remembered, 'another-chat'), []);
  }
});

test('an image-only send keeps one bubble when its echo arrives during upload or after a network failure', () => {
  const content = submittedContent('', [
    { id: 'pic', name: 'pic.png', type: 'image', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA==' },
  ]);
  const picture = { type: 'image', url: 'data:image/png;base64,AA==' };
  assert.deepEqual(content, [{ ...picture, name: 'pic.png' }]);
  const echo = { turnId: 'live', item: { id: 'photo', type: 'userMessage', content: [picture] } };
  for (const state of ['sending', 'failed'] as const) {
    const pendingImages = { files: [], state, retry: () => assert.fail('an echo cannot resend an image') };
    const draft = { ...sent(), content, pendingImages, failed: state === 'failed' };
    const before = withSubmittedMessages([], [draft], 'chat');
    assert.equal(before[0]?.pendingImages, pendingImages);
    assert.equal(before[0]?.item.content, content);
    const remembered = rememberSubmittedMessages([echo], [draft], 'chat');
    assert.equal(remembered[0]?.recorded, entryKey(echo));
    assert.equal(remembered[0]?.pendingImages, undefined);
    for (const submissions of [[draft], remembered]) {
      const rows = withSubmittedMessages([echo], submissions, 'chat');
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.item, echo.item);
      assert.equal(rows[0]?.clientKey, before[0]?.clientKey);
      assert.equal(rows[0]?.pendingImages, undefined);
    }
    assert.deepEqual(withSubmittedMessages([], remembered, 'chat'), []);
  }
});

test('out-of-order pictures with the same caption reconcile to their own sent bubbles', () => {
  const pictures = ['AA==', 'AQ=='].map((bytes, index) => ({
    ...sent(),
    key: 'preview-' + index,
    content: submittedContent('Same caption', [
      { id: 'pic', name: 'pic.png', type: 'image', mimeType: 'image/png', dataUrl: 'data:image/png;base64,' + bytes },
    ]),
  }));
  const history = pictures.map(({ content }, index) => ({
    turnId: 'turn-' + index, item: { type: 'userMessage', id: 'picture', content },
  }));
  const secondOnly = history.slice(1);
  const remembered = rememberSubmittedMessages(secondOnly, pictures, 'chat');
  assert.equal(remembered[0]?.recorded, undefined);
  assert.equal(remembered[1]?.turnId, 'turn-1');
  const rows = withSubmittedMessages(history, remembered, 'chat');
  assert.deepEqual(rows.map(row => [row.turnId, row.clientKey]), [['turn-0', 'preview-0'], ['turn-1', 'preview-1']]);
});

test('history removal after an observed echo never resurrects a sent prompt', () => {
  const echo = entry('turn', 'user', 'Again'), [observed] = rememberSubmittedMessages([echo], [sent({ turnId: 'turn' })], 'chat');
  assert.ok(observed);
  assert.equal(withSubmittedMessages([echo], [observed], 'chat').length, 1);
  assert.deepEqual(withSubmittedMessages([], [observed], 'chat'), [], 'rewind, compaction or another client may remove a recorded item');
});

test('a message sent while the agent works shows right below the last message, not at the start of its turn (R2)', () => {
  const ask = entry('active', 'ask', 'Build it'), work = { turnId: 'active', item: { id: 'work', type: 'agentMessage', text: 'Working on it' } };
  const pending = sent({ turnId: 'active', newTurn: false, previousKeys: [entryKey(ask), entryKey(work)] });
  assert.deepEqual(withSubmittedMessages([ask, work], [pending], 'chat').map(item => item.item.id), ['ask', 'work', 'local']);
  const later = { turnId: 'active', item: { id: 'later', type: 'agentMessage', text: 'More' } };
  assert.deepEqual(withSubmittedMessages([ask, work, later], [pending], 'chat').map(item => item.item.id), ['ask', 'work', 'local', 'later'], 'what the agent writes afterwards comes after it');
  const fresh = { turnId: 'new', item: { id: 'early', type: 'agentMessage', text: 'Hi' } };
  assert.deepEqual(withSubmittedMessages([ask, work, fresh], [sent({ turnId: 'new', previousKeys: [entryKey(ask), entryKey(work)] })], 'chat').map(item => item.item.id), ['ask', 'work', 'local', 'early'], 'a new turn still opens with the message');
});

test('messages sent one after another while the agent works stay in the order sent, newest at the bottom (R2, R4)', () => {
  const ask = entry('active', 'ask', 'Build it'), work = { turnId: 'active', item: { id: 'work', type: 'agentMessage', text: 'Working on it' } };
  const shown = [entryKey(ask), entryKey(work)];
  const first = sent({ key: 'first', turnId: 'active', newTurn: false, previousKeys: shown, content: submittedContent('First', []) });
  const second = sent({ key: 'second', turnId: 'active', newTurn: false, previousKeys: shown, content: submittedContent('Second', []) });
  const third = sent({ key: 'third', turnId: 'active', newTurn: false, previousKeys: shown, content: submittedContent('Third', []) });
  assert.deepEqual(withSubmittedMessages([ask, work], [first, second, third], 'chat').map(item => item.item.id), ['ask', 'work', 'first', 'second', 'third']);
  const recorded = entry('active', 'first-echo', 'First');
  assert.deepEqual(withSubmittedMessages([ask, work, recorded], [first, second], 'chat').map(item => item.item.id), ['ask', 'work', 'first-echo', 'second'], 'a later one stays below an earlier one the engine has recorded');
});

test('recorded steering echoes stay after the work the person saw, even when history groups prompts first', () => {
  const ask = entry('active', 'ask', 'Build it'), work = { turnId: 'active', item: { id: 'work', type: 'agentMessage', text: 'Already visible' } };
  const first = entry('active', 'echo-first', 'First'), second = entry('active', 'echo-second', 'Second');
  const submissions = ['First', 'Second'].map((text, index) => sent({ key: `local-${index}`, turnId: 'active', newTurn: false, content: submittedContent(text, []), previousKeys: [entryKey(ask), entryKey(work)] }));
  const history = [ask, first, second, work];
  const remembered = rememberSubmittedMessages(history, submissions, 'chat');
  assert.deepEqual(withSubmittedMessages(history, remembered, 'chat').map(e => e.item.id), ['ask', 'work', 'echo-first', 'echo-second']);
});

test('a turn’s original submission cannot duplicate a later steering echo when it adds client identity', () => {
  const ask = entry('active', 'ask', 'Build it'), work = { turnId: 'active', item: { id: 'work', type: 'agentMessage', text: 'Already visible' } }, echo = entry('active', 'echo', 'First');
  const initial = sent({ key: 'initial', turnId: 'active', content: submittedContent('Build it', []), recorded: entryKey(ask) });
  const follow = sent({ key: 'follow', turnId: 'active', newTurn: false, content: submittedContent('First', []), previousKeys: [entryKey(ask), entryKey(work)] });
  const rendered = withSubmittedMessages([ask, work, echo], [initial, follow], 'chat');
  assert.deepEqual(rendered.map(e => e.item.id), ['ask', 'work', 'echo']);
  assert.equal(rendered[2]?.clientKey, 'follow');
});

test('an edit masks the old branch even if its recording beats acknowledgement, and refusal restores it', () => {
  const older = entry('older', 'keep', 'Again'), old = entry('old', 'old-user', 'Original');
  const later = entry('later', 'later-user', 'Replaced too');
  const before = [older, old, later];
  const pending = sent({ replaces: new Set(['old', 'later']), previousKeys: before.map(entryKey) });
  const visible = withSubmittedMessages(before, [pending], 'chat');
  assert.deepEqual(visible.map(e => e.item.id), ['keep', 'local']);
  assert.deepEqual(withSubmittedMessages(before, [{ ...pending, failed: true }], 'chat'), before);
  const echo = entry('new', 'recorded', 'Again'), live = [...before, echo];
  const remembered = rememberSubmittedMessages(live, [pending], 'chat');
  assert.deepEqual(withSubmittedMessages(live, remembered, 'chat').map(e => e.item.id), ['keep', 'recorded']);
  assert.deepEqual(withSubmittedMessages(before, remembered, 'chat'), before, 'restoring an older branch revives no pending copy');
});

test('a backward page cannot take an identical pending steer or its edit identity', () => {
  const older = entry('active', 'old', 'Again'), echo = entry('active', 'echo', 'Again');
  const work = { turnId: 'active', item: { id: 'work', type: 'agentMessage', text: 'Visible' } };
  const draft = sent({ turnId: 'active', newTurn: false, accepted: true, previousKeys: [entryKey(work)] });
  const unrelated = sent({ scope: 'different' });
  const pending = excludeEarlierPrompts([draft, unrelated], 'chat', [older]);
  assert.equal(pending[1], unrelated);
  const first = rememberSubmittedMessages([older, work], pending, 'chat');
  assert.equal(first[0]?.recorded, undefined);
  const history = [older, echo, work];
  const next = rememberSubmittedMessages(history, first, 'chat');
  assert.equal(next[0]?.recorded, entryKey(echo));
  const shown = withSubmittedMessages(history, next, 'chat');
  assert.deepEqual(shown.map(row => [row.item.id, row.clientKey]), [['old', undefined], ['work', undefined], ['echo', 'local']]);
});
