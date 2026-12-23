"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import { OptionList } from "@/components/slash-menu";
import { api, title, type Thread } from "@/lib/api";
import { updateSkillSuggestions, useSkillSuggestions } from "@/lib/use-skill-suggestions";
import { commandMatches } from "@/lib/slash";
import { insertMention, integrationMentions, mentionAt, pluginMentions, rankMentions, skillChoices, type Mention, type MentionItem } from "@/lib/mentions";

const MENU_ID = "mention-menu";

/** The @ picker above the message box, as in Claude's desktop app: the project's files and the person's other chats,
 * narrowed as they type. ↑↓ move, Enter or Tab insert "@name", Escape closes; the choice goes to `onPick` with the
 * mention the message will carry. Files come from the bridge once per folder and window. */
export function useMentionMenu({
  text,
  caret,
  cwd,
  threads,
  currentId,
  integrationsEnabled = true,
  appsEnabled = true,
  onPick,
}: {
  text: string;
  caret: number;
  cwd?: string | undefined;
  threads: Thread[];
  currentId?: string | undefined;
  integrationsEnabled?: boolean;
  appsEnabled?: boolean;
  onPick: (result: { text: string; caret: number; mention: Mention; entryPath?: string }) => void;
}) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [cursor, setCursor] = useState({ query: "", index: 0 });
  const [listing, setListing] = useState<{ cwd: string; files: string[]; error?: boolean } | null>(null);
  const [integrations, setIntegrations] = useState<{ cwd: string | undefined; items: MentionItem[] }>({ cwd: undefined, items: [] });
  const [status, setStatus] = useState("");
  const [apps, setApps] = useState<{ thread: string; items: MentionItem[]; error?: string } | null>(null);
  if (dismissed !== null && dismissed !== text) setDismissed(null);
  const end = Math.min(caret, text.length);
  const skills = useSkillSuggestions(cwd, integrationsEnabled, /(?:^|\s)[@$]\S*$|^\/\S*$/.test(text.slice(0, end)));
  const skillItems = skills?.items ?? [];
  const items = pluginMentions(skillItems, integrationsEnabled && integrations.cwd === cwd ? integrations.items : []);
  const token = mentionAt(text, end, items);
  const dollar = token !== null && text[token.start] === "$";
  const at = dollar && !integrationsEnabled ? null : token;
  const asking = at !== null && !dollar;
  useEffect(() => {
    if (!asking || !integrationsEnabled || !appsEnabled || !currentId || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(currentId)) return;
    let active = true;
    setApps(null);
    api<{ apps: { id: string; name: string }[] }>(`/customize/apps/mentions?threadId=${encodeURIComponent(currentId)}`).then(
      result => { if (active) {
        if (!Array.isArray(result.apps)) { setApps({ thread: currentId, items: [], error: "ChatGPT apps could not be loaded." }); return; }
        setApps({ thread: currentId, items: result.apps.map(app => ({ kind: "app", name: app.name, detail: "ChatGPT app", path: `app://${app.id}` })) });
      } },
      () => { if (active) setApps({ thread: currentId, items: [], error: "ChatGPT apps could not be loaded." }); },
    );
    return () => { active = false; };
  }, [asking, currentId, integrationsEnabled, appsEnabled]);
  useEffect(() => {
    if (!asking || !integrationsEnabled) return;
    let current = true;
    setStatus("Loading integrations…");
    setIntegrations({ cwd, items: [] });
    api<Parameters<typeof integrationMentions>[0] & { skills: { error?: string };
      plugins: { error?: string }; connectors: { error?: string } }>(
      `/customize${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""}`).then(
      result => {
        if (!current) return;
        try {
          if (Array.isArray(result.skills?.data)) updateSkillSuggestions(cwd, result.skills);
          setIntegrations({ cwd, items: integrationMentions({ plugins: result.plugins, connectors: result.connectors }) });
          const errors = [result.skills?.error, result.plugins?.error, result.connectors?.error].filter(Boolean);
          setStatus(errors.length ? `Some integrations could not be loaded: ${errors.join("; ")}` : "");
        } catch { setStatus("Integrations could not be loaded."); }
      },
      error => current && setStatus(`Integrations could not be loaded: ${error instanceof Error ? error.message : "Unknown error"}`),
    );
    return () => { current = false; };
  }, [asking, cwd, integrationsEnabled]);
  useEffect(() => {
    if (!asking || !cwd || listing?.cwd === cwd) return;
    let current = true;
    api<{ data: string[] }>(`/files?cwd=${encodeURIComponent(cwd)}`).then(
      result => current && setListing({ cwd, files: Array.isArray(result.data) ? result.data : [] }),
      () => current && setListing({ cwd, files: [], error: true }),
    );
    return () => {
      current = false;
    };
  }, [asking, cwd, listing?.cwd]);
  const root = (cwd ?? "").replace(/\/+$/, "");
  const files: MentionItem[] =
    listing && listing.cwd === cwd
      ? listing.files.map(name => ({ kind: "file", name, detail: "File", path: `${root}/${name}` }))
      : [];
  const chats: MentionItem[] = threads
    .filter(thread => thread.id !== currentId && !thread.parentThreadId)
    .map(thread => ({ kind: "chat", name: title(thread), detail: "Chat", path: `thread://${thread.id}` }));
  const matches = !at || dismissed === text ? [] : dollar ? commandMatches(skillChoices(skillItems), at.query.toLowerCase()) : rankMentions([
    ...files, ...chats, ...skillItems, ...items,
    ...(integrationsEnabled && appsEnabled && apps && apps.thread === currentId ? apps.items : []),
  ], at.query);
  const open = !!at && dismissed !== text;
  const active = cursor.query === at?.query ? Math.min(cursor.index, matches.length - 1) : 0;
  const select = (index: number) => setCursor({ query: at?.query ?? "", index });
  function pick(item: MentionItem, start: number, end: number) {
    setDismissed(null);
    onPick({
      ...insertMention(text, start, end, item.name),
      ...(item.entryPath ? { entryPath: item.entryPath } : {}),
      mention: { name: item.name, path: item.path, ...(item.kind === "skill" ? { kind: "skill" as const } : {}) },
    });
  }
  function choose(item: MentionItem) {
    if (at) pick(item, at.start, Math.min(caret, text.length));
  }
  /** Handles the key while the list is open; true when the message box should not handle it too. */
  function onKeyDown(event: KeyboardEvent) {
    if (!open || event.nativeEvent.isComposing) return false;
    if (event.key === "Escape") setDismissed(text);
    else if (!matches.length) return false;
    else if (event.key === "ArrowDown" || event.key === "ArrowUp")
      select((active + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
    else if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
      const selected = matches[active];
      if (selected) choose(selected);
    } else return false;
    event.preventDefault();
    return true;
  }
  const skillStatus = skills ? skills.status || (!matches.length ? "No matching skills." : "") : "Loading skills…";
  return {
    open,
    slashSkills: (reserved: { name: string }[]) => skillChoices(skillItems, reserved),
    chooseSlashSkill: (item: MentionItem) => pick(item, 0, text.length),
    status: dollar ? skillStatus : [
      listing && listing.cwd === cwd && listing.error ? "Project files could not be loaded." : "",
      integrationsEnabled ? (matches.length && status === "Loading integrations…" ? "" : status) : "Skill, plugin, and connector mentions are available in regular chats.",
      integrationsEnabled && appsEnabled && apps && apps.thread === currentId ? apps.error : "",
      !matches.length && (!integrationsEnabled || !status) ? "No matching mentions." : ""].filter(Boolean).join(" "),
    matches,
    active,
    select,
    choose,
    onKeyDown,
    close: () => setDismissed(text),
    inputProps: {
      "aria-autocomplete": "list" as const,
      "aria-controls": open && matches.length ? MENU_ID : undefined,
      "aria-activedescendant": open && matches.length ? `${MENU_ID}-${active}` : undefined,
    },
  };
}

export function MentionMenu({ menu }: { menu: ReturnType<typeof useMentionMenu> }) {
  if (!menu.open) return null;
  return (
    <OptionList
      kind
      id={MENU_ID}
      label="Mentions"
      status={menu.status}
      options={menu.matches.map((item, index) => ({ key: String(index), name: item.name, description: item.detail }))}
      active={menu.active}
      onHover={menu.select}
      onPick={index => {
        const selected = menu.matches[index];
        if (selected) menu.choose(selected);
      }}
    />
  );
}
