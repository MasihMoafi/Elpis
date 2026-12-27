// lib/question-reply.ts: only the engine's complete answer envelope becomes question cards; prose, quoted tags, code and
// malformed envelopes stay ordinary text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isAsyncQuestion, pendingQuestions, questionReplies, questionReplyMessage, questionReplyText } from '../lib/question-reply.ts';

const envelope = (body: string) => `<send_user_message_question_reply>${body}</send_user_message_question_reply>`;

test('a complete envelope, single or many, becomes replies; copying gives question and answer', () => {
  const reply = { questionItemId: 'q1', question: 'Which file?', answer: 'parser.ts' };
  assert.deepEqual(questionReplies(envelope(JSON.stringify(reply))), [reply]);
  assert.deepEqual(questionReplies(`  ${envelope(JSON.stringify([reply, { ...reply, questionItemId: 'q2' }]))}\n`)?.length, 2);
  assert.equal(questionReplyText([reply]), 'Which file?\nparser.ts');
});

test('prose, quoted tags, code blocks and malformed envelopes are not replies', () => {
  for (const text of ['Just a message.', `I saw ${envelope('{}')} in the log`, '```\n' + envelope('{"questionItemId":"q","question":"a","answer":"b"}') + '\n```',
    envelope('not json'), envelope('[]'), envelope('{"questionItemId":"q","question":"a"}'), envelope('{"questionItemId":1,"question":"a","answer":"b"}')]) assert.equal(questionReplies(text), null, text);
});

const question = { type: 'agentMessage', id: 'm', delivery: 'async', questions: [
  { title: 'Audience?', options: ['Internal', 'External'] }, { title: 'Language?', options: null },
] };
const ask = { turnId: 'original', item: question };
const user = (turnId: string, text: string) => ({
  turnId, item: { type: 'userMessage', id: turnId, content: [{ type: 'text', text }] },
});

test('only structured async questions become actionable', () => {
  assert.ok(isAsyncQuestion(question));
  for (const questions of [null, [], [null], [{ title: ' ' }], [{ title: 'Pick', options: [42] }]])
    assert.equal(isAsyncQuestion({ ...question, questions }), false);
  assert.equal(isAsyncQuestion({ ...question, delivery: null }), false);
  assert.deepEqual(pendingQuestions([ask, ask]).map(q => q.question), ['Audience?', 'Language?']);
});

test('a late replay respects partial answers, legacy answers and a subsequent ordinary request', () => {
  const request = user('original', 'Write an announcement');
  const reply = (questionItemId: string) => user('reply', questionReplyMessage([
    { questionItemId, question: 'Audience?', answer: 'External' },
  ]));
  const partial = reply('["request_user_input_async","m",0]');
  for (const rows of [[ask, partial], [partial, ask]]) {
    assert.deepEqual(pendingQuestions([request, ...rows]).map(q => q.id), ['["request_user_input_async","m",1]']);
  }
  assert.deepEqual(pendingQuestions([request, ask, reply('m')]), []);
  const followUp = user('later', 'Change of plan');
  for (const rows of [[ask, followUp], [followUp, ask], [ask, followUp, ask]]) {
    assert.deepEqual(pendingQuestions([request, ...rows]).map(q => q.question), ['Audience?', 'Language?']);
    assert.deepEqual(pendingQuestions([request, ...rows, partial]).map(q => q.question), ['Language?']);
  }
});
