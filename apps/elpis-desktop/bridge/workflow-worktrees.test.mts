import { createTestTempDir, removeTestTempDir } from "../tests/temp-root.cts";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { workflowWorktrees } from "./workflow-worktrees.mts";

function fixture(t: TestContext) {
  const root = createTestTempDir(path.join(os.tmpdir(), "workflow-worktrees-"));
  const dir = path.join(root, "project");
  fs.mkdirSync(dir);
  t.after(() => removeTestTempDir(root));
  return { dir };
}
const task = (id: string) => ({
  id,
  title: id,
  instruction: "Seed workflow-acp-739",
  kind: "explore",
  dependsOn: [],
  writeScopes: [],
  acceptanceCriteria: ["Return evidence"],
});

test("isolation rejects staged changes outside scope even when the working file was restored", async t => {
  const f = fixture(t);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "core.hooksPath=/dev/null", "-c", "user.name=Test", "-c", "user.email=test@example.test", ...args],
      { cwd, encoding: "utf8" },
    ).trim();
  git(f.dir, "init", "-q");
  fs.mkdirSync(path.join(f.dir, "src"));
  fs.writeFileSync(path.join(f.dir, "outside"), "original");
  fs.writeFileSync(path.join(f.dir, "src/seed"), "seed");
  git(f.dir, "add", "outside", "src/seed");
  git(f.dir, "commit", "-qm", "baseline");
  const isolation = await workflowWorktrees(f.dir, "staged-scope-eval");
  const writer = { ...task("writer"), kind: "implement", writeScopes: ["src"] };
  const cwd = await isolation.prepare(writer, 1);
  fs.writeFileSync(path.join(cwd, "outside"), "unwanted staged edit");
  git(cwd, "add", "outside");
  fs.writeFileSync(path.join(cwd, "outside"), "original");
  await assert.rejects(isolation.complete(writer, 1), /outside its write scopes: outside/);
  assert.equal(fs.readFileSync(path.join(f.dir, "outside"), "utf8"), "original");
});

test("resume after desktop exit keeps unfinished edits from a task checkpoint", async t => {
  const { dir } = fixture(t);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args], { cwd: dir });
  git("init", "-q");
  git("commit", "--allow-empty", "-qm", "base");
  const writer = { ...task("writer"), kind: "implement", writeScopes: ["."] };
  const id = "interrupted-run";
  const run = await workflowWorktrees(dir, id);
  const cwd = await run.prepare(writer, 1);
  fs.writeFileSync(path.join(cwd, "draft"), "unfinished");
  const [worktree] = run.paths();
  assert.ok(worktree);
  const saved = { worktreeBase: run.base, worktrees: [], tasks: [{ ...writer, worktree }] };
  const resumed = await workflowWorktrees(dir, id, saved);
  const restored = await resumed.prepare(writer, 1);
  assert.equal(fs.readFileSync(path.join(restored, "draft"), "utf8"), "unfinished");
  assert.equal(fs.existsSync(path.join(dir, "draft")), false);
  worktree.branch = "unrelated";
  await assert.rejects(workflowWorktrees(dir, id, saved), /could not be verified/);
  assert.equal(fs.readFileSync(path.join(cwd, "draft"), "utf8"), "unfinished");
});

// 1 Nov live run: a step that runs again in the same round (its check's findings, the Mother's retry, a misplaced file) failed
// with "a branch named …/candidate-…-r1 already exists". The second completion replaces the first candidate.
test("a step completed again in the same round replaces its candidate instead of failing", async t => {
  const f = fixture(t);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "core.hooksPath=/dev/null", "-c", "user.name=Test", "-c", "user.email=test@example.test", ...args],
      { cwd, encoding: "utf8" },
    ).trim();
  git(f.dir, "init", "-q");
  fs.mkdirSync(path.join(f.dir, "src"));
  fs.writeFileSync(path.join(f.dir, "src/seed"), "seed");
  git(f.dir, "add", "src/seed");
  git(f.dir, "commit", "-qm", "baseline");
  const isolation = await workflowWorktrees(f.dir, "second-completion");
  const writer = { ...task("writer"), kind: "implement", writeScopes: ["src"] };
  const cwd = await isolation.prepare(writer, 1);
  fs.writeFileSync(path.join(cwd, "src/answer.md"), "first");
  await isolation.complete(writer, 1);
  const check = { ...task("check"), kind: "verify", dependsOn: [writer.id] };
  const readAnswer = (root: string) => fs.readFileSync(path.join(root, "src/answer.md"), "utf8");
  const original = await isolation.prepare(check, 1);
  assert.equal(readAnswer(original), "first");
  fs.writeFileSync(path.join(cwd, "src/answer.md"), "fixed after its check");
  const second = await isolation.complete(writer, 1);
  assert.match(second.stat ?? "", /answer\.md/);
  assert.equal(
    git(f.dir, "show", "elpis/second-completion/candidate-writer-r1:src/answer.md"),
    "fixed after its check",
  );
  assert.equal(readAnswer(await isolation.prepare(check, 1)), "fixed after its check");
  assert.equal(readAnswer(original), "first");
  assert.ok("candidateCommit" in second && second.candidateCommit);
  const saved = {
    worktreeBase: isolation.base,
    worktrees: isolation.paths(),
    tasks: [{ ...writer, status: "succeeded", result: { candidateCommit: second.candidateCommit } }, check],
  };
  const resumed = await workflowWorktrees(f.dir, "second-completion", saved);
  assert.equal(readAnswer(await resumed.prepare(check, 1)), "fixed after its check");
  assert.equal(fs.existsSync(path.join(f.dir, "src/answer.md")), false);

  // A later correction can also withdraw the entire change.
  fs.unlinkSync(path.join(cwd, "src/answer.md"));
  await resumed.complete(writer, 1);
  assert.equal(fs.existsSync(path.join(await resumed.prepare(check, 1), "src/answer.md")), false);
  assert.equal((await resumed.review()).status, "empty");
});

