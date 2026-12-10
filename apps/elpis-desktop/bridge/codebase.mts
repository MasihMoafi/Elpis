/**
 * What a project's code holds, how it changes and how ready it is for coding agents: the data of the Codebase page
 * (docs/specs/codebase-dashboard.md). It works for any project that has Git. It reads the project and writes nothing
 * in it; each report's readiness checks are kept under the Elpis home, so the next report can say what changed.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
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
        let count = 0;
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
  const rows = [...sum].sort((a, b) => b[1].lines - a[1].lines);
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
    .sort((a, b) => b[2] - a[2])
    .slice(0, 12);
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
  const log = await git(root, "log", "--numstat", "--format=@%as", "--no-renames");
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
  return { churnFiles, churnLog };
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

async function worktrees(root: string): Promise<CodebaseReport["worktrees"]> {
  const rows: CodebaseReport["worktrees"] = [];
  for (const block of (await git(root, "worktree", "list", "--porcelain")).trim().split("\n\n")) {
    const info = new Map(block.split("\n").map((line): [string, string] => [line.split(" ")[0]!, line.slice(line.indexOf(" ") + 1)]));
    const folder = info.get("worktree");
    if (!folder) continue;
    try {
      // du still prints the total when it could not read a folder inside (it then exits with an error).
      const megabytes = await run("du", ["-sm", folder], { timeout: 20_000 }).then(
        result => Number(result.stdout.split(/\s/)[0]) || 0,
        (failure: { stdout?: string }) => Number(failure.stdout?.split(/\s/)[0]) || -1,
      );
      const last = (await git(folder, "log", "-1", "--format=%cs")).trim();
      const unsaved = (await git(folder, "status", "--porcelain")).split("\n").filter(Boolean).length;
      rows.push([folder, megabytes, (info.get("branch") ?? "detached").replace("refs/heads/", ""), last, unsaved]);
    } catch {
      // A worktree whose folder is gone is not a copy on disk.
    }
  }
  return rows.sort((a, b) => b[1] - a[1]);
}

/** The readiness checks: each is read from the tracked files and answered yes or no with its evidence. */
async function readiness(root: string, files: string[], lines: Map<string, number>, dups: CodebaseReport["dups"]) {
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
  const testCommand = /\b(npm (run )?test|node --test|pytest|cargo (nextest|test)|vitest|jest|go test)\b/;
  const testWorkflows = workflowReports
    .filter(({ text: body }) => testCommand.test(body) && workflowRunsOnPush(body))
    .map(({ file }) => file);
  const strict = [];
  for (const file of found(/(^|\/)tsconfig[^/]*\.json$/).slice(0, 12)) if (/"strict"\s*:\s*true/.test(await text(file))) strict.push(file);
  const tests = found(/(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[a-z]+$|_test\.(go|py|rs)$|(^|\/)test_[^/]+\.py$/);
  const large = [...lines]
    .filter(([file, count]) => count > LARGE_FILE && !lock(file) && !built(file) && ![".md", ".json", ".html", ".svg", ".csv"].includes(ext(file)))
    .sort((a, b) => b[1] - a[1]);
  const codeCopies = dups.filter(dup => dup.kind === "other" && !dup.files.some(built));
  const clean = await cleanCodeMetrics(root, files);
  const linterCheck = await runLinters(root, files);
  const pillars: CodebaseReport["pillars"] = [
    [
      "Style and validation",
      [
        check(
          "A formatter or linter is set up",
          found(LINT_SETTINGS),
          "no linter or formatter settings in Git",
        ),
        ...(linterCheck ? [linterCheck] : []),
        check(
          "Types are checked",
          [...strict, ...found(/(^|\/)(mypy\.ini|pyrightconfig\.json|Cargo\.toml|go\.mod)$/)],
          "no strict TypeScript, typed language or type checker settings",
        ),
        check(
          "Checks run before a commit",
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
          [...withScript("build"), ...withScript("start"), ...found(/^(Makefile|justfile|Cargo\.toml|pyproject\.toml)$/)],
          "no build script, Makefile, justfile, Cargo.toml or pyproject.toml",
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
          "Tests run on every push",
          testWorkflows,
          workflows.length ? "no push-triggered workflow runs a test command" : "no workflows in .github/workflows",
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
      "Code quality",
      [
        large.length
          ? [
              `Files kept small (under ${LARGE_FILE.toLocaleString("en-US")} lines)`,
              0,
              `${large.length} over the limit; the largest: ${large
                .slice(0, 3)
                .map(([file, count]) => `${file} (${count.toLocaleString("en-US")})`)
                .join(", ")}`,
            ]
          : [`Files kept small (under ${LARGE_FILE.toLocaleString("en-US")} lines)`, 1, "no code file is over the limit"],
        codeCopies.length
          ? ["No exact copies of code or data", 0, `${codeCopies.length} sets; the largest: ${codeCopies[0]!.files.slice(0, 2).join(" = ")}`]
          : ["No exact copies of code or data", 1, "no two tracked code or data files are the same"],
        clean.dupPairs.length
          ? [
              `DRY: no duplicate ${DUP_WINDOW}-line code blocks`,
              0,
              `${clean.dupPairs.length} file pairs; e.g. ${clean.dupPairs
                .slice(0, 2)
                .map(([a, b]) => `${a} ↔ ${b}`)
                .join(", ")}`,
            ]
          : [`DRY: no duplicate ${DUP_WINDOW}-line code blocks`, 1, "no cross-file duplicate code blocks found"],
        clean.longFns.length
          ? [
              `Small functions (under ${LONG_FN_LINES} lines)`,
              0,
              `${clean.longFns.length} over the limit; longest: ${clean.longFns
                .slice(0, 3)
                .map(([file, name, count]) => `${name} in ${file} (${count})`)
                .join(", ")}`,
            ]
          : [`Small functions (under ${LONG_FN_LINES} lines)`, 1, "no function exceeds the limit"],
        clean.manyArgs.length
          ? [
              `Few function arguments (at most ${MAX_FN_ARGS})`,
              0,
              `${clean.manyArgs.length} over the limit; e.g. ${clean.manyArgs
                .slice(0, 3)
                .map(([file, name, count]) => `${name} in ${file} (${count})`)
                .join(", ")}`,
            ]
          : [`Few function arguments (at most ${MAX_FN_ARGS})`, 1, "no function takes too many arguments"],
        clean.commentedCode
          ? ["No commented-out code", 0, `${clean.commentedCode} commented-out code lines found`]
          : ["No commented-out code", 1, "no commented-out code blocks found"],
        clean.mixedDirs.length
          ? ["Consistent file naming per folder", 0, `mixed styles in ${clean.mixedDirs.slice(0, 3).join(", ")}`]
          : ["Consistent file naming per folder", 1, "naming is consistent across folders"],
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

type Stored = { at: string; commit: string; pillars: CodebaseReport["pillars"] };
const SOURCE_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".rs", ".py", ".go"]);
const LONG_FN_LINES = 60;
const MAX_FN_ARGS = 4;
const DUP_WINDOW = 8;

type CleanCodeSummary = {
  dupPairs: [string, string][];
  longFns: [string, string, number][];
  manyArgs: [string, string, number][];
  commentedCode: number;
  mixedDirs: string[];
};

/** Matches commented-out code rather than English prose starting with words like `for`, `if`, or `while`. */
const COMMENTED_CODE_RE = new RegExp(
  [
    String.raw`^\s*(?:\/\/|#)\s*(?:`,
    String.raw`(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*(?:=|:(?!\s))`,
    String.raw`|(?:if|for|while)\s*\(`,
    String.raw`|(?:async\s+)?(?:function|fn|def)\s+[A-Za-z_$][\w$]*\s*\(`,
    String.raw`|return\s+(?:[{[\]()]|null\b|true\b|false\b|[^;\n]*;)`,
    String.raw`|import\s+(?:\{|[A-Za-z_$][\w$]*\s+from\b)`,
    String.raw`|from\s+["'][^"']+["']\s+import\b`,
    String.raw`|await\s+[A-Za-z_$][\w$.]*\s*\(`,
    String.raw`)`,
  ].join(""),
);

/** Counts top-level parameters in a signature string without splitting inside nested braces/brackets/generics. */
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

/** Clean Code checks (DRY blocks, function length/args, commented-out code, naming consistency) on tracked source files. */
async function cleanCodeMetrics(root: string, files: string[]): Promise<CleanCodeSummary> {
  const sourceFiles = files.filter(
    file => !built(file) && !lock(file) && SOURCE_EXTS.has(ext(file)) && !/\.(test|spec)\.[^/]+$/i.test(file),
  );
  const blocks = new Map<string, string>();
  const dupPairSet = new Set<string>();
  const dupPairs: [string, string][] = [];
  const longFns: [string, string, number][] = [];
  const manyArgs: [string, string, number][] = [];
  const dirStyles = new Map<string, Set<string>>();
  let commentedCode = 0;

  const fnRe = /^\s*(?:export\s+)?(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:function|fn|def)\s+(\w+)\s*\(([^)]*)\)/;

  let next = 0;
  const worker = async () => {
    for (let file = sourceFiles[next++]; file !== undefined; file = sourceFiles[next++]) {
      const dir = path.dirname(file);
      const stem = path.basename(file).split(".")[0] ?? "";
      const style = stem.includes("-") ? "kebab" : stem.includes("_") ? "snake" : /[A-Z]/.test(stem) ? "camel" : "";
      if (style) {
        const set = dirStyles.get(dir) ?? new Set<string>();
        set.add(style);
        dirStyles.set(dir, set);
      }
      let text: string;
      try {
        const info = await stat(path.join(root, file));
        if (!info.isFile() || info.size > MAX_BYTES) continue;
        text = await readFile(path.join(root, file), "utf8");
      } catch {
        continue;
      }
      const lines = text.split("\n");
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
        if (!first) blocks.set(hash, file);
        else if (first !== file) {
          const key = first < file ? `${first}\0${file}` : `${file}\0${first}`;
          if (!dupPairSet.has(key)) {
            dupPairSet.add(key);
            dupPairs.push([first, file]);
          }
        }
      }
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (COMMENTED_CODE_RE.test(line)) commentedCode++;
        const match = fnRe.exec(line);
        if (!match) continue;
        const name = match[1]!;
        const argc = countTopLevelArgs(match[2]!);
        if (argc > MAX_FN_ARGS) manyArgs.push([file, name, argc]);
        if (line.includes("{")) {
          let depth = 0;
          let end = i;
          const limit = Math.min(lines.length, i + 400);
          for (let j = i; j < limit; j++) {
            for (const ch of lines[j]!) {
              if (ch === "{") depth++;
              else if (ch === "}") depth--;
            }
            if (j > i && depth <= 0) {
              end = j;
              break;
            }
          }
          if (end - i > LONG_FN_LINES) longFns.push([file, name, end - i]);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: 16 }, worker));
  longFns.sort((a, b) => b[2] - a[2]);
  manyArgs.sort((a, b) => b[2] - a[2]);
  const mixedDirs = [...dirStyles.entries()].filter(([, styles]) => styles.size > 1).map(([dir]) => dir);
  return { dupPairs, longFns, manyArgs, commentedCode, mixedDirs };
}

export type LinterRunner = (cmd: string, args: string[], cwd: string) => Promise<{ ok: boolean; stdout: string; stderr: string }>;

const defaultLinterRunner: LinterRunner = async (cmd, args, cwd) => {
  try {
    const { stdout, stderr } = await run(cmd, args, { cwd, timeout: 8_000, maxBuffer: 4 * 1024 * 1024 });
    return { ok: true, stdout, stderr };
  } catch (err) {
    const failure = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string; killed?: boolean };
    if (failure.code === "ENOENT" || failure.killed) throw err;
    return { ok: false, stdout: failure.stdout ?? "", stderr: failure.stderr ?? "" };
  }
};

/** The package-local binary of a JS linter, walking up from the config's folder the way node resolution does. */
async function resolveJsLinter(root: string, configDir: string, bin: string): Promise<string> {
  let dir = configDir;
  for (;;) {
    const candidate = path.join(root, dir, "node_modules/.bin", bin);
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Not installed at this level: keep walking toward the root.
    }
    if (dir === ".") return bin;
    dir = path.dirname(dir);
  }
}

/** Runs installed, read-only linters matching the repo's files/configs with a tight timeout. */
export async function runLinters(root: string, files: string[], runner: LinterRunner = defaultLinterRunner): Promise<Check | null> {
  const has = (re: RegExp) => files.some(file => re.test(file) && !built(file));
  /** Config folders of one JS linter, deduped and capped so a big monorepo stays cheap. */
  const configDirs = (re: RegExp) => [
    ...new Set(files.filter(file => re.test(file) && !built(file)).map(file => path.dirname(file))),
  ].slice(0, 4);
  const jsSpecs: [name: string, bin: string, args: string[], dirs: string[]][] = [
    ["biome", "biome", ["check", "--no-errors-on-unmatched", "."], configDirs(/(^|\/)biome\.json$/)],
    ["oxlint", "oxlint", ["--format", "compact", "."], configDirs(/(^|\/)\.oxlintrc\.json$/)],
    ["eslint", "eslint", ["--quiet", "--no-error-on-unmatched-pattern", "."], configDirs(/(^|\/)(\.eslintrc[^/]*|eslint\.config\.[a-z]+)$/)],
  ];
  const runs: [name: string, cmd: string, args: string[], cwd: string][] = [];
  if (has(/\.py$/)) runs.push(["ruff", "ruff", ["check", "--quiet", "--output-format", "concise", "."], root]);
  for (const [name, bin, args, dirs] of jsSpecs) {
    for (const dir of dirs) runs.push([name, await resolveJsLinter(root, dir, bin), args, path.join(root, dir)]);
  }
  const order: string[] = [];
  const tally = new Map<string, { issues: number; broken: number; ran: boolean }>();
  for (const [name, cmd, args, cwd] of runs) {
    if (!tally.has(name)) {
      tally.set(name, { issues: 0, broken: 0, ran: false });
      order.push(name);
    }
    try {
      const res = await runner(cmd, args, cwd);
      const entry = tally.get(name)!;
      entry.ran = true;
      if (!res.ok) {
        const lines = res.stdout.split("\n").filter(line => line.trim()).length;
        if (lines) entry.issues += lines;
        else entry.broken += 1;
      }
    } catch {
      // Linter binary not installed or timed out: skip without false failure.
    }
  }
  const passed: string[] = [];
  const failed: string[] = [];
  for (const name of order) {
    const entry = tally.get(name)!;
    if (!entry.ran) continue;
    if (entry.issues) failed.push(`${name}: ${entry.issues} issues`);
    else if (entry.broken) failed.push(`${name}: failed`);
    else passed.push(`${name}: clean`);
  }
  if (!passed.length && !failed.length) return null;
  if (!failed.length) return ["Linters pass", 1, passed.join(", ")];
  return ["Linters pass", 0, [...failed, ...passed].join("; ")];
}

/** Keeps this report's checks beside the earlier ones and says what moved since the report before it. */
async function remember(home: string, root: string, commit: string, pillars: CodebaseReport["pillars"]) {
  const folder = path.join(home, "readiness", createHash("sha256").update(root).digest("hex").slice(0, 16));
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const names = (await readdir(folder)).filter(name => name.endsWith(".json")).sort();
  const load = async (name: string | undefined) =>
    name ? (JSON.parse(await readFile(path.join(folder, name), "utf8")) as Stored) : undefined;
  let latest = await load(names.at(-1)).catch(() => undefined);
  let before = await load(names.at(-2)).catch(() => undefined);
  const answers = (value: CodebaseReport["pillars"]) => JSON.stringify(value.flatMap(([, checks]) => checks.map(([name, met]) => [name, met])));
  if (!latest || answers(latest.pillars) !== answers(pillars)) {
    before = latest;
    latest = { at: new Date().toISOString(), commit, pillars };
    await writeFile(path.join(folder, `${latest.at.replace(/[:.]/g, "-")}.json`), JSON.stringify(latest), { mode: 0o600 });
  }
  const earlier = new Map((before?.pillars ?? []).flatMap(([, checks]) => checks.map(([name, met]): [string, number] => [name, met])));
  const changed = pillars
    .flatMap(([, checks]) => checks)
    .filter(([name, met]) => earlier.has(name) && earlier.get(name) !== met)
    .map(([name, met]) => ({ check: name, from: earlier.get(name)!, to: met }));
  return { changed, previous: before?.at ?? null };
}

/** A report read less than a minute ago is shown again: reading a large project takes seconds. */
const recent = new Map<string, { at: number; report: Promise<CodebaseReport> }>();
export function cachedCodebaseReport(cwd: string, home: string, now = Date.now()): Promise<CodebaseReport> {
  const kept = recent.get(cwd);
  if (kept && now - kept.at < 60_000) return kept.report;
  const report = codebaseReport(cwd, home);
  recent.set(cwd, { at: now, report });
  // A reading that failed is not kept: the next look reads again.
  report.catch(() => recent.delete(cwd));
  return report;
}

/** The report for the Git project that holds `cwd`. `home` is the Elpis home, where earlier reports are kept. */
export async function codebaseReport(cwd: string, home: string): Promise<CodebaseReport> {
  const root = (await git(cwd, "rev-parse", "--show-toplevel")).trim();
  const files = (await git(root, "ls-files", "-z")).split("\0").filter(Boolean);
  const [commit = "", date = ""] = (await git(root, "log", "-1", "--format=%h %cs").catch(() => "")).trim().split(" ");
  const lines = await lineCounts(root, files);
  const dups = await duplicates(root);
  const pillars = await readiness(root, files, lines, dups);
  return {
    name: path.basename(root),
    commit,
    date,
    code: codeByArea(lines),
    docs: docsByFolder(lines),
    ...(commit ? await churn(root, lines) : { churnFiles: [], churnLog: [] }),
    dups,
    worktrees: await worktrees(root),
    pillars,
    ...(await remember(home, root, commit, pillars)),
  };
}
