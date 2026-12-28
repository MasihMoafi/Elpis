"use client";

import { useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  DropdownMenuCheckboxItem,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { ComposerMenuIcon, type ControlIdentity } from "@/components/composer-menu-icon";
import { useComposerDisplay } from "@/components/use-composer-display";
import { menuIcons } from "@/components/mother/controls";
import { KeyboardIcon, ModelsIcon, PlusIcon } from "@/components/elpis-icons";
import { ZenSession } from "@/components/use-zen-session";
import { recordChatStep } from "@/lib/chat-undo";
import {
  composerDisplay,
  composerPatch,
  composerLabel,
  composerVisibility,
  controls,
  defaultComposerLabel,
  setComposerLabel,
  setComposerVisible,
  visibleComposerLabels,
  type Control,
} from "@/lib/composer-display";
import { DEFAULT_PREFERENCES, readPreferences, savePreferences, type Preferences } from "@/lib/preferences";

export { composerVisibility, useComposerDisplay };

const rowControls = {
  "composer-frame": [],
  "composer-controls": ["add", "plan", "permissions", "context", "model", "effort", "fast", "voice", "dictation", "stop", "send"],
  "composer-tray": ["environment", "project"],
  "composer-meta": ["project", "branch", "smartPrune", "subagents", "rag"],
} satisfies Record<string, Control[]>;

// A model switch or a new Stop button can change the space needed without resizing the pane.
function fitChatControls(row: HTMLElement, tray: boolean) {
  const fit = () => {
    delete row.dataset.fit;
    for (const control of row.querySelectorAll("[data-fit-icon]")) control.removeAttribute("data-fit-icon");
    if (!row.clientWidth) return;
    // A centred collapse button sits above the editor in the new-chat tray.
    // Its hit area is inside the row even though it does not consume flex space.
    const icon = (key: string) => row.querySelector(`[data-composer-control="${key}"]`)?.setAttribute("data-fit-icon", "");
    if (tray) {
      const toggle = row.parentElement?.querySelector(".composer-toggle");
      if (!toggle?.getClientRects().length) return;
      const limit = toggle.getBoundingClientRect().left - parseFloat(getComputedStyle(row).columnGap);
      const buttons = Array.from(row.querySelectorAll("[data-composer-control]"));
      for (const key of ["project", "environment"]) {
        if (buttons.every(button => button.getBoundingClientRect().right <= limit)) break;
        icon(key);
      }
      return;
    }
    // Keep the model and effort readable longest. Restore labels from the user's choices on every resize.
    const labeled = row.dataset.labeledControls?.split(" ");
    if (labeled) {
      for (const key of ["send", "stop", "dictation", "voice", "add", "context", "plan", "fast", "permissions"]) {
        if (row.scrollWidth <= row.clientWidth) return;
        if (labeled.includes(key)) icon(key);
      }
    }
    for (const mode of ["compact", "short", "symbol", "icons"]) {
      if (row.scrollWidth <= row.clientWidth) break;
      row.dataset.fit = mode;
    }
  };
  const size = new ResizeObserver(fit);
  size.observe(row);
  const contents = new MutationObserver(fit);
  contents.observe(row, {
    childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ["data-labeled-controls", "data-icon-controls", "data-unavailable", "aria-busy"],
  });
  document.fonts.addEventListener("loadingdone", fit);
  fit();
  return () => {
    size.disconnect();
    contents.disconnect();
    document.fonts.removeEventListener("loadingdone", fit);
  };
}

export function ComposerRow({ className, children, ...identity }: ControlIdentity & { className: keyof typeof rowControls; children: ReactNode }) {
  const zen = useContext(ZenSession);
  const frame = className === "composer-frame";
  const preferences = useComposerDisplay();
  const current = () => composerDisplay(readPreferences(), zen);
  const visible = composerVisibility(preferences);
  const shown = controls.filter(([key]) => visible(key));
  const iconsOnly = shown.length > 0 && shown.every(([key]) => !(composerLabel(preferences, key) ?? defaultComposerLabel(key)));
  const keysFor = (show: boolean) =>
    rowControls[className].filter(key => composerLabel(preferences, key) === show).join(" ") || undefined;
  const [error, setError] = useState<"visibility" | "labels" | null>(null);
  const main = className === "composer-controls";
  const tray = className === "composer-tray";
  const toolbar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if ((main || tray) && toolbar.current) return fitChatControls(toolbar.current, tray);
  }, [main, tray, preferences.interfaceFont, preferences.interfaceFontName, preferences.interfaceSize]);
  const failure = <p role="alert" className="px-2 text-xs text-destructive">Could not save chat controls. Try again.</p>;

  function save(patch: Partial<Preferences>, menu: "visibility" | "labels" = "visibility") {
    try {
      savePreferences(composerPatch(readPreferences(), zen, patch));
      setError(null);
      return true;
    } catch {
      setError(menu);
      return false;
    }
  }

  function choices(menu: "visibility" | "labels") {
    const labels = menu === "labels";
    return controls.map(([key, label]) => {
      const checked = labels ? (composerLabel(preferences, key) ?? defaultComposerLabel(key)) : visible(key);
      return (
        <DropdownMenuCheckboxItem
          key={key}
          checked={checked}
          title={`${checked ? "Hide" : "Show"} the ${label} ${labels ? "label" : "button"}`}
          closeOnClick={false}
          onCheckedChange={next => {
            const change = labels ? setComposerLabel : setComposerVisible;
            save(change(current(), key, next), menu);
          }}
        >
          <ComposerMenuIcon control={key} {...identity} />
          {label}
        </DropdownMenuCheckboxItem>
      );
    });
  }

  if (frame && !zen) return <div className={className}>{children}</div>;
  return (
    <ContextMenu onOpenChange={() => setError(null)}>
      <ContextMenuTrigger
        ref={toolbar}
        className={className}
        customizeEmptySelection={frame && zen}
        data-labeled-controls={keysFor(true)}
        data-icon-controls={keysFor(false)}
        {...(main ? {
          tabIndex: 0,
          role: "group",
          "aria-label": "Chat controls",
          "aria-keyshortcuts": "Shift+F10",
          title: zen ? undefined : "Right-click to customize chat controls",
          style: { minHeight: "var(--control-h)" },
        } : {})}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent aria-label="Chat controls" className="w-60 max-w-(--available-width)">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Show buttons in chat</DropdownMenuLabel>
          {/* Scroll only the choices so the label and restore actions stay within reach. */}
          <div className="-mx-1.5 max-h-[min(45dvh,20rem)] scroll-py-1.5 overflow-y-auto overscroll-contain p-1.5">
            {choices("visibility")}
          </div>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={!shown.length}
          onClick={event => {
            const prefs = current();
            const next = visibleComposerLabels(prefs, iconsOnly);
            if (!save(next)) return event.preventDefault();
            const previous = { composerControlLabels: prefs.composerControlLabels };
            recordChatStep({
              kind: "visibility",
              label: iconsOnly ? "showed chat control labels" : "hid chat control labels",
              undo: () => Promise.resolve(savePreferences(composerPatch(readPreferences(), zen, previous))),
              redo: () => Promise.resolve(savePreferences(composerPatch(readPreferences(), zen, next))),
            });
          }}
        >
          {iconsOnly ? <menuIcons.list aria-hidden="true" /> : <ModelsIcon />}
          {iconsOnly ? "Icons and text" : "All icons"}
        </DropdownMenuItem>
        <DropdownMenuSub onOpenChange={() => setError(null)}>
          <DropdownMenuSubTrigger><KeyboardIcon />Show labels</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-h-[min(var(--available-height),22rem)] w-60 max-w-(--available-width)">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Button labels</DropdownMenuLabel>
              {choices("labels")}
            </DropdownMenuGroup>
            {error === "labels" && failure}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={event => {
            if (!save({ hiddenComposerControls: "", showContextUsage: true })) event.preventDefault();
          }}
        >
          <PlusIcon />Show all controls
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={event => {
            const { hiddenComposerControls, showContextUsage, composerControlLabels } = composerDisplay(DEFAULT_PREFERENCES, zen);
            if (!save({ hiddenComposerControls, showContextUsage, composerControlLabels })) event.preventDefault();
          }}
        >
          <menuIcons.reset aria-hidden="true" />Reset controls
        </DropdownMenuItem>
        {error === "visibility" && failure}
      </ContextMenuContent>
    </ContextMenu>
  );
}
