/**
 * What a project's code holds, how it changes and which setup files it has: the data of the Codebase page
 * (docs/specs/codebase-dashboard.md). It works for any project that has Git. It reads the project and writes nothing
 * in it; each report's readiness checks are kept under the Elpis home, so the next report can say what changed.
 */
import { receiptName } from "../scripts/renderer-evidence-validation.mts";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const MEDIA = new Set(
  ".png .gif .webp .jpg .jpeg .mp4 .webm .svg .ico .woff .woff2 .ttf .pdf .zip .gz .mp3 .wav".split(" "),
);
const LOCKS = ["package-lock.json", "Cargo.lock", "pnpm-lock.yaml", "yarn.lock", "uv.lock", "poetry.lock"];
/** The settings file of a linter or formatter, wherever it sits in the project. */
const LINT_SETTINGS = new RegExp(
  `(^|/)(${[
    "\\.eslintrc[^/]*",
    "eslint\\.config\\.[a-z]+",
    "biome\\.json",
    "\\.prettierrc[^/]*",
    "prettier\\.config\\.[a-z]+",
    "ruff\\.toml",
    "rustfmt\\.toml",
    "clippy\\.toml",
    "\\.golangci\\.ya?ml",
    "\\.oxlintrc\\.json",
  ].join("|")})$`,
);
/** A file this large is data, not code someone reads. */
const MAX_BYTES = 5_000_000;
const LARGE_FILE = 1500;

/** One readiness check: what it asks, 1 met or 0 not met, and the evidence for the answer. */
export type Check = [check: string, met: 0 | 1, evidence: string];
export type CodebaseReport = {
  review: Awaited<ReturnType<typeof remember>>["review"];
  git: Awaited<ReturnType<typeof gitInventory>>["details"];
  root: string;
  verification: { passed: number; files: number } | null;
  verificationFailure?: { files: string[] };
  name: string;
  commit: string;
  date: string;
  /** Lines of code and data in each top-level folder; `d` says how many files. */
  code: { k: string; v: number; d: string }[];
  /** Markdown by folder: folder, files, lines. */
  docs: [folder: string, files: number, lines: number][];
  /** Files that changed, with their size today; the log names them by their place in this list. */
  churnFiles: [file: string, lines: number][];
  churnLog: [date: string, changes: [file: number, lines: number][]][];
  shallow?: boolean;
  dups: { files: string[]; bytes: number; kind: "media" | "docs" | "other" }[];
  /** Every checkout: folder, megabytes on disk (-1 when it could not be measured), branch, last commit, unsaved files. */
  worktrees: [folder: string, megabytes: number, branch: string, lastCommit: string, unsaved: number][];
  pillars: [pillar: string, checks: Check[]][];
  /** Checks whose answer differs from the report before this one, and when that report was made. */
  changed: { check: string; from: number; to: number }[];
  previous: string | null;
};

const git = async (cwd: string, ...args: string[]) =>
  (await run("git", args, { cwd, maxBuffer: 512 * 1024 * 1024 })).stdout;
const ext = (file: string) => path.extname(file).toLowerCase();
const lock = (file: string) => LOCKS.some(name => file === name || file.endsWith(`/${name}`));
const built = (file: string) => /(^|\/)(dist|build|out|node_modules|target|vendor)\//.test(file);

/** Lines of each tracked text file; a binary or very large file has none. */
async function lineCounts(root: string, files: string[]): Promise<Map<string, number>> {
  const lines = new Map<string, number>();
  let next = 0;
  const worker = async () => {
    for (let file = files[next++]; file !== undefined; file = files[next++]) {
      if (MEDIA.has(ext(file))) continue;
      try {
        const info = await stat(path.join(root, file));
        if (!info.isFile() || info.size > MAX_BYTES) continue;
        const data = await readFile(path.join(root, file));
        if (data.subarray(0, 8192).includes(0)) continue;
        let count = data.length && data[data.length - 1] !== 10 ? 1 : 0;
        for (const byte of data) if (byte === 10) count++;
        lines.set(file, count);
      } catch {
        // A tracked file that is gone from disk has no lines to count.
      }
    }
  };
  await Promise.all(Array.from({ length: 24 }, worker));
  return lines;
}

