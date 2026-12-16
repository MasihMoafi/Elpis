"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Menubar } from "@base-ui/react/menubar";
import { APP_MENUS } from "@/lib/app-menu-commands.cts";
import { shortcutHint } from "@/lib/shortcuts";
import type { Preferences } from "@/lib/preferences";
import type { AppMenuCommand, NativeMenuCommand } from "@/lib/desktop";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { rememberMenuTarget } from "@/lib/menu-target";
import { errorText } from "@/lib/error-text.mts";

type Action = () => void;
export type AppMenusProps = {
  onNewChat: Action;
  onOpenFolder: Action;
  onSettings: Action;
  onToggleSidebar: Action;
  onBack: Action;
  onForward: Action;
  onShortcuts: Action;
  canGoBack?: boolean;
  canGoForward?: boolean;
  preferences: Pick<Preferences, "shortcutBindings">;
  onError: (message: string) => void;
};

/** Base UI owns roving focus, typeahead, pointer switching and Escape. */
export function AppMenus(props: AppMenusProps) {
  const strip = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const host = strip.current;
    if (!host) return;
    const bar = host.querySelector(".app-menubar");
    if (!bar) return;
    const measure = () => setCompact(bar.getBoundingClientRect().width > host.getBoundingClientRect().width + 0.5);
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    observer.observe(bar);
    measure();
    return () => observer.disconnect();
  }, []);
  const callbacks = useRef(props);
  callbacks.current = props;
  const [native, setNative] = useState(false);
  const restore = useRef<(() => boolean) | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const pending = useRef<AppMenuCommand | null>(null),
    chosen = useRef(false);
  const run = (command: AppMenuCommand) => {
    const p = callbacks.current;
    const actions: Partial<Record<AppMenuCommand, Action>> = {
      "new-chat": p.onNewChat,
      "open-folder": p.onOpenFolder,
      settings: p.onSettings,
      sidebar: p.onToggleSidebar,
      back: p.onBack,
      forward: p.onForward,
      shortcuts: p.onShortcuts,
    };
    restore.current?.();
    if (actions[command]) {
      actions[command]!();
      return;
    }
    void window.elpisDesktop?.menu
      ?.command(command as NativeMenuCommand)
      .catch(cause => callbacks.current.onError(errorText(cause)));
  };
  useEffect(() => {
    setNative(!!window.elpisDesktop?.menu);
    const stop = window.elpisDesktop?.menu?.subscribe(command => run(command));
    document.addEventListener("focusin", remember);
    document.addEventListener("selectionchange", remember);
    return () => {
      stop?.();
      document.removeEventListener("focusin", remember);
      document.removeEventListener("selectionchange", remember);
    };
  }, []); // callbacks.current keeps native-menu actions on the current page state.
  const remember = () => {
    const target = document.activeElement;
    if (!(target instanceof HTMLElement) || target.closest('.app-menus, [role="menu"]')) return;
    restore.current = rememberMenuTarget(target);
  };
  const finish = (open: boolean) => {
    if (open || !pending.current) return;
    const command = pending.current;
    pending.current = null;
    trigger.current?.focus({ preventScroll: true });
    run(command);
  };
  const entries = (group: (typeof APP_MENUS)[number]) =>
    group.items.map((item, index) =>
      "separator" in item ? (
        <DropdownMenuSeparator key={index} />
      ) : (
        <DropdownMenuItem
          key={item.id}
          disabled={
            (item.target === "native" && !native) ||
            (item.id === "back" && !props.canGoBack) ||
            (item.id === "forward" && !props.canGoForward)
          }
          onClick={() => {
            chosen.current = true;
            pending.current = item.id;
          }}
        >
          <span>{item.label}</span>
          <span className="kbd-hint" aria-hidden="true">
            {"shortcut" in item
              ? shortcutHint(item.shortcut, props.preferences)
              : "hint" in item
                ? item.hint
                : "accelerator" in item
                  ? item.accelerator.replace("CommandOrControl", "Ctrl")
                  : undefined}
          </span>
        </DropdownMenuItem>
      ),
    );
  const popup = (label: string, rows: ReactNode) => (
    <DropdownMenu
      key={label + String(compact)}
      onOpenChangeComplete={finish}
      onOpenChange={open => {
        if (open) chosen.current = false;
      }}
    >
      <DropdownMenuTrigger
        onFocus={event => {
          trigger.current = event.currentTarget;
        }}
        render={<Button variant="ghost" size="sm" className="app-menu-trigger" />}
      >
        {label}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="app-menu-content" finalFocus={() => !chosen.current}>
        {rows}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return (
    <div
      ref={strip}
      className="app-menus"
      data-compact={compact || undefined}
      onPointerDownCapture={remember}
      onKeyDownCapture={remember}
    >
      <Menubar className="app-menubar" aria-label="Application" inert={compact}>
        {APP_MENUS.map(group => popup(group.label, entries(group)))}
      </Menubar>
      {compact && popup("Menu", APP_MENUS.map(group => (
        <DropdownMenuGroup key={group.label}>
          <DropdownMenuLabel>{group.label}</DropdownMenuLabel>
          {entries(group)}
        </DropdownMenuGroup>
      )))}
    </div>
  );
}
