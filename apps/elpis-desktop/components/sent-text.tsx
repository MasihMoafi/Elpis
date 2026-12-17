"use client";

import { Fragment, memo, useDeferredValue } from "react";
import katex from "katex";
import { displaySentEmoji } from "@/components/custom-emoji";
import { chatMath } from "@/lib/chat-math";
import { copyMath } from "@/lib/copy-math";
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

// Keep the native textarea in charge of selection, undo, copying and sending.
// Bound the cost of large pastes while showing related expressions together.
type PreviewDraft = { text: string; caret: number };

export function DraftMath({ draft }: { draft: PreviewDraft }) {
  const preview = useDeferredValue(draft);
  return <FormulaLine {...preview} />;
}

const FormulaLine = memo(function FormulaLine({ text, caret }: PreviewDraft) {
  if (!/sqrt|√|[*^$\\]|[<>]=/i.test(text)) return null;
  const start = text.slice(0, caret).lastIndexOf("\n") + 1;
  const newline = text.indexOf("\n", caret);
  const end = newline < 0 ? text.length : newline;
  let at = 0;
  const parts: { offset: number; source: string; raw: string }[] = [];
  for (const part of messageParts(text)) {
    const after = at + part.raw.length;
    if (part.source && after > start && at < end) {
      if (parts.length === 8) {
        if (at >= caret) break;
        parts.shift();
      }
      parts.push({ offset: at, source: part.source, raw: part.raw });
    }
    at = after;
    if (at >= end) break;
  }
  const previews = parts.map(({ offset, source, raw }) => {
    const result = math(source, raw, false);
    return result && <Fragment key={offset}>{result}</Fragment>;
  });
  return previews.some(Boolean) ? (
    <div role="group" onCopy={copyMath} aria-label="Math preview" dir="ltr"
      className="mb-1 flex max-h-24 flex-wrap items-center gap-x-4 gap-y-1 overflow-auto py-1 text-sm">
      {previews}
    </div>
  ) : null;
});

export const SentText = memo(function SentText({ text }: { text: string }) {
  return <>{Array.from(messageParts(text), ({ raw, source, display, literal }, index) => (
    <Fragment key={index}>
      {source ? math(source, raw, !!display) ?? raw : literal ? raw : displaySentEmoji(raw)}
    </Fragment>
  ))}</>;
});
