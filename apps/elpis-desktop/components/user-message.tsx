"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  EyeOff,
  FileText,
  Pencil,
  Reply,
  Trash2,
  Undo2,
} from "lucide-react";
import { MoreMenu, RightClickMenu, type MenuAction } from "@/components/action-menu";
import { Button } from "@/components/ui/button";
import { MessageInput } from "@/components/message-input";
import { SentText } from "@/components/sent-text";
import { CopyButton } from "@/components/markdown-text";
import { copyMath } from "@/lib/copy-math";
import { plainText } from "@/lib/message-copy";
import { InkRow } from "@/components/ink-row";
import { messageDomId } from "@/lib/message-reply";
import { isSendKey } from "@/lib/preferences";
import type { VersionControl } from "@/lib/turn-replacement";

/** What a person can do with a message: the hover buttons, the "…" and the right-click menu all draw this one list.
 * `menuLabel` is the item's words in the menus (the hover button keeps its short name); `menuOnly` items have no hover button. */
export type MessageAction = MenuAction & {
  title?: string;
  copy?: () => string;
  menuLabel?: string;
  menuOnly?: boolean;
};

export const write = (value: string) => void navigator.clipboard.writeText(value).catch(() => {});

/** "Copy as Markdown": the message as written; the hover button copies the same. */
export const copyAction = (label: string, text: () => string): MessageAction => ({
  id: "copy",
  label,
  menuLabel: "Copy as Markdown",
  icon: <Copy size={14} />,
  copy: text,
  run: () => write(text()),
});

/** "Copy text": the message as a reader sees it, without the Markdown marks. */
export const copyTextAction = (markdown: () => string, markup = true): MessageAction => ({
  id: "copy-text",
  label: "Copy text",
  icon: <FileText size={14} />,
  menuOnly: true,
  run: () => write(markup ? plainText(markdown()) : markdown()),
});

export const replyAction = (reply?: () => void): MessageAction[] =>
  reply ? [{ id: "reply", label: "Reply", icon: <Reply size={14} />, run: reply }] : [];

export const rewindAction = (rewind?: () => void): MessageAction[] =>
  rewind ? [{ id: "rewind", label: "Rewind to here", icon: <Undo2 size={14} />, menuOnly: true, run: rewind }] : [];

/** Delete: this exchange (the newest) or this exchange and those after it; Undo brings them back until the next send. */
export type DeleteControl = { label: string; run: () => void } | { hide: () => void };

export const deleteAction = (remove?: DeleteControl): MessageAction[] =>
  !remove ? [] : "hide" in remove
    ? [{ id: "hide", label: "Hide this message in this chat", icon: <EyeOff size={14} />, menuOnly: true, run: remove.hide }]
    : [{ id: "delete", label: remove.label, icon: <Trash2 size={14} />, menuOnly: true, run: remove.run }];

export const menuActions = (actions: MessageAction[]): MenuAction[] =>
  actions.map(action => ({ ...action, label: action.menuLabel ?? action.label }));

export function MessageButtons({ actions }: { actions: MessageAction[] }) {
  return (
    <>
      {actions
        .filter(action => !action.menuOnly)
        .map(action =>
          action.copy ? (
            <CopyButton key={action.id} label={action.label} text={action.copy} />
          ) : (
            <Button
              key={action.id}
              variant="ghost"
              size="icon-xs"
              aria-label={action.label}
              title={action.title ?? action.label}
              onClick={action.run}
            >
              {action.icon}
            </Button>
          ),
        )}
      <MoreMenu actions={menuActions(actions)} label="More message actions" title="More actions" />
    </>
  );
}

/** ChatGPT's ‹ 2 / 2 › under an edited message: the other versions of it, one click away. */
export function MessageVersions({ version }: { version: VersionControl }) {
  return (
    <span className="message-versions" role="group" aria-label="Message versions">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Previous version"
        title="Previous version"
        disabled={!version.onPrevious}
        onClick={version.onPrevious}
      >
        <ChevronLeft size={14} />
      </Button>
      <span className="text-xs tabular-nums text-muted-foreground">
        {version.index} / {version.count}
      </span>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Next version"
        title="Next version"
        disabled={!version.onNext}
        onClick={version.onNext}
      >
        <ChevronRight size={14} />
      </Button>
    </span>
  );
}

/** How tall a message of his may be before it folds: about twelve lines. Matches `.message-body[data-clamped]`. */
export const LONG_MESSAGE_PX = 288;

/** Sending an edit replaces this message and every later turn through Elpis (thread/revert), then starts the edited turn;
 * the message's attachments go with the edited text, and the chat as it was stays reachable as the previous version. */
