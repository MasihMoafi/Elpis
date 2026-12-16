type Schedule = {
  rule: string;
  description: string;
  nextRunAt: number | null;
  status: "active" | "paused" | "ended";
};

export function scheduleSummary({ rule, description, nextRunAt, status }: Schedule): {
  cadence: string;
  next: string | null;
} {
  const summary = { cadence: description, next: null };
  if (status !== "active" || nextRunAt === null) return summary;

  // Format the actual occurrence in the rule's zone. DTSTART can be on a different day.
  const text = rule.trim();
  const start = /^DTSTART(?:;TZID=([^:\s;]+))?:/.exec(text);
  if (!start) return summary;
  const timeZone = start[1] ?? "UTC";
  const once = /(?:RRULE:|;)COUNT=1(?:;|\s|$)/.test(text);
  const cadence = once ? "Once" : description;
  try {
    const date = new Intl.DateTimeFormat("en-US", { timeZone, dateStyle: "medium" }).format(nextRunAt);
    const clock = new Intl.DateTimeFormat("en-US", { timeZone, timeStyle: "short", hourCycle: "h23" }).format(nextRunAt);
    const zone = ` (${timeZone})`;
    const time = cadence.endsWith(` at ${clock}${zone}`) ? "" : ` at ${clock}`;
    return { cadence, next: `Next ${date}${time}${cadence.endsWith(zone) ? "" : zone}` };
  } catch (error) {
    // A renderer without the saved time zone can still show the bridge's description.
    if (error instanceof RangeError) return summary;
    throw error;
  }
}
