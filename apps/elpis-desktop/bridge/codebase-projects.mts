/**
 * The Git projects his chats use, for the Codebase page's project chooser (docs/specs/codebase-dashboard.md, D9).
 * Most of his chats run in a folder that holds repositories without being one (`~/Desktop/p`), or in the router's
 * folders, which have no Git; reading only the chat's own folder left him on "not a Git project" (13 Nov). A chat's
 * folder counts as its repository, a subfolder and a linked worktree count as the repository they belong to, and a
 * folder outside Git counts the repositories directly inside it. Explicit selections are kept separately from chats.
 */
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
/** A folder holding more repositories than this is not a projects folder (a home folder, say); the rest are skipped. */
const MAX_CHILDREN = 200;

/** `committedAt`: the time of its newest commit in seconds, 0 when it has none; the page opens on the newest (D9). */
export type CodebaseProject = { root: string; name: string; usedAt: number; committedAt: number };
export type ChatFolder = { cwd?: unknown; usedAt?: unknown };

/** The main checkout of the repository that holds `folder`, or null when `folder` is not inside a Git work tree. */
export async function repositoryOf(folder: string): Promise<string | null> {
  return (await checkout(folder))?.main ?? null;
}

async function checkout(folder: string) {
  try {
    const [inside = "", top = "", common = ""] = (
      await run("git", ["rev-parse", "--is-inside-work-tree", "--show-toplevel", "--path-format=absolute", "--git-common-dir"], {
        cwd: folder,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
        timeout: 10_000,
      })
    ).stdout
      .trim()
      .split("\n");
    if (inside !== "true" || !top) return null;
    // A linked worktree shares the main checkout's `.git`; a submodule's lives under its parent's, so it stays itself.
    const main = path.basename(common) === ".git" ? path.dirname(common) : top;
    return { top, main: (await stat(main).then(info => info.isDirectory(), () => false)) ? main : top };
  } catch {
    return null;
  }
}

/** When the newest commit of any branch in `root` was made, in seconds; 0 for a repository without commits. */
async function committedAt(root: string): Promise<number> {
  try {
    const { stdout } = await run("git", ["for-each-ref", "--count=1", "--sort=-committerdate", "--format=%(committerdate:unix)", "refs/heads"], {
      cwd: root,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
      timeout: 10_000,
    });
    return Number(stdout.trim()) || 0;
  } catch {
    return 0;
  }
}

/** The repositories directly inside a folder that is not one itself. */
async function repositoriesIn(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const children = entries.filter(entry => entry.isDirectory() && !entry.name.startsWith(".")).slice(0, MAX_CHILDREN);
  const found = await Promise.all(
    children.map(async entry => {
      const child = path.join(folder, entry.name);
      const marked = await stat(path.join(child, ".git")).then(() => true, () => false);
      return marked ? repositoryOf(child) : null;
    }),
  );
  return found.filter((root): root is string => Boolean(root));
}

/**
 * Each repository his chats use, once, most recently used first. A repository a chat works in directly carries that
 * chat's time; one found only inside a chat's folder ranks after them, by name.
 */
export async function codebaseProjects(chats: ChatFolder[]): Promise<CodebaseProject[]> {
  const latest = new Map<string, number>();
  for (const chat of chats) {
    if (typeof chat.cwd !== "string" || !path.isAbsolute(chat.cwd)) continue;
    const at = typeof chat.usedAt === "number" && Number.isFinite(chat.usedAt) ? chat.usedAt : 0;
    latest.set(chat.cwd, Math.max(latest.get(chat.cwd) ?? 0, at));
  }
  const used = new Map<string, number>();
  const nested = new Set<string>();
  await Promise.all(
    [...latest].map(async ([cwd, at]) => {
      const root = await repositoryOf(cwd);
      if (root) used.set(root, Math.max(used.get(root) ?? 0, at));
      else for (const inner of await repositoriesIn(cwd)) nested.add(inner);
    }),
  );
  const roots = [...used, ...[...nested].filter(root => !used.has(root)).map(root => [root, 0] as const)];
  return (await Promise.all(roots.map(([root, usedAt]) => projectFor(root, usedAt)))).sort(byUsage);
}

