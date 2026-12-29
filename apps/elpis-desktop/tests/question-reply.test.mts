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

test('streaming and a second reader reuse history while a replacement with the same ID takes effect', () => {
  let reads = 0;
  const previous = user('old', '');
  previous.item.content = [{ type: 'text', get text() { reads++; return 'Keep going'; } }];
  const streamed = (text: string) => ({ turnId: 'live', item: { type: 'agentMessage', id: 'live', text } });
  const first = [previous, ask, streamed('Working')];
  Object.freeze(first);
  const cards = pendingQuestions(first);
  cards[0]!.options![0]!.label = 'Changed';
  cards.pop();
  const second = pendingQuestions(first);
  assert.equal(second.length, 2);
  assert.equal(second[0]?.options?.[0]?.label, 'Internal');
  assert.equal(second[0]?.source, question);
  assert.equal(pendingQuestions([previous, ask, streamed('Working on it')]).length, 2);
  assert.equal(reads, 1);

  const answer = user('old', questionReplyMessage([{ questionItemId: 'm', question: 'Audience?', answer: 'External' }]));
  assert.deepEqual(pendingQuestions([answer, ask, answer]), []);
  assert.equal(pendingQuestions([previous, ask]).length, 2);
});

test('editing or removing an optimistic answer restores the unanswered questions', () => {
  const draft = { ...user('pending', questionReplyMessage([
    { questionItemId: '["request_user_input_async","m",1]', question: 'Language?', answer: 'English' },
  ])), clientPending: true };
  const rows = [ask, draft];
  assert.deepEqual(pendingQuestions(rows).map(q => q.question), ['Audience?']);
  draft.item.content[0]!.text = 'Please continue';
  assert.deepEqual(pendingQuestions(rows).map(q => q.question), ['Audience?', 'Language?']);
  assert.equal(pendingQuestions([ask]).length, 2);
});

test('a replayed question uses its latest source and respects a split answer envelope', () => {
  const updated = { ...question, questions: [{ title: 'Audience?' }, { title: 'Which language?' }] };
  const reply = questionReplyMessage([
    { questionItemId: '["request_user_input_async","m",0]', question: 'Audience?', answer: 'Internal' },
  ]);
  const partial = user('reply', '');
  partial.item.content = reply.split('\n').map(text => ({ type: 'text', text }));
  const rows = [partial, ask, { ...ask, item: updated }, partial];
  const cards = pendingQuestions(rows);
  assert.deepEqual(cards.map(q => q.question), ['Which language?']);
  assert.equal(cards[0]?.source, updated);
});

test('only the typed reply counts across attachment formats, duplicate receipts and ordinary quotes', async () => {
  const { attachmentInput } = await import('../bridge/attachments.mts');
  const { PORTRAIT_ATTACHMENT_NAME, PORTRAIT_INSTRUCTIONS } = await import('../bridge/matilda-portrait.cts');
  const text = questionReplyMessage([{ questionItemId: '["request_user_input_async","m",0]', question: 'Audience?', answer: 'Students' }]);
  const typed = { type: 'text', text };
  const file = attachmentInput('', [{ id: 'doc', type: 'text', mimeType: 'text/plain', name: 'notes.txt', text: 'سلام' }])[0]!;
  assert.ok(file.type === 'text');
  const portrait = { type: 'text', text: 'File: ' + PORTRAIT_ATTACHMENT_NAME + '\n' + PORTRAIT_INSTRUCTIONS };
  type Block = { type: string; text?: string; [key: string]: unknown };
  const pending = (...content: Block[]) => {
    const answer = { ...user('reply', ''), item: { ...user('reply', '').item, content } };
    return pendingQuestions([answer, ask, answer, answer]).map(q => q.question);
  };
  for (const extra of [portrait, file, { type: 'text', text: file.text, textElements: file.text_elements }])
    assert.deepEqual(pending(typed, extra), ['Language?']);
  for (const content of [
    [{ type: 'text', text: 'I quoted this:' }, typed, portrait],
    [typed, { type: 'text', text: 'ordinary suffix' }],
    [typed, { type: 'text', text: 'File: Reply portrait.txt\nnot metadata' }],
    [typed, { ...file, text: file.text + ' more words' }],
    [{ type: 'text', text: text + '\n' + portrait.text }],
    [{ type: 'text', text: '>' + text }, portrait],
  ]) assert.deepEqual(pending(...content), ['Audience?', 'Language?']);
});
