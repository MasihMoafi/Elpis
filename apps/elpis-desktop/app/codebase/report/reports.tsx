import { useState, type ReactNode } from "react";
import type { CodebaseReport } from "@/bridge/codebase.mts";
import { SettingsEmpty, SettingsGroup } from "@/components/settings/rows";
import { Button } from "@/components/ui/button";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { Input } from "@/components/ui/input";

export type ProjectReport = { report: CodebaseReport };
const fmt = (n: number) => n.toLocaleString("en-US");
const count = (n: number, name: string, plural = name + "s") => fmt(n) + " " + (n === 1 ? name : plural);
const space = (mb: number) => mb < 0 ? "Not measured" : mb >= 1000 ? (mb / 1000).toFixed(1) + " GB" : mb + " MB";
const bytes = (n: number) => n >= 1e6 ? space(n / 1e6) : n >= 1e3 ? fmt(Math.round(n / 1e3)) + " KB" : n + " B";

export function Heading({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <header className="report-heading">
    <div><h1>{title}</h1>{children && <p>{children}</p>}</div>
    {action}
  </header>;
}

export function ReportTable({ headers, rows, label }: { headers: string[]; rows: ReactNode[][]; label: string }) {
  return <table aria-label={label} className="report-table">
    <thead><tr>{headers.map(name => <th scope="col" key={name}>{name}</th>)}</tr></thead>
    <tbody>{rows.map((row, i) => <tr key={i}>{row.map((cell, j) =>
      <td data-field={headers[j]} key={headers[j]}>{cell}</td>)}</tr>)}</tbody>
  </table>;
}

// The exact number remains selectable and visible without hovering a narrow chart.
function Bar({ value, max, label }: { value: number; max: number; label?: string }) {
  return <span className="report-bar">
    <span aria-hidden="true"><i style={{ width: Math.min(100, 100 * value / Math.max(1, max)) + "%" }} /></span>
    <span>{label ?? fmt(value)}</span>
  </span>;
}

export function Code({ report }: ProjectReport) {
  const total = report.code.reduce((sum, item) => sum + item.v, 0), top = report.code[0];
  const share = top && total ? `; ${Math.round(100 * top.v / total)}% is in ${top.k}` : "";
  return <>
    <Heading title={`${report.name} holds ${count(total, "line")} of code and data${share}`}>
      Tracked files in the working copy. Markdown, lock files, media and build output are excluded.
    </Heading>
    {top ? <ReportTable label="Code by folder" headers={["Folder", "Files", "Lines"]}
      rows={report.code.map(item => [item.k, item.d.replace(/^1 files$/, "1 file"), <Bar key={item.k} value={item.v} max={top.v} />])} />
      : <SettingsEmpty title="No tracked code">Track a source file to see its size here.</SettingsEmpty>}
  </>;
}

export function Docs({ report }: ProjectReport) {
  const lines = report.docs.reduce((sum, row) => sum + row[2], 0);
  const files = report.docs.reduce((sum, row) => sum + row[1], 0);
  const largest = Math.max(0, ...report.docs.map(row => row[2]));
  return <>
    <Heading title={`${count(lines, "line")} of Markdown in ${count(files, "file")}`}>Tracked documents by folder.</Heading>
    {files ? <ReportTable label="Documents by folder" headers={["Folder", "Files", "Lines"]}
      rows={report.docs.map(([folder, n, size]) => [folder, fmt(n), <Bar key={folder} value={size} max={largest} />])} />
      : <SettingsEmpty title="No Markdown files">Track a Markdown file to include it here.</SettingsEmpty>}
  </>;
}

const day = (offset: number) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
const ranges = [["30 days", 30], ["3 months", 91], ["6 months", 182], ["All time", 0]] as const;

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
  const [from, setFrom] = useState(day(29)), [to, setTo] = useState(day(0));
  const [preset, setPreset] = useState<number | null>(30);
  const invalid = !from || !to || from > to;
  const rows = [...churn(report, from, to)].sort((a, b) => b[1].lines - a[1].lines).slice(0, 12);
  const over = rows.filter(([, row]) => row.lines >= 1.5 * row.size).length;
  function pick(days: number) {
    setFrom(days ? day(days - 1) : report.churnLog.reduce((first, [date]) => date < first ? date : first, day(0)));
    setTo(day(0));
    setPreset(days);
  }
  const maximum = Math.max(0, ...rows.flatMap(([, row]) => [row.size, row.lines]));
  return <>
    <Heading title={!invalid && rows.length ? `${over} of the ${rows.length} most changed files reached 1.5× their size` : "Churn"}>
      Churn counts lines added and removed. Compare it with each file’s size today.
    </Heading>
    <div className="range">
      <label>From <Input type="date" value={from} max={day(0)} onChange={e => { setPreset(null); setFrom(e.target.value); }} /></label>
      <label>To <Input type="date" value={to} max={day(0)} onChange={e => { setPreset(null); setTo(e.target.value); }} /></label>
      <div className="toggle" role="group" aria-label="Dates">{ranges.map(([name, days]) =>
        <Button key={days} size="sm" variant="ghost" aria-pressed={preset === days} onClick={() => pick(days)}>{name}</Button>)}</div>
    </div>
    {invalid ? <p role="alert">Choose both dates with the start on or before the end.</p> :
      !rows.length ? <p role="status">No changes in these dates.</p> :
      <ReportTable label="Size today against churn" headers={["File", "Size", "Churn", "Changes", "Times over"]}
        rows={rows.map(([file, row]) => [file, <Bar key="size" value={row.size} max={maximum} />,
          <Bar key="churn" value={row.lines} max={maximum} />, fmt(row.changes), (row.lines / row.size).toFixed(1) + "×"])} />}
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
    <ReportTable label="All copies" headers={["Folder", "Branch", "Last commit", "Unsaved", "Ignored", "Outside", "Size"]}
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

export function Review({ report }: ProjectReport) {
  const { review, verification } = report;
  const edits = churn(report, day(29), day(0));
  const changes = (file: string) => edits.get(file)?.changes ?? 0;
  const items = [...(review?.items ?? [])].sort((a, b) => changes(b.file) - changes(a.file));
  return <>
    <Heading title={review?.previous ? `${review.introduced} new · ${review.resolved} cleared · ${review.remaining} still present` : "Code review"}>
      {review?.previous ? "Since " + review.previous.slice(0, 10) + ". " : "No comparable complete scan yet. "}
      {review && `${fmt(review.scanned)} files read · ${fmt(review.skipped)} skipped. `}Renames can clear a finding.
    </Heading>
    <SettingsGroup title={verification ? "Desktop checks" : "Test outcome unknown"}>
      <p className="p-4">{verification
        ? `${fmt(verification.passed)} checks passed in ${verification.files} files at ${report.commit}. Local edits are outside this result.`
        : "No matching desktop test receipt for this commit."}</p>
    </SettingsGroup>
    {review && <SettingsGroup title={count(items.length, "review suggestion")} description="Working files, most edited first. Repeated blocks and function sizes are estimates.">
      {items.length > 0 ? <ReportTable label="Review suggestions" headers={["Location", "Indicator", "Count", "Function or match", "Commits in 30 days"]}
        rows={items.slice(0, 100).map(row => [row.file + ":" + row.line, row.kind, row.value, row.subject, changes(row.file)])} />
        : <p className="p-4">No suggestions from the scanned files.</p>}
    </SettingsGroup>}
    {items.length > 100 && <p>Showing the first 100 suggestions.</p>}
  </>;
}

export function Readiness({ report }: ProjectReport) {
  const groups = report.pillars.map(([title, checks]) => ({ title, checks, met: checks.filter(c => c[1] === 1).length }));
  const total = groups.reduce((sum, g) => sum + g.checks.length, 0);
  const met = groups.reduce((sum, g) => sum + g.met, 0);
  const weak = groups.filter(g => g.met < g.checks.length).sort((a, b) => a.met / a.checks.length - b.met / b.checks.length)
    .slice(0, 2).map(group => group.title.toLowerCase());
  const weakest = weak.length ? "; " + weak.join(" and ") + (weak.length === 1 ? " is" : " are") + " weakest" : "";
  const mark = (v: number) => <span className={v ? "text-success" : "text-destructive"}>{v ? "Met" : "Not met"}</span>;
  return <>
    <Heading title={`${report.name} meets ${met} of ${total} readiness checks${weakest}`}>These checks cover project setup. See Code review for test results.</Heading>
    {report.previous && <SettingsGroup title={(report.changed.length ? "Changed since the report of " : "No readiness answers changed since ") + report.previous.slice(0, 10)}>
      {!!report.changed.length && <ReportTable label="Changes since the last report" headers={["Check", "Was", "Is now"]}
        rows={report.changed.map(c => [c.check, mark(c.from), mark(c.to)])} />}
    </SettingsGroup>}
    <ReportTable label="Checks met per pillar" headers={["Area", "Checks met"]} rows={groups.map(g => [
      g.title, <Bar key={g.title} value={g.met} max={g.checks.length} label={g.met + " of " + g.checks.length} />])} />
    {groups.map(g => <SettingsGroup key={g.title} title={g.title + " · " + g.met + " of " + g.checks.length}>
      <ReportTable label={g.title} headers={["Check", "Result", "Evidence"]} rows={g.checks.map(([t, v, e]) => [t, mark(v), e])} />
    </SettingsGroup>)}
  </>;
}

export function Duplicates({ report: { name, dups } }: ProjectReport) {
  const extra = dups.reduce((sum, item) => sum + item.bytes * (item.files.length - 1), 0);
  return <>
    <Heading title={dups.length ? `${bytes(extra)} in ${count(dups.length, "set")} of exact copies` : name + " has no exact copies"}>
      Tracked files in the Git index. Unstaged edits are excluded. {dups.length === 200 && "Showing the largest 200 sets."}
    </Heading>
    {!!dups.length && <ReportTable label="Identical files" headers={["Files", "Kind", "Copies", "Each"]}
      rows={dups.map(d => [d.files.map(file => <div key={file}>{file}</div>), d.kind, d.files.length, bytes(d.bytes)])} />}
  </>;
}
