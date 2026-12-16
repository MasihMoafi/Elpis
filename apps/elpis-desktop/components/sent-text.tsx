"use client";

import { Fragment, memo } from "react";
import katex from "katex";
import { displaySentEmoji } from "@/components/custom-emoji";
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

// Only infer complete, short expressions. A single "<" can be part of a face or ordinary text.
const expression = new RegExp(
  /(?<![\p{L}\p{N}_.\\$^]|\*\*)/u.source +
  "(?:" + [
    /([a-zA-Z]|\d+|\([a-zA-Z0-9+\- ]{1,40}\))[ \t]*(?:\*\*|\^)[ \t]*(-?\d+|[a-zA-Z]|\([a-zA-Z0-9+\- ]{1,40}\))/.source,
    /[a-zA-Z][ \t]*(>=|<=)[ \t]*-?\d+(?:\.\d+)?/.source,
    /[a-zA-Z][ \t]*\*[ \t]*\([ \t]*[a-zA-Z][ \t]*[+\-][ \t]*(?:[a-zA-Z]|\d+)[ \t]*\)/.source,
  ].join("|") + ")" +
  /(?![\p{L}\p{N}_]|\.\d|\*\*|\^)/u.source,
  "gu",
);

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
  for (const match of text.matchAll(expression)) {
    const [raw, base, exponent, comparison] = match;
    if (/[a-z]{2}|\( *\)/i.test(raw)) continue;
    const source = base ? base + "^{" + exponent + "}"
      : comparison ? raw.replace(comparison, comparison === ">=" ? "\\ge " : "\\le ")
      : raw.replace("*", "\\cdot ");
    if (at < match.index) yield { raw: text.slice(at, match.index) };
    yield { raw, source };
    at = match.index + raw.length;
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
// Preview just the nearest formula on the caret line, even in a long pasted draft.
export const DraftMath = memo(function DraftMath({ text, caret }: { text: string; caret: number }) {
  if (!/[*^$\\]|[<>]=/.test(text)) return null;
  const start = text.slice(0, caret).lastIndexOf("\n") + 1;
  const newline = text.indexOf("\n", caret);
  const end = newline < 0 ? text.length : newline;
  let at = 0;
  let nearest: Part | undefined;
  let distance = Infinity;
  for (const part of messageParts(text)) {
    const after = at + part.raw.length;
    if (part.source && after > start && at < end) {
      const gap = Math.max(at - caret, caret - after, 0);
      if (gap < distance) {
        nearest = part;
        distance = gap;
      }
    }
    at = after;
    if (at >= end || distance === 0) break;
  }
  if (!nearest?.source) return null;
  const preview = math(nearest.source, nearest.raw, false);
  return preview && (
    <div role="group" onCopy={copyMath} aria-label="Math preview" dir="ltr" className="mb-1 max-h-20 overflow-auto py-1 text-sm">
      {preview}
    </div>
  );
});

export const SentText = memo(function SentText({ text }: { text: string }) {
  return <>{Array.from(messageParts(text), ({ raw, source, display, literal }, index) => (
    <Fragment key={index}>
      {source ? math(source, raw, !!display) ?? raw : literal ? raw : displaySentEmoji(raw)}
    </Fragment>
  ))}</>;
});
