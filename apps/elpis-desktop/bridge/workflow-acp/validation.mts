import fs from "node:fs/promises";
import path from "node:path";
import { BridgeError } from "../validate.mts";
import type { WorkflowTask } from "./types.mts";
import { writer } from "./status.mts";

/** A write scope as a folder inside `base`, made when missing (each agent's own folder is new on its first run). The
 * nearest folder that exists must already be inside `base`, so a link out of the project creates nothing. */
export async function projectFolder(base: string, scope: string, mode: "create" | "reserve" = "create") {
  const refused = () => new BridgeError("Write scopes must be project folders");
  if (typeof scope !== "string" || path.isAbsolute(scope) || scope.split(/[\\/]/).includes("..")) throw refused();
  const real = await fs.realpath(base),
    target = path.join(real, scope),
    inside = (at: string) => at === real || at.startsWith(`${real}${path.sep}`);
  let existing = target;
  const missing: string[] = [];
  for (;;) {
    try {
      existing = await fs.realpath(existing);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      missing.push(path.basename(existing));
      existing = path.dirname(existing);
    }
  }
  if (!inside(existing) || !(await fs.stat(existing)).isDirectory()) throw refused();
  // Reserving a worktree path must leave even empty directories out of the source checkout.
  if (mode === "reserve") return path.join(existing, ...missing.reverse());
  await fs.mkdir(target, { recursive: true });
  const resolved = await fs.realpath(target);
  if (!inside(resolved) || !(await fs.stat(resolved)).isDirectory()) throw refused();
  return resolved;
}

/** An exact file never authorizes its siblings. Reject aliases, including links in parent components. */
export async function ledgerFile(base: string, scope: string) {
  const root = await fs.realpath(base);
  const target = path.resolve(root, scope);
  const refused = () => new BridgeError("Ledger file scopes must name regular files inside the project.", 409);
  if (!target.startsWith(root + path.sep)) throw refused();
  const entry = await fs.lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!entry || entry.isDirectory()) return false;
  if (!entry.isFile() || await fs.realpath(target) !== target) throw refused();
  return true;
}

/** Board checks each have one source. A joint review of several steps can itself need a downstream
 * artifact (for example screenshots), so it is not an individual step's gate. */
export function withStepChecks<T extends WorkflowTask>(tasks: T[], existing: WorkflowTask[] = []): T[] {
  const graph = [...existing, ...tasks];
  const writers = new Set(graph.filter(writer).map(task => task.id));
  const checks = new Map<string, string[]>();
  for (const task of graph) {
    const [source] = task.dependsOn;
    if (task.kind !== "verify" || task.dependsOn.length !== 1 || !source || !writers.has(source)) continue;
    checks.set(source, [...(checks.get(source) ?? []), task.id]);
  }
  return tasks.map(task => {
    if (task.kind === "verify") return task;
    const required = task.dependsOn.flatMap(id => checks.get(id) ?? []);
    return required.length ? { ...task, dependsOn: [...new Set([...task.dependsOn, ...required])] } : task;
  });
}

/** Validate the complete graph before starting any ACP process. Feedback is from a previous bounded round. */
export function validateWorkflow(tasks: WorkflowTask[], roundLimit?: number) {
  if (!tasks.length) throw new BridgeError("A workflow stage needs at least one task");
  const ids = new Set(tasks.map(t => t.id));
  if (ids.size !== tasks.length || tasks.some(t => !/^[A-Za-z0-9_-]{1,100}$/.test(t.id)))
    throw new BridgeError("Task IDs must be unique letters, digits, hyphens or underscores");
  if (roundLimit !== undefined && (!Number.isSafeInteger(roundLimit) || roundLimit < 1 || roundLimit > 100))
    throw new BridgeError("Choose a round limit from 1 to 100");
  for (const task of tasks) {
    if ([...task.dependsOn, ...(task.feedbackFrom ?? [])].some(id => !ids.has(id)))
      throw new BridgeError("A task dependency is missing");
    if (task.feedbackFrom?.length && roundLimit === undefined)
      throw new BridgeError("Recursive feedback needs an explicit round limit");
    // `unchecked`: the person judges the result (29 Oct, Logo: one agent and its image tool, no check agent).
    if (
      writer(task) &&
      (!task.writeScopes.length ||
        (task.unchecked !== true && !tasks.some(check => check.kind === "verify" && check.dependsOn.includes(task.id))))
    )
      throw new BridgeError("Every writer needs folders and a directly dependent check");
  }
  const done = new Set();
  while (done.size < tasks.length) {
    const next = tasks.filter(t => !done.has(t.id) && t.dependsOn.every(id => done.has(id)));
    if (!next.length) throw new BridgeError("The workflow has a loop. Use previous-round feedback with a round limit.");
    next.forEach(t => done.add(t.id));
  }
}

export function requirePassingCheck(answer: string) {
  let verdict;
  try {
    verdict = JSON.parse(answer.replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    /* invalid check cannot pass */
  }
  if (verdict?.passed !== true || typeof verdict.summary !== "string" || !verdict.summary.trim())
    throw new BridgeError(
      `Check failed: ${verdict?.summary || "the agent did not return a passing check with evidence"}`,
      409,
    );
}
