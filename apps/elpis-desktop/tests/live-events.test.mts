import test from 'node:test';
import assert from 'node:assert/strict';
import { cachedHistoryPrefix } from '../lib/chat-history.ts';

test('reopening after a whole page advances keeps cached prompts before newer replies', () => {
  const entry = (id: string, text: string): Entry => ({ turnId: 'active', item: { id, type: 'agentMessage', text } });
  const cached = [entry('older', 'Working'), entry('follow-up', 'When do I go?')];
  const fresh = [entry('reply', 'Leave at 15:46'), entry('latest', 'Latest update')];
  const snapshot = [...cachedHistoryPrefix(cached, fresh), ...fresh];
  const merged = mergeHistoryWithLive(cached, snapshot, new Set(), new Set(['active:follow-up']));
  assert.deepEqual(merged, [...cached, ...fresh], 'a cached follow-up cannot reappear after the latest reply');
  assert.deepEqual(cachedHistoryPrefix(cached, [cached[1]!, ...fresh]), [cached[0]]);
  assert.deepEqual(cachedHistoryPrefix(undefined, fresh), [], 'a rewind invalidates the cache');
  const arriving = entry('arriving', 'Arrived during the read');
  assert.deepEqual(mergeHistoryWithLive([...cached, arriving], snapshot,
    new Set(['active:arriving']), new Set(['active:follow-up', 'active:arriving'])),
  [...cached, ...fresh, arriving], 'a new live update still follows the fresh page');
});
import { liveEventItemKey, mergeHistoryWithLive, mergeLiveItem, retryRecovered, runtimeErrorNotice } from '../lib/live-events.ts';
import { createHeartDeduper, nativeHeartReaction, talkHeartReaction } from '../lib/heart-reactions.ts';
import type { Entry } from '../lib/api.ts';

function at<T>(items: T[], index: number): T { const item = items[index]; assert.ok(item); return item; }

test('late command output updates its own turn while a newer reply is streaming', () => {
  const original: Entry[] = [
    { turnId: 'old', item: { id: 'cmd', type: 'commandExecution', aggregatedOutput: 'before' } },
    { turnId: 'new', item: { id: 'cmd', type: 'commandExecution', aggregatedOutput: 'new' } },
    { turnId: 'new', item: { id: 'answer', type: 'agentMessage', text: 'hello' } },
  ];
  const next = mergeLiveItem(original, 'item/commandExecution/outputDelta', {
    threadId: 'chat', turnId: 'old', itemId: 'cmd', delta: ' after',
  }, 'chat');
  assert.equal(at(next, 0).item.aggregatedOutput, 'before after');
  assert.equal(at(original, 0).item.aggregatedOutput, 'before');
  assert.equal(next[1], original[1]);
  assert.equal(next[2], original[2]);
});

test('compaction start and completion carry distinct lifecycle evidence', () => {
  const params = { threadId: 'chat', turnId: 'turn', item: { id: 'compact', type: 'contextCompaction' } };
  const started = mergeLiveItem([], 'item/started', params, 'chat');
  assert.ok(at(started, 0).startedAtMs);
  assert.equal(at(started, 0).completedAtMs, undefined);
  const completed = mergeLiveItem(started, 'item/completed', params, 'chat');
  assert.equal(at(completed, 0).startedAtMs, at(started, 0).startedAtMs);
  assert.ok(at(completed, 0).completedAtMs);
  assert.equal(completed.length, 1);
});

test('reopened cached live output survives an older page, in order before newer saved work', () => {
  const entry = (id: string, text: string): Entry => ({ turnId: 'turn', item: { id, type: 'agentMessage', text }, completedAtMs: 50 });
  const before = entry('before', 'Earlier'), latest = entry('latest', 'Completed live reply'), extra = entry('extra', 'Live commentary');
  const advanced = entry('advanced', 'Saved while hidden');
  const current = [before, latest, extra];
  const old = { ...latest, item: { ...latest.item, text: 'Completed' } };
  const result = mergeHistoryWithLive(current, [before, old, advanced], new Set(), new Set(['turn:latest', 'turn:extra']));
  assert.deepEqual(result, [before, latest, extra, advanced]);
});

