"use client";

import { memo, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { RightClickMenu } from "@/components/action-menu";
import { useFileActions } from "@/components/file-actions";
import { api } from "@/lib/api";
import { braceFileRefs, parseCodeRef, parseHref, resolveRef, withoutTail, type FileRef } from "@/lib/file-refs";
import { openRef, useHost, type Entry } from "@/lib/files-pane";
import { isAudioPath } from "@/lib/audio-path.mts";
import "@/components/files-pane.css";

/** One default action for every local file reference. */
export function FileRefLink({
  target,
  children,
  label,
  className = "",
  current,
}: {
  target: FileRef;
  children: ReactNode;
  label?: string;
  className?: string;
  current?: boolean;
}) {
  const { cwd } = useHost(),
    [error, setError] = useState("");
  const found = resolveRef(target, cwd);
  const open = () => {
    setError("");
    if (!openRef(target, { onError: setError })) setError("Open a project folder to view this file.");
  };
  const openInFiles = () => {
    if (!isAudioPath(found.abs)) return open();
    setError(openRef(target, { asText: true }) ? "" : "Open a project folder to view this file.");
  };
  const actions = useFileActions(
    { abs: found.abs, rel: found.rel, inside: found.inside, ...(found.line === undefined ? {} : { line: found.line }) },
    setError,
    openInFiles,
  );
  const key = (event: KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open();
    }
  };
  return (
    <>
      <RightClickMenu
        actions={actions}
        area={
          <Button
            variant="link"
            size="content"
            data-slot="file-ref"
            type="button"
            aria-label={label}
            aria-current={current || undefined}
            className={`file-ref ${className}`}
            title={found.abs}
            onClick={event => {
              event.preventDefault();
              event.stopPropagation();
              open();
            }}
            onKeyDown={event => {
              if (event.key === "Enter" || event.key === " ") event.stopPropagation();
              key(event);
            }}
          />
        }
      >
        {children}
      </RightClickMenu>
      {error && (
        <span role="alert" className="file-ref-error">
          {error}
        </span>
      )}
    </>
  );
}

/** Resolve alternatives only on activation, without opening a tab for each missing file. */
function BraceFileLink({ word, refs }: { word: string; refs: FileRef[] }) {
  const { cwd } = useHost();
  const [error, setError] = useState("");
  const open = async () => {
    setError("");
    for (const ref of refs) {
      const { abs } = resolveRef(ref, cwd);
      const slash = abs.lastIndexOf("/");
      if (slash < 0) break;
      const folder = abs.slice(0, slash) || "/";
      const listing = await api<{ data: Entry[] }>(
        `/files/dir?cwd=${encodeURIComponent(folder)}&hidden=1`,
      ).catch(() => null);
      if (listing?.data.some(entry => !entry.dir && entry.name === abs.slice(slash + 1))) {
        if (!openRef({ ...ref, path: abs }, { onError: setError })) setError("Open a project folder to view this file.");
        return;
      }
    }
    setError("No matching file was found.");
  };
  return (
    <>
      <Button
        variant="link"
        size="content"
        data-slot="file-ref"
        type="button"
        className="file-ref"
        onClick={event => {
          event.preventDefault();
          event.stopPropagation();
          void open();
        }}
      >
        {word}
      </Button>
      {error && <span role="alert" className="file-ref-error">{error}</span>}
    </>
  );
}

/** Paths in plain tool output, commands, JSON or diagnostic messages stay plain text around actionable references. */
export const FilePathText = memo(function FilePathText({ text }: { text: string }) {
  const parts = text.split(
    /("(?:path|file_path|filename|file)"\s*:\s*"[^"\n]*"|"[^"\n]*"|'[^'\n]*'|(?<![^\s|;&<>])[^\s"'|;&<>]*[{}][^\s"'|;&<>]*|(?<![\p{L}\p{N}_:/{}])(?:\/|\.{1,2}\/)?[\p{L}\p{N}_.@()-]+(?:\/[\p{L}\p{N}_.@()-]+)+(?:[#:]L?\d+(?:-L?\d+|:\d+)?)?)/gu,
  );
  return (
    <>
      {parts.map((part, index) => {
        const field = /^("(?:path|file_path|filename|file)"\s*:\s*")([^"\n]+)(")$/.exec(part);
        if (field?.[2] !== undefined) {
          const ref = parseHref(field[2]);
          if (ref)
            return (
              <span key={index}>
                {field[1]}
                <FileRefLink target={ref}>{field[2]}</FileRefLink>
                {field[3]}
              </span>
            );
        }
        if (/[{}]/.test(part)) {
          const refs = braceFileRefs(part);
          return refs.length ? <BraceFileLink key={part + index} word={part} refs={refs} /> : part;
        }
        const quoted = part.startsWith('"') || part.startsWith("'"),
          value = quoted ? part.slice(1, -1) : withoutTail(part);
        const ref =
          parseCodeRef(value) ??
          (parseCodeRef(value.split("#")[0] ?? "") ? parseHref(value) : null) ??
          (quoted && /\/[^/]+\.\w+(?:[#:]|$)/u.test(value) ? parseHref(value) : null);
        return ref ? (
          <span key={index}>
            {quoted ? part[0] : ""}
            <FileRefLink target={ref}>{value}</FileRefLink>
            {quoted ? part[0] : part.slice(value.length)}
          </span>
        ) : (
          part
        );
      })}
    </>
  );
});
