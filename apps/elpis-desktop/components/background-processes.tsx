"use client";

import { TriangleAlert } from "lucide-react";
import { TerminalIcon } from "@/components/elpis-icons";
import { useEffect, useRef, useState } from "react";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { Button } from "@/components/ui/button";
import { api, type Entry } from "@/lib/api";
import { listBackgroundProcesses, processView, type BackgroundProcess } from "@/lib/background-processes.mts";

/** The runtime, not the turn's transcript, decides whether a terminal is still running. */
export function BackgroundProcesses({ threadId, active, entries }: { threadId: string; active: boolean; entries: Entry[] }) {
  const [state, setState] = useState<{ jobs: BackgroundProcess[]; unavailable: boolean }>({ jobs: [], unavailable: false });
  const [open, setOpen] = useState(false);
  const [retry, setRetry] = useState(0);
  const hadJobs = useRef(false);
  // Refresh even when one command finishes while another is still pending. Only the runtime confirms exits.
  const pending = entries.reduce((count, { item }) =>
    item.type === "commandExecution" && item.status === "inProgress" ? count + 1 : count, 0);
  useEffect(() => {
    let disposed = false, failures = 0, timer: ReturnType<typeof setTimeout> | undefined;
    const abort = new AbortController();
    const schedule = (delay: number) => {
      if (document.visibilityState === "visible") timer = setTimeout(() => { void refresh(); }, delay);
    };
    const visible = () => {
      if (document.visibilityState === "visible") setRetry(value => value + 1);
    };
    document.addEventListener("visibilitychange", visible);
    async function refresh() {
      try {
        const jobs = await listBackgroundProcesses(cursor => api<unknown>(
          `/threads/${encodeURIComponent(threadId)}/background-processes${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
          undefined, abort.signal,
        ));
        if (disposed) return;
        failures = 0;
        hadJobs.current = jobs.length > 0;
        if (!jobs.length) setOpen(false);
        setState({ jobs, unavailable: false });
        if (active || jobs.length) schedule(5000);
      } catch {
        if (disposed) return;
        setState(previous => ({ ...previous, unavailable: true }));
        if (active || hadJobs.current || pending) schedule(Math.min(60000, 5000 * 2 ** failures++));
      }
    }
    void refresh();
    return () => { disposed = true; abort.abort(); clearTimeout(timer); document.removeEventListener("visibilitychange", visible); };
  }, [threadId, active, pending, retry]);
  if (!state.jobs.length && !(state.unavailable && pending)) return null;
  const jobs = processView(state.jobs, entries);
  const label = state.unavailable ? "Background process status unavailable"
    : `${jobs.length} background ${jobs.length === 1 ? "process" : "processes"} running`;
  const compact = active && !open;
  return (
    <Disclosure className="activity-group background-processes"
      onToggle={event => { if (event.target === event.currentTarget) setOpen(event.currentTarget.open); }}>
      <DisclosureSummary aria-label={label} title={compact ? label : undefined}>
        {!compact ? label : state.unavailable ? <TriangleAlert size={16} aria-hidden="true" /> : (
          <><TerminalIcon />{jobs.length > 99 ? "99+" : jobs.length}</>
        )}
      </DisclosureSummary>
      {open && <div className="activity-group-body max-h-48 overflow-auto">
        {!jobs.length && <p>Elpis could not check the background processes for this chat.</p>}
        {state.unavailable && <Button variant="ghost" onClick={() => setRetry(value => value + 1)}>Retry</Button>}
        {jobs.map(job => (
          <div key={job.processId} className="mb-2">
            <pre className="whitespace-pre-wrap break-all"><code>{job.command}</code></pre>
            {job.output && <pre className="whitespace-pre-wrap break-all">{job.output}</pre>}
          </div>
        ))}
      </div>}
    </Disclosure>
  );
}
