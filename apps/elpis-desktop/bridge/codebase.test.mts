// The Codebase page's data (docs/specs/codebase-dashboard.md), read from a small Git project made for the test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cachedCodebaseReport, openingCodebaseReport, savedCodebaseReport, codebaseReport } from "./codebase.mts";

function project() {
  const root = mkdtempSync(join(tmpdir(), "codebase-")),
    home = mkdtempSync(join(tmpdir(), "codebase-home-"));
  const git = (date: string, ...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: `${date}T12:00:00Z`,
        GIT_COMMITTER_DATE: `${date}T12:00:00Z`,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.test",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.test",
      },
    });
  const write = (file: string, text: string) => {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  git("2026-01-10", "init", "-q", "-b", "main");
  write("src/a.ts", "one\ntwo\nthree\n");
  write("src/copy.ts", "one\ntwo\nthree\n");
  write("tests/a.test.ts", "check\n");
  write("docs/guide.md", "# Guide\n\nline\nline\nline\n");
  write("README.md", "# Project\n");
  write("package.json", JSON.stringify({ scripts: { build: "tsc", test: "node --test" } }));
  write("package-lock.json", "{}\n");
  git("2026-01-10", "add", "-A");
  git("2026-01-10", "commit", "-q", "-m", "first");
  write("src/a.ts", "one\nTWO\nthree\nfour\n");
  git("2026-06-10", "add", "-A");
  git("2026-06-10", "commit", "-q", "-m", "second");
  return { root, home, git, write, done: () => [root, home].forEach(dir => rmSync(dir, { recursive: true, force: true })) };
}

test("a project's code, docs, churn, copies and readiness are read from its Git, and nothing is written in it", async t => {
  const p = project();
  t.after(p.done);
  const report = await codebaseReport(join(p.root, "src"), p.home);
  assert.deepEqual(
    report.code.map(row => [row.k, row.v, row.d]),
    [
      ["src", 7, "2 files"],
      ["(top level)", 1, "1 files"],
      ["tests", 1, "1 files"],
    ],
    "package.json counts as one line without a trailing newline; lock files and Markdown are excluded",
  );
  assert.deepEqual(report.docs, [
    ["docs", 1, 5],
    ["(top level)", 1, 1],
  ]);
  const churnOf = (from: string, to: string) =>
    report.churnLog
      .filter(([date]) => date >= from && date <= to)
      .flatMap(([, changes]) => changes.map(([file, lines]) => [report.churnFiles[file]![0], lines]));
  assert.deepEqual(churnOf("2026-06-01", "2026-12-31"), [["src/a.ts", 3]], "only the June commit: one line changed, one added");
  assert.equal(churnOf("2026-01-01", "2026-01-31").length, 3, "the January commit added three code files");
  assert.deepEqual(report.dups, [], "the copy stopped being a copy when the first file changed");
  assert.equal(report.worktrees.length, 1);
  assert.deepEqual(report.worktrees[0]!.slice(2), ["main", "2026-06-10", 0]);
  const checks = new Map(report.pillars.flatMap(([, list]) => list.map(([name, met, evidence]): [string, [number, string]] => [name, [met, evidence]])));
  assert.deepEqual(checks.get("A README"), [1, "README.md"]);
  assert.deepEqual(checks.get("Tests exist"), [1, "1 test files"]);
  assert.deepEqual(checks.get("A test command is written down"), [1, "package.json: npm run test"]);
  assert.deepEqual(checks.get("Agent instructions are in Git"), [0, "no AGENTS.md or CLAUDE.md in Git: a fresh clone has none"]);
  assert.deepEqual([report.changed, report.previous], [[], null], "a first report has nothing to compare with");
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: p.root }).toString(), "", "nothing was written in the project");
});

