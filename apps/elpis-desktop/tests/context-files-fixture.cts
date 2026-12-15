const files = () => [
  { name: 'GOAL.md', path: '/tmp/parity-fixture/GOAL.md', group: 'sessionContinuity', estimatedTokens: 1250, included: true, reason: 'Latest checkpoint', selectable: true },
  { name: 'MEMORY.md', path: '/tmp/memory/MEMORY.md', group: 'durableMemory', estimatedTokens: 230, included: false, reason: 'Excluded by Ledger', selectable: true },
  { name: 'AGENTS.md', path: '/tmp/parity-fixture/AGENTS.md', group: 'instructions', estimatedTokens: 500, included: true, reason: 'Project instructions', selectable: true },
  { name: 'A very long configured instruction file with Persian متن and spaces.md', path: '/tmp/instructions/A very long configured instruction file with Persian متن and spaces.md', group: 'instructions', estimatedTokens: 70, included: true, reason: 'Required instructions', selectable: false },
];
function contextRoutes() {
  const rows = files();
  return {
    '/api/threads/chat-a/context': () => ({ threadId: 'chat-a', ledger: { used: 50000, window: 200000, categories: [{ id: 'toolResults', label: 'Tool results', tokens: 50000 }] } }),
    '/api/threads/chat-a/session-context': () => ({ files: rows, goal: null }),
    '/api/threads/chat-a/context-files': (body?: { path: string; included: boolean }) => { if (body) { const row = rows.find(row => row.path === body.path); if (!row) throw new Error(`Unknown context file: ${body.path}`); row.included = body.included; } return { files: rows }; },
  };
}
module.exports = { files, contextRoutes };
