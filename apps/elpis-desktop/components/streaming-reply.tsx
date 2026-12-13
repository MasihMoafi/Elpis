"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { MarkdownText } from "@/components/markdown-text";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Pace only new text. A loaded transcript, correction or terminal event is always exact. */
export function StreamingReply({ text, live }: { text: string; live: boolean }) {
  const [shown, setShown] = useState(text);
  const position = useRef(shown);
  useLayoutEffect(() => {
    if (text === position.current) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const publish = (next: string) => {
      position.current = next;
      setShown(next);
    };
    if (!live || reduced.matches || document.hidden || !text.startsWith(position.current)) {
      publish(text);
      return;
    }
    let frame = 0;
    const advance = () => {
      const start = position.current.length;
      const left = text.length - start;
      if (left <= 3 || left > 4096 || reduced.matches || document.hidden) {
        publish(text);
        return;
      }
      // Smooth a burst over a handful of frames. A continuous stream catches up as its backlog grows.
      const offset = Math.max(2, Math.ceil(left / 4));
      const part = graphemes.segment(text.slice(start)).containing(offset - 1);
      const end = part ? start + part.index + part.segment.length : text.length;
      publish(text.slice(0, end));
      if (end < text.length) frame = requestAnimationFrame(advance);
    };
    frame = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(frame);
  }, [text, live]);
  return <MarkdownText text={live && text.startsWith(shown) ? shown : text} />;
}
