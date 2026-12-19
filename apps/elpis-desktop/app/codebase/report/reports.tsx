import { CalendarDays } from "lucide-react";
import { useId, useMemo, useState, type ReactNode } from "react";
import type { CodebaseOverview, CodebaseReport } from "@/bridge/codebase.mts";
import { DatePicker } from "@/components/schedule-pickers";
import { Segmented, SettingsEmpty, SettingsGroup } from "@/components/settings/rows";
import { Button } from "@/components/ui/button";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ChangeTimeline } from "./change-timeline";

type ProjectReport = { report: CodebaseReport };
const fmt = (n: number) => n.toLocaleString("en-US");
const count = (n: number, name: string, plural = name + "s") => fmt(n) + " " + (n === 1 ? name : plural);
const space = (mb: number) => mb < 0 ? "Not measured" : mb >= 1000 ? (mb / 1000).toFixed(1) + " GB" : mb + " MB";
const bytes = (n: number) => n >= 1e6 ? space(n / 1e6) : n >= 1e3 ? fmt(Math.round(n / 1e3)) + " KB" : n + " B";

function Heading({ title, children }: { title: string; children?: ReactNode; }) {
  return <header className="report-heading">
    <div><h1>{title}</h1>{children && <p>{children}</p>}</div>
  </header>;
}

type Column = { name: string; kind?: "number" | "path" | "meter" };
const meterColumn = (name: string): Column => ({ name, kind: "meter" });
const numberColumn = (name: string): Column => ({ name, kind: "number" });
const pathColumn = (name: string): Column => ({ name, kind: "path" });

type Sort = { index: number; direction: "ascending" | "descending" };
function ReportTable({ headers, rows, label, sort, onSort }: {
  sort?: Sort; onSort?: (index: number) => void;
  headers: (string | Column)[]; rows: ReactNode[][]; label: string;
}) {
  const columns: Column[] = headers.map(header => typeof header === "string" ? { name: header } : header);
  return <table aria-label={label} className="report-table">
    <thead><tr>{columns.map(({ name, kind }, index) => {
      const current = sort?.index === index ? sort.direction : undefined;
      return <th scope="col" data-kind={kind} key={name} aria-label={onSort ? name : undefined} aria-sort={current}>
        {onSort ? <Button type="button" size="xs" variant="ghost" className="report-sort" aria-label={`Sort by ${name}`} onClick={() => onSort(index)}>
          {name}
        </Button> : name}
      </th>;
    })}</tr></thead>
    <tbody>{rows.map((row, i) => <tr key={i}>{columns.map(({ name, kind }, j) =>
      <td data-field={name} data-kind={kind} key={name}><div className="report-value">{row[j]}</div></td>)}</tr>)}</tbody>
  </table>;
}

// The exact number remains selectable and visible without hovering a narrow chart.
function Bar({ value, max, label }: { value: number; max: number; label?: string }) {
  return <span className="report-bar">
    <span aria-hidden="true"><i style={{ width: Math.min(100, 100 * value / Math.max(1, max)) + "%" }} /></span>
    <span>{label ?? fmt(value)}</span>
  </span>;
}

export function Code({ report }: { report: CodebaseReport | CodebaseOverview }) {
  const total = report.code.reduce((sum, item) => sum + item.v, 0), top = report.code[0];
  const share = top && total ? ` · ${Math.round(100 * top.v / total)}% is in ${top.k}` : "";
  return <>
    <Heading title={`${report.name} holds ${count(total, "line")} of code and data${share}`}>
      Tracked files in the working copy. Markdown, lock files, media and build output are excluded.
    </Heading>
    {"shallow" in report && report.shallow && <p>Only part of the Git history is available. Changes exclude the initial snapshot.</p>}
    {top && "churnLog" in report && (!report.shallow || report.churnLog.length > 0) && <ChangeTimeline report={report} />}
    {top ? <ReportTable label="Code by folder" headers={[pathColumn("Folder"), numberColumn("Files"), numberColumn("Lines")]}
      rows={report.code.map(item => [item.k, item.d.replace(/^1 files$/, "1 file"), <Bar key={item.k} value={item.v} max={top.v} />])} />
      : <SettingsEmpty title="No tracked code">Track a source file to see its size here.</SettingsEmpty>}
  </>;
}

