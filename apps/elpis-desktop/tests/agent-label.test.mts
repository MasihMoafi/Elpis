// Masih (21 October): helper chats must be told apart in the app as in the terminal, which names them "Plato [worker]".
import test from 'node:test';
import assert from 'node:assert/strict';
import { agentLabel, title } from '../lib/api.ts';

const helper = { id: '01a15b2a-0000-7000-8000-00000000abcd', source: { subAgent: { thread_spawn: {} } }, agentNickname: 'Plato', agentRole: 'worker', preview: 'You are a worker…' };

test('an unnamed helper is shown by its terminal label, not as an untitled agent', () => {
  assert.equal(agentLabel(helper), 'Plato [worker]');
  assert.equal(title(helper), 'Plato [worker]');
  assert.equal(title({ ...helper, agentRole: null }), 'Plato');
  assert.equal(title({ ...helper, agentNickname: null }), '[worker]');
});

test('names and ordinary chats keep their titles', () => {
  assert.equal(title({ ...helper, name: 'Fix the ledger' }), 'Fix the ledger · Plato [worker]');
  assert.equal(title({ id: 'chat', source: 'vscode', agentNickname: 'Plato', preview: 'hello there' }), 'hello there');
  assert.match(title({ ...helper, agentNickname: null, agentRole: null }), /^Untitled agent · /);
});


test('helper tasks lead and their recorded names follow without duplication', () => {
  const agent = { ...helper, agentNickname: 'Nash', agentRole: null, source: { subAgent: { thread_spawn: { agent_path: '/root/compaction_review' } } } };
  assert.equal(title(agent), 'Compaction review · Nash');
  assert.equal(title({ ...agent, name: 'Nash · Compaction review' }), 'Compaction review · Nash');
  assert.equal(title({ ...agent, name: 'Compaction review · Nash' }), 'Compaction review · Nash');
  assert.equal(title({ ...agent, name: 'Nash', workflowTaskTitle: 'Review compaction' }), 'Review compaction · Nash');
  assert.equal(title({ id: 'ordinary', source: 'vscode', name: 'Nash · My notes', agentNickname: 'Nash' }), 'Nash · My notes');
  assert.equal(title({ ...agent, name: 'Compaction review', agentNickname: null, agentRole: null }), 'Compaction review');
});

test('direct child chats keep explicit titles while spawned and unclassified helpers hide copied kickoffs', () => {
  const child = { id: 'child', parentThreadId: 'root', name: 'Source checker', preview: 'Source checker' };
  const desktopAccess = { writable: true, mode: 'direct' as const, reason: null };
  assert.equal(title({ ...child, desktopAccess }), child.name);
  assert.equal(title({ ...child, desktopAccess, source: 'vscode' }), child.name);
  assert.match(title(child), /^Untitled agent/);
  assert.equal(title({ ...child, desktopAccess, source: { subagent: {
    thread_spawn: { agent_path: '/root/check_imports' },
  } } }), 'Check imports');
});
