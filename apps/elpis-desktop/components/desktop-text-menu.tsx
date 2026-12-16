"use client";

import { useEffect, useRef, useState } from "react";
import type { TextMenuRequest } from "@/lib/desktop";
import { rememberMenuTarget } from "@/lib/menu-target";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";

type OpenMenu = TextMenuRequest & { restore: () => boolean };

export function DesktopTextMenu() {
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const chosen = useRef<number | null>(null);
  const escape = useRef(false);
  useEffect(() => {
    const bridge = window.elpisDesktop?.menu;
    if (!bridge?.chooseTextItem) return;
    return bridge.onTextMenu?.(request => {
      chosen.current = null;
      escape.current = false;
      const target = document.activeElement;
      const restore = rememberMenuTarget(target instanceof HTMLElement ? target : document.body);
      setMenu({ ...request, restore });
    });
  }, []);
  if (!menu) return null;
  return (
    <DropdownMenu
      key={menu.id}
      defaultOpen
      onOpenChange={(open, details) => {
        if (!open) escape.current = details.reason === "escape-key";
      }}
      onOpenChangeComplete={open => {
        if (open) return;
        const index = chosen.current;
        setMenu(null);
        const restore = index !== null || escape.current;
        const valid = !restore || menu.restore();
        window.elpisDesktop?.menu?.chooseTextItem?.(menu.id, valid ? index : null);
      }}
    >
      <DropdownMenuContent
        data-context-menu=""
        aria-label="Editing actions"
        anchor={{ getBoundingClientRect: () => new DOMRect(menu.x, menu.y, 0, 0) }}
        finalFocus={false}
        align="start"
        sideOffset={2}
        className="app-menu-content"
      >
        {menu.items.map((item, index) =>
          item ? (
            <DropdownMenuItem key={index} disabled={!item.enabled} onClick={() => { chosen.current = index; }}>
              <span>{item.label}</span>
              {item.shortcut && <span className="kbd-hint" aria-hidden="true">{item.shortcut}</span>}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuSeparator key={index} />
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
