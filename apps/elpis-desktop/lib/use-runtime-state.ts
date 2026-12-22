import { useRef, useState } from "react";
import type { FailedTurn } from "@/components/failed-turn-card";
import type { TaskPlan } from "@/components/task-list";
import type { Approval } from "@/lib/api";
import { without } from "@/lib/utils";
import type { WorkflowReplay } from "@/lib/workspace-types";

export function useRuntimeState() {
  const [connected, setConnected] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState("Connecting to Elpis…");
  const [ready, setReady] = useState(false);
  const [runtimeNotices, setRuntimeNotices] = useState<Record<string, string>>({});
  // Events can arrive back to back before React renders. Every writer, including
  // reconnects and start acknowledgments, must see the latest turn identity.
  const [activeTurns, renderActiveTurns] = useState<Record<string, string>>({});
  const activeTurnsRef = useRef(activeTurns);
  const [failedTurns, setFailedTurns] = useState<Record<string, FailedTurn>>({});
  const dismissFailure = (id: string, turnId: string) => {
    setFailedTurns(previous => previous[id]?.turnId === turnId ? without(previous, id) : previous);
  };
  // The pending request belongs to one turn. Replayed starts and resume
  // snapshots for that same turn must leave both its progress and any refusal intact.
  type StopRequest = { turnId: string; error?: string };
  const [stopRequests, renderStops] = useState<Record<string, StopRequest>>({});
  const stops = useRef(stopRequests);
  const writeStops = (next: Record<string, StopRequest>) => {
    stops.current = next;
    renderStops(next);
  };
  const setActiveTurns = (update: (previous: Record<string, string>) => Record<string, string>) => {
    const previous = activeTurnsRef.current;
    const next = update(previous);
    activeTurnsRef.current = next;
    // Both a start reply and a reconnect can arrive without a live turn/started event.
    for (const [id, turnId] of Object.entries(next)) {
      if (previous[id] !== turnId) setFailedTurns(failures => without(failures, id));
    }
    for (const [id, stop] of Object.entries(stops.current))
      if (next[id] !== stop.turnId) writeStops(without(stops.current, id));
    renderActiveTurns(next);
  };
  const markTurnStopping = (threadId: string, turnId: string) => {
    const previous = stops.current[threadId];
    if (activeTurnsRef.current[threadId] !== turnId || (previous && !previous.error)) return null;
    const pending = { turnId };
    writeStops({ ...stops.current, [threadId]: pending });
    return pending;
  };
  const rejectStop = (id: string, pending: StopRequest, error: string) => {
    if (stops.current[id] !== pending) return false;
    writeStops({ ...stops.current, [id]: { ...pending, error } });
    return true;
  };
  const dismissStopError = (id: string) => {
    if (stops.current[id]?.error) writeStops(without(stops.current, id));
  };
  const stopping = (id: string) => !!stopRequests[id] && !stopRequests[id].error;
  const [plans, setPlans] = useState<Record<string, TaskPlan>>({});
  // A fast turn can finish over SSE before its HTTP start response arrives.
  const completedTurns = useRef(new Set<string>());
  const markTurnStarted = (threadId: string, turnId: string) => {
    if (!completedTurns.current.has(turnId)) setActiveTurns(prev => ({ ...prev, [threadId]: turnId }));
  };
  // A resume snapshot must not overwrite a newer turn event or settings announcement.
  const turnRevisions = useRef<Record<string, number>>({});
  const modeRevisions = useRef<Record<string, number>>({});
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [activity, setActivity] = useState<Record<string, string>>({});
  const [liveError, setLiveError] = useState<Record<string, { message: string; resume: "retry" | "refused" | "ready" }>>({});
  const [historyOnly, setHistoryOnly] = useState<Record<string, boolean>>({});
  const [stoppedTurns, setStoppedTurns] = useState<Record<string, string>>({});
  const [accountRefresh, setAccountRefresh] = useState(0);
  const [replays, setReplays] = useState<WorkflowReplay[]>([]);
  return {
    connected,
    setConnected,
    connectionStatus,
    setConnectionStatus,
    ready,
    setReady,
    runtimeNotices,
    setRuntimeNotices,
    activeTurns,
    activeTurnsRef,
    setActiveTurns,
    stopping,
    stopRequests,
    markTurnStopping,
    rejectStop,
    dismissStopError,
    plans,
    setPlans,
    completedTurns,
    markTurnStarted,
    turnRevisions,
    modeRevisions,
    approvals,
    setApprovals,
    activity,
    setActivity,
    liveError,
    setLiveError,
    historyOnly,
    setHistoryOnly,
    failedTurns,
    dismissFailure,
    setFailedTurns,
    stoppedTurns,
    setStoppedTurns,
    accountRefresh,
    setAccountRefresh,
    replays,
    setReplays,
  };
}
