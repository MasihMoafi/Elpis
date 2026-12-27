import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { contextRequest } from "@/components/context-files";
import { awaitingCompaction, compactBeforeFollowUps } from "@/lib/follow-ups";
import { CONTEXT_CHANGED } from "@/lib/live-events";
import type { PendingCompaction } from "@/lib/use-composer-panels";

type Threshold = { tokens: number; read?: AbortController };
type Measurement = { threadId: string; ledger?: { used?: number | null } };
type UsageEvent = { threadId: string; usage?: { last?: { totalTokens?: number | null } } };

// Only a reached threshold enters the ordinary compaction queue. An armed
// threshold belongs to this renderer session and never reserves a turn.
export function useCompactionRequests(
  online: boolean,
  idle: boolean,
  queued: PendingCompaction[],
  setQueued: Dispatch<SetStateAction<PendingCompaction[]>>,
  notice: Dispatch<SetStateAction<string>>,
) {
  const thresholds = useRef(new Map<string, Threshold>()).current;

  function disarm(threadId: string) {
    thresholds.get(threadId)?.read?.abort();
    return thresholds.delete(threadId);
  }

  function enqueue(threadId: string, guidance?: string) {
    disarm(threadId);
    if (awaitingCompaction(threadId)) return;
    compactBeforeFollowUps(threadId);
    setQueued(previous => {
      if (!guidance && previous.some(item => item.threadId === threadId)) return previous;
      return [...previous.filter(item => item.threadId !== threadId), { threadId, ...(guidance ? { guidance } : {}) }];
    });
  }

  function measure(threadId: string, used: number | null | undefined) {
    const threshold = thresholds.get(threadId);
    if (!threshold || typeof used !== "number" || !Number.isSafeInteger(used) || used < 0) return;
    threshold.read?.abort();
    if (used >= threshold.tokens) enqueue(threadId);
  }

  async function read(threadId: string, threshold: Threshold) {
    threshold.read?.abort();
    const controller = new AbortController();
    threshold.read = controller;
    try {
      const result = await contextRequest<Measurement>(`/threads/${encodeURIComponent(threadId)}/context`, {
        signal: controller.signal,
      });
      if (!controller.signal.aborted && result.threadId === threadId) measure(threadId, result.ledger?.used);
    } catch {
      // A missing measurement is never a reason to compact. Wait for live usage or reconnect.
    }
  }

  useEffect(() => {
    if (!online) return;
    const changed = (event: Event) => {
      const { threadId, usage } = (event as CustomEvent<UsageEvent>).detail;
      measure(threadId, usage?.last?.totalTokens);
    };
    window.addEventListener(CONTEXT_CHANGED, changed);
    for (const [threadId, threshold] of thresholds) void read(threadId, threshold);
    return () => {
      window.removeEventListener(CONTEXT_CHANGED, changed);
      for (const threshold of thresholds.values()) threshold.read?.abort();
    };
  }, [online, thresholds]);

  return (threadId: string, args?: string) => {
    if (args?.toLowerCase() === "cancel") {
      notice(disarm(threadId) ? "Context threshold cancelled." : "No context threshold set.");
      return;
    }
    if (awaitingCompaction(threadId)) {
      notice("Compaction already requested.");
      return;
    }
    if (args && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s*[k%]?$/i.test(args)) {
      const whole = /^(\d+)k?$/i.exec(args);
      const tokens = Number(whole?.[1]) * 1000;
      if (!Number.isSafeInteger(tokens) || tokens <= 0) {
        notice("Use a positive whole number in thousands, such as /compact 200k.");
        return;
      }
      if (queued.some(item => item.threadId === threadId)) {
        notice("Compaction already requested.");
        return;
      }
      disarm(threadId);
      const threshold = { tokens };
      thresholds.set(threadId, threshold);
      notice(`Compacts this chat once at ${tokens.toLocaleString("en-US")} tokens this session. Use /compact cancel to cancel.`);
      void read(threadId, threshold);
      return;
    }
    enqueue(threadId, args);
    if (!idle) notice("Compacts when Elpis finishes this turn.");
  };
}