test('reopened history can advance an incomplete cached stream and complete its command', () => {
  const current: Entry[] = [
    { turnId: 'turn', item: { id: 'reply', type: 'agentMessage', text: 'Partial' } },
    { turnId: 'turn', item: { id: 'cmd', type: 'commandExecution', status: 'inProgress', aggregatedOutput: 'Start' } },
  ];
  const snapshot: Entry[] = [
    { turnId: 'turn', item: { id: 'reply', type: 'agentMessage', text: 'Partial reply completed while away.' } },
    { turnId: 'turn', item: { id: 'cmd', type: 'commandExecution', status: 'completed', aggregatedOutput: 'Start\nDone' } },
  ];
  assert.deepEqual(mergeHistoryWithLive(current, snapshot, new Set(), new Set(['turn:reply', 'turn:cmd'])), snapshot);
});

test('an invalidated rewind cache allows authoritative removals and replacements', () => {
  const current: Entry[] = [{ turnId: 'removed', item: { id: 'reply', type: 'agentMessage', text: 'Removed reply' }, completedAtMs: 50 }];
  const snapshot: Entry[] = [{ turnId: 'retained', item: { id: 'reply', type: 'agentMessage', text: 'Rewound history' } }];
  assert.deepEqual(mergeHistoryWithLive(current, snapshot, new Set()), snapshot);
});

test('fresh affectionate commentary reacts once per assistant item, never from history or emoji in code', () => {
  const item = (id: string, text: string, phase = 'commentary') => ({ threadId: 'chat', turnId: 'long-turn', item: { id, type: 'agentMessage', phase, text } });
  const first = nativeHeartReaction('item/completed', item('reply-1', '<!--matilda:kissSoft--> Here for you.'));
  assert.deepEqual(first, { threadId: 'chat', itemId: 'reply-1' });
  assert.equal(nativeHeartReaction('item/started', item('reply-1', '<!--matilda:kissSoft--> Here for you.')), null);
  assert.equal(nativeHeartReaction('item/completed', item('reply-2', 'Example: `😘`')), null);
  assert.equal(nativeHeartReaction('item/completed', item('reply-2', '<!--matilda:smile--> Hello.')), null);
  assert.equal(talkHeartReaction({ entries: [{ turnId: 'old', item: { id: 'reply-1', type: 'agentMessage', portrait: 'kissSoft' } }], busy: false }), null);

  const remember = createHeartDeduper();
  assert.equal(remember(first), true);
  assert.equal(remember(first), false);
  assert.equal(remember(talkHeartReaction({ heartReaction: { threadId: 'chat', itemId: 'reply-1', portrait: 'kissSoft' } })), false);
  assert.equal(remember(nativeHeartReaction('item/completed', item('reply-3', '<!--matilda:kissPuckered--> Again.'))), true);
});

const params = (fields = {}) => ({ threadId: 'chat', turnId: 'turn', itemId: 'cmd', ...fields });

test('command output appears before completion, stays ordered and preserves the recorded command', () => {
  const other = { turnId: 'earlier', item: { id: 'cmd', type: 'commandExecution', aggregatedOutput: 'older' } };
  let entries: Entry[] = [other, { turnId: 'turn', item: { id: 'cmd', type: 'commandExecution', command: 'build', status: 'inProgress' } }];
  entries = mergeLiveItem(entries, 'item/commandExecution/outputDelta', params({ delta: 'Compiling\n' }), 'chat');
  entries = mergeLiveItem(entries, 'item/commandExecution/outputDelta', params({ delta: 'Checking\n' }), 'chat');
  assert.equal(at(entries, 1).item.aggregatedOutput, 'Compiling\nChecking\n');
  assert.equal(at(entries, 1).item.command, 'build');
  assert.equal(entries[0], other, 'an item with the same ID in another turn stays untouched');
  entries = mergeLiveItem(entries, 'item/completed', params({ item: { id: 'cmd', type: 'commandExecution', aggregatedOutput: 'Final output', status: 'completed' } }), 'chat');
  assert.equal(entries.length, 2);
  assert.equal(at(entries, 1).item.aggregatedOutput, 'Final output', 'completion is authoritative, not another appended delta');
});

