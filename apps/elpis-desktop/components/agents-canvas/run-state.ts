import { Run } from "./types";

/** Whether the whole run is over: her part, and his if he has one. */
export const over = (run: Run) =>
  FINISHED.has(run.status) &&
  (!run.father || (FINISHED.has(run.father.status) && (!run.father.threadId || run.father.reported)));

export const FINISHED = new Set(["succeeded", "failed", "cancelled", "completed"]);

/** Her or his card in words, the same as the status chip: finished only when the run succeeded. */
export const ended = (status: string): "running" | "finished" | "cancelled" | "failed" =>
  !FINISHED.has(status) ? "running" : status === "failed" || status === "cancelled" ? status : "finished";

/** An ended run in words: Finished only when it succeeded (28 Oct: "Finished · 0 of 2 done" over a cancelled run). */
export const ENDED: Record<string, string> = {
  succeeded: "Finished",
  completed: "Finished",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** `at`: when it was seen; a saved run reopened later has no time to show, like its other lines. */
export const stoppedLine = (
  status: string,
  error?: string | null,
  at?: number,
): { at?: number; text: string; tone: "fail" }[] =>
  status === "failed" || status === "cancelled"
    ? [
        {
          ...(at === undefined ? {} : { at }),
          text: `RUN ${status.toUpperCase()} · ${error || "no reason was recorded"}`,
          tone: "fail",
        },
      ]
    : [];

export { plainActivity, currentActivity } from "../../lib/progress-activity.ts";

/** Polls can return the same run repeatedly. Keep React's state references when the visible data did not change. */
export const sameData = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

export const OFFLINE_WORKFLOW = "Reconnect to design or run workflows. Your draft stays editable.";

export function runFailure(detail: string) {
  if (/EACCES|EPERM|permission|write.*(?:refused|denied)|not writable/i.test(detail))
    return `Elpis could not write the run's files. Choose a project you can write to or allow the requested write, then run again. ${detail}`;
  return `${detail} Review this message and the agents' Info, then try Run graph again.`;
}
