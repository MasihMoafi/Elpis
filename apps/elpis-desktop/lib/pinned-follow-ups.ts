import { createContext, useContext, useEffect, useLayoutEffect, useRef } from "react";
import type { Entry } from "./api";
import { entryKey, rememberSubmittedMessages, type SubmittedMessage } from "./submitted-messages";
import type { useConversationSession } from "./use-conversation-session";

type Session = Pick<ReturnType<typeof useConversationSession>, "submissions" | "setSubmissions" | "displayedThreadId" | "entries">;
export const FollowUpContext = createContext<{
  session: Session;
  active: Record<string, string>;
  compact: (threadId: string, args: string | undefined, report: (message: string) => void) => void;
} | null>(null);

// The engine can accept several follow-ups before emitting their user items. The two
// views must agree on submission order even when their history snapshots differ.
export function usePinnedFollowUps(thread: string | undefined, liveTurn: string | null | undefined, entries: Entry[]) {
  const workspace = useContext(FollowUpContext);
  const session = workspace?.session;
  // A reload resumes the main thread even when the floating bar remains closed.
  const turn = liveTurn === undefined && thread ? workspace?.active[thread] : liveTurn;
  const scope = session && thread && turn ? thread : undefined;
  const submissions = session?.submissions;
  const update = session?.setSubmissions;
  const inMain = session?.displayedThreadId === scope;
  useEffect(() => {
    if (!scope || !liveTurn || inMain || !update) return;
    update(current => rememberSubmittedMessages(entries, current, scope));
  }, [scope, liveTurn, entries, inMain, update, submissions]);

  // Reload can precede recording. Restore accepted plain text only for this exact
  // live turn, never repost it, and discard the temporary copy on acknowledgement.
  const restored = useRef("");
  useLayoutEffect(() => {
    if (!thread || !update || !submissions) return;
    const key = "elpis-pin-follow-ups:" + thread;
    try {
      if (!turn) {
        if (turn === null) sessionStorage.removeItem(key);
        restored.current = "";
        return;
      }
      if (restored.current !== key + turn) {
        restored.current = key + turn;
        const saved: SubmittedMessage[] = JSON.parse(sessionStorage.getItem(key) ?? "[]");
        sessionStorage.removeItem(key);
        const missing = saved.filter(sent => sent.scope === thread && sent.turnId === turn && sent.accepted &&
          typeof sent.key === "string" && Array.isArray(sent.previousKeys) && sent.content?.[0]?.type === "text" &&
          !submissions.some(existing => existing.key === sent.key));
        if (missing.length) {
          update(current => [...missing, ...current]);
          return;
        }
      }
      const waiting = submissions.filter(sent => sent.scope === thread && sent.turnId === turn &&
        sent.accepted && !sent.recorded && !sent.failed && sent.content.length === 1 && sent.content[0]?.type === "text");
      if (waiting.length) sessionStorage.setItem(key, JSON.stringify(waiting));
      else sessionStorage.removeItem(key);
    } catch { /* A restricted window still shares its in-memory submissions. */ }
  }, [thread, turn, submissions, update]);

  const pending = submissions?.filter(sent => sent.scope === thread && !sent.newTurn &&
    !sent.replaces && !sent.failed && !sent.pendingImages && (sent.turnId === turn || sent.recorded)) ?? [];
  function submit(sent: SubmittedMessage) {
    if (!scope || !turn || !update) return false;
    const previousKeys = (inMain && session ? session.entries : entries).map(entryKey);
    update(current => [...current, { ...sent, scope, turnId: turn, newTurn: false, previousKeys }]);
    return true;
  }
  function settle(key: string, accepted: boolean) {
    update?.(current => accepted ? current.map(sent => sent.key === key ? { ...sent, accepted } : sent)
      : current.filter(sent => sent.key !== key));
  }
  return { pending, submit, settle };
}
