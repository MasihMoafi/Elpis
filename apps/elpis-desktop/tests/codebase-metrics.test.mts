import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { codebaseReport, countTopLevelArgs, runLinters, workflowRunsOnPush, type LinterRunner } from "../bridge/codebase.mts";

function initTempRepo(files: Record<string, string>) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "elpis-codebase-test-"));
  const home = mkdtempSync(path.join(os.tmpdir(), "elpis-home-test-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
  return {
    dir,
    home,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    },
  };
}

function qualityMap(report: Awaited<ReturnType<typeof codebaseReport>>) {
  const pillar = report.pillars.find(([name]) => name === "Code quality");
  assert.ok(pillar, "Code quality pillar should exist");
  return new Map(pillar[1].map(([name, met, evidence]) => [name, { met, evidence }]));
}

test("Clean Code metrics pass on a clean repo and ignore test files", async () => {
  const repo = initTempRepo({
    "src/alpha-one.ts": "export function add(a: number, b: number) {\n  return a + b;\n}\n",
    "src/beta-two.ts": "export function mul(a: number, b: number) {\n  return a * b;\n}\n",
    "src/noisy.test.ts": [
      "// const ignored = 1;",
      "export function tooMany(a: number, b: number, c: number, d: number, e: number) {",
      "  return a + b + c + d + e;",
      "}",
    ].join("\n"),
  });
  try {
    const report = await codebaseReport(repo.dir, repo.home);
    const checks = qualityMap(report);
    assert.equal(checks.get("DRY: no duplicate 8-line code blocks")?.met, 1);
    assert.equal(checks.get("Small functions (under 60 lines)")?.met, 1);
    assert.equal(checks.get("Few function arguments (at most 4)")?.met, 1);
    assert.equal(checks.get("No commented-out code")?.met, 1);
    assert.equal(checks.get("Consistent file naming per folder")?.met, 1);
  } finally {
    repo.cleanup();
  }
});

test("Clean Code metrics flag duplicate blocks, long functions, too many args, commented code, and mixed naming", async () => {
  const dupBlock = [
    "  const stepOne = input.trim().toLowerCase();",
    "  const stepTwo = stepOne.replace(/\\s+/g, '-');",
    "  const stepThree = stepTwo.slice(0, 64);",
    "  const stepFour = `${stepThree}-normalized`;",
    "  const stepFive = stepFour.split('-').filter(Boolean);",
    "  const stepSix = stepFive.map(part => part.toUpperCase());",
    "  const stepSeven = stepSix.join('_');",
    "  return stepSeven.length > 0 ? stepSeven : 'EMPTY';",
  ].join("\n");
  const longBody = Array.from({ length: 65 }, (_, i) => `  const v${i} = ${i};`).join("\n");
  const repo = initTempRepo({
    "src/first-file.ts": [
      "// const stale = 42;",
      `export function buildOne(input: string) {\n${dupBlock}\n}`,
      `export function giant(x: number) {\n${longBody}\n  return x;\n}`,
    ].join("\n"),
    "src/second_file.ts": [
      `export function buildTwo(input: string) {\n${dupBlock}\n}`,
      "export function wide(a: number, b: number, c: number, d: number, e: number) {",
      "  return a + b + c + d + e;",
      "}",
    ].join("\n"),
  });
  try {
    const report = await codebaseReport(repo.dir, repo.home);
    const checks = qualityMap(report);
    assert.equal(checks.get("DRY: no duplicate 8-line code blocks")?.met, 0);
    assert.equal(checks.get("Small functions (under 60 lines)")?.met, 0);
    assert.match(checks.get("Small functions (under 60 lines)")?.evidence ?? "", /giant/);
    assert.equal(checks.get("Few function arguments (at most 4)")?.met, 0);
    assert.match(checks.get("Few function arguments (at most 4)")?.evidence ?? "", /wide/);
    assert.equal(checks.get("No commented-out code")?.met, 0);
    assert.equal(checks.get("Consistent file naming per folder")?.met, 0);
  } finally {
    repo.cleanup();
  }
});