const byUsage = (a: CodebaseProject, b: CodebaseProject) =>
  b.usedAt - a.usedAt || a.name.localeCompare(b.name) || a.root.localeCompare(b.root);
const projectFor = async (root: string, usedAt = 0): Promise<CodebaseProject> =>
  ({ root, name: path.basename(root), usedAt, committedAt: await committedAt(root) });

// One private record per canonical path. Separate windows can add different roots without a read/modify/write race.
// This is outside the renderer-writable workspace. An edited path no longer matches the record's name.
const recordName = (root: string) => createHash("sha256").update(root).digest("hex");
async function records(home: string, create = false) {
  const directory = path.join(home, "codebase-repositories");
  if (create) await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || info.mode & 0o077) throw Error("Invalid repository directory");
  return directory;
}

async function isMainCheckout(root: string) {
  if (!path.isAbsolute(root) || root.trim() !== root || /[\r\n]/.test(root) || await realpath(root) !== root) return false;
  const found = await checkout(root);
  return found?.top === root && found.main === root;
}

async function selectedRoot(folder: string) {
  if (!path.isAbsolute(folder)) return null;
  const selected = await realpath(folder);
  const found = await checkout(selected);
  if (!found || !(selected === found.top || selected.startsWith(found.top + path.sep))) return null;
  const root = await realpath(found.main);
  if (!(await isMainCheckout(root))) return null;
  if (found.top !== root) {
    // A .git pointer alone cannot redirect a native selection to an unrelated main checkout.
    const { stdout } = await run("git", ["worktree", "list", "--porcelain", "-z"], {
      cwd: root, timeout: 10_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
    });
    if (!stdout.split("\0").includes("worktree " + found.top)) return null;
  }
  return root;
}

/** Called only with the native folder dialog result. A parent directory never grants all the repositories inside it. */
export async function addCodebaseRepository(folder: string, home: string) {
  const root = await selectedRoot(folder).catch(() => null);
  if (!root) throw Error("Choose a Git repository or a folder inside one.");
  try {
    const directory = await records(home, true);
    const file = path.join(directory, recordName(root));
    const temp = file + "." + randomUUID();
    try {
      await writeFile(temp, root, { flag: "wx", mode: 0o600, flush: true });
      await rename(temp, file);
    } finally {
      await unlink(temp).catch(() => {});
    }
  } catch {
    throw Error("Couldn’t save this repository. Check that Elpis can write to its data folder.");
  }
  return projectFor(root);
}

async function readSelection(directory: string, name: string) {
  let file;
  try {
    file = await open(path.join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || info.uid !== process.getuid?.() || info.mode & 0o077 || info.size > 4096) return null;
    const root = await file.readFile("utf8");
    return recordName(root) === name && await isMainCheckout(root) ? root : null;
  } catch {
    return null; // Missing, redirected or no longer a repository.
  } finally {
    await file?.close();
  }
}

export async function selectedCodebaseRepository(home: string, root: string) {
  const directory = await records(home).catch(() => null);
  return directory !== null && await readSelection(directory, recordName(root)) === root;
}

/** Merge into the Codebase response only. The chat list also governs Ledger access and must stay unchanged. */
export async function withSelectedRepositories(home: string, chats: CodebaseProject[]) {
  const directory = await records(home).catch(() => null);
  if (!directory) return chats;
  const names = (await readdir(directory).catch(() => [])).filter(name => /^[a-f0-9]{64}$/.test(name));
  const seen = new Set(chats.map(project => recordName(project.root)));
  const selected = await Promise.all(names.filter(name => !seen.has(name)).map(async name => {
    const root = await readSelection(directory, name);
    return root ? projectFor(root) : null;
  }));
  return [...chats, ...selected.filter(project => project !== null)].sort(byUsage);
}
