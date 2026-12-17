"use client";

import { Fragment, memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import katex from "katex";
import { displaySentEmoji } from "@/components/custom-emoji";
import { chatMath } from "@/lib/chat-math";
import { codeRanges, isCurrency } from "@/lib/dollar-math";

// Only the display changes. Never send normalized text back into editing, history or the model.
const explicit = new RegExp([
  /(\b(?:[a-z][a-z\d+.\-]*:\/\/|www\.)\S+)/.source,
  /(?<!\\)\\\[([\s\S]+?)\\\]/.source,
  /(?<!\\)\\\(([^\n]+?)\\\)/.source,
  /(?<!\\)\$\$([^$]+)\$\$/.source,
  /(?<![\\$])\$(?![\s$])([^$\n]+?)(?<![\\\s])\$(?![\d$])/.source,
].join("|"), "giu");

function math(source: string, fallback: string, displayMode: boolean) {
  if (!source.trim()) return null;
  try {
    const html = katex.renderToString(source, {
      trust: false, throwOnError: true, maxSize: 20, maxExpand: 500, displayMode,
    });
    return <span data-sent-source={fallback} dir="ltr" dangerouslySetInnerHTML={{ __html: html }} />;
  } catch {
    return null;
  }
}

type Part = { raw: string; literal?: boolean; source?: string; display?: boolean };

function* inferred(text: string): Generator<Part> {
  let at = 0;
  for (const { index, raw, source } of chatMath(text)) {
    if (at < index) yield { raw: text.slice(at, index) };
    yield { raw, source };
    at = index + raw.length;
  }
  if (at < text.length) yield { raw: text.slice(at) };
}

function* prose(text: string): Generator<Part> {
  let at = 0;
  for (const match of text.matchAll(explicit)) {
    const [raw, url, block, inline, dollars, single] = match;
    if (single && isCurrency(text, match.index)) continue;
    yield* inferred(text.slice(at, match.index));
    yield url ? { raw, literal: true } : { raw, source: block ?? inline ?? dollars ?? single!, display: !!(block || dollars) };
    at = match.index + raw.length;
  }
  yield* inferred(text.slice(at));
}

function* messageParts(text: string): Generator<Part> {
  let at = 0;
  for (const { start, end } of codeRanges(text)) {
    yield* prose(text.slice(at, start));
    yield { raw: text.slice(start, end), literal: true };
    at = end;
  }
  yield* prose(text.slice(at));
}

// Keep the native edit buffer, undo history, and clipboard in source coordinates.
// Paint the whole sentence in its place. Reveal source inside a formula for fine edits.
type PreviewDraft = { text: string; caret: number };

// Only reuse formulas from this editor's preceding draft. A fresh HTML object makes
// React replace the typeset subtree, forcing a layout even for edits in adjacent prose.
function createDraftParser() {
  let previous = new Map<string, ReturnType<typeof math>>();
  return (text: string) => {
    const next = new Map<string, ReturnType<typeof math>>();
    const parts = draftParts(text, previous, next);
    previous = next;
    return parts;
  };
}

function draftParts(text: string, previous: ReadonlyMap<string, ReturnType<typeof math>>, next: Map<string, ReturnType<typeof math>>) {
  if (text.length > 12000 || !/sqrt|√|[*^$\\]|[<>]=/i.test(text)) return [];
  let at = 0, count = 0;
  const spans = [];
  for (const { raw, source } of messageParts(text)) {
    const rendered = source && source.length <= 256 && count < 48
      ? previous.get(raw) ?? math(source, raw, false)
      : null;
    if (rendered) {
      next.set(raw, rendered);
      count++;
    }
    spans.push({ at, raw, rendered });
    at += raw.length;
  }
  return count ? spans : [];
}

export const DraftMath = memo(function DraftMath({ draft: { text, caret }, literal }: { draft: PreviewDraft; literal: boolean }) {
  const [parse] = useState(createDraftParser);
  const spans = useMemo(() => parse(text), [parse, text]);
  const ink = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = ink.current;
    const mark = host?.querySelector<HTMLElement>(".draft-caret");
    if (literal || !host || !mark || host.scrollHeight <= host.clientHeight) return;
    if (mark.offsetTop < host.scrollTop) host.scrollTop = mark.offsetTop;
    else if (mark.offsetTop + mark.offsetHeight > host.scrollTop + host.clientHeight)
      host.scrollTop = mark.offsetTop + mark.offsetHeight - host.clientHeight;
  }, [text, caret, literal]);
  if (!spans.some(({ at, raw, rendered }) => rendered && (caret <= at || caret >= at + raw.length))) return null;
  const cursor = <span className="draft-caret" />;
  return (
    <div className={literal ? undefined : "draft-ink"} hidden={literal} aria-hidden="true" ref={ink}>
      {spans.map(({ at, raw, rendered }, index) => {
        const offset = caret - at;
        const editing = offset > 0 && offset < raw.length;
        return (
          <span key={index} data-offset={at}>
            {offset === 0 && cursor}
            {editing ? <>{raw.slice(0, offset)}{cursor}{raw.slice(offset)}</> : rendered ?? raw}
          </span>
        );
      })}
      {caret === text.length && cursor}
    </div>
  );
});

// A fraction can be much narrower than its source. Use the visible glyph for a click.
export function draftOffset(field: HTMLTextAreaElement, x: number, y: number) {
  const ink = field.parentElement?.querySelector(".draft-ink");
  if (!ink) return null;
  field.style.pointerEvents = "none";
  const point = document.caretRangeFromPoint(x, y);
  field.style.removeProperty("pointer-events");
  if (!point || !ink.contains(point.startContainer)) return null;
  const node = point.startContainer;
  const element = node instanceof Element ? node : node.parentElement;
  const part = element?.closest<HTMLElement>("[data-offset]");
  if (!part) return null;
  const start = Number(part.dataset.offset);
  const formula = part.querySelector<HTMLElement>("[data-sent-source]");
  if (formula) {
    const rect = formula.getBoundingClientRect();
    const length = formula.dataset.sentSource!.length;
    return start + Math.round(length * Math.min(1, Math.max(0, (x - rect.left) / rect.width)));
  }
  const range = document.createRange();
  range.setStart(part, 0);
  range.setEnd(node, point.startOffset);
  return start + range.toString().length;
}

export const SentText = memo(function SentText({ text }: { text: string }) {
  return <>{Array.from(messageParts(text), ({ raw, source, display, literal }, index) => (
    <Fragment key={index}>
      {source ? math(source, raw, !!display) ?? raw : literal ? raw : displaySentEmoji(raw)}
    </Fragment>
  ))}</>;
});
