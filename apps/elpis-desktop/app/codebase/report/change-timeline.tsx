import { useMemo, useState } from "react";
import type { CodebaseReport } from "@/bridge/codebase.mts";
import { Button } from "@/components/ui/button";

const DAY = 86_400_000;
const fmt = (n: number) => n.toLocaleString("en-US");
const label = (n: number) => new Date(n).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

// Count only the same surviving paths and line edits as the Churn page.
// Each column is one author date. No repository reads on the rendering thread.
function timeline(report: CodebaseReport, end: number) {
  const start = end - 55 * DAY;
  const weeks = Array.from({ length: 8 }, (_, i) => ({
    from: start + i * 7 * DAY, days: Array<number>(7).fill(0), total: 0,
    files: new Map<number, { lines: number; commits: number }>(),
  }));
  let peak = 0, busiest = 0;
  for (const [date, edits] of report.churnLog) {
    const offset = (Date.parse(date) - start) / DAY;
    if (!Number.isInteger(offset) || offset < 0 || offset >= 56) continue;
    const i = Math.floor(offset / 7), week = weeks[i]!, day = offset % 7;
    for (const [file, lines] of edits) {
      if (!report.churnFiles[file] || lines <= 0) continue;
      week.total += lines;
      // The analyzer produces one log entry per commit, even for the same author date.
      const current = week.files.get(file) ?? { lines: 0, commits: 0 };
      current.lines += lines;
      current.commits++;
      week.files.set(file, current);
      week.days[day] = week.days[day]! + lines;
    }
    peak = Math.max(peak, week.days[day]!);
  }
  weeks.forEach((week, i) => { if (week.total >= weeks[busiest]!.total) busiest = i; });
  return { weeks, busiest, peak };
}

export function ChangeTimeline({ report }: { report: CodebaseReport }) {
  const end = Math.floor(Date.now() / DAY) * DAY;
  const { weeks, busiest, peak } = useMemo(() => timeline(report, end), [report, end]);
  const [picked, pick] = useState<number | null>(null);
  const selected = picked ?? busiest, week = weeks[selected]!;
  if (!peak) return <p>No recorded source edits in the past eight weeks.</p>;
  const leaders = [...week.files].sort((a, b) => b[1].lines - a[1].lines).slice(0, 3);
  const range = (from: number) => label(from) + " – " + label(from + 6 * DAY);
  return <section className="source-activity" aria-label="Source changes by week">
    <div className="source-head">
      <div><h2>Where changes concentrate</h2><p>Lines added and removed in current source files · one bar per day</p></div>
      <Button variant="outline" size="content" onClick={() => pick(busiest)}>Peak week · {range(weeks[busiest]!.from)}</Button>
    </div>
    <div className="source-weeks">
      {weeks.map(({ from, total, days }, i) => (
        <Button key={from} variant="surface" aria-pressed={i === selected} onClick={() => pick(i)}
          title={range(from) + " · " + fmt(total) + " lines changed"}
          aria-label={range(from) + " · " + fmt(total) + " lines changed"}>
          <span className="source-days" aria-hidden="true">
            {days.map((n, d) => <i key={d} title={label(from + d * DAY) + " · " + fmt(n)}
              data-empty={n === 0 || undefined} style={{ height: Math.max(n ? 3 : 1, n / peak * 100) + "%" }} />)}
          </span>
          <span>{label(from)}</span>
        </Button>
      ))}
    </div>
    <div aria-live="polite">
      <div className="source-readout"><strong>{range(week.from)}</strong>
        <span>{fmt(week.total)} lines changed · {fmt(week.files.size)} {week.files.size === 1 ? "file" : "files"}</span>
      </div>
      {!!leaders.length && <div className="source-leader source-labels">
        <span>Top files</span><span className="source-bar-label">Week share</span>
        <span>Lines</span><span>Commits</span><span>× size</span>
      </div>}
      {leaders.map(([index, { lines, commits }]) => {
        const [file, size] = report.churnFiles[index]!;
        return <div key={file} className="source-leader">
          <span dir="ltr" title={file}>{file}</span>
          <span className="source-share" title={Math.round(100 * lines / week.total) + "% of this week"}>
            <i style={{ width: (100 * lines / week.total) + "%" }} />
          </span>
          <strong data-field="Lines">{fmt(lines)}</strong>
          <span data-field="Commits">{fmt(commits)}</span>
          <span data-field="× size" title={fmt(size) + " lines in the current file"}>{size ? (lines / size).toFixed(1) + "×" : "—"}</span>
        </div>;
      })}
      <p>{leaders.length ? "Size is measured today. Repeated edits count each time. A moved file can appear as new." : "No recorded edits in this week."}</p>
    </div>
  </section>;
}