test("runLinters reports pass, findings, and gracefully skips missing binaries", async () => {
  const files = ["app.py", "ruff.toml", "biome.json", "src/index.ts"];
  const passing: LinterRunner = async () => ({ ok: true, stdout: "", stderr: "" });
  const passCheck = await runLinters("/tmp", files, passing);
  assert.deepEqual(passCheck, ["Linters pass", 1, "ruff: clean, biome: clean"]);

  const failing: LinterRunner = async cmd =>
    cmd === "ruff"
      ? { ok: false, stdout: "app.py:1:1: F401 unused\napp.py:2:1: E501 long\n", stderr: "" }
      : { ok: true, stdout: "", stderr: "" };
  const failCheck = await runLinters("/tmp", files, failing);
  assert.deepEqual(failCheck, ["Linters pass", 0, "ruff: 2 issues; biome: clean"]);

  const missing: LinterRunner = async () => {
    const err = new Error("not found") as NodeJS.ErrnoException;
    err.code = "ENOENT";
    throw err;
  };
  assert.equal(await runLinters("/tmp", files, missing), null);
});

test("Clean Code ignores English prose comments and single destructured options objects", async () => {
  assert.equal(countTopLevelArgs(""), 0);
  assert.equal(countTopLevelArgs("{ a, b, c, d, e }: Options"), 1);
  assert.equal(countTopLevelArgs("opts: Map<string, number>, list: [string, number], cb: (a: number, b: number) => void,"), 3);
  assert.equal(countTopLevelArgs("a, b, c, d, e"), 5);

  const repo = initTempRepo({
    "src/clean.ts": [
      "// for each request we refresh the cache",
      "// if the bridge is already connected, reuse it",
      "// while streaming output, keep the viewport pinned",
      "# let the caller override defaults when needed",
      "export function configure({ alpha, beta, gamma, delta, epsilon, zeta }: Record<string, string>) {",
      "  return alpha + beta + gamma + delta + epsilon + zeta;",
      "}",
    ].join("\n"),
    "src/dirty.ts": [
      "// const deadFlag = true;",
      "// if (shouldRetry) {",
      "export function tooWide(a: number, b: number, c: number, d: number, e: number, f: number) {",
      "  return a + b + c + d + e + f;",
      "}",
    ].join("\n"),
  });
  try {
    const report = await codebaseReport(repo.dir, repo.home);
    const checks = qualityMap(report);
    const argsCheck = checks.get("Few function arguments (at most 4)");
    assert.equal(argsCheck?.met, 0);
    assert.match(argsCheck?.evidence ?? "", /tooWide/);
    assert.doesNotMatch(argsCheck?.evidence ?? "", /configure/);
    assert.equal(checks.get("No commented-out code")?.evidence, "2 commented-out code lines found");
  } finally {
    repo.cleanup();
  }
});

test("churn keeps filenames containing @ intact", async () => {
  const repo = initTempRepo({
    "src/snap@fixture.ts": "export const fixture = 1;\n",
  });
  try {
    const report = await codebaseReport(repo.dir, repo.home);
    assert.deepEqual(report.churnFiles.map(([file]) => file), ["src/snap@fixture.ts"]);
    assert.equal(report.churnLog.length, 1);
  } finally {
    repo.cleanup();
  }
});

