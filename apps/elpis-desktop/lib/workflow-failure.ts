import { bridgedProviderOf } from "./bridged-models.mts";
import { changedLedgerAssignment } from "./ledger-flow.ts";

/** Why a workflow run ended badly and the one next step that fits, for History (W5: a failed run showed only "failed").
 * The reason comes from the run record: its error, else the failed agent's. The kinds are the ones his runs end with. */
export type FailedRun = {
  status: string;
  rootThreadId: string;
  error?: string | null;
  tasks?: {
    title?: string;
    status: string;
    failureReason?: string | null;
    assignedThreadId?: string | null;
    ledgerTaskId?: string;
    ledgerOutcomeUnknown?: boolean;
  }[];
};
export type FailureStep = { label: string; chat: string } | { label: string; folder: string };

// Older run records point to navigation that has moved. Keep the saved record intact.
function staleAssignment(error?: string | null) {
  const match = error?.trim().match(/^(?:Ledger task (.+) changed or is no longer ready|The Ledger assignment changed)\. (.+)$/);
  if (!match) return null;
  const current = changedLedgerAssignment(match[1]);
  if (match[2] === "Open Board tools in Workflows and choose Prepare team." ||
      match[2] === "Open Activity on the Board and prepare the team again." ||
      match[2] === "Open Project activity in Codebase and prepare the team again." ||
      match[2] === "Refresh Roadmap and prepare the team again.") return current;
  return error?.trim() === current ? current : null;
}

const sentence = (text: string) => {
  const plain = text.replace(/`/g, "").replace(/\s+/g, " ").trim();
  const end = plain.search(/\.\s/);
  const first = end > 0 ? plain.slice(0, end + 1) : plain;
  if (first.length > 220) return `${first.slice(0, 219).trimEnd()}…`;
  return /[.!?…]$/.test(first) ? first : `${first}.`;
};

export function ledgerFailure(run: FailedRun): { reason: string; step: FailureStep } | null {
  // An interrupted tool may have changed the project, even when the cancellation has no error.
  const interrupted = run.tasks?.find(task => task.ledgerOutcomeUnknown);
  if (interrupted) {
    const name = interrupted.ledgerTaskId ? `Ledger task ${interrupted.ledgerTaskId}` : interrupted.title || "A task";
    return {
      reason: `${name} may have changed the project before it stopped. Check the project before repeating the work.`,
      step: interrupted.assignedThreadId
        ? { label: "Review the agent's chat", chat: interrupted.assignedThreadId }
        : { label: "Review the run's chat", chat: run.rootThreadId },
    };
  }
  const reason = run.error?.trim()
    ? staleAssignment(run.error)
    : run.tasks?.map(task => staleAssignment(task.failureReason)).find(Boolean);
  if (reason)
    return { reason, step: { label: "Open the run's chat", chat: run.rootThreadId } };
  return null;
}

export function runFailure(run: FailedRun, canOpenFolder: boolean): { reason: string; step: FailureStep } | null {
  if (!["blocked", "cancelled", "failed"].includes(run.status)) return null;
  const ledger = ledgerFailure(run);
  if (ledger) return ledger;
  // A run he stopped says so in its status; a run stopped by its time limit carries that as its error.
  if (run.status !== "failed" && !(run.status === "cancelled" && run.error)) return null;
  const failed = run.tasks?.filter(item => item.status === "failed" && item.failureReason);
  const task = failed?.find(item => item.failureReason?.trim() === run.error?.trim()) ?? failed?.[0];
  const error = run.error?.trim() || task?.failureReason?.trim() || "";
  const runChat: FailureStep = { label: "Open the run's chat", chat: run.rootThreadId };
  const agentChat: FailureStep = task?.assignedThreadId
    ? { label: "Open the agent's chat", chat: task.assignedThreadId }
    : runChat;
  const who = task?.title || "An agent";
  const outside = error.match(/^“?(.+?)”? changed files outside its write scopes: (.+?)\. Kept at (\/\S+)$/);
  if (outside)
    return {
      reason: `${outside[1]} changed files it was not given: ${outside[2]}. Its work is kept.`,
      step: canOpenFolder ? { label: "Open kept work", folder: outside[3]! } : agentChat,
    };
  const git = error.match(/^Workflow Git operation failed: (?:fatal: )?(.+)$/s);
  if (git)
    return {
      reason: `Elpis could not prepare the branch for ${who}: ${sentence(git[1]!)} The agent's work was not the cause.`,
      step: runChat,
    };
  // A subscription without quota stops its agent rather than moving it to another (E17); the run's chat resumes it, on
  // another model or after the reset. The line is bridge/workflow-models.mts quotaStopLine.
  const quota = error.match(
    /^(.+?) on (.+?) (did not run|stopped) because (the .+? usage limit (?:is|was) reached[^;]*); /,
  );
  if (quota) {
    // Older credit stops also suggested waiting for a subscription reset.
    const provider = bridgedProviderOf(quota[1]);
    const credits = provider?.id === "openai-credits" || quota[2] === "OpenAI credits" || quota[2] === "openai-credits";
    const name = provider?.id === "openai-credits" ? quota[1]!.slice(provider.prefix.length) : quota[1];
    const model = credits ? `${name} using OpenAI credits` : name;
    const reason = credits ? quota[4]!.replace(/openai-credits|OpenAI credits/, "OpenAI") : quota[4];
    return {
      reason: `${who} ${quota[3] === "stopped" ? "stopped on" : "could not run"} ${model}: ${reason}. Finished work is kept.`,
      step: {
        label: credits ? "Check credits and usage limits before resuming" : "Choose another model or wait, then resume",
        chat: run.rootThreadId,
      },
    };
  }
  if (/time limit/.test(error)) return { reason: sentence(error), step: runChat };
  if (!error) return { reason: "It ended without saying why.", step: runChat };
  // An agent's own error, often its provider's reply as JSON: "Quillon · Answer 1: {"error":{"message":"…"}}".
  const quoted = error.match(/"message"\s*:\s*"((?:[^"\\]|\\.)*)/);
  const message = quoted ? quoted[1]!.replace(/\\(.)/g, "$1") : error.replace(/^[^:{]{1,80}:\s*/, "");
  const name = task?.title ?? error.match(/^([^:{]{1,80}):/)?.[1]?.trim();
  return { reason: name ? `${name} stopped with an error: ${sentence(message)}` : sentence(message), step: agentChat };
}