test('early deltas create visible items and reasoning summaries keep their indices', () => {
  let entries = mergeLiveItem([], 'item/commandExecution/outputDelta', params({ delta: 'Working' }), 'chat');
  assert.equal(at(entries, 0).item.type, 'commandExecution');
  entries = mergeLiveItem(entries, 'item/reasoning/summaryTextDelta', params({ itemId: 'reason', summaryIndex: 1, delta: 'Second' }), 'chat');
  entries = mergeLiveItem(entries, 'item/reasoning/summaryTextDelta', params({ itemId: 'reason', summaryIndex: 0, delta: 'First' }), 'chat');
  entries = mergeLiveItem(entries, 'item/reasoning/summaryTextDelta', params({ itemId: 'reason', summaryIndex: 1, delta: ' part' }), 'chat');
  assert.deepEqual(at(entries, 1).item.summary, ['First', 'Second part']);
  entries = mergeLiveItem(entries, 'item/agentMessage/delta', params({ itemId: 'reply', delta: 'Hello' }), 'chat');
  assert.equal(at(entries, 2).item.text, 'Hello', 'ordinary reply streaming stays supported');
  entries = mergeLiveItem(entries, 'item/fileChange/outputDelta', params({ itemId: 'change', delta: 'Patch applied' }), 'chat');
  assert.equal(at(entries, 3).item.output, 'Patch applied');
});

test('a live reply keeps the model recorded on its turn, and omits an absent model', () => {
  let entries = mergeLiveItem([], 'item/agentMessage/delta', params({ itemId: 'reply', delta: 'Hello', model: 'gpt-6.1-sol' }), 'chat');
  assert.equal(at(entries, 0).model, 'gpt-6.1-sol');
  entries = mergeLiveItem(entries, 'item/completed', params({ item: { id: 'reply', type: 'agentMessage', text: 'Hello.' }, model: 'gpt-6.1-sol' }), 'chat');
  assert.equal(at(entries, 0).model, 'gpt-6.1-sol');
  assert.equal(at(mergeLiveItem([], 'item/completed', params({ item: { id: 'old', type: 'agentMessage', text: 'Old.' } }), 'chat'), 0).model, undefined);
});

test('unrelated chats, unsupported events and malformed deltas never change the transcript', () => {
  const entries = [{ turnId: 'turn', item: { id: 'cmd', type: 'commandExecution', aggregatedOutput: 'Keep' } }];
  for (const [method, value] of [
    ['item/commandExecution/outputDelta', params({ threadId: 'other', delta: 'Private' })],
    ['item/commandExecution/outputDelta', params({ delta: 4 })],
    ['item/reasoning/summaryTextDelta', params({ delta: 'Invalid', summaryIndex: -1 })],
    ['item/started', params({ item: {} })],
    ['turn/started', params({ delta: 'Unrelated' })],
  ] as const) assert.equal(mergeLiveItem(entries, method, value, 'chat'), entries);
});

test('runtime retry and failure notices are readable and missing errors stay absent', () => {
  assert.equal(runtimeErrorNotice({ error: { message: 'Connection interrupted' }, willRetry: true }), 'Connection interrupted — retrying…');
  assert.equal(runtimeErrorNotice({ error: { message: 'Request failed' }, willRetry: false }), 'Request failed');
  assert.equal(runtimeErrorNotice({}), null);
  assert.equal(runtimeErrorNotice({ error: { message: 4 } }), null);
});

