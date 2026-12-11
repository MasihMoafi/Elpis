"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { BadgeCheck, Ban, Check, CircleDashed, CircleDot, LoaderCircle, Minus, RefreshCw, X } from "lucide-react";
import { SettingsNotice } from "@/components/settings/rows";
import { Button } from "@/components/ui/button";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { WorkflowMark } from "@/components/workflow-identity";
import { api, unreadable } from "@/lib/api";
import { errorText } from "@/lib/error-text.mts";
import { elapsed } from "@/lib/steps";
import { useWorkflowCatalog, type WorkflowIdentity, type WorkflowRun } from "@/lib/workflow-identity";
import type { TraceCheckpoint, TraceCheckpointState, TraceLane, TraceList, TraceRun } from "@/lib/workflow-traces";
import "./observability-traces.css";

const FINISHED = new Set(["succeeded", "completed", "failed", "cancelled", "stopped"]);
const activeRun = (run: TraceRun) => !FINISHED.has(run.status) || run.indicators.active > 0;
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const STATUS_TEXT: Record<string, string> = { succeeded: "Finished", completed: "Finished", failed: "Failed", cancelled: "Cancelled", stopped: "Stopped" };
const KIND_TEXT: Record<string, string> = { implement: "Writer", fix: "Fix", explore: "Explore", verify: "Check", join: "Join" };
const STEP_HELP: [string, string][] = [
  ["Brief", "what was asked"],
  ["Work", "what is happening"],
  ["Result", "what the worker claims"],
  ["Check", "what independent verification confirms"],
];
const statusText = (status: string) => STATUS_TEXT[status] ?? "Working";
const laneKind = (kind: string) => KIND_TEXT[kind] ?? kind;

function StepMark({ state }: { state: TraceCheckpointState }) {
  const Icon = {
    done: Check,
    claimed: CircleDot,
    verified: BadgeCheck,
    current: LoaderCircle,
    failed: X,
    blocked: Ban,
    waiting: CircleDashed,
    skipped: Minus,
  }[state];
  return (
    <span className="trace-step-mark" aria-hidden="true">
      <Icon size={16} strokeWidth={2.2} />
    </span>
  );
}

function Checkpoint({ point }: { point: TraceCheckpoint }) {
  return (
    <li className="trace-step" data-state={point.state}>
      <div className="trace-step-heading">
        <StepMark state={point.state} />
        <span className="trace-step-label">{point.label}</span>
      </div>
      <span className="trace-step-state">{point.state}</span>
      {point.state === "skipped" && point.summary && <span className="trace-step-note">{point.summary}</span>}
    </li>
  );
}

