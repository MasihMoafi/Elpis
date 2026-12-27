"use client";

import { message } from "./delete-chats-dialog";
export { message } from "./delete-chats-dialog";
import { DeleteChatsDialog } from "./delete-chats-dialog";
export { DeleteChatsDialog } from "./delete-chats-dialog";
import { cloneElement, useEffect, useState, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { ArchiveIcon, PinIcon, TerminalIcon, ZenLeaf } from "@/components/elpis-icons";
import { Bookmark, BookmarkMinus, CircleCheck, Columns2, Eye, EyeOff, FolderInput, FolderPlus, Palette, Pencil, SquareArrowOutUpRight, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AlertDialog, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { MoreMenu, RightClickMenu, type MenuAction } from "@/components/action-menu";

import { shortcutHint } from "@/lib/shortcuts";
import { title, type Thread } from "@/lib/api";
import { CONVERSATION_COLOURS, useConversationColour, type ConversationColour } from "@/components/conversation-colour";

type Props = {
  projectDestinations?: (threads: Thread[]) => MenuAction[];
  onNewProject?: (threads: Thread[]) => void;
  parentDestinations?: (threads: Thread[]) => MenuAction[];
  onTakeOut?: (threads: Thread[]) => void;
  thread: Thread;
  /** Deletes after this menu's own confirmation. */
  onDelete?: (thread: Thread) => Promise<void>;
  /** Hands Delete to the sidebar's shared confirmation instead, which also covers several selected chats. */
  onRequestDelete?: (thread: Thread) => void;
  onRename?: (thread: Thread, name: string) => Promise<void>;
  renameDescription?: string;
  /** Archives this chat, or the selection it belongs to; reports its own failures, and the menu closes immediately. */
  onArchive?: (threads: Thread[]) => void;
  pinned?: boolean;
  onPin?: (thread: Thread) => void;
  bookmarked?: boolean;
  onBookmark?: (thread: Thread) => void;
  /** Set by the rename shortcut; the rename dialog opens once. */
  renameRequested?: boolean;
  tabActions?: MenuAction[];
  onRenameRequestHandled?: () => void;
  /** The trigger's name; the header's copy is "Chat actions", as in the ChatGPT app. */
  label?: string;
  /** The element the chat sits in (a row, a tab): right-click anywhere on it opens the same menu as "…". */
  area: ReactElement;
  /** Draws the area's contents; `menu` is the "…" button, to place where it belongs. */
  children: (menu: ReactNode) => ReactNode;
  /** Several chats selected in the sidebar, this one among them: the menu then acts on all of them. */
  selection?: Thread[];
  /** Resumes this chat in the Elpis TUI, in its integrated terminal (desktop app only). */
  onOpenInTui?: (thread: Thread) => void;
  /** Mark as read or unread (U), as in Claude's sidebar; a plan waiting for review is marked completed instead. */
  onOpenSplit?: (thread: Thread) => void;
  onOpenZen?: (thread: Thread) => void;
  onOpenWindow?: (thread: Thread) => void;
  attention?: { unread: boolean; planReady: boolean; onToggleRead: () => void; onComplete: () => void };
};

export type ThreadOpenActions = Pick<Props, "onOpenInTui" | "onOpenSplit" | "onOpenZen" | "onOpenWindow">;

/** A chat's menu: Archive, Rename, Pin and Delete, each through Elpis. One list drawn by the "…" button and by right-click.
 * Failures are shown as Elpis reported them. */
export function ThreadActions({
  thread,
  onDelete,
  onRequestDelete,
  onRename,
  renameDescription,
  onArchive,
  pinned,
  onPin,
  bookmarked,
  onBookmark,
  renameRequested,
  tabActions = [],
  onRenameRequestHandled,
  label,
  area,
  children,
  selection,
  onOpenInTui,
  onOpenSplit,
  onOpenZen,
  onOpenWindow,
  attention,
  projectDestinations,
  onNewProject,
  parentDestinations,
  onTakeOut,
}: Props) {
  const conversationColour = useConversationColour(thread.id);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState<Thread[] | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = title(thread);
  const rename = () => {
    setError("");
    setName(thread.name?.trim() || current);
    setRenaming(true);
  };
  useEffect(() => {
    if (!renameRequested || !onRename) return;
    rename();
    onRenameRequestHandled?.();
  }, [renameRequested]);
  async function save(value: string) {
    if (!onRename) return;
    setBusy(true);
    setError("");
    let failure: unknown;
    Promise.resolve(onRename(thread, value)).then(
      () => {},
      error => {
        failure = error;
      },
    );
    await Promise.resolve();
    if (failure) setError(message(failure));
    else setRenaming(false);
    setBusy(false);
  }
  /** F2 on the focused row renames that row's chat; text fields, and the menu and dialog (portals), keep F2 to themselves. */
  const renameKey = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (
      event.key !== "F2" ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      event.defaultPrevented
    )
      return;
    if (
      !event.currentTarget.contains(target) ||
      target.closest(
        "input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=menu], [role=dialog], [role=alertdialog]",
      )
    )
      return;
    event.preventDefault();
    rename();
  };
  const many = selection && selection.length > 1 ? selection : null,
    suffix = many ? ` ${many.length} chats` : "";
  const remove: MenuAction | undefined =
    onRequestDelete || onDelete
      ? {
          id: "delete",
          label: `Delete${suffix}`,
          icon: <Trash2 size={14} />,
          hint: "D",
          destructive: true,
          run: () => (onRequestDelete ? onRequestDelete(thread) : setDeleting([thread])),
        }
      : undefined;
  const archive: MenuAction | undefined = onArchive
    ? {
        id: "archive",
        label: `Archive${suffix}`,
        icon: <ArchiveIcon size={14} />,
        ...(shortcutHint("archive") === undefined ? {} : { hint: shortcutHint("archive")! }),
        run: () => onArchive(many ?? [thread]),
      }
    : undefined;
  const organization: (MenuAction | undefined)[] = [
    parentDestinations
      ? {
          id: "put-under",
          label: "Put under…",
          icon: <FolderInput size={14} />,
          run: () => {},
          items: () => parentDestinations(many ?? [thread]),
        }
      : undefined,
    onTakeOut ? { id: "take-out", label: "Unnest chat", run: () => onTakeOut(many ?? [thread]) } : undefined,
    projectDestinations
      ? {
          id: "project",
          label: "Move to project…",
          icon: <FolderInput size={14} />,
          run: () => {},
          items: () => projectDestinations(many ?? [thread]),
        }
      : undefined,
    onNewProject
      ? {
          id: "new-project",
          label: many ? `New project from ${many.length} chats…` : "New project from this chat…",
          icon: <FolderPlus size={14} />,
          run: () => onNewProject(many ?? [thread]),
        }
      : undefined,
  ];
  // The Elpis chat belongs to no project and has no turns for the TUI to open.
  const organizationItems = thread.motherAgent
    ? []
    : organization.filter((action): action is MenuAction => !!action);
  const organize: MenuAction | undefined = organizationItems.length
    ? { id: "organize", label: "Organize", icon: <FolderInput size={14} />, run: () => {}, items: organizationItems }
    : undefined;
  const openIn: (MenuAction | undefined)[] = [
    onOpenInTui && !thread.motherAgent
      ? { id: "tui", label: "Elpis TUI", icon: <TerminalIcon size={14} />, run: () => onOpenInTui(thread) }
      : undefined,
    onOpenZen
      ? { id: "zen", label: "Zen", icon: <ZenLeaf enabled={false} />, run: () => onOpenZen(thread) }
      : undefined,
    onOpenSplit
      ? {
          id: "split",
          label: "Split view",
          icon: <Columns2 size={14} />,
          hint: "Alt+click",
          run: () => onOpenSplit(thread),
        }
      : undefined,
    onOpenWindow
      ? {
          id: "window",
          label: "New window",
          icon: <SquareArrowOutUpRight size={14} />,
          run: () => onOpenWindow(thread),
        }
      : undefined,
  ];
  const openItems = openIn.filter((action): action is MenuAction => !!action);
  const chatActions = (
    many
      ? [archive, organize, remove]
      : [
          archive,
          onRename ? { id: "rename", label: "Rename", icon: <Pencil size={14} />, hint: "F2", run: rename } : undefined,
          onPin
            ? {
                id: "pin",
                label: pinned ? "Unpin" : "Pin",
                icon: <PinIcon size={14} />,
                ...(shortcutHint("pin") === undefined ? {} : { hint: shortcutHint("pin")! }),
                run: () => onPin(thread),
              }
            : undefined,
          onBookmark
            ? {
                id: "bookmark",
                label: bookmarked ? "Remove bookmark" : "Bookmark",
                icon: bookmarked ? <BookmarkMinus size={14} /> : <Bookmark size={14} />,
                run: () => onBookmark(thread),
              }
            : undefined,
          // Colour marks a chat in the sidebar; an archived chat (no Archive action) is not there, so it is not offered.
          onArchive
            ? {
                id: "colour",
                label: "Colour",
                icon: <Palette size={14} />,
                run: () => {},
                items: [
                  ...CONVERSATION_COLOURS.map(value => ({
                    id: `colour:${value}`,
                    label: value.charAt(0).toUpperCase() + value.slice(1),
                    icon: <span className="conversation-colour-swatch" data-colour={value} aria-hidden="true" />,
                    checked: conversationColour.colour === value,
                    run: () => void conversationColour.choose(value),
                  })),
                  {
                    id: "colour:reset",
                    label: "Reset colour",
                    separated: true,
                    run: () => void conversationColour.choose(null),
                  },
                ],
              }
            : undefined,
          organize,
          attention
            ? attention.planReady
              ? {
                  id: "completed",
                  label: "Mark as completed",
                  icon: <CircleCheck size={14} />,
                  hint: "U",
                  run: attention.onComplete,
                }
              : {
                  id: "read",
                  label: attention.unread ? "Mark as read" : "Mark as unread",
                  icon: attention.unread ? <Eye size={14} /> : <EyeOff size={14} />,
                  hint: "U",
                  run: attention.onToggleRead,
                }
            : undefined,
          openItems.length
            ? {
                id: "open-in",
                label: "Open in",
                icon: <SquareArrowOutUpRight size={14} />,
                run: () => {},
                items: openItems,
              }
            : undefined,
          remove,
        ]
  ).filter((action): action is MenuAction => !!action);
  const actions = [...tabActions, ...chatActions];
  return (
    <>
      <RightClickMenu
        actions={actions}
        area={cloneElement(
          area as ReactElement<{
            "data-conversation-colour"?: ConversationColour | undefined;
            onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
          }>,
          {
            "data-conversation-colour": conversationColour.colour,
            ...(!many && onRename
              ? {
                  onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
                    (area.props as { onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void }).onKeyDown?.(event);
                    renameKey(event);
                  },
                }
              : {}),
          },
        )}
      >
        {children(
          <MoreMenu
            actions={actions}
            className="thread-actions"
            label={label ?? `Actions for ${current}`}
            title="Rename, archive or delete"
          />,
        )}
      </RightClickMenu>
      {conversationColour.error && (
        <p role="alert" className="px-2 text-xs text-destructive">
          {conversationColour.error}
        </p>
      )}
      <AlertDialog
        open={renaming}
        onOpenChange={value => {
          if (!busy && !value) setRenaming(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Rename conversation</AlertDialogTitle>
            <AlertDialogDescription>
              {renameDescription ?? "The new name is saved in Elpis and shown in every client."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <form
            aria-label="Rename conversation"
            className="grid gap-4"
            onSubmit={event => {
              event.preventDefault();
              if (name.trim()) void save(name.trim());
            }}
          >
            <Input
              aria-label="Conversation name"
              maxLength={120}
              value={name}
              onChange={event => setName(event.target.value)}
              autoFocus
            />
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <AlertDialogFooter>
              <AlertDialogClose render={<Button type="button" variant="outline" disabled={busy} />}>
                Cancel
              </AlertDialogClose>
              <Button
                type="submit"
                disabled={busy || !name.trim()}
                disabledReason={busy ? "Saving the conversation name…" : "Enter a conversation name."}
              >
                {busy ? "Saving…" : "Save"}
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
      {onDelete && !onRequestDelete && (
        <DeleteChatsDialog threads={deleting} onDelete={onDelete} onClose={() => setDeleting(null)} />
      )}
    </>
  );
}