export function Docs({ report }: { report: CodebaseOverview }) {
  const lines = report.docs.reduce((sum, row) => sum + row[2], 0);
  const files = report.docs.reduce((sum, row) => sum + row[1], 0);
  const largest = Math.max(0, ...report.docs.map(row => row[2]));
  return <>
    <Heading title={`${count(lines, "line")} of Markdown in ${count(files, "file")}`}>Tracked documents by folder.</Heading>
    {files ? <ReportTable label="Documents by folder" headers={[pathColumn("Folder"), numberColumn("Files"), numberColumn("Lines")]}
      rows={report.docs.map(([folder, n, size]) => [folder, fmt(n), <Bar key={folder} value={size} max={largest} />])} />
      : <SettingsEmpty title="No Markdown files">Track a Markdown file to include it here.</SettingsEmpty>}
  </>;
}

const day = (offset: number) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
const ranges = [["30 days", 30], ["3 months", 91], ["6 months", 182], ["All time", 0]] as const;

function validDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value && value <= day(0);
}

function DateField({ label, value, onChange }: { label: string; value: string; onChange: (date: string) => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const valid = validDay(value);
  return <div className="report-date">
    <label htmlFor={id}>{label}</label>
    <div>
      <Input id={id} placeholder="YYYY-MM-DD" aria-invalid={!valid} value={value}
        onChange={event => onChange(event.target.value)} />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={<Button variant="ghost" size="icon-sm" />} aria-label={label + " calendar"} title={label + " calendar"}>
          <CalendarDays aria-hidden="true" />
        </PopoverTrigger>
        <PopoverContent className="schedule-picker-panel" aria-label={label + " calendar"}>
          {open && <DatePicker value={valid ? value : day(0)} onPick={date => { onChange(date); setOpen(false); }} />}
        </PopoverContent>
      </Popover>
    </div>
  </div>;
}

function churn(report: CodebaseReport, from: string, to: string) {
  const sums = new Map<string, { size: number; lines: number; changes: number }>();
  for (const [date, edits] of report.churnLog) {
    if (date < from || date > to) continue;
    for (const [index, lines] of edits) {
      const file = report.churnFiles[index];
      if (!file) continue;
      const sum = sums.get(file[0]) ?? { size: file[1], lines: 0, changes: 0 };
      sum.lines += lines;
      sum.changes++;
      sums.set(file[0], sum);
    }
  }
  return sums;
}

export function Churn({ report }: ProjectReport) {
  const [customFrom, setFrom] = useState(day(29)), [to, setTo] = useState(day(0));
  const [preset, setPreset] = useState<number | null>(30);
  const from = preset === 0 ? report.churnLog.reduce((first, [date]) => date < first ? date : first, day(0)) : customFrom;
  const invalidDate = !validDay(from) || !validDay(to);
  const invalid = invalidDate || from > to;
  const [sort, setSort] = useState<Sort>({ index: 2, direction: "descending" });
  const [shown, setShown] = useState(25);
  const totals = useMemo(() => invalid ? [] : [...churn(report, from, to)], [invalid, report, from, to]);
  const rows = useMemo(() => {
    const value = (row: (typeof totals)[number][1]) => {
      if (sort.index === 1) return row.size;
      if (sort.index === 3) return row.changes;
      if (sort.index === 4) return row.lines / row.size;
      return row.lines;
    };
    return [...totals].sort(([fileA, a], [fileB, b]) => {
      const byName = fileA.localeCompare(fileB);
      const delta = sort.index === 0 ? byName : value(a) - value(b);
      return (sort.direction === "ascending" ? delta : -delta) || byName;
    });
  }, [totals, sort]);
  const over = totals.filter(([, row]) => row.lines >= 1.5 * row.size).length;
  function changeSort(index: number) {
    setSort(previous => ({
      index,
      direction: (previous.index === index ? previous.direction === "descending" : index === 0) ? "ascending" : "descending",
    }));
  }
  function pick(days: number) {
    setShown(25);
    if (days) setFrom(day(days - 1));
    setTo(day(0));
    setPreset(days);
  }
  const maximum = totals.reduce((max, [, row]) => Math.max(max, row.size, row.lines), 0);
  return <>
    <Heading title={!invalid && rows.length ? `Churn reached 1.5× file size in ${over} of ${count(rows.length, "file")}` : "Churn"}>
      {report.shallow && "Only part of the Git history is available. Changes exclude the initial snapshot. "}
      Size is the current line count. Churn counts lines added and deleted in the selected period. For a 100-line file, 120 additions and 30 deletions give 150 ÷ 100 = 1.5×.
    </Heading>
    <div className="range">
      <DateField label="From" value={from} onChange={date => { setPreset(null); setShown(25); setFrom(date); }} />
      <DateField label="To" value={to} onChange={date => { setFrom(from); setPreset(null); setShown(25); setTo(date); }} />
      <Segmented label="Dates" value={preset === null ? "" : String(preset)}
        options={ranges.map(([label, days]) => ({ label, value: String(days) }))} onChange={value => pick(Number(value))} />
    </div>
    {invalidDate ? <p role="alert">Use YYYY-MM-DD for both dates, up to today.</p> :
      invalid ? <p role="alert">Choose both dates with the start on or before the end.</p> :
      !rows.length ? <p role="status">{report.shallow ? "No changes in the available history for these dates." : "No changes in these dates."}</p> :
      <ReportTable label="Size today against churn" sort={sort} onSort={changeSort}
        headers={[pathColumn("File"), meterColumn("Size"), meterColumn("Churn"), numberColumn("Commits"), numberColumn("Churn ÷ size")]}
        rows={rows.slice(0, shown).map(([file, row]) => [file, <Bar key="size" value={row.size} max={maximum} />,
          <Bar key="churn" value={row.lines} max={maximum} />, fmt(row.changes), (row.lines / row.size).toFixed(1) + "×"])} />}
    {shown < rows.length && <Button variant="outline" type="button" className="justify-self-center"
      onClick={() => setShown(n => n + 25)}>Show {Math.min(25, rows.length - shown)} more · {fmt(rows.length - shown)} left</Button>}
  </>;
}

export function Worktrees({ report: { worktrees, git, name } }: ProjectReport) {
  const measured = worktrees.filter(row => row[1] >= 0);
  const total = measured.reduce((sum, row) => sum + row[1], 0);
  const maximum = Math.max(0, ...measured.map(row => row[1]));
  return <>
    <Heading title={`${name} · ${worktrees.length} ${worktrees.length === 1 ? "copy" : "copies"} · ${measured.length ? space(total) : "Size unknown"}`}>
      {count(git.branches, "local branch", "local branches")} · {count(git.stashes, "stashed change")}.{" "}
      {git.base ? "Outside counts commits absent from " + git.base + "." : "No saved default branch for comparison."}
    </Heading>
    {!!git.unavailable && <p role="status">{git.unavailable} unavailable checkouts excluded.</p>}
    <ReportTable label="All copies"
      headers={[pathColumn("Folder"), pathColumn("Branch"), "Last commit", numberColumn("Unsaved"), numberColumn("Ignored"), numberColumn("Outside"), numberColumn("Size")]}
      rows={worktrees.map(([folder, mb, branch, date, unsaved]) => {
        const info = git.checkouts.find(item => item.folder === folder);
        return [folder, branch, date, unsaved, info?.ignored ?? "Unknown", info?.outside ?? "Unknown",
          mb < 0 ? space(mb) : <Bar key={folder} value={mb} max={maximum} label={space(mb)} />];
      })} />
    <p>Disk use includes build output. Ignored entries may include local notes.</p>
    {!!git.merged?.length && <Disclosure><DisclosureSummary>Branches already included ({git.merged.length})</DisclosureSummary>
      {git.merged.map(ref => <div key={ref}>{ref}</div>)}</Disclosure>}
  </>;
}

function DesktopChecks({ report }: ProjectReport) {
  const { verification, verificationFailure, commit } = report;
  const failed = verificationFailure?.files;
  const title = failed?.length ? "Desktop checks failed" : verification ? "Desktop test results" : "Test outcome unknown";
  return <SettingsGroup title={title}>
    <p className="p-4 wrap-anywhere">{failed?.length
      ? `The test report at ${commit} records failures in ${failed.join(", ")}.`
      : verification
        ? `${count(verification.passed, "test")} passed in ${count(verification.files, "file")} at ${commit}. Local edits are outside this result.`
        : "No complete desktop test report matches this commit."}</p>
  </SettingsGroup>;
}

export function Review({ report }: ProjectReport) {
  const { review } = report;
  const edits = churn(report, day(29), day(0));
  const changes = (file: string) => edits.get(file)?.changes ?? 0;
  const items = [...(review?.items ?? [])].sort((a, b) => changes(b.file) - changes(a.file));
  return <>
    <Heading title={review?.previous ? `${review.introduced} new · ${review.resolved} cleared · ${review.remaining} still present` : "Code review"}>
      {review?.previous ? "Since " + review.previous.slice(0, 10) + ". " : "No comparable complete scan yet. "}
      {review && `${fmt(review.scanned)} files read · ${fmt(review.skipped)} skipped. `}Renames can clear a finding.
    </Heading>
    <DesktopChecks report={report} />
    {review && <SettingsGroup title={count(items.length, "review suggestion")} description="Working files, most edited first. Repeated blocks and function sizes are estimates.">
      {items.length > 0 ? <ReportTable label="Review suggestions"
        headers={[pathColumn("Location"), "Indicator", numberColumn("Count"), pathColumn("Function or match"), numberColumn("Commits in 30 days")]}
        rows={items.slice(0, 100).map(row => [row.file + ":" + row.line, row.kind, row.value, row.subject, changes(row.file)])} />
        : <p className="p-4">No suggestions from the scanned files.</p>}
    </SettingsGroup>}
    {items.length > 100 && <p>Showing the first 100 suggestions.</p>}
  </>;
}

// The original check names also identify entries in saved comparison reports.
const setupLabels = new Map([
  ["A formatter or linter is set up", "Formatter or linter settings"],
  ["Type checking is configured", "Type checker settings or typed language manifest"],
  ["A build or run command is written down", "Build script or project manifest"],
  ["Dependencies are locked", "Dependency lock file"],
  ["The language version is pinned", "Language version file"],
  ["Tests exist", "Test files"],
  ["A test command is written down", "Test script, test settings or language manifest"],
  ["Environment variables are documented", "Example environment file"],
  ["A reproducible dev environment", "Container or Nix configuration"],
  ["Automatic dependency updates", "Dependency update settings"],
]);

export function Readiness({ report }: ProjectReport) {
  const groups = report.pillars.map(([title, checks]) => ({ title, checks, met: checks.filter(c => c[1] === 1).length }));
  const mark = (v: number) => v ? "Met" : "Not met";
  return <>
    <Heading title={`${report.name} · Repository setup`}>
      These indicators come from tracked files and configuration. They do not establish how the app behaves or renders.
    </Heading>
    <DesktopChecks report={report} />
    {report.previous && <SettingsGroup title={(report.changed.length ? "Changed since the report of " : "No setup changes since ") + report.previous.slice(0, 10)}>
      {!!report.changed.length && <ReportTable label="Changes since the last report" headers={["Check", "Was", "Is now"]}
        rows={report.changed.map(c => [setupLabels.get(c.check) ?? c.check, mark(c.from), mark(c.to)])} />}
    </SettingsGroup>}
    <ReportTable label="Checks met per pillar" headers={["Area", numberColumn("Checks met")]} rows={groups.map(g => [
      g.title, <Bar key={g.title} value={g.met} max={g.checks.length} label={g.met + " of " + g.checks.length} />])} />
    {groups.map(g => <SettingsGroup key={g.title} title={g.title + " · " + g.met + " of " + g.checks.length}>
      <ReportTable label={g.title} headers={["Check", "Result", pathColumn("Evidence")]} rows={g.checks.map(([t, v, e]) => [setupLabels.get(t) ?? t, mark(v), e])} />
    </SettingsGroup>)}
  </>;
}

export function Duplicates({ report: { name, dups } }: ProjectReport) {
  const extra = dups.reduce((sum, item) => sum + item.bytes * (item.files.length - 1), 0);
  return <>
    <Heading title={dups.length ? `${bytes(extra)} in ${count(dups.length, "set")} of exact copies` : name + " has no exact copies"}>
      Tracked files in the Git index. Unstaged edits are excluded. {dups.length === 200 && "Showing the largest 200 sets."}
    </Heading>
    {!!dups.length && <ReportTable label="Identical files" headers={[pathColumn("Files"), "Kind", numberColumn("Copies"), numberColumn("Each")]}
      rows={dups.map(d => [d.files.map(file => <div key={file}>{file}</div>), d.kind, d.files.length, bytes(d.bytes)])} />}
  </>;
}
