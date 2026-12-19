# SPEC: Codebase dashboard

Goal: in the Elpis app, one page shows what a project's code holds, how it changes and how ready it is for coding agents. It works for any project that has Git. Masih asked for it on 5, 6 and 7 November; on 11 November he asked to "see that to the end". His dated words are in `~/.cache/elpis-workers/readiness/find-dashboard-reqs.out`.

Starting points: a prototype page with Elpis's own numbers (`~/Work/tries/elpis-metrics/dashboard.html`, built by `build.py`), and a paused readiness spec on the branch `feature/readiness-20261106`.

Invariants: the page reads a project and writes nothing in it. A project without Git gets a plain message, not an empty chart.

| # | Item | Acceptance check | Status |
| --- | --- | --- | --- |
| D1 | The page is in the app, for the project of the chat he picks. | Observability, then Codebase, for a chat in a Git folder: the sections show that project's numbers. | done: in the installed app (`6226b2860`), from a second window on 11 Nov, Observability, then Codebase, for a chat in the Rustidian folder: "rustidian holds 142,515 lines of code and data", with Code, Churn, Docs, Worktrees (14.8 GB), Readiness (9 of 20) and Duplicates, in the app's dark theme. `tests/codebase-page.test.cts` holds the page with a stand-in project |
| D2 | Code by area: lines of code and data in each top-level folder. Markdown, lock files, media and build output are left out. | In a test repository the numbers equal the line counts of its tracked files. | done: `bridge/codebase.test.mts`; on Elpis itself it read 2.33 million lines under codex-rs and 246,438 under apps in about 11 seconds |
| D3 | Documents by folder: Markdown lines. | Same test repository. | done: same test |
| D4 | Churn: lines added and removed in each file, for all time, six months, three months or two dates he picks. | A test repository with dated commits: a range counts only the commits inside it. | done: same test for the dates; the window test picks 30 days and All time |
| D5 | Copies on disk: every worktree with its size, branch, last commit and unsaved files. | Same numbers as `git worktree list` and `du`. | done: same test; on Elpis it measured 9,510 MB for the one checkout |
| D6 | Exact copies among tracked files, the largest first. | Two identical files in the test repository are listed as one set. | done: same test; on Elpis it found 42 sets |
| D7 | Readiness checks: yes or no, each with its evidence, grouped by pillar, with the pass rate of each pillar. No levels and no 0–100 scores (his 7 Nov doubts). | Removing the README from the test repository turns that check to "Not met", with the reason. | done: 20 checks in 7 pillars, each read from tracked files; Elpis meets 14. This is a first set of checks: his own questions and the judges are not in it |
| D8 | Each report is kept, and the page shows what changed since the last one. | A second report after a change lists the check that moved. | done: same test; reports are kept under `readiness/` in the Elpis home |
| D9 | He is never stuck on "not a Git project" (13 Nov: "it says no git and I couldn't find any git projects"). The page has a project chooser: each Git repository his chats use, once, by folder name. A subfolder or a linked worktree counts as its repository; a chat folder outside Git (his `~/Desktop/p`, which holds repositories without being one) counts the repositories directly inside it. It opens on the project he chose last, kept across restarts; else on the chat's own project when its folder is in Git; else on the project with the most recent commit. Once a project's report shows, nothing says "not a Git project"; with no Git project anywhere the page keeps the plain sentence beside the chooser. | Stand-in folders for each kind of chat: Git folder, subfolder, linked worktree, folder of repositories, Elpis chat (`router/`) and worker (`router/work/<ticket>`); before the chooser the last three said "no Git". With a remembered choice the page opens on it, with or without a chat project; with neither it opens on the newest commit, not the first by name; no "not a Git project" line shows beside a report. | done: `bridge/codebase-projects.test.mts`, `tests/codebase-page.test.cts` |

Non-goals now: LLM judges and their rubrics, which wait for his approval of the rubric (readiness spec v2); levels; his own list of questions, which he writes himself.

Stop and ask: a check that would need a paid model call; anything that writes in the project.

## Reading the indicators

[Factory's readiness framework](https://factory.ai/news/agent-readiness) asks whether an agent can work in a project. The Readiness tab covers a subset of its setup signals. A push trigger and test command in one workflow show configuration. Branch filters and job conditions may prevent a run. Opening the dashboard must never execute project linters.

Robert Martin's *Clean Code* suggests asking whether a function has one responsibility and whether two copies express one rule. Code review shows locations worth inspecting. Size, parameter counts and repeated text are estimates. Check both locations before combining code. Folder naming and comments carry no readiness penalty.

In *High Output Management*, Andrew Grove pairs production with its possible adverse effect. Apply that distinction to each decision.

| Decision | Read together | What would change the decision |
| --- | --- | --- |
| Can I trust this change? | Desktop tests reported passing and the test files represented at the same commit | Inspect the covered cases. Local edits, missing or incomplete receipts and tests in other suites require separate evidence. |
| Where should I review? | New and cleared suggestions alongside those still present, ordered by recent edits | Read the changed behavior before treating a disappearing warning as progress. Renames can move a finding. An incomplete scan cannot establish a reduction. |
| Can I retire a checkout? | Disk occupied and what would be lost, including ignored entries and commits outside the saved default branch | Confirm current use, ownership and live integration history separately. The dashboard never removes Git state. |

Review compares successive distinct observations for the same project. A first observation or an older report without findings has no comparison. Test outcomes describe the committed revision, review suggestions use working files, and exact file matches use the Git index. None establishes a defect rate, runtime cost or a maturity level.

## Adding a repository

In Observability → Codebase, **Add repository** opens the desktop folder chooser. A Git folder, a subfolder or a linked worktree selects its main checkout. Codebase remembers the selection privately across restarts. Choosing it again opens the same report. Cancelling or choosing an invalid folder leaves the current report in place.

An explicit choice permits a report for that repository only. It creates no chat, sidebar project or Ledger access. Code review includes Zig source files. A shallow checkout shows a history warning and excludes the initial snapshot from churn.

## Project roadmap

Roadmap opens the same project in Workflows. The live view uses the saved workflow runs, their checkpoints and the recorded exchanges between chats.
