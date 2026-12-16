import { useEffect, useState } from "react";
import { agentParentId } from "@/lib/agent-runs.mts";
import type { Thread } from "@/lib/api";
import { errorText, plainMessage } from "@/lib/error-text.mts";
import { childPages } from "@/lib/use-child-conversations";

type Reading = { rootId: string; threads: Thread[]; loading: boolean; error: string };
const idle = { threads: [] as Thread[], loading: false, error: "" };
const parallelReads = 3;

export function useSessionTeam(rootId: string | undefined, enabled: boolean) {
  const [reading, setReading] = useState<Reading | null>(null);
  useEffect(() => {
    if (!enabled || !rootId) {
      setReading(null);
      return;
    }
    const root = rootId;
    let disposed = false;
    const threads = new Map<string, Thread>();
    let error = "";
    const publish = (loading: boolean) => {
      if (!disposed) setReading({ rootId: root, threads: [...threads.values()], loading, error });
    };
    async function read(parent: string) {
      try {
        for await (const page of childPages(parent)) {
          if (disposed) return;
          for (const thread of page.data) {
            if (thread.id && thread.id !== root) threads.set(thread.id, thread);
          }
        }
      } catch (cause) {
        error ||= plainMessage(errorText(cause));
      }
    }
    async function load() {
      if (disposed) return;
      await read(root);
      if (disposed) return;
      // Native ancestry pages can already include the entire tree. Only direct-only
      // responses need a second level of reads, never one request per grandchild.
      const direct = [...threads.values()].filter(thread => agentParentId(thread) === root);
      const parents = new Set(direct.map(thread => thread.id));
      const nested = [...threads.values()].some(thread => parents.has(agentParentId(thread) ?? ""));
      if (!nested && direct.length) {
        publish(true);
        const queue = parents.values();
        async function worker() {
          for (const parent of queue) {
            if (disposed) return;
            await read(parent);
          }
        }
        await Promise.all(Array.from({ length: Math.min(parallelReads, direct.length) }, worker));
      }
      publish(false);
    }
    // A discarded mount should not start a second team read.
    void Promise.resolve().then(load);
    return () => { disposed = true; };
  }, [rootId, enabled]);

  if (!enabled || !rootId) return idle;
  if (reading?.rootId !== rootId) return { ...idle, loading: true };
  return { threads: reading.threads, loading: reading.loading, error: reading.error };
}
