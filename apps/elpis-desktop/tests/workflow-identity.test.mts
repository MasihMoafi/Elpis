// lib/workflow-identity.ts: a run's chats fold under it once each, in run order, with checks and the Mother marked; its
// row says how the run went.
import test from 'node:test';
import assert from 'node:assert/strict';
import './alias.mts';
const { runSummary, workflowMembers } = await import('../lib/workflow-identity.ts');

const run = (status: string, tasks: NonNullable<import('../lib/workflow-identity.ts').WorkflowRun['tasks']>, extra = {}) => ({ id: 'run-1', rootThreadId: 'root', status, tasks, ...extra });

test('a run row counts a step done only when it and its checks passed, and names a run that ended badly', () => {
  const tasks = [{ id: 'a', kind: 'implement', status: 'succeeded' }, { id: 'a-check', kind: 'verify', dependsOn: ['a'], status: 'succeeded' },
    { id: 'b', kind: 'implement', status: 'succeeded' }, { id: 'b-check', kind: 'verify', dependsOn: ['b'], status: 'failed' }];
  assert.equal(runSummary(run('succeeded', tasks)), '1 of 2 done');
  assert.equal(runSummary(run('failed', tasks)), 'Failed · 1 of 2 done');
  assert.equal(runSummary(run('cancelled', [])), 'Cancelled · 0 of 0 done');
});

test('members are each chat once, in run order, with checks and the Mother marked and the root left out', () => {
  const tasks = [{ id: 'a', title: 'Write', assignedThreadId: 't-a' }, { id: 'c', title: 'Check', kind: 'verify', assignedThreadId: 't-c' },
    { id: 'd', title: '', threads: ['t-a', 't-d'] }, { id: 'e', title: 'Root', assignedThreadId: 'root' }];
  assert.deepEqual(workflowMembers(run('running', tasks, { mother: { sessionId: 't-m' } })), [
    { threadId: 't-a', title: 'Write' }, { threadId: 't-c', title: 'Check', check: true }, { threadId: 't-d', title: 'Step' }, { threadId: 't-m', title: 'Mother agent', mother: true }]);
});

test('second-stage attempts keep their own run membership without claiming the root', () => {
  const saved = run('running', [], { next: { status: 'running', tasks: [
    { id: 'check', title: 'Review', threads: ['root', 'first', 'second'], assignedThreadId: 'second' },
  ] } });
  assert.deepEqual(workflowMembers(saved).map(member => member.threadId), ['first', 'second']);
});

test('blocked work keeps the failed prerequisite owner and evidence, without relaying private details', async () => {
  const { workflowBlockers } = await import('../lib/workflow-blockers.ts');
  const tasks = [
    { id: 'a', status: 'failed', title: 'Build', assignedThreadId: 'owner', failureReason: 'private log',
      routing: { attempts: [{ reason: 'private response' }] }, evidence: ['private screenshot'] },
    { id: 'b', status: 'blocked', dependsOn: ['a'] },
    { id: 'c', status: 'blocked', dependsOn: ['b'] },
    { id: 'd', status: 'running' },
  ];
  const blocked = run('running', tasks, { startedAt: 1 });
  const result = workflowBlockers([blocked, blocked]);
  assert.deepEqual([...result.values()], [{
    source: 'owner', root: 'root', runId: 'run-1', task: 'Build', attempts: 1, evidence: 1, reason: 'Prerequisite failed',
  }]);
  assert.equal(workflowBlockers([run('failed', [tasks[0]!])]).size, 0);
  assert.equal(workflowBlockers([run('cancelled', tasks)]).size, 0);
  const resumed = run('succeeded', [], { id: 'new', startedAt: 2 });
  for (const order of [[blocked, resumed], [resumed, blocked]]) assert.equal(workflowBlockers(order).size, 0);
  const direct = run('blocked', [{ id: 'independent', status: 'blocked', threads: ['first', 'last'] }]);
  assert.equal(workflowBlockers([direct]).get('last')?.reason, 'Task blocked');
});
