type Schedule = {
  rule: string;
  description: string;
  nextRunAt: number | null;
  status: "active" | "paused" | "ended";
};

export function scheduleSummary({ rule, description, nextRunAt, status }: Schedule): {
  cadence: string;
  next: string | null;
  zone: string | null;
} {
  const fallback = { cadence: description, next: null, zone: null };
  const text = rule.trim();
  const start = /^DTSTART(?:;TZID=([^:\s;]+))?:/.exec(text);
  if (!start) return fallback;

  const zone = start[1] ?? "UTC";
  const suffix = ` (${zone})`;
  const cadence = description.endsWith(suffix) ? description.slice(0, -suffix.length) : description;
  try {
    const calendar = new Intl.DateTimeFormat("en-US", { timeZone: zone, dateStyle: "medium" });
    if (status !== "active" || nextRunAt === null) return { cadence, next: null, zone };

    // The occurrence can fall on a different day from DTSTART, even for one run.
    const clock = new Intl.DateTimeFormat("en-US", {
      timeZone: zone, hourCycle: "h23", timeStyle: nextRunAt % 60_000 ? "medium" : "short",
    }).format(nextRunAt);
    const next = `${calendar.format(nextRunAt)} at ${clock}`;
    const once = /(?:RRULE:|;)COUNT=1(?:;|\s|$)/.test(text);
    const time = ` at ${clock}`;
    const repeat = cadence.endsWith(time) ? cadence.slice(0, -time.length) : cadence;
    return { cadence: once ? "Once" : repeat, next, zone };
  } catch (error) {
    // A renderer without the saved time zone can still show the bridge's description.
    if (error instanceof RangeError) return fallback;
    throw error;
  }
}