test('a delayed history read keeps command and reply completions received after that read began', () => {
  const earlier = { turnId: 'earlier', item: { id: 'reply', type: 'agentMessage', text: 'Stored earlier reply' } };
  const snapshot: Entry[] = [earlier, { turnId: 'turn', item: { id: 'cmd', type: 'commandExecution', status: 'inProgress', aggregatedOutput: 'Compiling' } }];
  let current = mergeLiveItem([], 'item/commandExecution/outputDelta', params({ delta: 'Compiling\n' }), 'chat');
  current = mergeLiveItem(current, 'item/completed', params({ item: { id: 'cmd', type: 'commandExecution', status: 'completed', aggregatedOutput: 'Build complete', exitCode: 0 } }), 'chat');
  current = mergeLiveItem(current, 'item/agentMessage/delta', params({ itemId: 'reply', delta: 'It worked' }), 'chat');
  current = mergeLiveItem(current, 'item/completed', params({ item: { id: 'reply', type: 'agentMessage', text: 'It worked. Checks passed.' } }), 'chat');

  const result = mergeHistoryWithLive(current, snapshot, new Set(['turn:cmd', 'turn:reply']));
  assert.deepEqual(result, [earlier, current[0], current[1]], 'an older GET response cannot remove a finished command or final reply');
  assert.equal(result[0], earlier, 'snapshot-only history remains authoritative and ordered');
  assert.equal(at(snapshot, 1).item.status, 'inProgress', 'the input snapshot is not mutated');
});

test('history overlays use the full item key and ignore unrelated changes and untouched stale history', () => {
  const earlier = { turnId: 'earlier', item: { id: 'same', type: 'agentMessage', text: 'Authoritative earlier text' } };
  const later = { turnId: 'turn', item: { id: 'same', type: 'agentMessage', text: 'Snapshot before completion' } };
  const snapshotOnly = { turnId: 'turn', item: { id: 'other', type: 'agentMessage', text: 'Snapshot-only message' } };
  const completed = { turnId: 'turn', item: { id: 'same', type: 'agentMessage', text: 'Final live reply' } };
  const current = [
    { turnId: 'earlier', item: { id: 'same', type: 'agentMessage', text: 'Stale earlier text' } },
    { turnId: 'stale', item: { id: 'discard', type: 'agentMessage', text: 'Not in this history page' } },
    completed,
  ];
  assert.deepEqual(mergeHistoryWithLive(current, [earlier, later, snapshotOnly], new Set(['turn:same', 'unrelated:other'])), [earlier, completed, snapshotOnly]);
});

test('history stays authoritative when no matching event arrived after the read', () => {
  const snapshot = [{ turnId: 'turn', item: { id: 'reply', type: 'agentMessage', text: 'Authoritative snapshot' } }];
  const current = [
    { turnId: 'turn', item: { id: 'reply', type: 'agentMessage', text: 'Stale local reply' } },
    { turnId: 'stale', item: { id: 'old', type: 'agentMessage', text: 'Should not survive' } },
  ];
  assert.deepEqual(mergeHistoryWithLive(current, snapshot, new Set()), snapshot);
  assert.deepEqual(mergeHistoryWithLive(current, snapshot, new Set(['different:reply'])), snapshot);
});

test('an unbased reply suffix cannot replace its full fetched history item', () => {
  let current = mergeLiveItem([], 'item/agentMessage/delta', params({ itemId: 'reply', delta: 'late ' }), 'chat');
  current = mergeLiveItem(current, 'item/agentMessage/delta', params({ itemId: 'reply', delta: 'suffix' }), 'chat');
  assert.equal(at(current, 0).item.text, 'late suffix', 'early output stays visible before a snapshot exists');
  assert.deepEqual(mergeHistoryWithLive(current, [], new Set(['turn:reply'])), current);

  const snapshot = [{ turnId: 'turn', item: { id: 'reply', type: 'agentMessage', text: 'The full recorded reply so far', phase: 'commentary' } }];
  assert.deepEqual(mergeHistoryWithLive(current, snapshot, new Set(['turn:reply'])), snapshot, 'do not replace a recorded prefix or guess how the suffix overlaps it');
});

