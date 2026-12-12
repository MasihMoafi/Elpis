import { SCROLL_INTENT } from "@/lib/scroll-intent";
import { expandImportedTools } from "@/lib/imported-tools";
import { noteRouterNotices } from "@/lib/router-worker-input";
import { useEffect, useLayoutEffect, useMemo, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import { isVoiceHandoff } from "@/bridge/voice-handoff.cts";
import type { Entry, Thread } from "@/lib/api";
import { rememberSubmittedMessages, withSubmittedMessages, type SubmittedMessage } from "@/lib/submitted-messages";
import type { View } from "@/lib/workspace-types";

type Inputs = {
  selected: Thread | null;
  entries: Entry[];
  submissions: SubmittedMessage[];
  setSubmissions: Dispatch<SetStateAction<SubmittedMessage[]>>;
  newDraftKey: RefObject<string>;
  scroll: RefObject<HTMLDivElement | null>;
  restoreScroll: RefObject<{ height: number; top: number; anchor?: Element; offset?: number } | null>;
  pendingPosition: RefObject<{
    id: string;
    turn: number;
    block: number;
    text: string;
    offset: number;
    atBottom: boolean;
  } | null>;
  stickToBottom: RefObject<boolean>;
  loading: boolean;
  displayedThreadId: string | null;
  view: View;
};

export function useTranscriptPresentation({
  selected,
  entries,
  submissions,
  setSubmissions,
  newDraftKey,
  scroll,
  restoreScroll,
  pendingPosition,
  stickToBottom,
  loading,
  displayedThreadId,
  view,
}: Inputs) {
  // Keep the restored message in place while a long history fills in nearby virtualized turns.
  const pinned = useRef<{ target: () => Element; offset: number; until: number } | null>(null);
  const keep = (element: HTMLElement) => {
    const pin = pinned.current;
    const target = pin?.target();
    if (!pin || !target?.isConnected || performance.now() > pin.until) return void (pinned.current = null);
    const drift = target.getBoundingClientRect().top - element.getBoundingClientRect().top - pin.offset;
    if (Math.abs(drift) >= 1) element.scrollTop += drift;
  };
  const pin = (element: HTMLElement, target: () => Element, offset: number) => {
    pinned.current = { target, offset, until: performance.now() + 1000 };
    keep(element);
  };
  const shownScope = selected?.id ?? newDraftKey.current;
  const shownEntries = useMemo(
    () => noteRouterNotices(expandImportedTools(withSubmittedMessages(entries, submissions, shownScope).filter(entry => !isVoiceHandoff(entry.item)))),
    [entries, submissions, shownScope],
  );
  // Rewinding to the newest prompt would undo nothing he can see, so it has no Rewind (Masih, 29 Oct: "rewind what?").
  const newestPrompt = useMemo(
    () => shownEntries.findLast(entry => entry.item.type === "userMessage")?.item.id,
    [shownEntries],
  );
  useEffect(() => {
    setSubmissions(previous => rememberSubmittedMessages(entries, previous, selected?.id ?? newDraftKey.current));
  }, [entries, selected?.id, submissions]);
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element) return;
    // While holding the outgoing chat during a cold switch, leave its scroll untouched until the new chat paints.
    if (selected && displayedThreadId !== selected.id && loading) return;
    const position = pendingPosition.current;
    if (position && position.id === selected?.id && entries.length) {
      // Kept until the fresh copy has loaded: the cached copy shows first, and the fresh one rebuilds the turns (C5).
      if (!loading) pendingPosition.current = null;
      stickToBottom.current = position.atBottom;
      const turns = element.querySelectorAll(".turn"),
        turn = turns[turns.length - 1 - position.turn];
      if (position.atBottom || !turn) element.scrollTop = element.scrollHeight;
      else {
        // Virtualized turns replace placeholder children as the reader returns.
        // Resolve the saved block again as the surrounding turns reach their real heights.
        pin(element, () => {
          const blocks = [...turn.children];
          const same = position.text && blocks.find(block => (block.textContent ?? "").slice(0, 80) === position.text);
          return same || blocks[position.block] || turn;
        }, position.offset);
      }
    } else if (restoreScroll.current) {
      const previous = restoreScroll.current;
      restoreScroll.current = null;
      // The turn that was under the reader goes back to the same screen offset (C3; 10 Nov: it jumped 88px). The height
      // difference is only a fallback: rows above the transcript (the loading line) change size in the same render.
      const anchor = previous.anchor;
      if (anchor?.isConnected && previous.offset !== undefined)
        pin(element, () => anchor, previous.offset);
      else element.scrollTop = previous.top + element.scrollHeight - previous.height;
    } else if (stickToBottom.current) element.scrollTo({ top: element.scrollHeight });
  }, [entries, submissions, selected?.id, displayedThreadId, loading]);

  // A chat that was at its end stays there when its box changes size (full view turns the column into a card).
  useEffect(() => {
    const element = scroll.current,
      content = element?.firstElementChild;
    if (!element || !content) return;
    const observer = new ResizeObserver(() => {
      // A restored place wins over following the end while it is pinned: the cached copy shown first can be too short
      // for the place, so the view clamps to the end and only looks "at the bottom" (10 Nov, his chat came back at the end).
      if (pinned.current) {
        keep(element);
        stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight <= 2;
      } else if (stickToBottom.current) element.scrollTo({ top: element.scrollHeight });
    });
    observer.observe(element);
    observer.observe(content);
    // The reader taking over, or a prompt-rail jump, ends a pin at once.
    const release = () => {
      pinned.current = null;
    };
    const intents = ["wheel", "pointerdown", "keydown", SCROLL_INTENT];
    for (const name of intents) element.addEventListener(name, release);
    return () => {
      observer.disconnect();
      for (const name of intents) element.removeEventListener(name, release);
    };
  }, [view]);

  return { shownEntries, newestPrompt };
}
