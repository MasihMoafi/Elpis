const report = (name: string) => ({
  root: `/work/${name}`, name, commit: 'abc1234', date: '2026-11-10',
  code: [{ k: 'src', v: 4200, d: '31 files' }, { k: 'tests', v: 900, d: '12 files' }],
  docs: [['docs', 4, 380]],
  churnFiles: [['src/app.ts', 300]],
  churnLog: [[new Date().toISOString().slice(0, 10), [[0, 620]]], ['2026-01-05', [[0, 40]]]],
  dups: [{ files: ['a.png', 'b.png'], bytes: 2048, kind: 'media' }],
  worktrees: [[`/work/${name}`, 120, 'main', '2026-11-10', 2]],
  review: { previous: "2026-11-01", introduced: 1, remaining: 0, resolved: 2, scanned: 4, skipped: 0,
    items: [{ file: "src/app.ts", line: 42, subject: "save", kind: "Arguments", value: 5 }] },
  git: { checkouts: [{ folder: `/work/${name}`, ignored: 1, outside: 3 }], base: "origin/main", merged: ["old"], branches: 4, stashes: 1 },
  pillars: [
    ['Documentation', [['A README', 1, 'README.md'], ['Agent instructions are in Git', 0, 'no AGENTS.md or CLAUDE.md in Git: a fresh clone has none']]],
    ['Testing', [['Tests exist', 1, '12 test files']]],
  ],
  changed: [{ check: 'A README', from: 0, to: 1 }],
  previous: '2026-11-01T10:00:00.000Z',
});
const PROJECTS = [{ root: '/work/demo', name: 'demo', usedAt: 3, committedAt: 1 }, { root: '/work/other', name: 'other', usedAt: 1, committedAt: 2 }];
/** The bridge's two Codebase routes; `current` is the project of the chat asked about. */
const routes = (projects: typeof PROJECTS, current: string | null) => ({
  '/api/codebase/projects': () => ({ projects, current }),
  '/api/codebase/report': (_body: unknown, url: URL) => {
    const project = projects.find(p => p.root === url.searchParams.get('root'));
    return project ? report(project.name) : { __http: 404, error: 'None of your chats works in this project.' };
  },
});
export type CodebaseFixture = { report: typeof report; PROJECTS: typeof PROJECTS; routes: typeof routes };
module.exports = { report, PROJECTS, routes };