test('unbased command deltas cannot remove fetched command, cwd or earlier output', () => {
  let current = mergeLiveItem([], 'item/commandExecution/outputDelta', params({ delta: 'recent ' }), 'chat');
  current = mergeLiveItem(current, 'item/commandExecution/outputDelta', params({ delta: 'output' }), 'chat');
  const snapshot = [{ turnId: 'turn', item: { id: 'cmd', type: 'commandExecution', command: 'cargo build', cwd: '/workspace', status: 'inProgress', aggregatedOutput: 'Configuring\nCompiling\nRecorded output so far' } }];
  assert.deepEqual(mergeHistoryWithLive(current, snapshot, new Set(['turn:cmd'])), snapshot);
  assert.equal(at(current, 0).item.aggregatedOutput, 'recent output', 'reconciliation does not mutate the live input');
});

test('a full start or completion establishes authority after an unbased delta', () => {
  for (const method of ['item/started', 'item/completed']) {
    for (const [deltaMethod, fullItem] of [
      ['item/agentMessage/delta', { id: 'reply', type: 'agentMessage', text: 'Full reply' }],
      ['item/commandExecution/outputDelta', { id: 'cmd', type: 'commandExecution', command: 'build', cwd: '/workspace', aggregatedOutput: 'Full command output', status: method === 'item/completed' ? 'completed' : 'inProgress' }],
    ] as const) {
      let current = mergeLiveItem([], deltaMethod, params({ itemId: fullItem.id, delta: 'unbased suffix' }), 'chat');
      current = mergeLiveItem(current, method, params({ item: fullItem }), 'chat');
      const snapshot = [{ turnId: 'turn', item: { id: fullItem.id, type: fullItem.type, text: 'Old snapshot', aggregatedOutput: 'Old output' } }];
      assert.deepEqual(mergeHistoryWithLive(current, snapshot, new Set([`turn:${fullItem.id}`])), current, `${method} remains authoritative for ${fullItem.type}`);
    }
  }
});

test('deltas with a full baseline retain that baseline and overlay older history', () => {
  for (const [method, fullItem, field] of [
    ['item/agentMessage/delta', { id: 'reply', type: 'agentMessage', text: 'Recorded prefix ' }, 'text'],
    ['item/commandExecution/outputDelta', { id: 'cmd', type: 'commandExecution', command: 'build', cwd: '/workspace', aggregatedOutput: 'Recorded output\n' }, 'aggregatedOutput'],
  ] as const) {
    const snapshot = [{ turnId: 'turn', item: fullItem }];
    const current = mergeLiveItem(snapshot, method, params({ itemId: fullItem.id, delta: 'new output' }), 'chat');
    const merged = mergeHistoryWithLive(current, snapshot, new Set([`turn:${fullItem.id}`]));
    assert.equal(at(merged, 0).item[field], fullItem[field] + 'new output');
    if (fullItem.type === 'commandExecution') {
      assert.equal(at(merged, 0).item.command, 'build'); assert.equal(at(merged, 0).item.cwd, '/workspace');
    }
  }
});

test('history keeps snapshot order, appends new live items in order and deduplicates full keys', () => {
  const entry = (id: string, text: string) => ({ turnId: 'turn', item: { id, type: 'agentMessage', text } });
  const a = entry('a', 'Final snapshot A'), b = entry('b', 'Final live B'), c = entry('c', 'Final live C'), d = entry('d', 'Live D');
  const snapshot = [entry('a', 'Earlier snapshot A'), a, entry('b', 'Snapshot B')];
  const current = [entry('b', 'Earlier live B'), b, entry('c', 'Earlier live C'), c, d];
  assert.deepEqual(mergeHistoryWithLive(current, snapshot, new Set(['turn:b', 'turn:c', 'turn:d'])), [a, b, c, d]);
});