const area = (file: string) => (file.includes("/") ? file.split("/")[0]! : "(top level)");
function codeByArea(lines: Map<string, number>): CodebaseReport["code"] {
  const sum = new Map<string, { lines: number; files: number }>();
  for (const [file, count] of lines) {
    if (ext(file) === ".md" || lock(file) || built(file)) continue;
    const entry = sum.get(area(file)) ?? { lines: 0, files: 0 };
    sum.set(area(file), { lines: entry.lines + count, files: entry.files + 1 });
  }
  const rows = [...sum].sort((a, b) => b[1].lines - a[1].lines || a[0].localeCompare(b[0], "en"));
  const top = rows.slice(0, 8).map(([k, entry]) => ({ k, v: entry.lines, d: `${entry.files.toLocaleString("en-US")} files` }));
  const rest = rows.slice(8);
  if (rest.length)
    top.push({
      k: "Other",
      v: rest.reduce((total, [, entry]) => total + entry.lines, 0),
      d: `${rest.length} folders: ${rest
        .slice(0, 3)
        .map(([k]) => k)
        .join(", ")}`,
    });
  return top;
}

function docsByFolder(lines: Map<string, number>): CodebaseReport["docs"] {
  const sum = new Map<string, [number, number]>();
  for (const [file, count] of lines) {
    if (ext(file) !== ".md" || built(file)) continue;
    const parts = file.split("/");
    const folder = parts.length > 2 ? parts.slice(0, 2).join("/") : parts.length > 1 ? parts[0]! : "(top level)";
    const [files, total] = sum.get(folder) ?? [0, 0];
    sum.set(folder, [files + 1, total + count]);
  }
  return [...sum]
    .map(([folder, [files, total]]): [string, number, number] => [folder, files, total])
    .sort((a, b) => b[2] - a[2] || a[0].localeCompare(b[0], "en"));
}

