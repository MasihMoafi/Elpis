import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { BridgeError } from "./validate.mts";

const MAX_ENTRIES = 400;
const SKIPPED = new Set(["node_modules", "target", "dist", "build", "out", ".next", "__pycache__", "venv"]);
/** The project directories this bridge lists (folders.mts, files.mts) skip: dot entries (unless `hidden` asks for them,
 * and never `.git`), tools and generated output. */
export const skipped = (name: string, hidden = false) =>
  (!hidden && name.startsWith(".")) || name === ".git" || SKIPPED.has(name);

/** A project's folder as the renderer names it: an absolute path to an existing directory, else a 400. */
export async function projectDirectory(cwd: unknown) {
  if (typeof cwd !== "string" || !cwd || cwd.length > 4096)
    throw new BridgeError("cwd must be an absolute directory path");
  if (!path.isAbsolute(cwd)) throw new BridgeError("cwd must be an absolute path");
  const info = await fs.stat(cwd).catch(() => null);
  if (!info?.isDirectory()) throw new BridgeError("cwd must be an existing directory");
  return cwd;
}

/** The profile's persistent workspace for workflows with no selected project. */
export async function workflowWorkspace(home: string) {
  const cwd = path.join(home, "workflows", "sandbox");
  try {
    await fs.mkdir(cwd, { recursive: true, mode: 0o700 });
    await fs.chmod(cwd, 0o700);
  } catch {
    throw new BridgeError(
      "Elpis could not create the workflow sandbox. Check that the profile folder is writable.",
      500,
    );
  }
  return { cwd };
}

// Automatic discovery has a work limit independent of matches. A wide tree of empty
// directories costs opens, and a single directory can contain millions of entries.
export function projectScan(root: string) {
  let directories = 1024, remaining = 32_768;
  return {
    get exhausted() {
      return directories === 0 || remaining === 0;
    },
    async read(relative: string) {
      const entries: Dirent[] = [];
      if (directories === 0 || remaining === 0) return entries;
      directories--;
      try {
        const directory = await fs.opendir(path.join(root, relative));
        for await (const entry of directory) {
          if (!skipped(entry.name)) entries.push(entry);
          if (--remaining === 0) break;
        }
      } catch {
        if (!relative) throw new BridgeError("cwd cannot be read");
      }
      return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    },
  };
}

/** Read-only: the project's directories to depth two, sorted by repository-relative path. */
export async function listFolders(cwd: unknown) {
  const scan = projectScan(await projectDirectory(cwd));
  const roots = (await scan.read("")).filter(entry => entry.isDirectory()).map(entry => entry.name);
  let found = roots.slice(0, MAX_ENTRIES);
  for (const root of roots) {
    // Every descendant sorts after its parent. A sibling like a-b can still precede a/b.
    if (found.length === MAX_ENTRIES && root >= found[MAX_ENTRIES - 1]!) break;
    if (scan.exhausted) break;
    for (const entry of await scan.read(root)) {
      if (entry.isDirectory()) found.push(`${root}/${entry.name}`);
    }
    found = found.sort().slice(0, MAX_ENTRIES);
  }
  return { data: found, ...(scan.exhausted && { truncated: true }) };
}