test("push test evidence requires the test command and push trigger in one workflow", async () => {
  assert.equal(workflowRunsOnPush("on: push\njobs:\n"), true);
  assert.equal(workflowRunsOnPush("on: [push, pull_request]\njobs:\n"), true);
  assert.equal(workflowRunsOnPush("on:\n  push:\njobs:\n"), true);
  assert.equal(workflowRunsOnPush("on: pull_request\njobs:\n"), false);

  const repo = initTempRepo({
    "package.json": JSON.stringify({ scripts: { test: "node --test" } }),
    "tests/example.test.js": "require('node:test')('x', () => {});\n",
    ".github/workflows/tests.yml": "on: pull_request\njobs:\n  test:\n    steps:\n      - run: npm test\n",
    ".github/workflows/push-tests.yml": "on:\n  push:\njobs:\n  test:\n    steps:\n      - run: npm test\n",
  });
  try {
    const report = await codebaseReport(repo.dir, repo.home);
    const testing = report.pillars.find(([name]) => name === "Testing");
    const check = testing?.[1].find(([name]) => name === "Tests run on every push");
    assert.equal(check?.[1], 1);
    assert.equal(check?.[2], ".github/workflows/push-tests.yml");
  } finally {
    repo.cleanup();
  }
});

test("a test command in another non-push workflow does not count as push coverage", async () => {
  const repo = initTempRepo({
    "package.json": JSON.stringify({ scripts: { test: "node --test" } }),
    "tests/example.test.js": "require('node:test')('x', () => {});\n",
    ".github/workflows/tests.yml": "on: pull_request\njobs:\n  test:\n    steps:\n      - run: npm test\n",
  });
  try {
    const report = await codebaseReport(repo.dir, repo.home);
    const testing = report.pillars.find(([name]) => name === "Testing");
    const check = testing?.[1].find(([name]) => name === "Tests run on every push");
    assert.equal(check?.[1], 0);
    assert.equal(check?.[2], "no push-triggered workflow runs a test command");
  } finally {
    repo.cleanup();
  }
});

test("runLinters resolves a package-local eslint binary and runs in the package folder", async () => {
  const repo = initTempRepo({
    "apps/web/package.json": JSON.stringify({ name: "web" }),
    "apps/web/eslint.config.mjs": "export default [];\n",
    "apps/web/src/index.ts": "export const x = 1;\n",
    "apps/web/node_modules/.bin/eslint": "#!/bin/sh\n",
  });
  try {
    const files = ["apps/web/package.json", "apps/web/eslint.config.mjs", "apps/web/src/index.ts"];
    const calls: { cmd: string; cwd: string }[] = [];
    const recording: LinterRunner = async (cmd, _args, cwd) => {
      calls.push({ cmd, cwd });
      return { ok: true, stdout: "", stderr: "" };
    };
    const check = await runLinters(repo.dir, files, recording);
    assert.deepEqual(check, ["Linters pass", 1, "eslint: clean"]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.cmd, path.join(repo.dir, "apps/web/node_modules/.bin/eslint"));
    assert.equal(calls[0]!.cwd, path.join(repo.dir, "apps/web"));
  } finally {
    repo.cleanup();
  }
});

test("runLinters walks up to a root eslint binary and falls back to PATH when absent", async () => {
  const repo = initTempRepo({
    "package.json": JSON.stringify({ name: "root" }),
    "node_modules/.bin/eslint": "#!/bin/sh\n",
    "apps/web/eslint.config.mjs": "export default [];\n",
  });
  try {
    const files = ["package.json", "apps/web/eslint.config.mjs"];
    const calls: { cmd: string; cwd: string }[] = [];
    const recording: LinterRunner = async (cmd, _args, cwd) => {
      calls.push({ cmd, cwd });
      return { ok: true, stdout: "", stderr: "" };
    };
    await runLinters(repo.dir, files, recording);
    assert.equal(calls[0]!.cmd, path.join(repo.dir, "node_modules/.bin/eslint"));
    assert.equal(calls[0]!.cwd, path.join(repo.dir, "apps/web"));

    const bare: string[] = [];
    const bareRunner: LinterRunner = async cmd => {
      bare.push(cmd);
      return { ok: true, stdout: "", stderr: "" };
    };
    const absent = initTempRepo({ "apps/web/eslint.config.mjs": "export default [];\n" });
    try {
      await runLinters(absent.dir, ["apps/web/eslint.config.mjs"], bareRunner);
      assert.deepEqual(bare, ["eslint"]);
    } finally {
      absent.cleanup();
    }
  } finally {
    repo.cleanup();
  }
});
