"use client";

import { useEffect, useState } from "react";
import { chatOrigin, loveActivity, type LoveReply, pendingLoveReplies } from "./love-activity";
import { subscribeLoveSpotEvents } from "./love-spot-events";
import { MATILDA_CHAT_SHOWN, readNoticeIds, watchNoticeReads } from "./matilda";

export function useLoveActivity(
  active: boolean,
  ready: boolean,
  pending: Record<string, string[]> = {},
  autoRead?: (id: string, turn: string) => void,
) {
  const [answers, setAnswers] = useState<LoveReply[]>([]);
  const [mini, setMini] = useState<LoveReply[]>([]);
  const [noticeCount, setNoticeCount] = useState(0);
  const [origins, setOrigins] = useState<{ threads: Record<string, string>; resolved: boolean }>({
    threads: {},
    resolved: false,
  });
  const threads = origins.threads;
  useEffect(() => {
    const shown = (event: Event) => setMini((event as CustomEvent<LoveReply[]>).detail);
    window.addEventListener(MATILDA_CHAT_SHOWN, shown);
    return () => window.removeEventListener(MATILDA_CHAT_SHOWN, shown);
  }, []);
  useEffect(() => {
    if (!autoRead || (!active && !mini.length)) return;
    const readVisible = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      const visible = active ? [...answers, ...mini] : mini;
      for (const { threadId, turnId } of pendingLoveReplies(visible, pending)) autoRead(threadId, turnId);
    };
    window.addEventListener("focus", readVisible);
    document.addEventListener("visibilitychange", readVisible);
    readVisible();
    return () => {
      window.removeEventListener("focus", readVisible);
      document.removeEventListener("visibilitychange", readVisible);
    };
  }, [active, answers, mini, pending, autoRead]);
  useEffect(() => {
    const unresolved = () => setOrigins(current => (current.resolved ? { ...current, resolved: false } : current));
    unresolved();
    if (!ready) return;
    let notices: string[] = [];
    const countNotices = () => {
      const seen = readNoticeIds();
      setNoticeCount(notices.filter(id => !seen.has(id)).length);
    };
    const stopReads = watchNoticeReads(countNotices);
    const stopEvents = subscribeLoveSpotEvents(event => {
      let data: { type?: string; scene?: { elements?: unknown } } | null;
      try {
        data = JSON.parse(event.data);
      } catch {
        unresolved();
        return;
      }
      if (data?.type === "screenshots" || data?.type === "matilda") return;
      const elements = data?.scene?.elements;
      if (data?.type !== "scene" || !Array.isArray(elements)) {
        unresolved();
        return;
      }
      const { threads: identified, notices: next, answers } = loveActivity(elements);
      setAnswers(current => current.length === answers.length && current.every((answer, i) =>
        answer.threadId === answers[i]?.threadId && answer.turnId === answers[i]?.turnId,
      ) ? current : answers);
      if (next.length !== notices.length || next.some((id, i) => id !== notices[i])) {
        notices = next;
        countNotices();
      }
      setOrigins(current => {
        const threads = Object.entries(identified).every(([id, name]) => current.threads[id] === name)
          ? current.threads
          : { ...current.threads, ...identified };
        return current.resolved && threads === current.threads ? current : { threads, resolved: true };
      });
    }, unresolved);
    return () => { stopReads(); stopEvents(); };
  }, [ready]);
  /** Whether a chat is one of Love Spot's (its board names it, or its title says so). */
  const isLoveChat = (thread: { id: string; name?: string | null }) => chatOrigin(thread, threads) === "Love Spot";
  return { unread: pendingLoveReplies(answers, pending).length, noticeCount, threads, originsResolved: ready && origins.resolved, isLoveChat };
}