/** True when a workflow file itself enables the push trigger, not merely when some workflow does. */
export function workflowRunsOnPush(text: string): boolean {
  const rows = text.split("\n");
  for (let i = 0; i < rows.length; i++) {
    const match = /^\s*["']?on["']?\s*:\s*(.*)$/.exec(rows[i]!);
    if (!match) continue;
    const inline = match[1]!.trim();
    if (/^\[.*\bpush\b.*\]/.test(inline) || /^push\b/.test(inline)) return true;
    for (let j = i + 1; j < rows.length; j++) {
      const row = rows[j]!;
      if (!row.trim()) continue;
      if (/^\S/.test(row)) break;
      if (/^\s+push\s*:/.test(row) || /^\s*-\s*push\b/.test(row)) return true;
    }
  }
  return false;
}

/** Lines added plus removed in each commit, by the date it was written; the page sums any two dates. */
async function churn(root: string, lines: Map<string, number>) {
  const churnFiles: CodebaseReport["churnFiles"] = [];
  const churnLog: CodebaseReport["churnLog"] = [];
  const index = new Map<string, number>();
  const shallow = (await git(root, "rev-parse", "--is-shallow-repository")).trim() === "true";
  // A shallow boundary has no parent on disk. Counting it as a new project
  // would turn every line in that snapshot into an edit on one arbitrary day.
  const log = await git(root, ...(shallow ? ["-c", "log.showRoot=false"] : []), "log", "--numstat", "--format=@%as", "--no-renames");
  let date = "";
  let changes: [number, number][] = [];
  const finish = () => {
    if (date && changes.length) churnLog.push([date, changes]);
    changes = [];
  };
  for (const row of log.split("\n")) {
    const dateMatch = /^@(\d{4}-\d{2}-\d{2})$/.exec(row.trim());
    if (dateMatch) {
      finish();
      date = dateMatch[1]!;
      continue;
    }
    if (!row.includes("\t")) continue;
    const [added = "", removed = "", file = ""] = row.split("\t");
    const size = lines.get(file);
    if (!/^\d+$/.test(added) || !/^\d+$/.test(removed) || !size) continue;
    if ([".md", ".json", ".html"].includes(ext(file)) || lock(file) || built(file)) continue;
    if (!index.has(file)) {
      index.set(file, churnFiles.length);
      churnFiles.push([file, size]);
    }
    changes.push([index.get(file)!, Number(added) + Number(removed)]);
  }
  finish();
  return { churnFiles, churnLog, shallow };
}

async function duplicates(root: string): Promise<CodebaseReport["dups"]> {
  const byBlob = new Map<string, string[]>();
  for (const row of (await git(root, "ls-files", "-s", "-z")).split("\0")) {
    const [meta, file] = row.split("\t");
    const blob = meta?.split(" ")[1];
    if (!blob || !file) continue;
    byBlob.set(blob, [...(byBlob.get(blob) ?? []), file]);
  }
  const dups: CodebaseReport["dups"] = [];
  for (const files of byBlob.values()) {
    if (files.length < 2) continue;
    const bytes = await stat(path.join(root, files[0]!)).then(
      info => info.size,
      () => 0,
    );
    if (!bytes) continue;
    const kind = MEDIA.has(ext(files[0]!)) ? "media" : ext(files[0]!) === ".md" ? "docs" : "other";
    dups.push({ files: [...files].sort(), bytes, kind });
  }
  return dups.sort((a, b) => b.bytes * (b.files.length - 1) - a.bytes * (a.files.length - 1)).slice(0, 200);
}

async function gitInventory(root: string) {
  const base = (await git(root, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").catch(() => "")).trim();
  const tip = base ? (await git(root, "rev-parse", "--verify", "refs/remotes/origin/HEAD^{commit}").catch(() => "")).trim() : "";
  const branches = (await git(root, "for-each-ref", "--format=%(refname)", "refs/heads/")).trim().split("\n").filter(Boolean);
  const merged = tip ? (await git(root, "for-each-ref", "--merged=" + tip, "--format=%(refname:short)", "refs/heads/"))
    .split("\n").filter(name => name && "origin/" + name !== base) : null;
  const stashes = (await git(root, "stash", "list", "--format=%H")).split("\n").filter(Boolean).length;
  const checkouts: { folder: string; ignored: number; outside: number | null }[] = [];
  let unavailable = 0;
  const rows: CodebaseReport["worktrees"] = [];
  for (const block of (await git(root, "worktree", "list", "--porcelain", "-z")).split("\0\0").filter(Boolean)) {
    const info = new Map(block.split("\0").map((line): [string, string] => [line.split(" ")[0]!, line.slice(line.indexOf(" ") + 1)]));
    const folder = info.get("worktree");
    if (!folder) continue;
    try {
      // du still prints the total when it could not read a folder inside (it then exits with an error).
      const megabytes = await run("du", ["-sm", folder], { timeout: 20_000 }).then(
        result => Number(result.stdout.split(/\s/)[0]) || 0,
        (failure: { stdout?: string }) => Number(failure.stdout?.split(/\s/)[0]) || -1,
      );
      const last = (await git(folder, "log", "-1", "--format=%cs")).trim();
      const status = await git(folder, "--no-optional-locks", "status", "--porcelain", "-z", "--no-renames",
        "--untracked-files=normal", "--ignored=matching", "--ignore-submodules=none");
      const entries = status.split("\0").filter(Boolean);
      const ignored = entries.filter(row => row.startsWith("!! ")).length;
      const unsaved = entries.length - ignored;
      const outside = tip ? await git(folder, "rev-list", "--count", tip + "..HEAD").then(Number, () => null) : null;
      checkouts.push({ folder, ignored, outside });
      rows.push([folder, megabytes, (info.get("branch") ?? "detached").replace("refs/heads/", ""), last, unsaved]);
    } catch {
      unavailable++;
    }
  }
  rows.sort((a, b) => b[1] - a[1]);
  return { rows, details: { checkouts, unavailable, base: tip ? base : null, branches: branches.length, merged, stashes } };
}

/** Summarize the existing desktop test receipt. It describes the commit only. */
async function verification(root: string, commit: string): Promise<Pick<CodebaseReport, "verification" | "verificationFailure">> {
  const unknown = { verification: null };
  if (!commit) return unknown;
  try {
    const file = path.join(root, "apps/elpis-desktop/out", receiptName);
    const receipt = JSON.parse(await readFile(file, "utf8"));
    if (receipt.schemaVersion !== 1 || receipt.commit !== (await git(root, "rev-parse", "HEAD")).trim()
        || !receipt.commit.startsWith(commit) || !Array.isArray(receipt.files) || !receipt.files.length) return unknown;
    // A partial run can identify failures, but only a complete result can report passes.
    const failed: string[] = [];
    for (const result of receipt.files) {
      if (typeof result?.name !== "string" || !result.name.trim()) continue;
      if ((typeof result.error === "string" && result.error.trim()) ||
          (Number.isSafeInteger(result.fail) && result.fail > 0)) failed.push(result.name);
    }
    if (failed.length) return { verification: null, verificationFailure: { files: failed } };
    if ("shardIndex" in receipt || "shardCount" in receipt || receipt.errors?.length || receipt.error) return unknown;
    let passed = 0;
    for (const result of receipt.files) {
      if (!Number.isSafeInteger(result.tests) || result.tests <= 0 || result.tests !== result.pass
          || [result.fail, result.skipped, result.cancelled, result.todo].some(count => count !== 0)
          || result.error || typeof result.name !== "string" || !result.name.trim()
          || !Array.isArray(result.cases) || !result.cases.every((value: unknown) => typeof value === "string")
          || !result.cases.some((value: string) => value.trim() && value !== result.name && !value.endsWith(`/${result.name}`))) return unknown;
      passed += result.pass;
    }
    return { verification: { passed, files: receipt.files.length } };
  } catch {
    return unknown;
  }
}

/** The readiness checks: each is read from the tracked files and answered yes or no with its evidence. */
async function readiness(root: string, files: string[]) {
  const found = (pattern: RegExp) => files.filter(file => pattern.test(file) && !built(file));
  const text = (file: string) => readFile(path.join(root, file), "utf8").catch(() => "");
  const check = (name: string, hits: string[], missing: string, say = (list: string[]) => list.slice(0, 3).join(", ")): Check =>
    hits.length ? [name, 1, say(hits)] : [name, 0, missing];
  const packages = found(/(^|\/)package\.json$/).slice(0, 12);
  const scripts = new Map<string, Record<string, string>>();
  for (const file of packages) {
    try {
      scripts.set(file, (JSON.parse(await text(file)) as { scripts?: Record<string, string> }).scripts ?? {});
    } catch {
      // A package file that does not parse has no commands to read.
    }
  }
  const withScript = (name: string) => [...scripts].filter(([, all]) => all[name]).map(([file]) => `${file}: npm run ${name}`);
  const workflows = found(/^\.github\/workflows\/[^/]+\.ya?ml$/);
  const workflowReports = await Promise.all(workflows.map(async file => ({ file, text: await text(file) })));
  const testCommand = /\b(npm (run )?test|node --test|pytest|cargo (nextest|test)|vitest|jest|go test|zig (build )?test)\b/;
  const testWorkflows = workflowReports
    .filter(({ text: body }) => testCommand.test(body) && workflowRunsOnPush(body))
    .map(({ file }) => file);
  const strict = [];
  for (const file of found(/(^|\/)tsconfig[^/]*\.json$/).slice(0, 12)) if (/"strict"\s*:\s*true/.test(await text(file))) strict.push(file);
  const tests = found(TEST_PATH);
  const pillars: CodebaseReport["pillars"] = [
    [
      "Style and validation",
      [
        check(
          "A formatter or linter is set up",
          found(LINT_SETTINGS),
          "no linter or formatter settings in Git",
        ),
        check(
          "Type checking is configured",
          [...strict, ...found(/(^|\/)(mypy\.ini|pyrightconfig\.json|Cargo\.toml|go\.mod|build\.zig)$/)],
          "no strict TypeScript, typed language or type checker settings",
        ),
        check(
          "Commit hook configuration exists",
          found(/^(\.githooks|\.husky)\/[^/]+$|(^|\/)(\.pre-commit-config\.yaml|lefthook\.ya?ml)$/),
          "no commit hooks in Git",
        ),
      ],
    ],
    [
      "Build",
      [
        check(
          "A build or run command is written down",
          [...withScript("build"), ...withScript("start"), ...found(/^(Makefile|justfile|Cargo\.toml|pyproject\.toml|build\.zig)$/)],
          "no build script or recognized build configuration",
        ),
        check("Dependencies are locked", files.filter(lock), "no lock file in Git"),
        check(
          "The language version is pinned",
          found(/(^|\/)(\.nvmrc|\.node-version|rust-toolchain(\.toml)?|\.python-version|\.tool-versions)$/),
          "no .nvmrc, rust-toolchain, .python-version or .tool-versions",
        ),
      ],
    ],
    [
      "Testing",
      [
        check("Tests exist", tests, "no test files found", list => `${list.length.toLocaleString("en-US")} test files`),
        check(
          "A test command is written down",
          [...withScript("test"), ...found(/(^|\/)(pytest\.ini|Cargo\.toml|go\.mod)$/)],
          "no test script, pytest settings or Cargo.toml",
        ),
        check(
          "A push workflow mentions a test command",
          testWorkflows,
          workflows.length ? "no push workflow mentions a test command" : "no workflows in .github/workflows",
        ),
      ],
    ],
    [
      "Documentation",
      [
        check("A README", found(/^readme(\.[a-z]+)?$/i), "no README at the top level"),
        check(
          "Agent instructions are in Git",
          found(/(^|\/)(AGENTS|CLAUDE)\.md$/),
          "no AGENTS.md or CLAUDE.md in Git: a fresh clone has none",
        ),
        check("How to contribute", found(/^(\.github\/|docs\/)?contributing(\.[a-z]+)?$/i), "no CONTRIBUTING file"),
      ],
    ],
    [
      "Dev environment",
      [
        check(
          "Environment variables are documented",
          found(/(^|\/)\.env\.(example|sample|template)$/),
          "no .env.example in Git",
        ),
        check(
          "A reproducible dev environment",
          found(/^\.devcontainer\/|(^|\/)(Dockerfile|docker-compose\.ya?ml|compose\.ya?ml|flake\.nix)$/),
          "no dev container, Dockerfile or flake.nix",
        ),
      ],
    ],
    [
      "Security and governance",
      [
        check("A licence", found(/^(licen[cs]e|copying)(\.[a-z]+)?$/i), "no LICENSE file"),
        check("A security policy", found(/^(\.github\/|docs\/)?security\.md$/i), "no SECURITY.md"),
        check("Code owners", found(/^(\.github\/|docs\/)?CODEOWNERS$/), "no CODEOWNERS file"),
        check(
          "Automatic dependency updates",
          found(/^\.github\/dependabot\.ya?ml$|(^|\/)renovate\.json5?$/),
          "no Dependabot or Renovate settings",
        ),
      ],
    ],
  ];
  return pillars;
}

type Stored = { findings?: string[] | undefined; at: string; commit: string; pillars: CodebaseReport["pillars"] };
const SOURCE_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".rs", ".py", ".go", ".zig"]);
const LONG_FN_LINES = 60;
const MAX_FN_ARGS = 4;
const DUP_WINDOW = 8;

type Finding = { file: string; kind: string; subject: string; value: number; line: number };
type Scan = { items: Finding[]; scanned: number; skipped: number };
const TEST_PATH = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[a-z]+$|_tests?\.(go|py|rs|zig)$|(^|\/)(tests?\.zig|test_[^/]+\.py)$/;

export function countTopLevelArgs(rawArgs: string): number {
  const trimmed = rawArgs.trim();
  if (!trimmed) return 0;
  let count = 0;
  let depth = 0;
  let hasToken = false;
  let quote: string | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === "(" || ch === "{" || ch === "[" || ch === "<") {
      depth++;
      hasToken = true;
    } else if (ch === ")" || ch === "}" || ch === "]" || (ch === ">" && trimmed[i - 1] !== "=")) {
      if (depth > 0) depth--;
    } else if (ch === "," && depth === 0) {
      if (hasToken) count++;
      hasToken = false;
    } else if (!/\s/.test(ch)) {
      hasToken = true;
    }
  }
  return hasToken ? count + 1 : count;
}

