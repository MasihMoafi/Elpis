"use client";

import { useEffect, useRef, useState } from "react";
import { chatOrigin, loveActivity, newLoveReplies } from "./love-activity";
import { subscribeLoveSpotEvents } from "./love-spot-events";
import { MATILDA_CHAT_SHOWN, readNoticeIds, watchNoticeReads } from "./matilda";

export function useLoveActivity(
  active: boolean,
  ready: boolean,
  activeThread?: { id: string; name?: string | null } | null,
) {
  const [unread, setUnread] = useState<string[]>([]);
  const [noticeCount, setNoticeCount] = useState(0);
  const [origins, setOrigins] = useState<{ threads: Record<string, string>; resolved: boolean }>({
    threads: {},
    resolved: false,
  });
  const threads = origins.threads;
  const [chatShown, setChatShown] = useState(false);
  useEffect(() => {
    const shown = (event: Event) => setChatShown((event as CustomEvent<boolean>).detail === true);
    window.addEventListener(MATILDA_CHAT_SHOWN, shown);
    return () => window.removeEventListener(MATILDA_CHAT_SHOWN, shown);
  }, []);
  const reading = active || chatShown || (!!activeThread && chatOrigin(activeThread, threads) === "Love Spot");
  const activeRef = useRef(reading);
  activeRef.current = reading;
  useEffect(() => {
    if (reading) setUnread([]);
  }, [reading]);
  useEffect(() => {
    const unresolved = () => setOrigins(current => (current.resolved ? { ...current, resolved: false } : current));
    unresolved();
    if (!ready) return;
    let previous: Map<string, string> | null = null;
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
      const agents = loveActivity(elements);
      const next = agents.find(agent => agent.notices)?.notices ?? [];
      if (next.length !== notices.length || next.some((id, i) => id !== notices[i])) {
        notices = next;
        countNotices();
      }
      const replies = newLoveReplies(previous, agents);
      previous ??= new Map();
      agents.forEach(agent => previous!.set(agent.id, agent.reply));
      if (!activeRef.current && replies.length) setUnread(current => [...new Set([...current, ...replies])]);
      const identified = agents.filter(agent => agent.threadId);
      setOrigins(current => {
        const threads = identified.every(agent => current.threads[agent.threadId!] === agent.name)
          ? current.threads
          : { ...current.threads, ...Object.fromEntries(identified.map(agent => [agent.threadId!, agent.name])) };
        return current.resolved && threads === current.threads ? current : { threads, resolved: true };
      });
    }, unresolved);
    return () => { stopReads(); stopEvents(); };
  }, [ready]);
  /** Whether a chat is one of Love Spot's (its board names it, or its title says so). */
  const isLoveChat = (thread: { id: string; name?: string | null }) => chatOrigin(thread, threads) === "Love Spot";
  return { unread: unread.length, noticeCount, threads, originsResolved: ready && origins.resolved, chatShown, isLoveChat };
}
