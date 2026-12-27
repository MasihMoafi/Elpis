import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { api, type Entry, type Thread } from "@/lib/api";
import { cachedHistoryPrefix, historyPath, inReadingOrder, type HistoryPage } from "@/lib/chat-history";
import { mergeHistoryWithLive } from "@/lib/live-events";
import { TranscriptCache } from "./transcript-cache.mts";
import { recentRouterHistory } from "./router-history.mts";

export function useTranscriptHistory(
  selected: Thread | null,
  loading: boolean,
  entries: Entry[],
  setEntries: Dispatch<SetStateAction<Entry[]>>,
  stickToBottom: RefObject<boolean>,
) {
  const [itemCursor, setItemCursor] = useState<string | null>(null);
  // Chats whose earliest part is gone open with what remains and say so.
  const [historyGaps, setHistoryGaps] = useState<ReadonlySet<string>>(() => new Set());
  const noteHistoryGap = useCallback(
    (id: string, page: { earliestHistoryMissing?: boolean }) =>
      setHistoryGaps(gaps =>
        gaps.has(id) === !!page.earliestHistoryMissing
          ? gaps
          : new Set(page.earliestHistoryMissing ? [...gaps, id] : [...gaps].filter(gap => gap !== id)),
      ),
    [],
  );
  // Earlier entries already read but not shown yet; a fresh read drops them with the old cursor.
  const heldEarlier = useRef(new Map<string, Entry[]>());
  const [heldCount, setHeldCount] = useState(0);
  /** Reopening a chat draws its last read transcript at once while it rereads. */
  const transcripts = useRef(new TranscriptCache({ maxChats: 24, maxChars: 16 * 1024 * 1024 }));
  useLayoutEffect(() => {
    heldEarlier.current.clear();
    // A cached cursor points past the whole page, including its undisplayed prefix.
    // Keep only the selected chat's buffer outside the bounded transcript cache.
    const id = selected?.id;
    const held = id ? transcripts.current.get(id)?.held : undefined;
    if (id && held?.length) {
      heldEarlier.current.set(id, held);
      setHeldCount(count => count + 1);
    }
  }, [selected?.id]);
  useEffect(() => {
    if (selected && !loading)
      transcripts.current.set(
        selected.id,
        {
          ...(selected.motherAgent ? recentRouterHistory(entries, itemCursor) : { entries, cursor: itemCursor, held: heldEarlier.current.get(selected.id) }),
          liveKeys: new Set(liveVersions.current.keys()),
        },
      );
  }, [selected, loading, entries, itemCursor]);
  // A hover or idle warm-up reads recent history so a click can show it immediately.
  const prefetching = useRef(new Map<string, Promise<void>>());
  const prefetchThread = useCallback((thread: Thread) => {
    if (transcripts.current.has(thread.id) || prefetching.current.has(thread.id) || prefetching.current.size >= 3) return;
    prefetching.current.set(
      thread.id,
      api<{ data: Entry[]; nextCursor: string | null }>(historyPath(thread.id))
        .then(result => {
          if (Array.isArray(result.data) && !transcripts.current.has(thread.id))
            transcripts.current.set(
              thread.id,
              thread.motherAgent
                ? recentRouterHistory(inReadingOrder(result), result.nextCursor)
                : { entries: inReadingOrder(result), cursor: result.nextCursor },
            );
        })
        .catch(() => {}) // The click reads it again and reports a failure.
        .finally(() => prefetching.current.delete(thread.id)),
    );
  }, []);
  const liveRevision = useRef(0),
    liveVersions = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    if (!selected?.motherAgent || loading || !stickToBottom.current) return;
    const recent = recentRouterHistory(entries, itemCursor);
    if (recent.entries === entries) return;
    heldEarlier.current.delete(selected.id);
    const retained = new Set(recent.entries.map(entry => `${entry.turnId}:${entry.item.id}`));
    for (const key of liveVersions.current.keys()) if (!retained.has(key)) liveVersions.current.delete(key);
    setEntries(recent.entries);
    setItemCursor(recent.cursor);
  }, [selected?.id, selected?.motherAgent, loading, entries, itemCursor, setEntries, stickToBottom]);
  const liveKeysAfter = useCallback(
    (revision: number) =>
      new Set([...liveVersions.current].filter(([, version]) => version > revision).map(([key]) => key)),
    [],
  );
  /** Merge a history page with newer live items, and note its cursor and gap. */
  const applyHistoryPage = useCallback(
    (id: string, page: HistoryPage, revision: number, keepOlder = false) => {
      const fresh = inReadingOrder(page),
        cached = keepOlder ? transcripts.current.get(id) : undefined;
      const prefix = cachedHistoryPrefix(cached?.entries, fresh);
      const snapshot = !fresh.length && cached ? cached.entries : [...prefix, ...fresh];
      // An oversized open chat is not cached. Its received items still survive reconnection.
      const received = keepOlder
        ? new Set([...(cached?.liveKeys ?? []), ...liveVersions.current.keys()])
        : undefined;
      setEntries(previous => mergeHistoryWithLive(previous, snapshot, liveKeysAfter(revision), received));
      setItemCursor(cached && (!fresh.length || prefix.length) ? cached.cursor : page.nextCursor);
      noteHistoryGap(id, page);
      if (!cached || (fresh.length && !prefix.length)) heldEarlier.current.delete(id);
    },
    [liveKeysAfter, noteHistoryGap, setEntries],
  );
  return {
    itemCursor,
    setItemCursor,
    historyGaps,
    noteHistoryGap,
    heldEarlier,
    hasEarlier: !!itemCursor || (heldCount >= 0 && !!selected && !!heldEarlier.current.get(selected.id)?.length),
    setHeldCount,
    transcripts,
    prefetching,
    prefetchThread,
    liveRevision,
    liveVersions,
    liveKeysAfter,
    applyHistoryPage,
  };
}