/** Allocation-free 64-bit dual FNV-1a digest over `DUP_WINDOW` normalized lines. */
function windowDigest(norm: string[], start: number): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let offset = 0; offset < DUP_WINDOW; offset++) {
    const line = norm[start + offset]!;
    for (let i = 0; i < line.length; i++) {
      const code = line.charCodeAt(i);
      h1 = Math.imul(h1 ^ code, 0x01000193);
      h2 = Math.imul(h2 ^ ((code << 5) | offset), 0x85ebca6b);
    }
    h1 = Math.imul(h1 ^ 10, 0x01000193);
    h2 = Math.imul(h2 ^ (offset + 1), 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

/** Review prompts, never readiness votes. Only count files successfully read. */
async function reviewCode(root: string, files: string[]): Promise<Scan> {
  const sourceFiles = files.filter(file => !built(file) && !lock(file) && SOURCE_EXTS.has(ext(file)) && !TEST_PATH.test(file)).sort();
  const items: Finding[] = [];
  const blocks = new Map<string, [string, number]>();
  const pairs = new Set<string>();
  let scanned = 0;
  const fnRe = /^\s*(?:export\s+)?(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:function|fn|def)\s+(\w+)\s*\(([^)]*)\)/;

  let next = 0;
  const worker = async () => {
    for (let file = sourceFiles[next++]; file !== undefined; file = sourceFiles[next++]) {
      let text: string;
      try {
        const info = await stat(path.join(root, file));
        if (!info.isFile() || info.size > MAX_BYTES) continue;
        text = await readFile(path.join(root, file), "utf8");
      } catch {
        continue;
      }
      scanned++;
      const lines = text.split("\n");
      const size = lines.length - Number(text.endsWith("\n"));
      if (size > LARGE_FILE) items.push({ file, kind: "File lines", subject: "", value: size, line: 1 });
      const norm = new Array<string>(lines.length);
      let run = 0;
      for (let i = 0; i < lines.length; i++) {
        const cleaned = lines[i]!.trim().replace(/\s+/g, " ");
        norm[i] = cleaned;
        if (cleaned.length < 6 || /^(?:import|use|from)\s/.test(cleaned)) {
          run = 0;
          continue;
        }
        run++;
        if (run < DUP_WINDOW) continue;
        const hash = windowDigest(norm, i - DUP_WINDOW + 1);
        const first = blocks.get(hash);
        const start = i - DUP_WINDOW + 2;
        if (!first) blocks.set(hash, [file, start]);
        else if (first[0] !== file) {
          const key = first[0] + "\0" + file;
          if (!pairs.has(key)) {
            pairs.add(key);
            items.push({ file, kind: "Repeated lines", subject: first[0] + ":" + first[1], value: DUP_WINDOW, line: start });
          }
        }
      }
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        const match = fnRe.exec(line);
        if (!match) continue;
        const name = match[1]!;
        const argc = countTopLevelArgs(match[2]!);
        if (argc > MAX_FN_ARGS) items.push({ file, kind: "Arguments", subject: name, value: argc, line: i + 1 });
        // Only estimate simple declarations. Avoid interpreting Python dictionaries as bodies.
        if (ext(file) === ".py") {
          const indent = line.search(/\S/);
          let end = i;
          for (let j = i + 1; j < lines.length; j++) {
            const offset = lines[j]!.search(/\S/);
            if (offset < 0) continue;
            if (offset <= indent) break;
            end = j;
          }
          if (end - i + 1 > LONG_FN_LINES) items.push({ file, kind: "Function lines", subject: name, value: end - i + 1, line: i + 1 });
        } else if (line.includes("{")) {
          let depth = 0;
          for (let j = i; j < lines.length; j++) {
            for (const ch of lines[j]!) {
              if (ch === "{") depth++;
              else if (ch === "}") depth--;
            }
            if (depth <= 0) {
              if (j - i + 1 > LONG_FN_LINES) items.push({ file, kind: "Function lines", subject: name, value: j - i + 1, line: i + 1 });
              break;
            }
          }
        }
      }
    }
  };
  // File order determines the first occurrence of each repeated block.
  await worker();
  return { items, scanned, skipped: sourceFiles.length - scanned };
}