function LaneEvidence({ lane, onOpenTrajectory }: { lane: TraceLane; onOpenTrajectory: (threadId: string) => void }) {
  const points = lane.checkpoints.filter(point => point.summary || point.evidence.length);
  if (!points.length) return null;
  return (
    <Disclosure className="trace-evidence">
      <DisclosureSummary>Evidence</DisclosureSummary>
      <div className="trace-evidence-list">
        {points.map(point => (
          <section key={point.id} aria-label={`${point.label} evidence`}>
            <h4>{point.label}</h4>
            {point.summary && <p>{point.summary}</p>}
            {point.evidence.length > 0 && (
              <ul>
                {point.evidence.map((item, index) => (
                  <li key={`${item.kind}:${index}`}>
                    <span className="trace-evidence-kind">{item.label}</span>
                    {item.detail && <span className="trace-evidence-detail">{item.detail}</span>}
                    {item.path && <code>{item.path}</code>}
                    {item.threadId && (
                      <Button variant="ghost" size="xs" onClick={() => onOpenTrajectory(item.threadId!)}>
                        Open trajectory
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </Disclosure>
  );
}

function TraceLaneRow({
  lane,
  onOpenThread,
  onOpenTrajectory,
}: {
  lane: TraceLane;
  onOpenThread: (threadId: string) => void;
  onOpenTrajectory: (threadId: string) => void;
}) {
  return (
    <li className="trace-lane" data-status={lane.status}>
      <div className="trace-lane-main">
        <div className="trace-lane-title">
          <span className="trace-lane-dot" aria-hidden="true" />
          <strong>{lane.title}</strong>
        </div>
        <div className="trace-lane-meta">
          {[laneKind(lane.kind), lane.model].filter(Boolean).join(" · ")}
        </div>
        {lane.threadId && (
          <Button variant="ghost" size="xs" onClick={() => onOpenThread(lane.threadId!)}>
            Open chat
          </Button>
        )}
      </div>
      <ol className="trace-steps" style={{ "--trace-count": lane.checkpoints.length } as CSSProperties}>
        {lane.checkpoints.map(point => (
          <Checkpoint key={point.id} point={point} />
        ))}
      </ol>
      <div className="trace-lane-foot">
        {lane.current && <p className="trace-current">Now: {lane.current}</p>}
        {lane.repairCount > 0 && (
          <p className="trace-repair">Repair: {lane.repairSummary ?? "the check sent this work back once"}</p>
        )}
        {lane.status === "failed" && lane.failureReason && <p className="trace-lane-failure">{lane.failureReason}</p>}
        <LaneEvidence lane={lane} onOpenTrajectory={onOpenTrajectory} />
      </div>
    </li>
  );
}

function TraceRunCard({
  run,
  identity,
  generatedAt,
  onOpenThread,
  onOpenTrajectory,
}: {
  run: TraceRun;
  identity: WorkflowIdentity | undefined;
  generatedAt: number | undefined;
  onOpenThread: (threadId: string) => void;
  onOpenTrajectory: (threadId: string) => void;
}) {
  const duration =
    run.startedAt !== undefined ? elapsed((run.endedAt ?? generatedAt ?? Date.now()) - run.startedAt) : null;
  const state = run.failure || run.indicators.failed ? "failed" : activeRun(run) ? "working" : run.status === "succeeded" || run.status === "completed" ? "done" : "ended";
  const failureAction = run.failure?.action;
  const openFolder = typeof window === "undefined" ? undefined : window.elpisDesktop?.openFolder;
  return (
    <li className="trace-run" data-state={state}>
      <div className="trace-run-head">
        <div className="trace-run-title">
          {identity && <WorkflowMark identity={identity} decorative />}
          <strong>{identity?.name ?? run.name}</strong>
          <span>{[statusText(run.status), duration].filter(Boolean).join(" · ")}</span>
        </div>
        <div className="trace-run-metrics" aria-label="Trace indicators">
          <span>{run.indicators.done} of {run.indicators.lanes} lanes done</span>
          <span>{run.indicators.verified} of {run.indicators.checkable} checked</span>
          {run.indicators.repairs > 0 && <span>{plural(run.indicators.repairs, "repair")}</span>}
        </div>
      </div>
      {run.goal && <p className="trace-goal">{run.goal}</p>}
      {run.failure && (
        <div className="trace-failure" role="alert">
          <strong>
            Failed at {run.failure.checkpoint ?? "the run"}
            {run.failure.laneTitle ? ` · ${run.failure.laneTitle}` : ""}
          </strong>
          <p>{run.failure.reason}</p>
          {failureAction && (failureAction.threadId || (failureAction.folder && openFolder)) && (
            <Button
              variant="destructive"
              size="xs"
              onClick={() => {
                if (failureAction.threadId) onOpenThread(failureAction.threadId);
                else if (failureAction.folder) void openFolder?.(failureAction.folder);
              }}
            >
              {failureAction.label}
            </Button>
          )}
        </div>
      )}
      <ol className="trace-lanes">
        {run.lanes.map(lane => (
          <TraceLaneRow key={lane.id} lane={lane} onOpenThread={onOpenThread} onOpenTrajectory={onOpenTrajectory} />
        ))}
      </ol>
      {run.latestDecision && (
        <p className="trace-decision">
          <strong>Mother</strong>
          <span>{run.latestDecision.summary}</span>
        </p>
      )}
    </li>
  );
}

/** The management projection Grove asks for: a few output checkpoints and paired indicators, with the forensic
 * trajectory one step below. The bridge owns the data projection; this view owns only reading, refresh and drill-down. */
export function ObservabilityTraces({
  onOpenThread,
  onOpenTrajectory,
}: {
  onOpenThread: (threadId: string) => void;
  onOpenTrajectory: (threadId: string) => void;
}) {
  const [runs, setRuns] = useState<TraceRun[]>([]);
  const [generatedAt, setGeneratedAt] = useState<number>();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const request = useRef(0);
  const load = useCallback(async () => {
    const ticket = ++request.current;
    setRefreshing(true);
    try {
      const result = await api<TraceList>("/traces");
      if (!Array.isArray(result.data)) throw unreadable("workflow traces");
      if (request.current !== ticket) return;
      setRuns(result.data);
      setGeneratedAt(typeof result.generatedAt === "number" ? result.generatedAt : undefined);
      setError("");
    } catch (cause) {
      if (request.current === ticket) setError(errorText(cause, "Could not read workflow traces"));
    } finally {
      if (request.current === ticket) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const changed = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void load(), 250);
    };
    window.addEventListener("elpis:workflow-history", changed);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("elpis:workflow-history", changed);
    };
  }, [load]);
  useEffect(() => {
    if (!runs.some(activeRun)) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 4_000);
    return () => clearInterval(timer);
  }, [runs, load]);
  const identityRuns = useMemo<WorkflowRun[]>(
    () =>
      runs.flatMap(run =>
        run.rootThreadId
          ? [
              {
                id: run.id,
                rootThreadId: run.rootThreadId,
                chatHosted: run.origin === "work-graph",
                name: run.name,
                status: run.status,
                ...(run.startedAt !== undefined ? { startedAt: run.startedAt } : {}),
              },
            ]
          : [],
      ),
    [runs],
  );
  const catalog = useWorkflowCatalog(true, identityRuns);
  const working = runs.filter(activeRun).length;
  const attention = runs.filter(run => run.failure || run.lanes.some(lane => lane.status === "failed" || lane.status === "blocked")).length;
  return (
    <section className="traces" aria-label="Workflow traces">
      <div className="traces-toolbar">
        <div className="traces-heading">
          <div className="traces-summary" role="status">
            <span>{working} working</span>
            <span data-attention={attention > 0 || undefined}>{attention} need you</span>
          </div>
          <dl className="traces-step-help">
            {STEP_HELP.map(([step, help]) => (
              <div key={step}>
                <dt>{step}</dt>
                <dd>{help}</dd>
              </div>
            ))}
          </dl>
        </div>
        <Button variant="ghost" size="sm" disabled={refreshing} onClick={() => void load()}>
          <RefreshCw />
          {error ? "Retry traces" : "Refresh traces"}
        </Button>
      </div>
      {error && (
        <SettingsNotice tone="alert">{error}</SettingsNotice>
      )}
      {loading ? (
        <p className="traces-loading" role="status">Reading workflow traces…</p>
      ) : runs.length === 0 && !error ? (
        <SettingsNotice>No workflow traces yet. Run a Workflows team or agent graph; its roadmap appears here.</SettingsNotice>
      ) : (
        <ol className="trace-runs">
          {runs.map(run => (
            <TraceRunCard
              key={run.id}
              run={run}
              identity={catalog.identities[run.id]}
              generatedAt={generatedAt}
              onOpenThread={onOpenThread}
              onOpenTrajectory={onOpenTrajectory}
            />
          ))}
        </ol>
      )}
    </section>
  );
}
