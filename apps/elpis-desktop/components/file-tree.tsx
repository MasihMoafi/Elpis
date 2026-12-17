"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { useTreeWindow } from "@/components/file-tree-window";
import { ChevronRight } from "lucide-react";
import { FolderIcon } from "@/components/elpis-icons";
import { RightClickMenu } from "@/components/action-menu";
import { useFileActions } from "@/components/file-actions";
import { fileKind } from "@/components/file-cards";
import { SearchField } from "@/components/ui/search-field";
import { api } from "@/lib/api";
import {
  loadDir,
  loadNames,
  openFile,
  openRef,
  paneIn,
  refresh,
  select as selectPath,
  toggleDir,
  treeRows,
  useFiles,
  type FilesState,
  type Names,
  type Pane,
  type Row,
} from "@/lib/files-pane";
import { isAudioPath } from "@/lib/audio-path.mts";
import { rankFiles } from "@/lib/mentions";
import { errorText, plainMessage } from "@/lib/error-text.mts";

const SHOWN = 200;
type Match = { path: string; line: number; text: string };
const pad = (depth: number) => 10 + depth * 14;
const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const message = (cause: unknown) => plainMessage(errorText(cause, "Could not search."));

/** One line of the tree or of a list of finds: a folder (with its chevron), a file, or a file found by name (its folder beside
 * it). A click opens a folder or previews a file; a double click or Enter keeps it; the right-click menu is `fileActions`. */
const TreeRow = memo(function TreeRow({
  cwd,
  path,
  name,
  depth,
  position,
  siblings,
  dir,
  expanded,
  selected,
  current,
  flash,
  tab,
  where,
  onError,
  onOpen,
}: {
  cwd: string;
  path: string;
  name: string;
  depth: number;
  position?: number;
  siblings?: number;
  dir: boolean;
  expanded?: boolean;
  selected: boolean;
  current: boolean;
  flash: boolean;
  tab: boolean;
  where?: string;
  onError: (message: string) => void;
  onOpen: (path: string, dir: boolean, keep: boolean) => void;
}) {
  const actions = useFileActions({ abs: `${cwd.replace(/\/+$/, "")}/${path}`, rel: path, inside: true, dir }, onError);
  const Icon = dir ? FolderIcon : fileKind(name).Icon;
  const click = (event: MouseEvent) => onOpen(path, dir, event.detail !== 1);
  const area = (
    <div
      role="treeitem"
      aria-level={depth + 1}
      aria-posinset={position}
      aria-setsize={siblings}
      aria-expanded={dir ? !!expanded : undefined}
      aria-selected={selected}
      aria-current={current || undefined}
      tabIndex={tab ? 0 : -1}
      data-path={path}
      data-dir={dir || undefined}
      data-flash={flash || undefined}
      className="tree-row"
      style={{ paddingInlineStart: pad(depth) }}
      title={path}
      onClick={click}
    />
  );
  return (
    <RightClickMenu actions={actions} area={area}>
      {dir ? (
        <ChevronRight size={14} className={`tree-chevron${expanded ? " open" : ""}`} />
      ) : (
        <span className="tree-chevron" />
      )}
      <Icon size={15} className="tree-icon" strokeWidth={1.6} />
      <span className="tree-name">{name}</span>
      {where && <span className="tree-where">{where}</span>}
    </RightClickMenu>
  );
});

/** `text` with the places `query` occurs (ignoring case) marked. */
function marked(text: string, query: string) {
  const lower = text.toLowerCase(),
    needle = query.toLowerCase(),
    parts: React.ReactNode[] = [];
  let at = 0;
  for (let hit = needle ? lower.indexOf(needle) : -1; hit >= 0; hit = lower.indexOf(needle, at)) {
    parts.push(text.slice(at, hit), <mark key={hit}>{text.slice(hit, hit + needle.length)}</mark>);
    at = hit + needle.length;
  }
  return [...parts, text.slice(at)];
}

type TreeProps = { cwd: string; onOpenFile?: (path: string, keep: boolean, line?: number) => void };
type TreeContent = TreeProps & Pick<Pane, "hidden" | "expanded" | "selected" | "active" | "reveal"> & {
  dirs: FilesState["dirs"];
  names: Names | undefined;
};

/** Document edits change the Files store, but the tree only needs the listing and navigation state. */
export function FileTree(props: TreeProps) {
  const files = useFiles();
  const { hidden, expanded, selected, active, reveal } = paneIn(files, props.cwd);
  return (
    <FileTreeContent
      {...props}
      hidden={hidden}
      expanded={expanded}
      selected={selected}
      active={active}
      reveal={reveal}
      dirs={files.dirs}
      names={files.names[props.cwd]}
    />
  );
}

