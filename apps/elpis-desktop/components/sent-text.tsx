"use client";

import { Fragment, memo, type ReactNode } from "react";
import katex from "katex";
import { displaySentEmoji } from "@/components/custom-emoji";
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
  if (!source.trim()) return fallback;
  try {
    const html = katex.renderToString(source, {
      trust: false, throwOnError: true, maxSize: 20, maxExpand: 500, displayMode,
    });
    return <span data-sent-source={fallback} dir="ltr" dangerouslySetInnerHTML={{ __html: html }} />;
  } catch {
    return fallback;
  }
}

function inferred(text: string) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const match of text.matchAll(expression)) {
    const [raw, base, exponent, comparison] = match;
    if (/[a-z]{2}|\( *\)/i.test(raw)) continue;
    const source = base ? base + "^{" + exponent + "}"
      : comparison ? raw.replace(comparison, comparison === ">=" ? "\\ge " : "\\le ")
      : raw.replace("*", "\\cdot ");
    parts.push(<Fragment key={match.index}>{displaySentEmoji(text.slice(at, match.index))}
      {math(source, raw, false)}</Fragment>);
    at = match.index + raw.length;
  }
  return <>{parts}{displaySentEmoji(text.slice(at))}</>;
}

function prose(text: string) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const match of text.matchAll(explicit)) {
    const [raw, url, block, inline, dollars, single] = match;
    if (single && isCurrency(text, match.index)) continue;
    parts.push(<Fragment key={match.index}>{inferred(text.slice(at, match.index))}
      {url ?? math(block ?? inline ?? dollars ?? single!, raw, !!(block || dollars))}</Fragment>);
    at = match.index + raw.length;
  }
  return <>{parts}{inferred(text.slice(at))}</>;
}

export const SentText = memo(function SentText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const { start, end } of codeRanges(text)) {
    parts.push(<Fragment key={start}>{prose(text.slice(at, start))}{text.slice(start, end)}</Fragment>);
    at = end;
  }
  return <>{parts}{prose(text.slice(at))}</>;
});
