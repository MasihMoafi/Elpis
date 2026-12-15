export type ScheduleTarget = "reuse" | "new" | "telegram" | "matilda";
export const DEFAULT_SCHEDULE_TARGET: ScheduleTarget = "new";

export type ScheduledRun = {
  at: number;
  scheduledFor: number | null;
  threadId: string | null;
  error: string | null;
  // Older history did not snapshot the destination or name. Never infer a past result from today's settings.
  title?: string;
  target?: ScheduleTarget;
  turnId?: string;
  result?: "completed" | "failed" | "interrupted";
};
