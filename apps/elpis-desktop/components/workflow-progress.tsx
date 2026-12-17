"use client";

import { motherChatId } from "@/lib/workflow-identity";
import { owner, workflowCompletion } from "@/lib/roadmap";
import { runCard } from "@/lib/run-card";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AgentIdentity, agentColourSlots } from "@/components/agent-identity";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { Button } from "@/components/ui/button";
import { api, title, type Entry, type Thread } from "@/lib/api";
import { agentParentId } from "@/lib/agent-runs.mts";
import { prioritizeChats } from "@/lib/chat-groups";
import type { RecordedWorkflow } from "./workflow-chat";
import "./workflow-progress.css";
import { errorText } from "@/lib/error-text.mts";

const EMPTY_THREADS: readonly Thread[] = [];

export function workflowThreadActive(thread?: Thread): boolean {
  return ["active", "running", "inProgress"].includes(thread?.status?.type ?? "");
}

/** Each native chat remains tied to its task across retries, including the next stage. */
export function workflowAssignments(run: RecordedWorkflow) {
  return new Map(
    [...(run.tasks ?? []), ...(run.next?.tasks ?? [])].flatMap(task =>
      [task.assignedThreadId, ...(task.threads ?? [])].flatMap(id => id ? [[id, task] as const] : []),
    ),
  );
}

function members(run: RecordedWorkflow, threads: readonly Thread[]): Thread[] {
  const assignments = workflowAssignments(run);
  const ids = new Set(assignments.keys());
  const working = new Set(threads.filter(workflowThreadActive).map(thread => assignments.get(thread.id)));
  const mother = run.mother?.assignedThreadId ?? run.mother?.sessionId;
  // The root can contain several saved runs. Only explicit members and their descendants belong here.
  if (mother && mother !== run.rootThreadId) ids.add(mother);
  for (let changed = true; changed;) {
    changed = false;
    for (const thread of threads)
      if (!ids.has(thread.id) && ids.has(agentParentId(thread) ?? "")) {
        ids.add(thread.id);
        changed = true;
      }
  }
  return threads.filter(thread => {
    if (!ids.has(thread.id) || thread.id === mother || thread.id === run.rootThreadId) return false;
    const task = assignments.get(thread.id);
    // Keep every real live job. Only show an idle assignment when no attempt of its task is active.
    return !task || workflowThreadActive(thread) || (thread.id === task.assignedThreadId && !working.has(task));
  });
}

function supervisionText(text: string) {
  if (!text.trimStart().startsWith("{")) return text;
  try {
    const { decision, why, passed, summary } = JSON.parse(text);
    if (typeof passed === "boolean" && typeof summary === "string" && summary.trim()) return summary.trim();
    if (typeof decision === "string" && typeof why === "string" && why.trim()) return why.trim();
  } catch {
    // A regular message may start with a brace.
  }
  return text;
}

function report(entries: Entry[]): { text: string; at: number } | undefined {
  const messages = entries.filter(
    entry => entry.item.type === "agentMessage" && typeof entry.item.text === "string" && entry.item.text.trim(),
  );
  // Pages arrive newest first. Timestamps take precedence when a page supplies them.
  const latest = messages.reduce<Entry | undefined>(
    (best, entry) =>
      !best || (entry.completedAtMs ?? entry.startedAtMs ?? 0) > (best.completedAtMs ?? best.startedAtMs ?? 0)
        ? entry
        : best,
    undefined,
  );
  return typeof latest?.item.text === "string"
    ? { text: latest.item.text.trim(), at: latest.completedAtMs ?? latest.startedAtMs ?? 0 }
    : undefined;
}

