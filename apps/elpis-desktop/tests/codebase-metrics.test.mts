import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { codebaseReport, countTopLevelArgs, workflowRunsOnPush } from "../bridge/codebase.mts";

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
    assert.deepEqual(report.review.items, []);
    assert.equal(report.review.scanned, 2);
  } finally {
    repo.cleanup();
  }
});

test("Clean Code metrics flag duplicate blocks, long functions, and too many args without scoring comments or naming", async () => {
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
    assert.deepEqual(report.review.items.map(item => item.kind).sort(), ["Arguments", "Function lines", "Repeated lines"]);
    assert.ok(report.review.items.some(item => item.subject === "giant"));
    assert.ok(report.review.items.some(item => item.subject === "wide"));
  } finally {
    repo.cleanup();
  }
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
    assert.deepEqual(report.review.items.map(item => item.subject), ["tooWide"]);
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
    const check = testing?.[1].find(([name]) => name === "A push workflow mentions a test command");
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
    const check = testing?.[1].find(([name]) => name === "A push workflow mentions a test command");
    assert.equal(check?.[1], 0);
    assert.equal(check?.[2], "no push workflow mentions a test command");
  } finally {
    repo.cleanup();
  }
});