test("the next report says which checks moved, and two identical files are one set of copies", async t => {
  const p = project();
  t.after(p.done);
  await codebaseReport(p.root, p.home);
  p.git("2026-07-01", "rm", "-q", "README.md");
  p.write("src/a.ts", "one\ntwo\nthree\n");
  p.write("AGENTS.md", "# Rules\n");
  p.git("2026-07-01", "add", "-A");
  p.git("2026-07-01", "commit", "-q", "-m", "third");
  const report = await codebaseReport(p.root, p.home);
  assert.deepEqual(
    report.changed.sort((a, b) => a.check.localeCompare(b.check)),
    [
      { check: "A README", from: 1, to: 0 },
      { check: "Agent instructions are in Git", from: 0, to: 1 },
    ],
  );
  assert.match(report.previous ?? "", /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(
    report.dups.map(dup => [dup.files, dup.kind]),
    [[["src/a.ts", "src/copy.ts"], "other"]],
  );
  const again = await codebaseReport(p.root, p.home);
  assert.deepEqual(again.changed.length, 2, "a report that says the same keeps comparing with the one before the change");
});

test("Codebase reviews Zig sources and leaves dedicated test files out of suggestions", async t => {
  const p = project();
  t.after(p.done);
  const contents = "pub fn render(a: u8, b: u8, c: u8, d: u8, e: u8) void {}\n";
  p.write("src/render.zig", contents);
  p.write("src/render_test.zig", contents);
  p.write("tests/fixture.zig", contents);
  p.git("2026-07-02", "add", "src/render.zig", "src/render_test.zig", "tests/fixture.zig");
  const report = await codebaseReport(p.root, p.home);
  assert.deepEqual(report.review.items.map(item => [item.file, item.kind, item.subject, item.value]),
    [["src/render.zig", "Arguments", "render", 5]]);
});

test("a shallow checkout counts actual edits and excludes the artificial first snapshot", async t => {
  const p = project();
  t.after(p.done);
  const copy = join(p.home, "shallow");
  p.git("2026-06-11", "clone", "--no-local", "--depth", "1", "--quiet", p.root, copy);
  const first = await codebaseReport(copy, p.home);
  assert.equal(first.shallow, true);
  assert.deepEqual(first.churnLog, []);
  writeFileSync(join(copy, "src/a.ts"), "one\nTWO\nthree\nfour\nfive\n");
  p.git("2026-06-12", "-C", copy, "commit", "-qm", "add one line", "--", "src/a.ts");
  const second = await codebaseReport(copy, p.home);
  assert.deepEqual(second.churnLog, [["2026-06-12", [[0, 1]]]]);
  assert.equal((await codebaseReport(p.root, p.home)).shallow, false);
});

test("a folder that is not a Git project is refused", async t => {
  const folder = mkdtempSync(join(tmpdir(), "codebase-none-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  await assert.rejects(codebaseReport(folder, folder), /not a git repository/i);
});

test("readiness stays separate from review findings and unknown verification", async t => {
  const p = project();
  t.after(p.done);
  p.write("src/wide.ts", "function many(a,b,c,d,e) {}\n");
  p.write("tests/fixture.rs", "fn fixture(a,b,c,d,e) {}\n");
  p.git("2026-07-02", "add", "src/wide.ts", "tests/fixture.rs");
  const report = await codebaseReport(p.root, p.home);
  assert.ok(!report.pillars.some(([name]) => name === "Code quality"));
  assert.equal(report.review.items.length, 1);
  assert.equal(report.review.items[0]?.file, "src/wide.ts");
  assert.equal(report.review.previous, null);
  assert.equal(report.verification, null);
  assert.equal(report.verificationFailure, undefined);
  p.write("src/wide.ts", "function small(a) {}\n");
  p.write("src/new.ts", "function other(a,b,c,d,e) {}\n");
  p.git("2026-07-03", "add", "src/new.ts");
  const next = await codebaseReport(p.root, p.home);
  assert.equal(next.review.introduced, 1);
  assert.equal(next.review.resolved, 1);
  assert.equal(next.review.remaining, 0);
});

test("ignored paths and unmerged history survive a clean status", async t => {
  const p = project();
  t.after(p.done);
  p.git("2026-07-03", "update-ref", "refs/remotes/origin/main", "HEAD~1");
  p.git("2026-07-03", "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  p.write(".git/info/exclude", "notes/\n");
  p.write("notes/local", "keep");
  const report = await codebaseReport(p.root, p.home);
  assert.equal(report.worktrees[0]?.[4], 0);
  assert.equal(report.git.checkouts[0]?.ignored, 1);
  assert.equal(report.git.checkouts[0]?.outside, 1);
});

test("desktop evidence distinguishes failed files, completed tests and unknown outcomes without grading setup", async t => {
  const p = project();
  t.after(p.done);
  const commit = p.git("2026-07-01", "rev-parse", "HEAD").toString().trim();
  const file = "apps/elpis-desktop/out/.elpis-ui-receipt.json";
  const result = { name: "example", cases: ["a"], tests: 1, pass: 1, fail: 0, skipped: 0, cancelled: 0, todo: 0 };
  const reportFor = (files: unknown[], extra = {}) => {
    p.write(file, JSON.stringify({ schemaVersion: 1, commit, files, ...extra }));
    return codebaseReport(p.root, p.home);
  };
  const passed = await reportFor([result]);
  assert.deepEqual(passed.verification, { passed: 1, files: 1 });
  assert.equal(passed.verificationFailure, undefined);

  const failure = { ...result, name: "layout", pass: 0, fail: 1 };
  const failed = await reportFor([result, failure, { name: "render", error: "Timed out" }]);
  assert.equal(failed.verification, null);
  assert.deepEqual(failed.verificationFailure, { files: ["layout", "render"] });
  assert.deepEqual(failed.pillars, passed.pillars);
  assert.deepEqual(failed.review.items, passed.review.items);

  for (const report of [
    await reportFor([{ ...result, skipped: 1 }]),
    await reportFor([{ ...result, cases: [result.name] }]),
    await reportFor([result], { shardIndex: 0, shardCount: 2 }),
    await reportFor([result], { commit: commit.slice(0, 7) }),
    await reportFor([failure], { commit: commit.slice(0, 7) }),
  ]) {
    assert.equal(report.verification, null);
    assert.equal(report.verificationFailure, undefined);
  }
});

test("long Python and very long functions stay visible and missing files cannot resolve them", async t => {
  const p = project();
  t.after(p.done);
  p.write("a.py", "def main():\n" + "    example()\n".repeat(72));
  p.write("b.ts", "function big() {\n" + "  example();\n".repeat(410) + "}\n");
  p.git("2026-07-02", "add", "a.py", "b.ts");
  const report = await codebaseReport(p.root, p.home);
  assert.deepEqual(report.review.items.filter(i => i.kind === "Function lines").map(i => i.value), [73, 412]);
  rmSync(join(p.root, "a.py"));
  const partial = await codebaseReport(p.root, p.home);
  assert.equal(partial.review.skipped, 1);
  assert.equal(partial.review.resolved, null);
});

test("opening a project coalesces scans and stores only that project's report in its profile", async t => {
  const p = project();
  t.after(p.done);
  assert.equal(await savedCodebaseReport(p.root, p.home), undefined);
  const preview = openingCodebaseReport(p.root, p.home);
  const first = cachedCodebaseReport(p.root, p.home);
  assert.equal(cachedCodebaseReport(p.root, p.home), first);
  const early = await preview;
  assert.ok("overview" in early);
  const report = await first;
  assert.deepEqual(early.overview.code, report.code);
  assert.deepEqual(early.overview.docs, report.docs);
  assert.equal(await openingCodebaseReport(p.root, p.home), report);
  assert.equal(await cachedCodebaseReport(p.root, p.home), report);
  const other = join(p.home, "other");
  assert.equal(await savedCodebaseReport(p.root, other), undefined);
  const { cp, readdir, stat, writeFile } = await import("node:fs/promises");
  const snapshots = join(other, "codebase-reports");
  await cp(join(p.home, "codebase-reports"), snapshots, { recursive: true });
  const file = join(snapshots, (await readdir(snapshots))[0]!);
  assert.equal((await stat(file)).mode & 0o077, 0);
  assert.deepEqual((await savedCodebaseReport(p.root, other))?.report, JSON.parse(JSON.stringify(report)));
  await writeFile(file, JSON.stringify({ savedAt: Date.now(), report: { ...report, root: "/unrelated" } }));
  assert.equal(await savedCodebaseReport(p.root, other), undefined);
  await writeFile(file, "{");
  assert.equal(await savedCodebaseReport(p.root, other), undefined);
});
