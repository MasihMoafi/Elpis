type IsolationTask = { kind: string; ledgerTaskId?: string };

export const requiresIsolation = (tasks: IsolationTask[]) => tasks.some(task => task.ledgerTaskId);

export const wantsIsolation = (tasks: IsolationTask[]) =>
  requiresIsolation(tasks) ||
  (tasks.some(task => task.kind === "implement") &&
    tasks.filter(task => task.kind === "implement" || task.kind === "explore").length > 1);

/** Ledger work stays separate from the project until review, even for one writer. */
export function worktreesEnabled(tasks: IsolationTask[], repository: boolean) {
  if (!repository && requiresIsolation(tasks))
    throw Error("Ledger work needs a Git repository with a commit to create isolated worktrees.");
  return repository && wantsIsolation(tasks);
}

export function runPayload<T extends IsolationTask>(
  rootThreadId: string,
  name: string,
  tasks: T[],
  maxConcurrency: number,
  repository: boolean,
) {
  return {
    rootThreadId,
    name,
    tasks,
    maxConcurrency,
    ...(worktreesEnabled(tasks, repository) ? { isolation: "worktree" as const } : {}),
  };
}

/** A graph as workGraph/list reports it, as far as merge stops are read from it. */
export type ListedGraph = { id: string; error?: string | null; tasks: { id: string; failureReason?: string | null }[] };
/** What stopped the merge. `clash`: `agent`'s work clashed, with the checked-out branch (`into`, at the end of the run) or,
 * with `into` null, among the work it builds on. `blocked`: the project has uncommitted changes in files the merge
 * would change (no agent). `kept` says where to inspect the worktrees. */
export type MergeStop = {
  kind: "clash" | "blocked";
  agent: string | null;
  files: string[];
  into: string | null;
  kept: string | null;
};

const names = (list: string) =>
  list
    .split(", ")
    .map(file => file.trim())
    .filter(Boolean);

/** The merge stops a graph reports, read from the engine's texts: a task that failed because the work it builds on
 * clashes (its `failureReason`), and the graph's `error` when the final merge clashed or was blocked. */
export function mergeStops(graph: ListedGraph): MergeStop[] {
  const error = graph.error ?? "",
    kept = error.match(/Kept (?:for inspection|worktrees with work): .+$/)?.[0] ?? null;
  const stops: MergeStop[] = [];
  for (const task of graph.tasks) {
    const clash = task.failureReason?.match(/whose results clash in: (.+?); the conflicted worktree is kept at (.*)/);
    if (!clash?.[1]) continue;
    // Polling announces each stop once, sometimes before the final graph report arrives.
    stops.push({
      kind: "clash",
      agent: task.id,
      files: names(clash[1]),
      into: null,
      kept: kept ?? (clash[2] ? `Inspect the conflict in ${clash[2]}.` : null),
    });
  }
  // The branch is elpis/<graph id>/<task id>; the checked-out branch is named after "clashes with".
  const merged = error.match(/Not merged: elpis\/[^/\s]+\/(\S+) clashes with (\S+) in (.+?); \2 is untouched\./);
  if (merged?.[1] && merged[2] && merged[3])
    stops.push({ kind: "clash", agent: merged[1], files: names(merged[3]), into: merged[2], kept });
  const blocked = error.match(
    /Not merged: .+? has uncommitted changes in files the merge would change: (.+?); nothing was merged\./,
  );
  if (blocked?.[1]) stops.push({ kind: "blocked", agent: null, files: names(blocked[1]), into: null, kept });
  return stops;
}

/** The files, the first few and how many more. */
export function filesText(files: string[], most = 8) {
  return files.length > most ? `${files.slice(0, most).join(", ")} and ${files.length - most} more` : files.join(", ");
}

/** The notice for a merge stop, in the engine's facts: what clashed, in which files, what stayed untouched, where the
 * work was kept. `who` is the name of the agent. */
export function stopText(stop: MergeStop, who: string) {
  const files = filesText(stop.files);
  const sentence =
    stop.kind === "blocked"
      ? `Merge stopped: your project has uncommitted changes in ${files}, which the merge would change. Nothing was merged.`
      : stop.into
        ? `Merge stopped: “${who}” clashes with ${stop.into} in ${files}. ${stop.into} is untouched.`
        : `Merge stopped: the work “${who}” builds on clashes in ${files}. Your branch is untouched.`;
  return stop.kept ? `${sentence} ${stop.kept}` : sentence;
}