// A review stopped after its integration worktree was made (a cancel, a cherry-pick conflict) leaves
// elpis/<run>/integration behind; recovering the run built it again with `worktree add -b` and failed with
// "a branch named …/integration already exists". The rebuild replaces its own branch; other branches stay.
test("a recovered run rebuilds its own integration branch; branches outside elpis/<run>/ are left alone", async t => {
  const f = fixture(t);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "core.hooksPath=/dev/null", "-c", "user.name=Test", "-c", "user.email=test@example.test", ...args],
      { cwd, encoding: "utf8" },
    ).trim();
  git(f.dir, "init", "-q");
  fs.mkdirSync(path.join(f.dir, "src"));
  fs.writeFileSync(path.join(f.dir, "src/seed"), "seed");
  git(f.dir, "add", "src/seed");
  git(f.dir, "commit", "-qm", "baseline");
  const id = "0b2d6c1e-5f3a-4c7e-9a10-2b3c4d5e6f70",
    other = "1c3e7d2f-6a4b-4d8f-8b21-3c4d5e6f7a81";
  const base = git(f.dir, "rev-parse", "HEAD");
  for (const foreign of [`elpis/${other}/integration`, `mine/${id}/integration`]) git(f.dir, "branch", foreign);
  const isolation = await workflowWorktrees(f.dir, id);
  const writer = { ...task("writer"), kind: "implement", writeScopes: ["src"] };
  fs.writeFileSync(path.join(await isolation.prepare(writer, 1), "src/answer.md"), "answer");
  const done = await isolation.complete(writer, 1);
  assert.ok("candidateCommit" in done);
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(isolation.review(stopped.signal), /cancelled before integration/);
  assert.ok(git(f.dir, "branch", "--list", `elpis/${id}/integration`), "the stopped review left its branch");
  const recovered = await workflowWorktrees(f.dir, id, {
    worktreeBase: isolation.base,
    worktrees: isolation.paths(),
    tasks: [{ ...writer, status: "succeeded", result: { candidateCommit: done.candidateCommit } }],
  });
  const review = await recovered.review();
  assert.equal(review.status, "ready");
  assert.equal(git(f.dir, "show", `${review.commit}:src/answer.md`), "answer");
  for (const foreign of [`elpis/${other}/integration`, `mine/${id}/integration`])
    assert.equal(git(f.dir, "rev-parse", foreign), base, `${foreign} is not Elpis's for this run`);
});

test("Ledger work keeps stray files for review and checks both sides of a rename", async t => {
  const { dir } = fixture(t);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args], { cwd: dir });
  git("init", "-q");
  fs.writeFileSync(path.join(dir, "outside"), "original");
  git("add", "outside");
  git("commit", "-qm", "base");
  const isolation = await workflowWorktrees(dir, "ledger-paths");
  for (const id of ["writer", "rename", "ordinary"]) {
    const job = {
      ...task(id), writeScopes: ["src"],
      ...(id === "ordinary" ? {} : { ledgerRevision: "approved" }),
    };
    const cwd = await isolation.prepare(job, 1);
    fs.mkdirSync(path.join(cwd, "src"));
    if (id === "rename") {
      execFileSync("git", ["mv", "outside", "src/moved"], { cwd });
      await assert.rejects(isolation.complete(job, 1), /outside its write scopes: outside/);
      assert.equal(fs.readFileSync(path.join(dir, "outside"), "utf8"), "original");
      continue;
    }
    const misplaced = path.join(cwd, "stray.txt");
    fs.writeFileSync(misplaced, "preserve");
    if (id === "ordinary") {
      await isolation.complete(job, 1);
      assert.equal(fs.readFileSync(path.join(cwd, "src/stray.txt"), "utf8"), "preserve");
    } else {
      await assert.rejects(isolation.complete(job, 1), /outside its write scopes: stray.txt/);
      assert.equal(fs.readFileSync(misplaced, "utf8"), "preserve");
      assert.equal(fs.existsSync(path.join(cwd, "src/stray.txt")), false);
    }
  }
});

test("a writer cannot redirect automatic file relocation into another writer’s checkout", async t => {
  const { dir } = fixture(t);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args], { cwd: dir });
  git("init", "-q");
  git("commit", "--allow-empty", "-qm", "base");
  const run = await workflowWorktrees(dir, "relocation-isolation");
  const writer = { ...task("writer"), kind: "implement", writeScopes: ["src"] };
  const sibling = { ...task("sibling"), kind: "implement", writeScopes: ["docs"] };
  const [cwd, other] = await Promise.all([run.prepare(writer, 1), run.prepare(sibling, 1)]);
  fs.mkdirSync(path.join(other, "docs"));
  fs.symlinkSync(path.join(other, "docs"), path.join(cwd, "src"), "dir");
  fs.writeFileSync(path.join(cwd, "stray.txt"), "preserve");
  await assert.rejects(run.complete(writer, 1), /Write scopes must be project folders/);
  assert.deepEqual(fs.readdirSync(path.join(other, "docs")), []);
  fs.unlinkSync(path.join(cwd, "src"));
  fs.mkdirSync(path.join(cwd, "docs"));
  fs.symlinkSync("docs", path.join(cwd, "src"), "dir");
  await assert.rejects(run.complete(writer, 1), /relocation folder changed/);
  assert.deepEqual(fs.readdirSync(path.join(cwd, "docs")), []);
  assert.equal(fs.readFileSync(path.join(cwd, "stray.txt"), "utf8"), "preserve");
});
