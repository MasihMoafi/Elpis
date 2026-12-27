"use client";

import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, CornerDownLeft, LoaderCircle, Pencil, Trash2, X } from "lucide-react";
import { AttachIcon, SendIcon } from "@/components/elpis-icons";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import {
  clearFollowUps,
  removeFollowUp,
  sendAllFollowUps,
  sendFollowUpNow,
  takeFollowUp,
  useAwaitingCompaction,
  useFollowUps,
  useSendingFollowUp,
  type FollowUp,
} from "@/lib/follow-ups";
import { errorText } from "@/lib/error-text.mts";

type Props = {
  threadId?: string;
  activeTurnId?: string | undefined;
  sendDisabled?: boolean;
  onError?: (message: string) => void;
  onComplete?: (origin: Element | null) => void;
  onEdit?: (item: FollowUp) => void;
};

function Action({ label, children, disabled, run, expanded, sendQueue }: {
  sendQueue?: boolean;
  label: string;
  children: ReactNode;
  disabled?: boolean;
  run: (origin: Element) => void;
  expanded?: boolean;
}) {
  return (
    <Tooltip content={sendQueue ? `${label} (Ctrl+Enter in the empty composer)` : label}>
      <Button
        type="button"
        variant={sendQueue ? "secondary" : "ghost"}
        size="icon-sm"
        aria-label={label}
        aria-keyshortcuts={sendQueue ? "Control+Enter" : undefined}
        aria-expanded={expanded}
        disabled={!!disabled}
        onClick={event => run(event.currentTarget)}
      >
        {children}
      </Button>
    </Tooltip>
  );
}

const preview = (item: FollowUp) => {
  const read = item.imageRead;
  if (!read) return item.text.trim() ? item.text : item.attachments.map(file => file.name).join(", ");
  const status = read.state === "interrupted" ? "Edit to reattach" : read.state === "failed" ? "Retry in chat" : "Preparing";
  return [status, read.names.join(", "), item.text].filter(Boolean).join(" · ");
};

const row = "flex items-center gap-(--chat-control-gap) px-(--chat-content-inset) py-1";

export function QueuedFollowUps(props: Props) {
  const { threadId } = props;
  const items = useFollowUps(threadId);
  if (!threadId || !items.length) return null;
  return <Tray key={threadId} {...props} threadId={threadId} items={items} />;
}

function Tray({
  threadId, items, activeTurnId, sendDisabled, onError, onComplete, onEdit,
}: Props & { threadId: string; items: FollowUp[] }) {
  const [open, setOpen] = useState(true);
  const sending = useSendingFollowUp(threadId);
  const compacting = useAwaitingCompaction(threadId);
  const busy = !!sending;
  const multiple = items.length > 1;
  const count = `${items.length} message${multiple ? "s" : ""} queued`;
  const status = busy ? "Sending…" : items.some(item => item.unconfirmed)
    ? "Delivery unconfirmed. Check the chat before sending again." : compacting ? "Waiting for compaction…" : "";
  const send = (origin: Element, item?: FollowUp) => {
    const request = item
      ? sendFollowUpNow(threadId, item.id, activeTurnId)
      : sendAllFollowUps(threadId, activeTurnId);
    void request.then(() => onComplete?.(origin)).catch(error => onError?.(errorText(error)));
  };
  return (
    <div
      className="composer-card follow-up-tray @container mb-2 border bg-card text-sm"
      aria-busy={busy}
    >
      {status && <p role="status" className="px-(--chat-content-inset) py-1 text-xs">{status}</p>}
      {multiple && (
        <div className={row}>
          <Action label={open ? "Collapse queued messages" : "Expand queued messages"} expanded={open} run={() => setOpen(!open)}>
            {open ? <ChevronUp /> : <ChevronDown />}
          </Action>
          <span className="text-xs font-medium">{count}</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground" dir="auto">
            {!open && items[0] && preview(items[0])}
          </span>
          {open && (
            <Action label="Clear all" disabled={busy} run={origin => {
              clearFollowUps(threadId);
              onComplete?.(origin);
            }}>
              <Trash2 />
            </Action>
          )}
          <Action label="Send all" sendQueue disabled={busy || compacting || !!sendDisabled || items.some(item => item.imageRead)} run={origin => send(origin)}>
            {busy ? <LoaderCircle className="motion-safe:animate-spin" /> : <SendIcon size={18} />}
          </Action>
        </div>
      )}
      {(!multiple || open) && (
        <ul
          aria-label="Queued follow-ups"
          className={multiple ? "max-h-[clamp(3rem,25dvh,15rem)] divide-y overflow-y-auto overscroll-contain border-t" : ""}
        >
          {items.map(item => (
            <li key={item.id} className={row}>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5 @md:flex-row @md:items-center @md:gap-3">
                {!multiple && <span className="shrink-0 text-xs font-medium text-muted-foreground">{count}</span>}
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  {!!item.attachments.length && (
                    <AttachIcon aria-hidden="false" className="size-(--icon-size) shrink-0 text-muted-foreground" aria-label="Attachments" />
                  )}
                  <span className="line-clamp-2 min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere" dir="auto" title={preview(item)}>
                    {preview(item)}
                  </span>
                </div>
              </div>
              <Action label="Send now" sendQueue={!multiple} disabled={busy || compacting || !!sendDisabled || !!item.imageRead} run={origin => send(origin, item)}>
                {sending === item.id ? <LoaderCircle className="motion-safe:animate-spin" /> : <CornerDownLeft />}
              </Action>
              {onEdit && (
                <Action label="Edit in composer" disabled={busy || (!!item.imageRead && item.imageRead.state !== "interrupted")} run={() => {
                  const draft = takeFollowUp(threadId, item.id);
                  if (draft) onEdit(draft);
                }}>
                  <Pencil />
                </Action>
              )}
              <Action label="Remove from queue" disabled={busy} run={origin => {
                removeFollowUp(threadId, item.id);
                onComplete?.(origin);
              }}>
                <X />
              </Action>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
