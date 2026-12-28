"use client";

import { cloneElement, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { Check, MoreHorizontal } from "lucide-react";
import { menuIcons } from "@/components/mother/controls";
import { BranchIcon, ChatIcon, CloseIcon, FileEditIcon, FolderIcon, PinIcon, ThemeIcon, ToolIcon } from "@/components/elpis-icons";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** One thing to do with an object. An object defines its list once; its "…" button and its right-click menu both draw it.
 * `items` makes it a submenu of more actions; `checked` makes it one choice of a set (the actions beside it that also
 * have `checked`), drawn with a check when chosen; `separated` draws a line above it. */
export type MenuAction = {
  id: string;
  label: string;
  icon?: ReactNode;
  hint?: string;
  destructive?: boolean;
  run: () => void;
  /** Resolve long lists only when the submenu mounts, never once for every sidebar row. */
  items?: MenuAction[] | (() => MenuAction[]);
  current?: boolean;
  disabled?: boolean;
  checked?: boolean;
  separated?: boolean;
};

// Command identity stays stable when labels, counts and paths change. Both right-click
// and the overflow button use this fallback when the action has no specialized artwork.
const actionSymbols = new Map<string, React.ElementType>([
  ["files", FolderIcon], ["folder", FolderIcon], ["reveal", FolderIcon], ["collapse", FolderIcon],
  ["close", CloseIcon], ["others", CloseIcon], ["all", CloseIcon], ["remove", CloseIcon], ["hide", menuIcons.hide],
  ["delete", menuIcons.remove], ["default", menuIcons.external], ["take-out", BranchIcon], ["colour:reset", ThemeIcon],
  ["edit", FileEditIcon], ["review-edit", FileEditIcon], ["review-mark", PinIcon], ["review-remove", menuIcons.remove],
  ["wrap", FileEditIcon], ["hidden", FolderIcon], ["none", FolderIcon], ["empty", ChatIcon],
]);

function actionSymbol(action: MenuAction) {
  if (action.icon != null) return action.icon;
  const { id } = action;
  const Icon = id.startsWith("copy-") ? menuIcons.copy
    : id.startsWith("editor-") ? FileEditIcon
    : id.startsWith("project:") ? FolderIcon
    : actionSymbols.get(id) ?? (action.current !== undefined ? ChatIcon : ToolIcon);
  return <Icon size={16} aria-hidden="true" />;
}

/** Neighbouring choices (actions with `checked`) are one radio group; every other action stands alone. */
function runs(actions: MenuAction[]) {
  const out: MenuAction[][] = [];
  for (const action of actions) {
    const last = out.at(-1);
    if (action.checked !== undefined && last?.[0]?.checked !== undefined && !action.separated) last.push(action);
    else out.push([action]);
  }
  return out;
}

function ActionItems({ actions }: { actions: NonNullable<MenuAction["items"]> }) {
  const entries = typeof actions === "function" ? actions() : actions;
  return (
    <>
      {runs(entries).map((run, index) => {
        const [first] = run;
        if (!first) return null;
        const line = index > 0 && first.separated ? <DropdownMenuSeparator /> : null;
        if (first.checked !== undefined)
          return (
            <DropdownMenuRadioGroup
              key={first.id}
              value={run.find(action => action.checked)?.id ?? null}
              onValueChange={id => run.find(action => action.id === id)?.run()}
            >
              {line}
              {run.map(action => (
                <DropdownMenuRadioItem key={action.id} value={action.id} closeOnClick>
                  {actionSymbol(action)}
                  {action.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          );
        if (first.items)
          return (
            <DropdownMenuSub key={first.id}>
              {line}
              <DropdownMenuSubTrigger>
                {actionSymbol(first)}
                {first.label}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent
                className={
                  typeof first.items === "function"
                    ? "w-80 max-h-(--available-height) overflow-y-auto overscroll-contain"
                    : "w-56"
                }
              >
                <ActionItems actions={first.items} />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          );
        return <ActionItem key={first.id} action={first} line={line} />;
      })}
    </>
  );
}

function ActionItem({ action, line }: { action: MenuAction; line: ReactNode }) {
  return (
    <>
      {line}
      <DropdownMenuItem
        variant={action.destructive ? "destructive" : "default"}
        disabled={!!(action.disabled || action.current)}
        aria-current={action.current}
        onClick={action.run}
        data-hint={action.hint?.toLowerCase()}
      >
        {actionSymbol(action)}
        {action.current !== undefined ? (
          <span dir="auto" className="min-w-0 wrap-anywhere">{action.label}</span>
        ) : action.label}
        {action.current && <Check aria-hidden="true" className="hud-menu-check" />}
        {action.hint && (
          <kbd aria-hidden="true" className="kbd-hint">
            {action.hint}
          </kbd>
        )}
      </DropdownMenuItem>
    </>
  );
}

/** The letter key pressed, by its place on the keyboard, so D is D in a Persian layout too. */
export const letterKey = (event: KeyboardEvent<HTMLElement>) =>
  /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();

/** The key shown beside an item picks it, as a click does (D for Delete, as in Claude's chat menu). */
function hintKeys(event: KeyboardEvent<HTMLElement>) {
  // A portalled submenu owns its typeahead, even when the letter is a shortcut in the root.
  if (!event.currentTarget.contains(event.target as Node)) return;
  if (event.ctrlKey || event.metaKey || event.altKey || (event.key.length !== 1 && event.key !== "F2")) return;
  const item = event.currentTarget.querySelector<HTMLElement>(`[data-hint="${CSS.escape(letterKey(event))}"]`);
  if (!item) return;
  event.preventDefault();
  item.click();
}

/** Right-click anywhere in `area` (an element such as `<div className="row" />`, given its children here) opens `actions` at the pointer. */
export function RightClickMenu({
  actions,
  area,
  menuClassName,
  children,
}: {
  actions: MenuAction[];
  area: ReactElement;
  menuClassName?: string;
  children: ReactNode;
}) {
  if (!actions.length) return cloneElement(area, undefined, children);
  return (
    <ContextMenu>
      <ContextMenuTrigger render={area}>{children}</ContextMenuTrigger>
      <ContextMenuContent className={menuClassName} onKeyDown={hintKeys}>
        <ActionItems actions={actions} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** The "…" button that opens `actions` under itself. */
export function MoreMenu({
  actions,
  label,
  title,
  className,
  size = 14,
  align,
  menuClassName,
}: {
  actions: MenuAction[];
  label: string;
  title: string;
  className?: string;
  size?: number;
  align?: "start" | "end";
  menuClassName?: string;
}) {
  if (!actions.length) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon-xs" className={className} aria-label={label} title={title} />}
      >
        <MoreHorizontal size={size} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className={menuClassName} onKeyDown={hintKeys}>
        <ActionItems actions={actions} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