const LIVE_RUN = new Set(["running", "pending", "inProgress"]);
export function useWorkflowTeam(
  run: RecordedWorkflow | undefined,
  ready: boolean,
  threads: readonly Thread[] = EMPTY_THREADS,
) {
  const [observed, setObserved] = useState<Thread[]>([]),
    [lastUpdate, setLastUpdate] = useState("");
  const [loading, setLoading] = useState(false),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0);
  const supplied = useRef(threads);
  supplied.current = threads;
  const currentRun = useRef(run);
  currentRun.current = run;
  const motherId = run ? motherChatId(run) : undefined;
  const seedKey = JSON.stringify(run ? [...workflowAssignments(run).keys()] : []);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  // Only a live run is re-read every 5s; a finished one is read once (29 Oct, Masih: "Check the load of the app when in
  // workflows as it wasn't doing it efficiently before").
  const live = !!run && (LIVE_RUN.has(run.status) || LIVE_RUN.has(run.next?.status ?? ""));

  useEffect(() => {
    setObserved([]);
    setLastUpdate("");
    setError("");
  }, [run?.id, run?.rootThreadId]);
  useEffect(() => {
    setObserved(previous => {
      const merged = new Map(previous.map(thread => [thread.id, thread]));
      for (const thread of threads) merged.set(thread.id, { ...merged.get(thread.id), ...thread });
      return [...merged.values()];
    });
  }, [threads]);

  useEffect(() => {
    if (!ready || !run || !motherId) {
      setLoading(false);
      return;
    }
    const root = run.rootThreadId,
      controller = new AbortController();
    let disposed = false,
      pending = false;
    const read = async () => {
      if (disposed || pending || document.visibilityState === "hidden" || !navigator.onLine) return;
      pending = true;
      setLoading(true);
      try {
        const listed: Thread[] = [],
          cursors = new Set<string>();
        let cursor: string | null = null;
        do {
          const page: { data: Thread[]; nextCursor?: string | null } = await api(
            `/threads?ancestorThreadId=${encodeURIComponent(root)}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
            undefined,
            controller.signal,
          );
          if (!Array.isArray(page.data)) throw Error("Could not read the workflow’s live team.");
          listed.push(...page.data);
          cursor = page.nextCursor ?? null;
          if (cursor && cursors.has(cursor)) throw Error("The live team list repeated a page. Refresh to try again.");
          if (cursor) cursors.add(cursor);
        } while (cursor);
        const record = currentRun.current;
        if (!record || disposed) return;
        const merged = new Map(supplied.current.map(thread => [thread.id, thread]));
        for (const thread of listed) merged.set(thread.id, { ...merged.get(thread.id), ...thread });
        const children = members(record, [...merged.values()]);
        const recent = [...children].sort(
          (a, b) =>
            Number(workflowThreadActive(b)) - Number(workflowThreadActive(a)) ||
            (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
        )[0];
        const missing = (JSON.parse(seedKey) as string[]).filter(id => !merged.has(id));
        const ids = [...new Set([motherId, ...missing, ...(recent ? [recent.id] : [])])];
        let latest = "",
          latestAt = -Infinity,
          motherReport = "";
        const failures: string[] = [];
        for (let offset = 0; offset < ids.length && !disposed; offset += 3) {
          const details = await Promise.allSettled(
            ids
              .slice(offset, offset + 3)
              .map(async id => ({
                id,
                result: await api<{ thread: Thread; data?: Entry[] }>(
                  `/threads/${encodeURIComponent(id)}?limit=20`,
                  undefined,
                  controller.signal,
                ),
              })),
          );
          for (let index = 0; index < details.length; index++) {
            const detail = details[index],
              id = ids[offset + index];
            if (!detail || id === undefined) continue;
            if (detail.status === "rejected") {
              failures.push(
                `Could not read ${id === motherId ? "Mother agent" : "an agent"}: ${detail.reason instanceof Error ? detail.reason.message : String(detail.reason)}`,
              );
              continue;
            }
            const { result } = detail.value;
            if (result.thread?.id !== id) {
              failures.push(`Could not read ${id === motherId ? "Mother agent’s" : "an agent’s"} current status.`);
              continue;
            }
            merged.set(id, { ...merged.get(id), ...result.thread });
            const observedReport = report(result.data ?? []);
            if (!observedReport) continue;
            const { text: said } = observedReport,
              at = observedReport.at || (result.thread.updatedAt ?? 0) * 1000;
            const card = runCard(said),
              text = card ? [card.heading, card.summary].filter(Boolean).join(": ") : id === motherId ? supervisionText(said) : said;
            const labelled = `${id === motherId ? "Mother agent" : result.thread.name || result.thread.workflowTaskTitle || "Agent"}: ${text.length > 650 ? `${text.slice(0, 650)}…` : text}`;
            if (id === motherId) motherReport = labelled;
            else if (at >= latestAt) {
              latestAt = at;
              latest = labelled;
            }
          }
        }
        if (!disposed) {
          setObserved([...merged.values()]);
          if (motherReport || latest) setLastUpdate(motherReport || latest);
          setError(failures[0] ?? "");
        }
      } catch (cause) {
        if (!disposed) setError(errorText(cause));
      } finally {
        pending = false;
        if (!disposed) setLoading(false);
      }
    };
    void read();
    const timer = live ? setInterval(() => void read(), 5000) : undefined;
    const changed = () => void read();
    document.addEventListener("visibilitychange", changed);
    window.addEventListener("online", changed);
    return () => {
      disposed = true;
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", changed);
      window.removeEventListener("online", changed);
    };
  }, [run?.id, run?.rootThreadId, motherId, seedKey, ready, revision, live]);

  const agents = useMemo(() => (run ? members(run, observed) : []), [run, observed]);
  const mother = observed.find(thread => thread.id === motherId);
  return { agents, mother, motherId, lastUpdate, loading, error, refresh };
}

type Team = ReturnType<typeof useWorkflowTeam>;
function status(thread?: Thread) {
  return workflowThreadActive(thread)
    ? "Working"
    : thread?.status?.type === "idle"
      ? "Idle"
      : thread?.status?.type === "notLoaded" ? "Not loaded" : thread?.status?.type || "Status unavailable";
}

export function WorkflowProgress({
  run,
  team,
  onOpenChat,
  onRefresh,
  compact = false,
}: {
  run: RecordedWorkflow;
  team: Team;
  onOpenChat: (id: string) => void;
  onRefresh?: () => void;
  compact?: boolean;
}) {
  const { status: completion, remaining } = useMemo(() => workflowCompletion(run), [run]);
  const active = team.agents.filter(workflowThreadActive).length;
  const teamCount = `${active} working · ${team.agents.length} total`;
  const agentColours = agentColourSlots(
    team.agents.map(thread => ({
      ...thread,
      parentThreadId: agentParentId(thread) || team.motherId || run.rootThreadId,
    })),
  );
  const supervision = [...(run.mother?.decisions ?? [])].reverse().find(decision => decision.kind === "checkpoint");
  const supervisionStatus =
    supervision?.status === "reviewing"
      ? "Reviewing current work"
      : supervision?.status === "delivered"
        ? "Guidance delivered"
        : supervision?.status === "observed"
          ? "Continue current work"
          : supervision?.status === "not_delivered"
            ? "Guidance was not delivered"
            : supervision?.status === "skipped"
              ? "Review skipped"
              : "Review unavailable";
  const byId = new Map(team.agents.map(thread => [thread.id, thread]));
  const depth = (thread: Thread) => {
    let level = 0,
      parent = agentParentId(thread);
    const seen = new Set([thread.id]);
    while (parent && byId.has(parent) && !seen.has(parent)) {
      seen.add(parent);
      level++;
      parent = agentParentId(byId.get(parent)!);
    }
    return level;
  };
  return (
    <section
      className={`workflow-progress ${compact ? "space-y-1" : "space-y-3"}`}
      data-compact={compact || undefined}
      aria-label="Live workflow progress"
    >
      <div className="workflow-progress-live flex flex-wrap items-center gap-2">
        <p role="status">Live: {teamCount}</p>
        <Button
          variant="ghost"
          size="sm"
          disabled={team.loading}
          onClick={onRefresh ?? team.refresh}
          aria-label="Refresh live progress"
        >
          Refresh progress
        </Button>
      </div>
      <div className="workflow-progress-row">
        <AgentIdentity
          id={team.motherId || run.rootThreadId}
          {...(agentColours.has(team.motherId || run.rootThreadId)
            ? { colourSlot: agentColours.get(team.motherId || run.rootThreadId)! }
            : {})}
          name="Mother agent"
          {...(team.mother?.model === undefined ? {} : { model: team.mother.model })}
          {...(team.mother?.modelProvider === undefined ? {} : { provider: team.mother.modelProvider })}
        />
        <span className="workflow-progress-status" role="status">
          {status(team.mother)}
        </span>
        {team.motherId && (
          <Button variant="ghost" size="sm" onClick={() => onOpenChat(team.motherId!)}>
            Open Mother agent chat
          </Button>
        )}
      </div>
      {!run.mother?.assignedThreadId && !run.mother?.sessionId && !compact && (
        <p className="text-xs text-muted-foreground">
          Mother agent is the run’s parent chat. No separate supervisor was recorded.
        </p>
      )}
      {completion && <p role="status">{completion}</p>}
      {!!remaining.length && (
        <Disclosure open={!compact}>
          <DisclosureSummary>
            {remaining.length} {remaining.length === 1 ? "checkpoint" : "checkpoints"} remaining
          </DisclosureSummary>
          <ol aria-label="Remaining checkpoints" className="space-y-2 pt-2 [overflow-wrap:anywhere]">
            {remaining.map(({ task, stage, state, next }) => {
              const id = owner(task);
              const agent = id && byId.get(id);
              return (
                <li key={JSON.stringify([stage, task.id])}>
                  <strong>{stage ? "Next stage · " : ""}{task.title || task.id} · {state}</strong>
                  <p className="text-muted-foreground">Owner · {agent ? title(agent) : id || "Unassigned"}</p>
                  <p>{next}</p>
                </li>
              );
            })}
          </ol>
        </Disclosure>
      )}
      {supervision && (
        <div className="workflow-progress-report space-y-1" role="status" aria-label="Mother agent supervision">
          <p className="text-muted-foreground">Mother agent · {supervisionStatus}</p>
          {supervision.summary && <p>{supervisionText(supervision.summary)}</p>}
          {supervision.reasons && (
            <p className="text-xs text-muted-foreground">
              {Array.isArray(supervision.reasons) ? supervision.reasons.join("; ") : supervision.reasons}
            </p>
          )}
        </div>
      )}
      {team.lastUpdate && (!compact || !supervision?.summary) && (
        <p className="workflow-progress-report">
          <span className="text-muted-foreground">Latest observed report · </span>
          {team.lastUpdate}
        </p>
      )}
      {!team.lastUpdate && (
        <p className="text-muted-foreground">
          {team.loading ? "Reading live progress…" : "No agent report observed yet."}
        </p>
      )}
      {team.error && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-destructive">
            {team.error}
          </p>
        </div>
      )}
      {!!team.agents.length && (
        <Disclosure open={!compact && active > 0}>
          <DisclosureSummary>Live team · {teamCount}</DisclosureSummary>
          <ol className="space-y-2 pt-2">
            {prioritizeChats(team.agents, thread => (workflowThreadActive(thread) ? "working" : "idle")).map(thread => (
              <li
                key={thread.id}
                className="workflow-progress-row workflow-progress-agent"
                style={{ paddingInlineStart: `${depth(thread) * 16}px` }}
              >
                <AgentIdentity
                  compact
                  id={thread.id}
                  {...(agentColours.has(thread.id) ? { colourSlot: agentColours.get(thread.id)! } : {})}
                  name={title(thread)}
                  {...(thread.model === undefined ? {} : { model: thread.model })}
                  {...(thread.modelProvider === undefined ? {} : { provider: thread.modelProvider })}
                />
                <span className="workflow-progress-status">{status(thread)}</span>
                <Button variant="ghost" size="sm" onClick={() => onOpenChat(thread.id)}>
                  Open chat
                </Button>
              </li>
            ))}
          </ol>
        </Disclosure>
      )}
    </section>
  );
}
