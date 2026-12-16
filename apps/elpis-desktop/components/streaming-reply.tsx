"use client";

import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import { MarkdownText } from "@/components/markdown-text";

export const FollowReply = createContext<(() => void) | null>(null);
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Pace only new text. A loaded transcript, correction or terminal event is always exact. */
export function StreamingReply({ text, live }: { text: string; live: boolean }) {
  const [shown, setShown] = useState(text);
  const follow = useContext(FollowReply);
  // An animation frame can change the height between transcript updates. Pin before the
  // previous scroll event arrives and mistakes the extra height for the reader scrolling up.
  useLayoutEffect(() => {
    if (live) follow?.();
  }, [follow, shown, live]);
  const position = useRef(shown);
  const latest = useRef(text);
  const queued = useRef<number | null>(null);
  useLayoutEffect(() => () => {
    if (queued.current !== null) cancelAnimationFrame(queued.current);
    queued.current = null;
  }, []);
  useLayoutEffect(() => {
    latest.current = text;
    if (text === position.current) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const publish = (next: string) => {
      position.current = next;
      setShown(next);
    };
    if (!live || reduced.matches || document.hidden || !text.startsWith(position.current)) {
      if (queued.current !== null) cancelAnimationFrame(queued.current);
      queued.current = null;
      publish(text);
      return;
    }
    if (queued.current !== null) return;
    // Keep a burst's largest backlog as the pace floor. Once input pauses, even a
    // long paste catches up within twelve frames without jumping to the end.
    let minimumStep = 2;
    const advance = () => {
      queued.current = null;
      const text = latest.current;
      const start = position.current.length;
      const left = text.length - start;
      if (left <= 3 || reduced.matches || document.hidden) {
        publish(text);
        return;
      }
      minimumStep = Math.max(minimumStep, Math.ceil(left / 12));
      const offset = Math.max(minimumStep, Math.ceil(left / 4));
      const part = graphemes.segment(text.slice(start)).containing(offset - 1);
      const end = part ? start + part.index + part.segment.length : text.length;
      publish(text.slice(0, end));
      if (end < text.length) queued.current = requestAnimationFrame(advance);
    };
    queued.current = requestAnimationFrame(advance);
  }, [text, live]);
  return <MarkdownText reply text={live && text.startsWith(shown) ? shown : text} />;
}
