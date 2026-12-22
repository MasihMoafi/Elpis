"use client";

import { useLayoutEffect, useRef, type MouseEvent, type ReactElement, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MoreMenu, RightClickMenu, type MenuAction } from "@/components/action-menu";

export function tabCloseActions(count: number, close: () => void, closeOthers?: () => void, closeRight?: () => void): MenuAction[] {
  return [
    {
      id: "close",
      label: count > 1 ? `Close ${count} tabs` : "Close tab",
      icon: <X size={16} />,
      separated: true,
      run: close,
    },
    ...(closeOthers ? [{ id: "closeOthers", label: "Close other tabs", icon: <X size={16} />, run: closeOthers }] : []),
    ...(closeRight
      ? [{ id: "closeRight", label: "Close tabs to the right", icon: <X size={16} />, run: closeRight }]
      : []),
  ];
}

/** A row of tabs with a button after them (the strip scrolls to the shown tab; the button stays). The one tab style of
 * the top strip (chats) and the side panel (terminals and pages), as in the ChatGPT app and Obsidian. */
export function TabStrip({
  label,
  add,
  activeKey,
  multiple = false,
  children,
}: {
  label: string;
  multiple?: boolean;
  add: ReactNode;
  /** Changes when another tab is shown. */ activeKey: string | null;
  children: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const strip = list.current;
    if (!strip) return;
    // Opening a side panel shrinks the strip without changing the selected chat.
    // Scroll this strip only, leaving the conversation and other panes in place.
    const reveal = () => {
      const tab = strip.querySelector(".task-tab.active");
      if (!tab || strip.scrollWidth <= strip.clientWidth) return;
      const bounds = strip.getBoundingClientRect();
      const box = tab.getBoundingClientRect();
      const padding = parseFloat(getComputedStyle(strip).paddingLeft);
      const right = box.right - bounds.right + padding;
      const left = box.left - bounds.left - padding;
      if (right > 0) strip.scrollLeft += Math.ceil(right);
      else if (left < 0 && box.width + 2 * padding <= bounds.width) strip.scrollLeft += Math.floor(left);
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [activeKey]);
  return (
    <div className="tab-strip">
      <div
        ref={list}
        className="task-tabs"
        role="tablist"
        aria-label={label}
        aria-multiselectable={multiple || undefined}
      >
        {children}
      </div>
      {add}
    </div>
  );
}

/** One tab: an icon and a title that select it, an optional "…" (`trailing`), and a close button.
 * Right-click opens `actions`, or `wrap` draws the menu around the tab (a chat's `ThreadActions`). */
export function Tab({
  icon,
  label,
  title,
  active,
  selected = active,
  working = false,
  chat,
  preview,
  closeLabel,
  actions,
  wrap,
  trailing,
  onSelect,
  onClose,
  onContextMenu,
}: {
  icon: ReactNode;
  label: string;
  title?: string;
  active: boolean;
  selected?: boolean;
  working?: boolean;
  chat?: boolean;
  /** A tab the next one replaces (a file previewed from the tree): drawn in italics. */ preview?: boolean;
  closeLabel: string;
  actions?: MenuAction[];
  wrap?: (area: ReactElement, content: (menu: ReactNode) => ReactNode) => ReactNode;
  trailing?: boolean;
  onSelect: (event: MouseEvent<HTMLButtonElement>) => void;
  onClose: () => void;
  onContextMenu?: () => void;
}) {
  const area = (
    <div
      data-selected={selected || undefined}
      data-working={working || undefined}
      onContextMenuCapture={onContextMenu}
      className={`task-tab${chat ? " chat-tab" : ""}${preview ? " preview" : ""}${active ? " active" : ""}`}
    />
  );
  const content = (menu: ReactNode) => (
    <>
      <Button
        variant="surface"
        data-slot="tab"
        type="button"
        role="tab"
        aria-selected={selected}
        title={title ?? label}
        onClick={onSelect}
      >
        {icon}
        <span title={label}>{label}</span>
      </Button>
      {trailing && menu}
      <Button type="button" variant="ghost" size="icon-xs" aria-label={closeLabel} onClick={onClose}>
        <X size={12} />
      </Button>
    </>
  );
  return wrap ? (
    wrap(area, content)
  ) : (
    <RightClickMenu actions={actions ?? []} area={area}>
      {content(trailing && actions?.length ? <MoreMenu actions={actions} label="Tab actions" title="Tab actions" /> : null)}
    </RightClickMenu>
  );
}