async function remember(home: string, root: string, commit: string, pillars: CodebaseReport["pillars"], scan: Scan) {
  const folder = path.join(home, "readiness", createHash("sha256").update(root).digest("hex").slice(0, 16));
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const names = (await readdir(folder)).filter(name => name.endsWith(".json")).sort();
  const load = async (name: string | undefined) =>
    name ? (JSON.parse(await readFile(path.join(folder, name), "utf8")) as Stored) : undefined;
  let latest = await load(names.at(-1)).catch(() => undefined);
  let before = await load(names.at(-2)).catch(() => undefined);
  const answers = (value: CodebaseReport["pillars"]) => JSON.stringify(value.flatMap(([, checks]) => checks.map(([name, met]) => [name, met])));
  const findings = scan.skipped ? undefined : scan.items.map(item => JSON.stringify([item.file, item.kind, item.subject]));
  if (!latest || answers(latest.pillars) !== answers(pillars) || JSON.stringify(latest.findings) !== JSON.stringify(findings)) {
    before = latest;
    latest = { at: new Date().toISOString(), commit, pillars, findings };
    await writeFile(path.join(folder, `${latest.at.replace(/[:.]/g, "-")}.json`), JSON.stringify(latest), { mode: 0o600 });
  }
  const earlier = new Map((before?.pillars ?? []).flatMap(([, checks]) => checks.map(([name, met]): [string, number] => [name, met])));
  const changed = pillars
    .flatMap(([, checks]) => checks)
    .filter(([name, met]) => earlier.has(name) && earlier.get(name) !== met)
    .map(([name, met]) => ({ check: name, from: earlier.get(name)!, to: met }));
  const earlierItems = before?.findings;
  const comparable = findings !== undefined && earlierItems !== undefined;
  const counts = new Map<string, number>();
  for (const key of earlierItems ?? []) counts.set(key, (counts.get(key) ?? 0) + 1);
  let remaining = 0;
  for (const key of findings ?? []) {
    const count = counts.get(key) ?? 0;
    if (count) {
      counts.set(key, count - 1);
      remaining++;
    }
  }
  const review = { ...scan, previous: comparable ? before!.at : null,
    introduced: comparable ? findings.length - remaining : null,
    resolved: comparable ? earlierItems.length - remaining : null,
    remaining: comparable ? remaining : null };
  return { changed, previous: before?.at ?? null, review };
}

