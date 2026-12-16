import { Run } from "./types";

/** An ended run in words: Finished only when it succeeded (28 Oct: "Finished · 0 of 2 done" over a cancelled run). */
export const ENDED: Record<string, string> = {
  succeeded: "Finished",
  completed: "Finished",
  failed: "Failed",
  cancelled: "Cancelled",
  blocked: "Blocked",
};

export const FINISHED = new Set(Object.keys(ENDED));

/** Interrupted Ledger runs cannot start a waiting stage or deliver its report. */
export const over = (run: Run) =>
  FINISHED.has(run.status) &&
  (run.status === "blocked" ||
    !run.father ||
    run.father.status === "blocked" ||
    (FINISHED.has(run.father.status) && (!run.father.threadId || run.father.reported)));

export const ended = (status: string): "running" | "finished" | "cancelled" | "failed" => {
  if (!FINISHED.has(status)) return "running";
  if (status === "blocked") return "failed";
  return status === "failed" || status === "cancelled" ? status : "finished";
};

/** `at`: when it was seen; a saved run reopened later has no time to show, like its other lines. */
export const stoppedLine = (
  status: string,
  error?: string | null,
  at?: number,
): { at?: number; text: string; tone: "fail" }[] =>
  status === "failed" || status === "cancelled" || status === "blocked"
    ? [
        {
          ...(at === undefined ? {} : { at }),
          text: `RUN ${status.toUpperCase()} · ${error || "no reason was recorded"}`,
          tone: "fail",
        },
      ]
    : [];

export const plainActivity = (value: string) => {
  const clean = value
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_#>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return (clean.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? clean).slice(0, 120);
};

export const currentActivity = (task: { progress?: { text?: string; title?: string; at?: number }[] }) => {
  const recent = [...(task.progress ?? [])].reverse().find(item => item.text?.trim() || item.title?.trim());
  if (!recent) return "";
  const text = recent.text || recent.title || "",
    sentences = text
      .match(/.*?[.!?](?=\s|$)|.+$/g)
      ?.map(sentence => sentence.trim())
      .filter(Boolean) ?? [text];
  const active =
    sentences.find(sentence => /\b(?:I am|I['’]m|we are|we['’]re)\b/i.test(sentence)) ?? sentences[0] ?? "";
  const plain = plainActivity(active).replace(/^(?:I am|I['’]m|we are|we['’]re)\s+/i, "");
  return plain ? plain.charAt(0).toUpperCase() + plain.slice(1) : "";
};

/** Polls can return the same run repeatedly. Keep React's state references when the visible data did not change. */
export const sameData = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

export const OFFLINE_WORKFLOW = "Reconnect to design or run workflows. Your draft stays editable.";

export function runFailure(detail: string) {
  // A refused Ledger launch already names the prerequisite or claim to check before another run.
  if (detail.startsWith("Ledger ")) return detail;
  if (/EACCES|EPERM|permission|write.*(?:refused|denied)|not writable/i.test(detail))
    return `Elpis could not write the run's files. Choose a project you can write to or allow the requested write, then run again. ${detail}`;
  return `${detail} Review this message and the agents' Info, then try Run graph again.`;
}
