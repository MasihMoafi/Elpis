import { BridgeError } from "../validate.mts";
import { checkWorkflowReview, workflowCandidateChanged, checkReviewWriter } from "../workflow-worktrees.mts";
import type { WorkflowRecord } from "./types.mts";

// Only retry an isolated leaf assignment with its own read-only checks. Replaying a
// prerequisite would also invalidate every downstream writer's saved workspace.
export function reviewRepair(run: WorkflowRecord) {
  const { review, mother, tasks } = run;
  if (run.status !== "succeeded" || !run.replan || run.isolation !== "worktree" || run.round !== 1 ||
      run.next || run.autoMerge || run.cleanup || run.motherModel?.reasoningEffort !== "persistent" ||
      mother?.status !== "failed" || !mother.result?.summary || review?.status !== "ready" ||
      !review.commit || !review.error || tasks.some(t => t.status !== "succeeded" || t.ledgerTaskId)) return;
  let verdict: { passed?: unknown; reviewedCommit?: unknown; summary?: unknown; repairTaskId?: unknown } | null;
  try {
    verdict = JSON.parse(mother.result.summary.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    return;
  }
  if (verdict?.passed !== false || verdict.reviewedCommit !== review.commit || typeof verdict.summary !== "string") return;
  const finding = verdict.summary.trim();
  if (!finding || finding.length > 4000) return;
  const target = verdict.repairTaskId;
  const writers = tasks.filter(task => {
    if (!task.result?.candidateCommit || !task.worktree || !["implement", "fix"].includes(task.kind ?? "")) return false;
    if (target !== undefined) return task.id === target;
    // Older reviews name the changed file instead of the assignment.
    return task.result.diff?.split("\n").some(line => line.startsWith("+++ b/") && line.length > 6 && finding.includes(line.slice(6)));
  });
  const [writer] = writers;
  if (!writer || writers.length !== 1 || writer.dependsOn.length || !writer.writeScopes.length) return;
  const checks = tasks.filter(t => t.dependsOn.includes(writer.id));
  if (!checks.length || checks.some(t => t.kind !== "verify" || t.writeScopes.length || t.dependsOn.length !== 1 ||
      tasks.some(other => other.dependsOn.includes(t.id)))) return;
  for (const role of [writer, ...checks, mother]) {
    if ([role, role.routing?.actual].some(route => route?.provider === "openai-credits" || route?.model?.includes("credits/"))) return;
  }
  return { review, writer, checks, finding, mother };
}

export async function prepareReviewRepair(run: WorkflowRecord, commit: string) {
  const repair = reviewRepair(run);
  if (!repair || repair.review.commit !== commit) throw new BridgeError("This review changed. Open the latest result before fixing it.", 409);
  const { review, writer, checks, finding, mother } = repair;
  if (await checkWorkflowReview(review) || await workflowCandidateChanged(review))
    throw new BridgeError("The reviewed files changed. No work was repeated.", 409);
  await checkReviewWriter(writer);
  mother.decisions.push({
    at: Date.now(), kind: "review", decision: "repair", threadId: mother.assignedThreadId,
    reviewedCommit: commit, summary: `Returned to ${writer.title} for correction. ${finding}`,
  });
  writer.supervisorInstruction = `Fix the final review finding in your existing files. Keep the original scope. Finding: ${finding}`;
  for (const role of [writer, ...checks]) role.status = "pending";
  for (const check of checks) check.supervisorInstruction = `Verify the correction and all original requirements. Finding: ${finding}`;
  delete run.review;
}