// Keep only the last successful snapshot for each project, outside the working copy and readiness history.
export type SavedReport = { savedAt: number; report: CodebaseReport };
const snapshots = (home: string, root: string) =>
  path.join(home, "codebase-reports", createHash("sha256").update(root).digest("hex") + ".json");
const recent = new Map<string, SavedReport>();
export type CodebaseOverview = Pick<CodebaseReport, "root" | "name" | "commit" | "date" | "code" | "docs">;
const pending = new Map<string, {
  full: Promise<CodebaseReport>;
  overview: Promise<{ overview: CodebaseOverview }>;
}>();
const FRESH_MS = 60_000;

async function persistReport(file: string, value: SavedReport) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + "." + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

export async function savedCodebaseReport(root: string, home: string): Promise<SavedReport | undefined> {
  const file = snapshots(home, root);
  const loaded = recent.get(file);
  if (loaded) return Date.now() - loaded.savedAt < FRESH_MS ? undefined : loaded;
  try {
    const saved: SavedReport = JSON.parse(await readFile(file, "utf8"));
    const report = saved?.report;
    if (report?.root !== root || !Number.isSafeInteger(saved.savedAt) || saved.savedAt <= 0 || saved.savedAt > Date.now() || !report.review || !report.git ||
        ![report.code, report.docs, report.churnFiles, report.churnLog, report.dups,
          report.worktrees, report.pillars, report.changed].every(Array.isArray)) return;
    return saved;
  } catch {
    // A missing or unreadable local copy is an ordinary cold open.
    return undefined;
  }
}

