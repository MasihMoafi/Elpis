"use client";

import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, CornerDownLeft, LoaderCircle, Pencil, SendHorizontal, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import {
  clearFollowUps,
  removeFollowUp,
  sendAllFollowUps,
  sendFollowUpNow,
  takeFollowUp,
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
        variant="ghost"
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

const preview = (item: FollowUp) =>
  item.text || `${item.attachments.length} attached file${item.attachments.length === 1 ? "" : "s"}`;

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
  const busy = !!sending;
  const multiple = items.length > 1;
  const count = `${items.length} message${multiple ? "s" : ""} queued`;
  const send = (origin: Element, item?: FollowUp) => {
    const request = item
      ? sendFollowUpNow(threadId, item.id, activeTurnId)
      : sendAllFollowUps(threadId, activeTurnId);
    void request.then(() => onComplete?.(origin)).catch(error => onError?.(errorText(error)));
  };
  return (
    <div
      className="follow-up-tray mx-auto mb-2 w-full max-w-[var(--transcript-width,740px)] border bg-card text-sm"
      aria-busy={busy}
    >
      {multiple && (
        <div className="flex min-h-10 items-center gap-1 ps-3 pe-2">
          <span className="shrink-0 font-medium">{count}</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground" dir="auto">
            {!open && items[0] && preview(items[0])}
          </span>
          <Action label="Send all" sendQueue disabled={busy || !!sendDisabled} run={origin => send(origin)}>
            {busy ? <LoaderCircle className="motion-safe:animate-spin" /> : <SendHorizontal />}
          </Action>
          <Action label={open ? "Collapse queued messages" : "Expand queued messages"} expanded={open} run={() => setOpen(!open)}>
            {open ? <ChevronUp /> : <ChevronDown />}
          </Action>
        </div>
      )}
      {(!multiple || open) && (
        <ul
          aria-label="Queued follow-ups"
          className={multiple ? "max-h-[min(40vh,22rem)] divide-y overflow-y-auto overscroll-contain border-t" : ""}
        >
          {items.map(item => (
            <li key={item.id} className="flex min-h-10 items-center gap-1 py-1 ps-3 pe-2">
              {!multiple && <span className="shrink-0 font-medium">{count}</span>}
              <span className="line-clamp-2 min-w-0 flex-1 whitespace-pre-wrap break-words" dir="auto" title={preview(item)}>
                {preview(item)}
              </span>
              <Action label="Send now" sendQueue={!multiple} disabled={busy || !!sendDisabled} run={origin => send(origin, item)}>
                {sending === item.id ? <LoaderCircle className="motion-safe:animate-spin" /> : <CornerDownLeft />}
              </Action>
              {onEdit && (
                <Action label="Edit in composer" disabled={busy} run={() => {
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
      {multiple && open && (
        <div className="flex justify-end border-t px-2 py-1">
          <Action label="Clear all" disabled={busy} run={origin => {
            clearFollowUps(threadId);
            onComplete?.(origin);
          }}>
            <Trash2 />
          </Action>
        </div>
      )}
    </div>
  );
}