const FileTreeContent = memo(function FileTreeContent({
  cwd, onOpenFile, hidden, expanded, selected, active, reveal, dirs, names,
}: TreeContent) {
  const [filter, setFilter] = useState(""),
    [problem, setProblem] = useState(""),
    [focus, setFocus] = useState<string | null>(null),
    [flash, setFlash] = useState<string | null>(null);
  const [found, setFound] = useState<{ q: string; rows?: Match[]; truncated?: boolean; error?: string } | null>(null);
  const box = useRef<HTMLDivElement>(null),
    done = useRef(0);
  const mode = filter.startsWith("?") ? "contents" : filter.trim() ? "names" : "tree";
  const query = mode === "contents" ? filter.slice(1) : "";

  useEffect(() => {
    refresh(cwd);
  }, [cwd]);
  useEffect(() => {
    for (const dir of ["", ...expanded]) void loadDir(cwd, dir, hidden);
  }, [cwd, hidden, expanded]);
  useEffect(() => {
    if (mode === "names") void loadNames(cwd);
  }, [mode, cwd]);
  useEffect(() => {
    if (mode !== "contents" || !query.trim()) {
      setFound(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      api<{ data: Match[]; truncated: boolean }>(
        `/files/search?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(query)}`,
      ).then(
        result => live && setFound({ q: query, rows: result.data, truncated: result.truncated }),
        cause => live && setFound({ q: query, error: message(cause) }),
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [mode, query, cwd]);

  const rows = useMemo(() => treeRows(cwd, { expanded, hidden }, dirs), [cwd, expanded, hidden, dirs]);
  const ranked = useMemo(
    () => (mode === "names" && Array.isArray(names) ? rankFiles(names, filter) : []),
    [mode, names, filter],
  );

  // A file asked for from a reply: bring its row into view once the folders on the way have been read, and mark it for a moment.
  useEffect(() => {
    if (!reveal || done.current === reveal || !selected || mode !== "tree") return;
    const row = [...(box.current?.querySelectorAll<HTMLElement>("[data-path]") ?? [])].find(
      item => item.dataset.path === selected,
    );
    if (!row) return;
    done.current = reveal;
    row.scrollIntoView({ block: "nearest" });
    setFlash(selected);
    const timer = setTimeout(() => setFlash(null), 1200);
    return () => clearTimeout(timer);
  }, [reveal, selected, rows, mode]);

  const open = useCallback(
    (path: string, dir: boolean, keep: boolean, line?: number) => {
      selectPath(cwd, path);
      setFocus(path);
      setProblem("");
      if (dir) toggleDir(cwd, path);
      else if (isAudioPath(path)) {
        if (!openRef({ path: `${cwd.replace(/\/+$/, "")}/${path}` }, { onError: setProblem })) setProblem("Open a project folder to play this file.");
      } else if (onOpenFile) onOpenFile(path, keep, line);
      else void openFile(cwd, path, { preview: !keep, ...(line === undefined ? {} : { line, endLine: line }) });
    },
    [cwd, onOpenFile],
  );
  const onError = useCallback((text: string) => setProblem(text), []);

  const entries = useMemo(
    () => rows.filter((row): row is Extract<Row, { kind: "entry" }> => row.kind === "entry"),
    [rows],
  );
  const stop =
    mode === "tree"
      ? selected && entries.some(row => row.path === selected)
        ? selected
        : entries[0]?.path
      : focus;
  const windowed = mode === "tree" && rows.length > 100;
  const visible = useTreeWindow(box, rows, windowed, stop, focus);
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const here = document.activeElement;
    if (!(here instanceof HTMLElement) || !here.matches('[role="treeitem"]') ||
        !box.current?.contains(here) || event.ctrlKey || event.metaKey || event.altKey) return;
    const path = here.dataset.path ?? "",
      dir = !!here.dataset.dir,
      expanded = here.getAttribute("aria-expanded") === "true";
    // Tree navigation follows the complete listing. Search can contain several
    // different lines from one file, so keep its individual elements as targets.
    const items = mode === "tree" ? entries.map(row => row.path) : [...box.current.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    const at = items.findIndex(item => typeof item === "string" ? item === path : item === here);
    if (at < 0) return;
    const go = (item?: HTMLElement | string) => {
      if (!item) return;
      event.preventDefault();
      if (typeof item !== "string") return item.focus();
      const target = () => box.current?.querySelector<HTMLElement>('[data-path="' + CSS.escape(item) + '"]');
      if (!target()) flushSync(() => setFocus(item));
      target()?.focus();
    };
    if (event.key === "ArrowDown") go(items[at + 1]);
    else if (event.key === "ArrowUp") go(items[at - 1]);
    else if (event.key === "Home") go(items[0]);
    else if (event.key === "End") go(items.at(-1));
    else if (event.key === "ArrowRight" && mode === "tree" && dir) {
      event.preventDefault();
      if (!expanded) toggleDir(cwd, path);
      else go(items[at + 1]);
    } else if (event.key === "ArrowLeft" && mode === "tree") {
      event.preventDefault();
      if (dir && expanded) toggleDir(cwd, path);
      else go(items.find(item => item === folderOf(path)));
    } else if ((event.key === "Enter" || event.key === " ") && here.dataset.line === undefined) {
      event.preventDefault();
      open(path, dir, true);
    } else if ((event.key === "Enter" || event.key === " ") && here.dataset.line !== undefined) {
      event.preventDefault();
      here.click();
    }
  };

  const note = (text: string) => (
    <p className="files-note" role="status">
      {text}
    </p>
  );
  const rowFor = (path: string, where?: string) => (
    <TreeRow
      key={`f:${path}`}
      cwd={cwd}
      path={path}
      name={path.slice(path.lastIndexOf("/") + 1)}
      depth={0}
      dir={false}
      selected={selected === path}
      current={active === path}
      flash={false}
      tab={false}
      {...(where === undefined ? {} : { where })}
      onError={onError}
      onOpen={open}
    />
  );

  let body: React.ReactNode;
  if (mode === "contents") {
    if (!query.trim()) body = note("Type after ? to search file contents");
    else if (!found || found.q !== query) body = note("Searching files…");
    else if (found.error)
      body = (
        <p className="files-note files-error" role="alert">
          {found.error}
        </p>
      );
    else if (!found.rows?.length) body = note("No matches in file contents");
    else {
      const groups: { path: string; rows: Match[] }[] = [];
      for (const row of found.rows) {
        const last = groups.at(-1);
        if (last?.path === row.path) last.rows.push(row);
        else groups.push({ path: row.path, rows: [row] });
      }
      body = (
        <>
          {groups.map(group => (
            <div key={group.path} role="presentation">
              {rowFor(group.path, folderOf(group.path))}
              {group.rows.map(row => (
                <div
                  key={`${row.path}:${row.line}`}
                  role="treeitem"
                  aria-level={2}
                  aria-selected={false}
                  tabIndex={focus === `${row.path}:${row.line}` ? 0 : -1}
                  data-path={row.path}
                  data-line={row.line}
                  className="tree-row tree-match"
                  style={{ paddingInlineStart: pad(1) }}
                  onFocus={() => setFocus(`${row.path}:${row.line}`)}
                  onClick={event => open(row.path, false, event.detail !== 1, row.line)}
                >
                  <span className="tree-line">{row.line}</span>
                  <span className="tree-snippet">{marked(row.text, query)}</span>
                </div>
              ))}
            </div>
          ))}
          {found.truncated && note(`Only the first ${found.rows.length} matches are shown. Keep typing to narrow.`)}
        </>
      );
    }
  } else if (mode === "names") {
    if (names === "error")
      body = (
        <p className="files-note files-error" role="alert">
          Couldn’t read this folder.
        </p>
      );
    else if (!Array.isArray(names)) body = note("No files to show yet. Type to search.");
    else if (!ranked.length) body = note("No matching files");
    else
      body = (
        <>
          {ranked.slice(0, SHOWN).map(path => rowFor(path, folderOf(path)))}
          {ranked.length > SHOWN && note(`${ranked.length - SHOWN} more files. Keep typing to narrow.`)}
        </>
      );
  } else if (!rows.length)
    body = note(
      files.dirs[`${cwd}\0\0${hidden ? 1 : 0}`]?.status === "error" ? "Couldn’t read this folder." : "Loading…",
    );
  else
    body = visible.map(row =>
      row.kind === "gap" ? (
        <div key={"\0gap-" + row.start} aria-hidden="true" style={{ height: "calc(var(--tree-height) * " + row.count + ")" }} />
      ) : row.kind === "note" ? (
        <p key={row.key} className="files-note tree-note" style={{ paddingInlineStart: pad(row.depth) }}>
          {row.text}
        </p>
      ) : (
        <TreeRow
          key={row.path}
          cwd={cwd}
          path={row.path}
          name={row.name}
          depth={row.depth}
          position={row.position}
          siblings={row.siblings}
          dir={row.dir}
          expanded={row.expanded}
          selected={selected === row.path}
          current={active === row.path}
          flash={flash === row.path}
          tab={stop === row.path}
          onError={onError}
          onOpen={open}
        />
      ),
    );

  return (
    <>
      <div className="tree-head">
        <SearchField
          className="tree-filter"
          type="text"
          aria-label="Filter files"
          placeholder="Filter files… (? for contents)"
          value={filter}
          spellCheck={false}
          autoComplete="off"
          onChange={event => setFilter(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Escape" && filter) {
              event.preventDefault();
              event.stopPropagation();
              setFilter("");
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              box.current?.querySelector<HTMLElement>('[role="treeitem"]')?.focus();
            }
          }}
        />
      </div>
      <div
        ref={box}
        role="tree"
        aria-label="Project files"
        className="tree-list"
        data-windowed={windowed || undefined}
        onFocusCapture={event => {
          if (mode === "tree" && event.target.dataset.path) setFocus(event.target.dataset.path);
        }}
        onKeyDown={keys}
      >
        {body}
      </div>
      {problem && (
        <p role="alert" className="files-note files-error">
          {problem}
        </p>
      )}
    </>
  );
});
