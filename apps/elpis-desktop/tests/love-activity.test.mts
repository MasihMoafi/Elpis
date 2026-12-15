import test from 'node:test';
import assert from 'node:assert/strict';
import { loveActivity, pendingLoveReplies, chatOrigin } from '../lib/love-activity.ts';

const card = (output = '', extras = {}) => ({ id: 'reviewer', customData: { loveAgent: { name: 'Review', threadId: 'chat-review', output, ...extras } } });
test('identifies legacy board chats and named ACP chats without classifying ordinary chats', () => {
  assert.equal(chatOrigin({ id: 'legacy' }, { legacy: 'Review' }), 'Love Spot');
  assert.equal(chatOrigin({ id: 'new', name: 'Love Spot · Review' }), 'Love Spot');
  assert.equal(chatOrigin({ id: 'talk', name: 'Love Spot' }), 'Love Spot');
  assert.equal(chatOrigin({ id: 'by-cwd', cwd: '/home/masih/.elpis-next/love-spot' }), 'Love Spot');
  assert.equal(chatOrigin({ id: 'by-preview', preview: 'HiFile: Love Spot notes.txt' }), 'Love Spot');
  assert.equal(chatOrigin({ id: 'workflow', name: 'Workflows · Verify' }), 'Workflows');
  assert.equal(chatOrigin({ id: 'ordinary', name: 'Love Spot ideas' }), undefined);
  assert.equal(chatOrigin({ id: 'ordinary', name: 'Review' }), undefined);
  assert.equal(chatOrigin({ id: 'toString' }), undefined);
});
test('the board dot follows only unread completed board turns, including painting-only answers', () => {
  const face = { id: 'love-face-paint', type: 'image', customData: { boardAnswerThread: 'chat' } };
  const activity = loveActivity([
    card('An ordinary chat response'),
    { id: 'love-reply-mirrored', type: 'text', text: 'Chat answer' },
    { id: 'love-face-mirrored', type: 'image', customData: { streaming: false } },
    { id: 'love-reply-notice-' + 'a'.repeat(32), type: 'text' },
    { ...face, id: 'love-face-removed', isDeleted: true },
    { ...face, id: 'love-face-preview', customData: { ...face.customData, streaming: true } },
    face,
  ]);
  assert.equal(activity.threads['chat-review'], 'Review');
  assert.deepEqual(activity.notices, ['notice-' + 'a'.repeat(32)]);
  assert.deepEqual(activity.answers, [{ threadId: 'chat', turnId: 'paint' }]);
  assert.deepEqual(pendingLoveReplies(activity.answers, { chat: ['mirrored'], other: ['paint'] }), []);
  assert.deepEqual(pendingLoveReplies(activity.answers, { chat: ['paint', 'mirrored'] }), activity.answers);
  assert.deepEqual(pendingLoveReplies(activity.answers, {}), []);
  assert.deepEqual(loveActivity(null).answers, []);
});