export function cachedCodebaseReport(cwd: string, home: string, now = Date.now()): Promise<CodebaseReport> {
  const key = snapshots(home, cwd);
  const running = pending.get(key);
  if (running) return running.full;
  const kept = recent.get(key);
  if (kept && now - kept.savedAt < FRESH_MS) return Promise.resolve(kept.report);
  const first = Promise.withResolvers<{ overview: CodebaseOverview }>();
  const result = codebaseReport(cwd, home, overview => first.resolve({ overview })).then(async report => {
    const saved = { report, savedAt: Date.now() };
    recent.delete(key);
    recent.set(key, saved);
    const oldest = recent.keys().next().value;
    if (oldest && recent.size > 4) recent.delete(oldest);
    await persistReport(snapshots(home, report.root), saved).catch(() => {});
    return report;
  }).finally(() => pending.delete(key));
  pending.set(key, { full: result, overview: first.promise });
  return result;
}

/** Cold opens share the full scan. A failed scan must also release a reader waiting for its first section. */
export function openingCodebaseReport(cwd: string, home: string) {
  const full = cachedCodebaseReport(cwd, home);
  const scan = pending.get(snapshots(home, cwd));
  return scan ? Promise.race([scan.overview, full]) : full;
}

/** The report for the Git project that holds `cwd`. `home` is the Elpis home, where earlier reports are kept. */
export async function codebaseReport(cwd: string, home: string, onOverview?: (value: CodebaseOverview) => void): Promise<CodebaseReport> {
  const root = (await git(cwd, "rev-parse", "--show-toplevel")).trim();
  const [tracked, head] = await Promise.all([
    git(root, "ls-files", "-z"), git(root, "log", "-1", "--format=%h %cs").catch(() => ""),
  ]);
  const files = tracked.split("\0").filter(Boolean);
  const [commit = "", date = ""] = head.trim().split(" ");
  const lines = await lineCounts(root, files);
  const overview = { name: path.basename(root), root, commit, date, code: codeByArea(lines), docs: docsByFolder(lines) };
  onOverview?.(overview);
  const dups = await duplicates(root);
  const pillars = await readiness(root, files);
  const scan = await reviewCode(root, files);
  const inventory = await gitInventory(root);
  const verified = await verification(root, commit);
  return {
    ...overview,
    ...(commit ? await churn(root, lines) : { churnFiles: [], churnLog: [] }),
    dups,
    worktrees: inventory.rows,
    git: inventory.details,
    ...verified,
    pillars,
    ...(await remember(home, root, commit, pillars, scan)),
  };
}
