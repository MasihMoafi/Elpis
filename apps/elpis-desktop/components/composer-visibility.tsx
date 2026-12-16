"use client";

import { useState, type ReactNode } from "react";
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
import { recordChatStep } from "@/lib/chat-undo";
import {
  composerLabel,
  composerVisibility,
  controls,
  defaultComposerLabel,
  setComposerLabel,
  setComposerVisible,
  visibleComposerLabels,
  type Control,
} from "@/lib/composer-display";
import { DEFAULT_PREFERENCES, readPreferences, savePreferences, usePreferences, type Preferences } from "@/lib/preferences";

export { composerVisibility };

const rowControls = {
  "composer-controls": ["add", "plan", "permissions", "context", "model", "effort", "fast", "voice", "dictation", "stop", "send"],
  "composer-tray": ["environment", "project"],
  "composer-meta": ["project", "branch", "smartPrune", "subagents", "rag"],
} satisfies Record<string, Control[]>;

export function ComposerRow({ className, children }: { className: keyof typeof rowControls; children: ReactNode }) {
  const preferences = usePreferences();
  const visible = composerVisibility(preferences);
  const shown = controls.filter(([key]) => visible(key));
  const iconsOnly = shown.length > 0 && shown.every(([key]) => !(composerLabel(preferences, key) ?? defaultComposerLabel(key)));
  const keysFor = (show: boolean) =>
    rowControls[className].filter(key => composerLabel(preferences, key) === show).join(" ") || undefined;
  const [error, setError] = useState<"visibility" | "labels" | null>(null);
  const main = className === "composer-controls";
  const failure = <p role="alert" className="px-2 text-xs text-destructive">Could not save chat controls. Try again.</p>;

  function save(patch: Partial<Preferences>, menu: "visibility" | "labels" = "visibility") {
    try {
      savePreferences(patch);
      setError(null);
      return true;
    } catch {
      setError(menu);
      return false;
    }
  }

  return (
    <ContextMenu onOpenChange={() => setError(null)}>
      <ContextMenuTrigger
        className={className}
        data-labeled-controls={keysFor(true)}
        data-icon-controls={keysFor(false)}
        {...(main ? {
          tabIndex: 0,
          role: "group",
          "aria-label": "Chat controls",
          "aria-keyshortcuts": "Shift+F10",
          title: "Right-click to customize chat controls",
          style: { minHeight: "var(--control-h)" },
        } : {})}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent aria-label="Chat controls" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Show in chat</DropdownMenuLabel>
          {controls.map(([key, label]) => (
            <DropdownMenuCheckboxItem
              key={key}
              checked={visible(key)}
              closeOnClick={false}
              onCheckedChange={checked => {
                save(setComposerVisible(readPreferences(), key, checked));
              }}
            >
              {label}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={!shown.length}
          onClick={event => {
            const prefs = readPreferences();
            const next = visibleComposerLabels(prefs, iconsOnly);
            if (!save(next)) return event.preventDefault();
            const previous = { composerControlLabels: prefs.composerControlLabels };
            recordChatStep({
              kind: "visibility",
              label: iconsOnly ? "showed chat control labels" : "hid chat control labels",
              undo: () => Promise.resolve(savePreferences(previous)),
              redo: () => Promise.resolve(savePreferences(next)),
            });
          }}
        >
          {iconsOnly ? "Icons and text" : "All icons"}
        </DropdownMenuItem>
        <DropdownMenuSub onOpenChange={() => setError(null)}>
          <DropdownMenuSubTrigger>Show labels</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-56">
            {controls.map(([key, label]) => (
              <DropdownMenuCheckboxItem
                key={key}
                checked={composerLabel(preferences, key) ?? defaultComposerLabel(key)}
                closeOnClick={false}
                onCheckedChange={checked => {
                  save(setComposerLabel(readPreferences(), key, checked), "labels");
                }}
              >
                {label}
              </DropdownMenuCheckboxItem>
            ))}
            {error === "labels" && failure}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem
          onClick={event => {
            if (!save({ hiddenComposerControls: "", showContextUsage: true })) event.preventDefault();
          }}
        >
          Show all controls
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={event => {
            const { hiddenComposerControls, showContextUsage, composerControlLabels } = DEFAULT_PREFERENCES;
            if (!save({ hiddenComposerControls, showContextUsage, composerControlLabels })) event.preventDefault();
          }}
        >
          Reset controls
        </DropdownMenuItem>
        {error === "visibility" && failure}
      </ContextMenuContent>
    </ContextMenu>
  );
}
