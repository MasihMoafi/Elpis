"use client";

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Segmented, SettingsNotice } from "@/components/settings/rows";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import type { UsageDay } from "@/bridge/response-usage.mts";

type Report = { days: UsageDay[] | null };
type Counts = Pick<UsageDay, "cached" | "fresh" | "output" | "requests">;
const zero = (): Counts => ({ cached: 0, fresh: 0, output: 0, requests: 0 });
const total = (row: Counts) => row.cached + row.fresh + row.output;
const parts = [
  ["cached", "Cached input", "var(--primary)"],
  ["fresh", "Uncached input", "var(--annotation-blue)"],
  ["output", "Output", "var(--foreground)"],
] as const;

function add(to: Counts, from: Counts) {
  for (const [key] of parts) to[key] += from[key];
  to.requests += from.requests;
}

function Bars({ row, maximum }: { row: Counts; maximum: number }) {
  return (
    <svg aria-hidden="true" className="h-3 w-full bg-muted" viewBox={`0 0 ${maximum || 1} 1`} preserveAspectRatio="none">
      {parts.map(([key, , fill], index) => (
        <rect key={key} x={parts.slice(0, index).reduce((sum, [k]) => sum + row[k], 0)}
          width={row[key]} height={1} fill={fill} />
      ))}
    </svg>
  );
}

function Charts({ days }: { days: UsageDay[] }) {
  const [period, setPeriod] = useState<"7" | "30" | "all">("7");
  const [scope, setScope] = useState<"all" | "main" | "agents">("all");
  const cutoff = new Date();
  if (period !== "all") cutoff.setDate(cutoff.getDate() - Number(period) + 1);
  const firstDay = cutoff.setHours(0, 0, 0, 0);
  const overall = zero();
  const daily = new Map<string, Counts>();
  for (const row of days) {
    if (period !== "all" && new Date(row.day + "T00:00:00").getTime() < firstDay) continue;
    if (scope !== "all" && Boolean(row.agent) !== (scope === "agents")) continue;
    const day = daily.get(row.day) ?? zero();
    add(day, row);
    daily.set(row.day, day);
    add(overall, row);
  }
  const peak = Math.max(0, ...Array.from(daily.values(), total));
  return (
    <>
      <div className="flex flex-wrap justify-between gap-2">
        <Segmented label="Time range" value={period} onChange={setPeriod}
          options={[{ value: "7", label: "7 days" }, { value: "30", label: "30 days" }, { value: "all", label: "All time" }]} />
        <Segmented label="Session type" value={scope} onChange={setScope}
          options={[{ value: "all", label: "All" }, { value: "main", label: "Main" }, { value: "agents", label: "Subagents" }]} />
      </div>
      {!daily.size ? <SettingsNotice>No recorded responses in this selection.</SettingsNotice> : (
        <>
          <div className="flex flex-wrap items-baseline gap-2" aria-live="polite">
            <strong className="text-[length:var(--text-title)]">{total(overall).toLocaleString()}</strong>
            <span>tokens across {overall.requests.toLocaleString()} {overall.requests === 1 ? "response" : "responses"}</span>
          </div>
          <div className="flex flex-col gap-3">
            <Bars row={overall} maximum={total(overall)} />
            <dl className="flex flex-wrap gap-4">
              {parts.map(([key, label, fill]) => (
                <div key={key} className="grow">
                  <dt className="flex items-center gap-2 text-muted-foreground">
                    <svg aria-hidden="true" width="10" height="10"><rect width="10" height="10" fill={fill} /></svg>
                    {label}
                  </dt>
                  <dd>{overall[key].toLocaleString()}</dd>
                </div>
              ))}
            </dl>
          </div>
          <div className="settings-group-heading"><h3>Daily usage</h3></div>
          <dl className="flex flex-col gap-3">
            {Array.from(daily, ([date, row]) => (
              <div key={date} className="flex flex-wrap items-center gap-2">
                <dt className="w-28">{new Date(date + "T00:00:00").toLocaleDateString(undefined, { dateStyle: "medium" })}</dt>
                <dd className="flex min-w-32 flex-1 items-center gap-3">
                  <Bars row={row} maximum={peak} />
                  <span className="min-w-24 text-right">{total(row).toLocaleString()}</span>
                  <span className="sr-only">{parts.map(([k, label]) => label + " " + row[k].toLocaleString()).join(", ")}</span>
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
      <p className="text-xs text-muted-foreground">
        Recorded locally from the first supported response. Counts survive chat deletion. Private temporary sessions and earlier history are excluded.
      </p>
    </>
  );
}

export function ResponseUsage() {
  const [report, setReport] = useState<Report>();
  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    let live = true;
    api<Report>("/response-usage").then(value => {
      if (live) { setReport(value); setStatus("ready"); }
    }, () => { if (live) setStatus("error"); });
    return () => { live = false; };
  }, [revision]);
  return (
    <section className="page-scroll text-sm tabular-nums" aria-label="Token usage">
      <div className="mx-auto flex w-full max-w-[var(--page-content-width)] flex-col gap-4">
        <div className="settings-group-heading">
          <h2>Token usage</h2>
          <Button variant="ghost" size="sm" disabled={status === "loading"}
            onClick={() => { setStatus("loading"); setRevision(v => v + 1); }}>
            <RefreshCw /> Refresh
          </Button>
        </div>
        {status === "loading" && !report && <SettingsNotice>Loading usage…</SettingsNotice>}
        {status === "error" && <SettingsNotice>Could not refresh usage. Try again.</SettingsNotice>}
        {report?.days === null && <SettingsNotice>This engine has no usage records yet. Check for an engine update.</SettingsNotice>}
        {report?.days && <Charts days={report.days} />}
      </div>
    </section>
  );
}