export function UserMessage({
  body,
  bodyContent,
  attachments,
  attachmentContent,
  copyText,
  onEdit,
  onRewind,
  onDelete,
  editBlockedReason,
  editNote,
  editDraft,
  onEditDraftChange,
  editPending,
  editAwaitingRecord,
  editError,
  time,
  onReply,
  reference,
  replyContent,
  version,
}: {
  version?: VersionControl | undefined;
  onDelete?: DeleteControl | undefined;
  onReply?: (() => void) | undefined;
  reference?: string | undefined;
  replyContent?: React.ReactNode;
  body: string;
  bodyContent?: React.ReactNode;
  attachments: string[];
  attachmentContent?: React.ReactNode;
  copyText?: string;
  onEdit?: ((text: string) => Promise<void>) | undefined;
  onRewind?: (() => void) | undefined;
  editBlockedReason?: string | undefined;
  /** What sending an edit does, where it is not the usual replacement. */
  editNote?: string | undefined;
  editDraft?: string | undefined;
  onEditDraftChange?: ((value: string | null) => void) | undefined;
  editError?: string | undefined;
  editAwaitingRecord?: boolean | undefined;
  editPending?: boolean | undefined;
  time?: number | undefined;
}) {
  const [localEditing, setEditing] = useState(false);
  const [localDraft, setLocalDraft] = useState(body);
  const [localBusy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const busy = localBusy || !!editPending;
  const editing = onEditDraftChange ? editDraft !== undefined : localEditing,
    draft = onEditDraftChange ? (editDraft ?? body) : localDraft;
  const setDraft = (value: string) => (onEditDraftChange ? onEditDraftChange(value) : setLocalDraft(value));
  const cancel = () => {
    if (onEditDraftChange) onEditDraftChange(null);
    else {
      setEditing(false);
      setLocalDraft(body);
    }
    setError("");
  };
  async function save() {
    if (busy || !onEdit || !draft.trim()) return;
    setBusy(true);
    setError("");
    try {
      await onEdit(draft);
      if (!onEditDraftChange) setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  // A long message of his shows its first lines, with a chevron to open the rest, as ChatGPT does (27 Oct: "when a
  // message is too long there should be an option to collapse it"); the chevron sits in the message, not elsewhere.
  const editForm = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const editStart = useRef<{ offset: number | undefined; scroll: number } | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  const folded = long && !open;
  const markOverflow = (node: HTMLDivElement) => {
    node.toggleAttribute("data-more-below", node.hasAttribute("data-clamped") && node.scrollHeight - node.clientHeight - node.scrollTop > 1);
  };
  useLayoutEffect(() => {
    const element = bodyRef.current;
    if (!element || editing) return;
    const check = () => {
      setLong(element.scrollHeight > LONG_MESSAGE_PX + 8);
      markOverflow(element);
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(element);
    return () => observer.disconnect();
  }, [body, editing, folded]);
  useLayoutEffect(() => {
    const input = field.current;
    if (!editing || !input) return;
    const start = editStart.current;
    editStart.current = null;
    input.focus({ preventScroll: true });
    const offset = start?.offset ?? (input.scrollHeight > input.clientHeight ? 0 : input.value.length);
    input.setSelectionRange(offset, offset);
    input.scrollTop = start?.scroll ?? 0;
  }, [editing]);
  const whole = () => copyText ?? [body, ...attachments].filter(Boolean).join("\n");
  const startEditing = (offset?: number) => {
    if ((!onEdit && !editAwaitingRecord) || busy || editing) return;
    editStart.current = { offset, scroll: bodyRef.current?.scrollTop ?? 0 };
    setDraft(body);
    setError("");
    setEditing(true);
  };
  const editFromPointer = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!(target instanceof Element) || target.closest("a, button, input, textarea, select, summary, [role=button], [role=link]")) return;
    // A drag also ends with a click. Leave its selection intact for Copy and Quote.
    if (event.type === "click" && window.getSelection()?.isCollapsed === false) return;
    const element = bodyRef.current;
    if (!element?.contains(target)) {
      if (event.type === "dblclick" && target === event.currentTarget) startEditing();
      return;
    }
    // A rendered formula or link can have different offsets from its source.
    const caret = document.caretPositionFromPoint?.(event.clientX, event.clientY);
    if (caret && element.contains(caret.offsetNode) && element.textContent === body) {
      const prefix = document.createRange();
      prefix.setStart(element, 0);
      prefix.setEnd(caret.offsetNode, caret.offset);
      startEditing(prefix.toString().length);
    } else startEditing();
  };
  const actions: MessageAction[] = [
    ...replyAction(onReply),
    copyTextAction(whole, false),
    copyAction("Copy message", whole),
    ...(onEdit || editAwaitingRecord
      ? [
          {
            id: "edit",
            label: "Edit message",
            menuLabel: "Edit and retry",
            title: "Edit and resend",
            icon: <Pencil size={14} />,
            run: () => startEditing(),
          },
        ]
      : []),
    ...rewindAction(onRewind),
    ...deleteAction(onDelete),
  ];
  return (
    <RightClickMenu
      actions={menuActions(actions)}
      area={
        <div
          className="user-turn"
          id={reference ? messageDomId(reference) : undefined}
          data-message-reference={onReply ? reference : undefined}
          tabIndex={reference ? -1 : undefined}
        />
      }
    >
      <div
        className={editing ? "message user editing" : "message user"}
        onClick={editing ? undefined : editFromPointer}
        onDoubleClick={editing ? undefined : editFromPointer}
      >
        {replyContent}
        <div
          ref={bodyRef}
          onCopy={editing ? undefined : copyMath}
          className="message-body"
          dir="auto"
          data-clamped={folded ? "" : undefined}
          tabIndex={folded && !editing ? 0 : undefined}
          onScroll={event => markOverflow(event.currentTarget)}
        >
          {editing ? (
            <>
              <div aria-hidden="true" className="message-edit-size">
                {draft}
                {draft.endsWith("\n") && "\u200b"}
              </div>
              <MessageInput
                ref={field}
                variant="inline"
                dir="auto"
                form={editForm}
                aria-label="Edited message"
                aria-describedby={`${editForm}-note`}
                value={draft}
                disabled={busy}
                onChange={event => setDraft(event.target.value)}
                onKeyDown={event => {
                  if (event.key === "Escape" && !busy) {
                    event.preventDefault();
                    event.stopPropagation();
                    cancel();
                  } else if (isSendKey(event)) {
                    event.preventDefault();
                    if (!event.repeat) event.currentTarget.form?.requestSubmit();
                  }
                }}
              />
            </>
          ) : (bodyContent ?? <SentText text={body} />)}
        </div>
        {long && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="message-fold"
            aria-expanded={open}
            aria-label={open ? "Collapse message" : "Show the whole message"}
            title={open ? "Collapse" : "Show all"}
            onClick={() => setOpen(value => !value)}
          >
            {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </Button>
        )}
        {attachmentContent ||
          (attachments.length > 0 && (
            <ul className="mt-2 space-y-1 text-sm" aria-label="Message attachments">
              {attachments.map((label, index) => (
                <li key={index}>{label}</li>
              ))}
            </ul>
          ))}
        {!editing && !body && !attachments.length && <span>Message content unavailable.</span>}
      </div>
      {editing ? (
        <form
          id={editForm}
          className="message-edit-actions"
          aria-label="Edit message"
          onSubmit={event => {
            event.preventDefault();
            void save();
          }}
          onClickCapture={event => {
            // A second click on a moving target must not submit or discard an edit.
            if (event.detail > 1) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
        >
          <span id={`${editForm}-note`} className="text-xs text-muted-foreground">
            {editAwaitingRecord ? "Saving the original message…" : editNote ?? "Replaces this and later messages."}
            {!editNote && <span className="sr-only"> Attachments stay with the message. You can reopen the earlier version.</span>}
          </span>
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={cancel}>
              Cancel
            </Button>
            <Button type="submit" size="xs" disabled={busy || !onEdit || !draft.trim()}>
              {busy ? "Sending…" : "Send"}
            </Button>
          </div>
          {(editError || error) && (
            <p role="alert" className="w-full text-right text-sm text-destructive">
              {editError || error}
            </p>
          )}
        </form>
      ) : (
        <InkRow className="message-actions">
          {time && (
            <time
              className="message-time"
              dateTime={new Date(time).toISOString()}
              title={new Date(time).toLocaleString()}
            >
              {new Date(time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
            </time>
          )}
          {version && <MessageVersions version={version} />}
          <MessageButtons actions={actions} />
          {!onEdit && editBlockedReason && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Why editing is unavailable"
              title={editBlockedReason}
              onClick={() => setError(previous => (previous ? "" : editBlockedReason))}
            >
              <Pencil size={14} />
            </Button>
          )}
        </InkRow>
      )}
      {!editing && error && (
        <p role="status" className="mb-3 text-xs text-muted-foreground">
          {error}
        </p>
      )}
    </RightClickMenu>
  );
}
