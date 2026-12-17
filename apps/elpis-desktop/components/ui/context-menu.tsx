"use client";

import { createContext, useContext, useState, type MouseEvent, type ReactElement } from "react";
import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";

import { DropdownMenuContent } from "@/components/ui/dropdown-menu";

// A document-level command can join the exact menu opened by an event. Rendering it
// inside the popup registers it for arrow keys, Home, End and typeahead.
const extraItems = new WeakMap<Event, ReactElement>();
const ExtraItem = createContext<ReactElement | null>(null);

export function appendContextMenuItem(event: Event, item: ReactElement) {
  extraItems.set(event, item);
}

// A context menu is a dropdown menu opened at the pointer. Its popup and items are the dropdown's
// (Base UI's Menu parts), so both look and behave the same; only the root and the trigger differ.
function ContextMenu({ onOpenChange, ...props }: ContextMenuPrimitive.Root.Props) {
  const [item, setItem] = useState<ReactElement | null>(null);
  return (
    <ExtraItem.Provider value={item}>
      <ContextMenuPrimitive.Root
        {...props}
        onOpenChange={(open, details) => {
          onOpenChange?.(open, details);
          if (!details.isCanceled) setItem(open ? extraItems.get(details.event) ?? null : null);
        }}
      />
    </ExtraItem.Provider>
  );
}

/** Electron supplies the available actions for text, links, images and fields. */
function wantsDesktopMenu(event: MouseEvent<HTMLElement>) {
  if (
    (event.target as Element).closest("input, textarea, a[href], img, [contenteditable]:not([contenteditable=false])")
  )
    return true;
  // Selected text that starts or ends in this area and sits under the pointer. (A triple-click ends in the next block, so either end counts.)
  const selection = window.getSelection(),
    area = event.currentTarget;
  return (
    !!selection &&
    !selection.isCollapsed &&
    !!selection.toString() &&
    (area.contains(selection.anchorNode) || area.contains(selection.focusNode)) &&
    selection.containsNode(event.target as Node, true)
  );
}

function ContextMenuTrigger({ onContextMenuCapture, customizeEmptySelection, ...props }: ContextMenuPrimitive.Trigger.Props & {
  customizeEmptySelection?: boolean;
}) {
  return (
    <ContextMenuPrimitive.Trigger
      data-slot="context-menu-trigger"
      onContextMenuCapture={event => {
        onContextMenuCapture?.(event);
        // Base UI cancels every right-click in its area from a document listener; stopping the event here
        // lets the desktop collect spelling suggestions and editing actions.
        if (customizeEmptySelection && event.target instanceof HTMLTextAreaElement &&
          event.target.selectionStart === event.target.selectionEnd) return;
        if (wantsDesktopMenu(event)) {
          event.stopPropagation();
          event.nativeEvent.stopImmediatePropagation();
        }
      }}
      {...props}
    />
  );
}

function ContextMenuContent({ children, ...props }: React.ComponentProps<typeof DropdownMenuContent>) {
  const item = useContext(ExtraItem);
  return (
    <DropdownMenuContent align="start" sideOffset={2} data-context-menu="" {...props}>
      {children}
      {item}
    </DropdownMenuContent>
  );
}

export { ContextMenu, ContextMenuContent, ContextMenuTrigger };
