"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { revealToolEnd } from "@/components/step";
import { FilePathText } from "@/components/file-ref";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";

export function TextOutput({ value }: { value: unknown }) {
  const output = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    if (output.current?.closest(".step-input")) revealToolEnd(output.current);
  }, []);
  useLayoutEffect(() => {
    const node = output.current;
    if (node && following.current) node.scrollTop = node.scrollHeight;
  }, [value]);
  if (value === null || value === undefined || value === "") return null;
  return (
    <pre
      className="step-output"
      ref={output}
      onScroll={event => {
        const node = event.currentTarget;
        following.current = node.scrollHeight - node.clientHeight - node.scrollTop <= 2;
      }}
    >
      <code>
        <FilePathText text={typeof value === "string" ? value : JSON.stringify(value, null, 2)} />
      </code>
    </pre>
  );
}

function structured(value: unknown): unknown {
  if (typeof value !== "string") return value;
  if (value.length < 65536 && /^\s*[[{]/.test(value)) {
    try {
      return JSON.parse(value);
    } catch {
      // Shell logs can start with a timestamp or a partial record.
    }
  }
  return null;
}

function shorten(text: string, limit: number) {
  return text.length > limit ? text.slice(0, limit) + "…" : text;
}

// Show only fields the tool supplied. Do not infer success from the shape of the result.
function highlights(value: unknown) {
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  const lines: string[] = [];
  for (const key of ["error", "message", "summary", "title", "status", "count", "output"]) {
    const field = record[key];
    if (typeof field !== "number" && (typeof field !== "string" || !field.trim())) continue;
    const prefix = key === "count" ? "Count · " : key === "status" ? "Status · " : key === "error" ? "Error · " : "";
    lines.push(prefix + shorten(String(field).replace(/\s+/g, " "), 240));
  }
  const items = Array.isArray(value) ? value : record.results ?? record.items;
  if (Array.isArray(items)) {
    if (!lines.length) lines.push(`${items.length} ${items.length === 1 ? "item" : "items"}`);
    for (const row of items.slice(0, 3)) {
      const name = typeof row === "string" ? row : row?.title ?? row?.name ?? row?.path;
      if (typeof name === "string" && name.trim()) lines.push("• " + shorten(name, 120));
    }
  }
  return lines.slice(0, 5);
}

function excerpt(raw: string) {
  if (raw.length > 1200) return raw.slice(0, 240) + "\n…\n" + raw.slice(-480);
  const lines = raw.split("\n");
  return lines.length > 7 ? [...lines.slice(0, 2), "…", ...lines.slice(-3)].join("\n") : null;
}

export function ToolResult({ value }: { value: unknown }) {
  const [expanded, setExpanded] = useState(false);
  const lines = highlights(structured(value));
  const preview = lines.length ? null : excerpt(typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2));
  if (!lines.length && !preview) return <TextOutput value={value} />;
  return (
    <>
      {preview ? (
        <TextOutput value={preview} />
      ) : (
        <div className="step-results">
          {lines.map((line, index) => <p key={index}><FilePathText text={line} /></p>)}
        </div>
      )}
      <Disclosure className="step-input" onToggle={event => setExpanded(event.currentTarget.open)}>
        <DisclosureSummary>Full result</DisclosureSummary>
        {expanded && <TextOutput value={value} />}
      </Disclosure>
    </>
  );
}
