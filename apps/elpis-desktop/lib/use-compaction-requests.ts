import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { contextRequest } from "@/components/context-files";
import { awaitingCompaction, pendingCompactions, setCompactionPlan } from "@/lib/follow-ups";
import { CONTEXT_CHANGED } from "@/lib/live-events";
import type { PendingCompaction } from "@/lib/use-composer-panels";

type Measurement = { threadId: string; ledger?: { used?: number | null } };
type UsageEvent = { threadId: string; usage?: { last?: { totalTokens?: number | null } } };

// Only a reached threshold enters the ordinary compaction queue. An armed
// threshold belongs to this renderer session and never reserves a turn.
export function useCompactionRequests(
  online: boolean,
  idle: boolean,
  setQueued: Dispatch<SetStateAction<PendingCompaction[]>>,
  notice: Dispatch<SetStateAction<string>>,
) {
  const reads = useRef(new Map<string, AbortController>()).current;

  function stopReading(threadId: string) {
    reads.get(threadId)?.abort();
    reads.delete(threadId);
  }

  function enqueue(threadId: string, guidance?: string) {
    stopReading(threadId);
    if (awaitingCompaction(threadId)) return;
    setCompactionPlan(threadId, "queued");
    setQueued(previous => {
      if (!guidance && previous.some(item => item.threadId === threadId)) return previous;
      return [...previous.filter(item => item.threadId !== threadId), { threadId, ...(guidance ? { guidance } : {}) }];
    });
  }

  function measure(threadId: string, used: number | null | undefined) {
    const threshold = pendingCompactions.get(threadId);
    if (typeof threshold !== "number" || typeof used !== "number" || !Number.isSafeInteger(used) || used < 0) return;
    stopReading(threadId);
    if (used >= threshold) enqueue(threadId);
  }

  async function read(threadId: string) {
    stopReading(threadId);
    const controller = new AbortController();
    reads.set(threadId, controller);
    try {
      const result = await contextRequest<Measurement>(`/threads/${encodeURIComponent(threadId)}/context`, {
        signal: controller.signal,
      });
      if (!controller.signal.aborted && result.threadId === threadId) measure(threadId, result.ledger?.used);
    } catch {
      // A missing measurement is never a reason to compact. Wait for live usage or reconnect.
    } finally {
      if (reads.get(threadId) === controller) reads.delete(threadId);
    }
  }

  useEffect(() => {
    if (!online) return;
    const changed = (event: Event) => {
      const { threadId, usage } = (event as CustomEvent<UsageEvent>).detail;
      measure(threadId, usage?.last?.totalTokens);
    };
    window.addEventListener(CONTEXT_CHANGED, changed);
    for (const [threadId, plan] of pendingCompactions) if (typeof plan === "number") void read(threadId);
    return () => {
      window.removeEventListener(CONTEXT_CHANGED, changed);
      for (const controller of reads.values()) controller.abort();
      reads.clear();
    };
  }, [online, reads]);

  useEffect(() => () => {
    for (const threadId of pendingCompactions.keys()) setCompactionPlan(threadId, null);
  }, []);

  return (threadId: string, args?: string) => {
    if (args?.toLowerCase() === "cancel") {
      if (typeof pendingCompactions.get(threadId) === "number") {
        stopReading(threadId);
        setCompactionPlan(threadId, null);
        notice("Context threshold cancelled.");
      } else notice("No context threshold set.");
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
      if (pendingCompactions.get(threadId) === "queued") {
        notice("Compaction already requested.");
        return;
      }
      setCompactionPlan(threadId, tokens);
      notice(`Compacts this chat once at ${tokens.toLocaleString("en-US")} tokens this session. Use /compact cancel to cancel.`);
      void read(threadId);
      return;
    }
    enqueue(threadId, args);
    if (!idle) notice("Compacts when Elpis finishes this turn.");
  };
}
