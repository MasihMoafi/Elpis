"use client";

import { useEffect, useRef, useState } from "react";
import type { TextMenuRequest } from "@/lib/desktop";
import { menuIcons } from "@/components/mother/controls";
import { featureIcons } from "@/components/elpis-features";
import { AskIcon, BrowserIcon, FileEditIcon, FolderIcon } from "@/components/elpis-icons";
import { rememberMenuTarget } from "@/lib/menu-target";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";

type OpenMenu = TextMenuRequest & { restore: () => boolean };

// Keep editing actions and spelling suggestions in the order Electron supplied.
const editSymbols = new Map<string, React.ElementType>([
  ["Cut", featureIcons.smartPrune], ["Copy", menuIcons.copy], ["Paste", menuIcons.paste], ["Select all", menuIcons.select],
  ["Copy image", menuIcons.copy], ["Save image as…", FolderIcon], ["Open link", BrowserIcon], ["Copy link", menuIcons.copy],
  ["Change this…", FileEditIcon], ["Learn spelling", featureIcons.rag], ["No guesses found", AskIcon],
]);
function EditSymbol({ label }: { label: string }) {
  const Icon = editSymbols.get(label) ?? FileEditIcon;
  return <Icon size={16} aria-hidden="true" />;
}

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
              <EditSymbol label={item.label} />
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
