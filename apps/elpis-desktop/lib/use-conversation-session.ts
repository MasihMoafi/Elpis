import { useCallback, useRef, useState } from "react";
import type { Entry, Thread } from "@/lib/api";
import type { SubmittedMessage } from "@/lib/submitted-messages";

/** The open conversation, its transcript, and the request and scroll guards used while it changes. */
export function useConversationSession() {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [selected, setSelected] = useState<Thread | null>(null);
  const selectedRef = useRef<Thread | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [displayedThreadId, setDisplayedThreadIdState] = useState<string | null>(null);
  const displayedThreadIdRef = useRef<string | null>(null);
  const setDisplayedThreadId = useCallback((id: string | null) => {
    displayedThreadIdRef.current = id;
    setDisplayedThreadIdState(id);
  }, []);
  const [readIntent, setReadIntent] = useState<{ id: string; request: number } | null>(null);
  const [submissions, setSubmissions] = useState<SubmittedMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const sending = useRef(0);
  const [loading, setLoading] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const followingBottom = useRef(false);
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const restoreScroll = useRef<{ height: number; top: number; anchor?: Element; offset?: number } | null>(null);
  const scrollPositions = useRef(new Map<string, { turn: number; block: number; text: string; offset: number; atBottom: boolean }>());
  const pendingPosition = useRef<{ id: string; turn: number; block: number; text: string; offset: number; atBottom: boolean } | null>(null);
  const saveScroll = () => {
    const id = selectedRef.current?.id,
      element = scroll.current;
    if (!id || !element) return;
    // The turn at the top of the view, counted from the end, and how far down it sits. Pixels alone drift: turns off screen
    // can be virtualized in long histories, and a chat reloads only its latest page.
    const box = element.getBoundingClientRect(),
      turns = [...element.querySelectorAll(".turn")],
      index = turns.findIndex(turn => turn.getBoundingClientRect().bottom > box.top),
      blocks = index < 0 ? [] : [...turns[index]!.children],
      block = Math.max(0, blocks.findIndex(child => child.getBoundingClientRect().bottom > box.top)),
      anchor = blocks[block] ?? turns[index];
    scrollPositions.current.set(id, {
        turn: index < 0 ? 0 : turns.length - 1 - index,
        block,
        text: (anchor?.textContent ?? "").slice(0, 80),
        offset: anchor ? anchor.getBoundingClientRect().top - box.top : 0,
        // At it, not near it: a reader slightly above the end comes back to that place (specs/chat-scrolling.md C5).
        atBottom: element.scrollHeight - element.scrollTop - element.clientHeight <= 2,
      });
  };
  const request = useRef(0);
  const initialRestoration = useRef<{ threadId: string; promise: Promise<void> } | null>(null);
  return {
    threads,
    setThreads,
    selected,
    setSelected,
    selectedRef,
    entries,
    setEntries,
    displayedThreadId,
    displayedThreadIdRef,
    setDisplayedThreadId,
    readIntent,
    setReadIntent,
    submissions,
    setSubmissions,
    busy,
    setBusy,
    sending,
    loading,
    setLoading,
    scroll,
    stickToBottom,
    followingBottom,
    awayFromBottom,
    setAwayFromBottom,
    restoreScroll,
    scrollPositions,
    pendingPosition,
    saveScroll,
    request,
    initialRestoration,
  };
}
