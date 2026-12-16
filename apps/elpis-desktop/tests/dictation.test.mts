import test from 'node:test';
import assert from 'node:assert/strict';
import { dictationErrorMessage, insertTranscript } from '../lib/dictation.ts';
import { chatProvider } from '../lib/api.ts';

test('dictation uses the original selection and keeps surrounding text', () => {
  assert.deepEqual(insertTranscript('Before OLD after', { text: 'Before OLD after', start: 7, end: 10 }, 'گفتار'), { text: 'Before گفتار after', caret: 12 });
  assert.deepEqual(insertTranscript('', { text: '', start: 0, end: 0 }, 'Hello'), { text: 'Hello', caret: 5 });
});

test('later typing is preserved and empty recognition does not erase a draft', () => {
  assert.deepEqual(insertTranscript('Newer edits', { text: 'old', start: 0, end: 3 }, 'Speech'), { text: 'Newer edits Speech', caret: 18 });
  assert.deepEqual(insertTranscript('draft', { text: 'draft', start: 0, end: 5 }, ''), { text: 'draft', caret: 5 });
});

test('dictation suggests how to recover from silence, a timeout or a long recording', () => {
  assert.equal(dictationErrorMessage(new Error('The recording is empty')), 'The recording is empty. Try recording again.');
  assert.equal(dictationErrorMessage(new Error('No speech was recognized. Your draft is unchanged.')), 'No speech was recognized. Try recording again.');
  assert.equal(dictationErrorMessage(new Error('WhisperType timed out. Try a shorter recording.')), 'Transcription timed out. Try a shorter recording.');
  assert.equal(dictationErrorMessage(new Error('Audio is too large. Record at most two minutes.')), 'Record up to two minutes at a time.');
});

test('dictation gives the relevant next step without repeating provider details', () => {
  assert.equal(dictationErrorMessage(new Error('A recording is already being transcribed. Wait or cancel it.')), 'Wait for the other recording to finish.');
  assert.equal(dictationErrorMessage(new Error('Set up WhisperType in Settings → Voice to dictate.')), 'Check dictation in Settings → Voice.');
  assert.equal(dictationErrorMessage(new TypeError('Failed to fetch')), 'Check your connection and try again.');
  assert.equal(dictationErrorMessage('Gemini is rate limiting requests. Try again shortly.'), 'Too many requests. Try again shortly.');
  assert.equal(dictationErrorMessage(new Error('Gemini rejected the API key. Check it in Settings → Models & accounts.')), 'Check your key in Settings → Models & accounts.');
  assert.equal(dictationErrorMessage(new Error('The transcription provider changed. Reload the chat before recording again.')), 'Reload the chat before recording again.');
});

test('unknown dictation failures never expose raw provider output', () => {
  for (const cause of [
    new Error('ChatGPT sign-in (cloud) could not transcribe this recording. Check dictation in Settings → Voice.'),
    new Error('Gemini transcription failed (HTTP 502).'),
    '<html>Internal proxy error</html>',
    null,
  ]) {
    assert.equal(dictationErrorMessage(cause), 'Couldn’t transcribe. Try again.');
  }
});

test('the microphone follows the chat provider: a subscription by its model prefix, else the chat provider, else the engine default', () => {
  assert.equal(chatProvider('claude/opus', 'openai', 'openai'), 'claude'); // the engine still reports its own provider for a subscription
  assert.equal(chatProvider('agy/gemini', undefined, 'openrouter'), 'gemini');
  assert.equal(chatProvider('openai/gpt-5', 'openrouter', 'openai'), 'openrouter');
  assert.equal(chatProvider('gpt-6-sol', undefined, 'openrouter'), 'openrouter');
  assert.equal(chatProvider('', undefined, null), 'openai'); // the engine's default provider when none is configured
});
