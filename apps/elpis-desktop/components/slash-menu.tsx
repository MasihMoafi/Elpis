"use client";

import { useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import type { MentionItem } from "@/lib/mentions";
import { commandMatches, splitCommand } from "@/lib/slash";

/** A terminal slash command the app performs (codex-rs/tui/src/slash_command.rs); unavailable ones are left out of the menu.
 * `args` marks a command that also takes text after its name (`/effort high`), which Enter then runs it with. */
export type SlashCommand = {
  name: string;
  description: string;
  available?: boolean;
  args?: boolean;
  run: (args?: string) => void;
};
const MENU_ID = "slash-menu";

/** The command menu a leading "/" opens, as in the ChatGPT app's Codex composer: the name typed in full, then names that start with the typed text, then names that contain it. */
export function useSlashMenu(text: string, commands: SlashCommand[], clear: (() => void) | null,
  picker?: { slashSkills: (reserved: SlashCommand[]) => MentionItem[]; chooseSlashSkill: (skill: MentionItem) => void },
  id = MENU_ID,
) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [cursor, setCursor] = useState({ query: "", index: 0 });
  // Escape or leaving the composer closes the menu until the text changes.
  if (dismissed !== null && dismissed !== text) setDismissed(null);
  const query = /^\/(\S*)$/.exec(text)?.[1]?.toLowerCase();
  const usable =
    query === undefined || dismissed === text ? [] : commands.filter(command => command.available !== false);
  // The name typed in full comes first, so Enter on "/prune" runs /prune and not /pruner-model.
  const completions = !picker || query === undefined || dismissed === text ? [] : picker.slashSkills(commands)
    .map(skill => ({ name: skill.name, description: skill.detail, run: () => picker.chooseSlashSkill(skill) }));
  const matches = query === undefined ? [] : commandMatches([...usable, ...completions], query);
  const open = matches.length > 0;
  const active = cursor.query === query ? Math.min(cursor.index, matches.length - 1) : 0;
  const select = (index: number) => setCursor({ query: query ?? "", index });
  const run = (command: SlashCommand, args?: string) => {
    if (commands.includes(command)) clear?.();
    setDismissed(null);
    command.run(args);
  };
  // Submitting an exact command is independent of the suggestion popup. A
  // trailing space or a click on Send closes the popup before submission.
  function submit() {
    const typed = splitCommand(text);
    const name = typed?.name ?? /^\/(\S+)\s*$/.exec(text)?.[1]?.toLowerCase();
    if (!name) return false;
    const match = commands.find(command => command.name === name && command.available !== false && (!typed || command.args));
    if (!match) return false;
    run(match, typed?.args);
    return true;
  }
  /** Handles the key while the menu is open (or a command with its arguments is typed); true when the composer should not handle it too. */
  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return false;
    if (!open) {
      // Tab accepts a complete numeric /compact command even after its arguments close the menu.
      // Never steal ordinary traversal, shifted Tab, or free-form summary guidance.
      const threshold = event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey &&
        !event.repeat && !event.defaultPrevented && event.keyCode !== 229 && /^\/compact[ \t]+\d+k?[ \t]*$/i.test(text) &&
        event.currentTarget instanceof HTMLTextAreaElement && event.currentTarget.selectionStart === event.currentTarget.value.length;
      if ((!threshold && (event.key !== "Enter" || event.shiftKey)) || !submit()) return false;
      event.preventDefault();
      return true;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp")
      select((active + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
    else if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
      const selected = matches[active];
      if (selected) run(selected);
    } else if (event.key === "Escape") setDismissed(text);
    else return false;
    event.preventDefault();
    return true;
  }
  return {
    id,
    open,
    matches,
    active,
    select,
    run,
    submit,
    onKeyDown,
    close: () => setDismissed(text),
    inputProps: {
      "aria-autocomplete": "list" as const,
      "aria-controls": open ? id : undefined,
      "aria-activedescendant": open && matches[active] ? `${id}-${matches[active].name}` : undefined,
    },
  };
}

/** One line of an option list above the message box: a name and what it is. */
export type ListOption = { key: string; name: string; description: string; icon?: ReactNode };

/** The list the slash commands and the @ picker both draw above the message box: one look, mouse and scroll behaviour.
 * The message box keeps the focus; the keys are the owner's (`aria-activedescendant` names `${id}-${key}`). */
export function OptionList({
  id,
  label,
  options,
  active,
  onHover,
  onPick,
  kind,
  gridColumns,
  status,
}: {
  id: string;
  label: string;
  options: ListOption[];
  active: number;
  onHover: (index: number) => void;
  onPick: (index: number) => void;
  /** The description is a kind (File, Chat), set at the right edge. */ kind?: boolean;
  gridColumns?: number;
  status?: string;
}) {
  return (
    <div
      className={`slash-menu hud-menu${kind ? " option-list-kind" : ""}${gridColumns ? " option-grid" : ""}`}
      style={gridColumns ? { "--option-columns": gridColumns } as CSSProperties : undefined}
    >
      {status && <div role="status" className="hud-menu-title">{status}</div>}
      <div role="listbox" id={id} aria-label={label}>
      {options.map((option, index) => (
        <div
          key={option.key}
          id={`${id}-${option.key}`}
          role="option"
          aria-selected={index === active}
          className="slash-option hud-menu-item"
          ref={index === active ? element => {
            const menu = gridColumns ? element?.parentElement : element?.closest<HTMLElement>(".slash-menu");
            if (!element || !menu || menu.scrollHeight <= menu.clientHeight) return;
            if (element.offsetTop < menu.scrollTop) menu.scrollTop = element.offsetTop;
            else if (element.offsetTop + element.offsetHeight > menu.scrollTop + menu.clientHeight)
              menu.scrollTop = element.offsetTop + element.offsetHeight - menu.clientHeight;
          } : undefined}
          onMouseDown={event => event.preventDefault()}
          onMouseMove={() => {
            if (index !== active) onHover(index);
          }}
          onClick={() => onPick(index)}
        >
          <span className="slash-name">{option.icon ?? option.name}</span>
          <span className="slash-description">{option.description}</span>
        </div>
      ))}
      </div>
    </div>
  );
}

export function SlashMenu({ menu }: { menu: ReturnType<typeof useSlashMenu> }) {
  if (!menu.open) return null;
  return (
    <OptionList
      id={menu.id}
      label="Slash commands"
      options={menu.matches.map(command => ({
        key: command.name,
        name: `/${command.name}`,
        description: command.description,
      }))}
      active={menu.active}
      onHover={menu.select}
      onPick={index => {
        const selected = menu.matches[index];
        if (selected) menu.run(selected);
      }}
    />
  );
}
