"use client";

import { useState, type ReactNode } from "react";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  DropdownMenuCheckboxItem,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { readPreferences, savePreferences, usePreferences, type Preferences } from "@/lib/preferences";

const controls = [
  ["add", "Add files and more"],
  ["plan", "Plan mode"],
  ["permissions", "Permissions"],
  ["context", "Context usage"],
  ["model", "Model"],
  ["effort", "Reasoning effort"],
  ["fast", "Fast mode"],
  ["voice", "Voice chat"],
  ["dictation", "Dictation"],
  ["stop", "Stop response"],
  ["send", "Send"],
  ["environment", "Environment"],
  ["project", "Project name"],
  ["branch", "Branch"],
  ["smartPrune", "Smart Prune"],
  ["subagents", "Subagents"],
  ["rag", "RAG"],
] as const;
type Control = (typeof controls)[number][0];

export function composerVisibility({ hiddenComposerControls, showContextUsage }: Preferences) {
  const hidden = new Set(hiddenComposerControls.split(","));
  return (key: Control) => key === "context" ? showContextUsage : !hidden.has(key);
}

/** Visibility only. Commands, shortcuts and the features' actual on/off states are independent. */
function setVisible(key: Control, visible: boolean) {
  if (key === "context") return savePreferences({ showContextUsage: visible });
  const hidden = new Set(readPreferences().hiddenComposerControls.split(",").filter(Boolean));
  if (visible) hidden.delete(key);
  else hidden.add(key);
  savePreferences({ hiddenComposerControls: [...hidden].join(",") });
}

export function ComposerRow({ className, children }: { className: string; children: ReactNode }) {
  const visible = composerVisibility(usePreferences());
  const [error, setError] = useState(false);
  const main = className === "composer-controls";
  return (
    <ContextMenu onOpenChange={() => setError(false)}>
      <ContextMenuTrigger
        className={className}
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
      <ContextMenuContent aria-label="Chat controls" className="max-h-(--available-height) w-56 overflow-y-auto">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Show in chat</DropdownMenuLabel>
          {controls.map(([key, label]) => (
            <DropdownMenuCheckboxItem
              key={key}
              checked={visible(key)}
              closeOnClick={false}
              onCheckedChange={checked => {
                try {
                  setVisible(key, checked);
                  setError(false);
                } catch {
                  setError(true);
                }
              }}
            >
              {label}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={event => {
            try {
              savePreferences({ hiddenComposerControls: "", showContextUsage: true });
            } catch {
              event.preventDefault();
              setError(true);
            }
          }}
        >
          Show all controls
        </DropdownMenuItem>
        {error && <p role="alert" className="px-2 text-xs text-destructive">Could not save chat controls. Try again.</p>}
      </ContextMenuContent>
    </ContextMenu>
  );
}