test('earlier live router notices paged out of a fresh snapshot never jump to the bottom of the chat', () => {
  const notice: Entry = { turnId: 'router-morning', item: { id: 'notice-bbf773', type: 'agentMessage', text: 'Good morning, love.' }, startedAtMs: 100, completedAtMs: 100 };
  const older: Entry = { turnId: 't-older', item: { id: 'm1', type: 'agentMessage', text: 'Earlier reply' }, startedAtMs: 200, completedAtMs: 200 };
  const recentA: Entry = { turnId: 't-recent', item: { id: 'u2', type: 'userMessage', content: [{ type: 'text', text: 'Latest question' }] }, startedAtMs: 300 };
  const recentB: Entry = { turnId: 't-recent', item: { id: 'a2', type: 'agentMessage', text: 'Stopped reply' }, startedAtMs: 310, completedAtMs: 320 };
  const current = [notice, older, recentA, recentB];
  const snapshot = [recentA, recentB];
  assert.deepEqual(
    mergeHistoryWithLive(current, snapshot, new Set(), new Set(['router-morning:notice-bbf773'])),
    snapshot,
    'an old live notice before the snapshot window must not be appended after the latest turn',
  );
  // Even when a fresh snapshot has no overlap with current, old previouslyLive entries must not teleport to the end.
  const newerOnly: Entry = { turnId: 't-brand-new', item: { id: 'a3', type: 'agentMessage', text: 'Brand new page' } };
  assert.deepEqual(
    mergeHistoryWithLive([notice, older], [newerOnly], new Set(), new Set(['router-morning:notice-bbf773'])),
    [newerOnly],
  );
});

test('event item keys match supported item updates and reject malformed or unrelated events', () => {
  for (const method of ['item/started', 'item/completed']) {
    assert.equal(liveEventItemKey(method, params({ item: { id: 'started', type: 'commandExecution' } })), 'turn:started');
  }
  for (const method of ['item/agentMessage/delta', 'item/commandExecution/outputDelta', 'item/fileChange/outputDelta', 'item/reasoning/summaryTextDelta']) {
    assert.equal(liveEventItemKey(method, params({ delta: 'Output', summaryIndex: 0 })), 'turn:cmd');
  }
  for (const [method, value] of [
    ['turn/started', params()],
    ['toString', params({ delta: 'Not an item event' })],
    ['constructor', params({ delta: 'Not an item event' })],
    ['item/started', params({ item: {} })],
    ['item/completed', params({ item: { id: 'valid' } })],
    ['item/completed', params({ item: { id: '', type: 'agentMessage' } })],
    ['item/agentMessage/delta', params({ turnId: '', delta: 'Invalid' })],
    ['item/agentMessage/delta', params({ itemId: '', delta: 'Invalid' })],
    ['item/agentMessage/delta', params({ delta: 4 })],
    ['item/reasoning/summaryTextDelta', params({ delta: 'Invalid', summaryIndex: -1 })],
    ['item/reasoning/summaryTextDelta', params({ delta: 'Invalid', summaryIndex: 1.5 })],
    ['item/reasoning/summaryTextDelta', params({ delta: 'Invalid', summaryIndex: 1025 })],
  ] as const) assert.equal(liveEventItemKey(method, value), null);
});

test('new output after a retry notice means the retry worked; other events do not', () => {
  for (const method of ['item/started', 'item/completed', 'item/agentMessage/delta', 'item/reasoning/summaryTextDelta', 'item/commandExecution/outputDelta']) assert.equal(retryRecovered(method), true, method);
  for (const method of ['error', 'thread/status/changed', 'turn/started', 'thread/tokenUsage/updated']) assert.equal(retryRecovered(method), false, method);
});
