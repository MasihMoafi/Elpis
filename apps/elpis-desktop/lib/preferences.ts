"use client";

import { PREFERENCE_CHOICES } from "./preference-choices.cts";
import { useEffect, useSyncExternalStore } from "react";
import { appStorage } from "@/lib/projects";
// Types only: desktop/state.test.cjs runs this file with nothing but appStorage to require. readingStyle (lib/reading.ts)
// never applies a code font name it refuses, and Appearance refuses it before saving.
import type { ChatFont, InterfaceFont, ReadingStep, TranscriptWidth } from "@/lib/reading";

export type Accent = "amber" | "blue" | "teal" | "green" | "violet" | "rose" | "orange";

/** Desktop-local preferences from Settings → General and Notifications, saved on this device
 * (desktop workspace store, or localStorage in a browser). desktop/preferences.cjs reads confirmClose and closeToTray. */
export type Preferences = {
  speakMatildaReplies: boolean;
  defaultFolder: string;
  softWrap: boolean;
  sendShortcut: "enter" | "modEnter";
  followUp: "steer" | "queue";
  showContextUsage: boolean;
  hiddenComposerControls: string;
  /** Per-control label overrides as JSON. Empty keeps the responsive toolbar defaults. */
  composerControlLabels: string;
  /** Zen stores only visible controls. Each value says whether its label is shown. */
  zenComposerControls: string;
  showAgentRuns: boolean;
  colorfulChats: boolean;
  sidebarSectionIcons: boolean;
  sidebarProjects: boolean;
  sidebarPinned: boolean;
  sidebarRecents: boolean;
  sidebarBrowser: boolean;
  sidebarLove: boolean;
  /** The Workflows section of the chat sidebar (28 Oct, Masih: the workflows in the chat sidebar "should be able to hide"). */
  sidebarWorkflows: boolean;
  confirmClose: boolean;
  preventSleep: boolean;
  /** Closing the window keeps Elpis in the system tray. Off by default: nothing runs after the window closes unless chosen. */
  closeToTray: boolean;
  /** Off after "Don’t show me this again" in the delete confirmation; Settings → General turns it back on. */
  confirmDeleteChats: boolean;
  turnNotifications: "never" | "unfocused" | "always";
  inputNotifications: boolean;
  zenMode: boolean;
  notificationSound: boolean;
  /** Settings → Appearance (lib/reading.ts): transcript text size and width, interface font, code font ("" default). */
  transcriptSize: ReadingStep;
  transcriptWidth: TranscriptWidth;
  transcriptWidthPx: number;
  settingsWidthPx: number;
  interfaceFont: InterfaceFont;
  interfaceFontName: string;
  chatFontName: string;
  codeFont: string;
  interfaceSize: ReadingStep;
  codeSize: ReadingStep;
  cornerStyle: "cut" | "sharp" | "rounded";
  chatFont: ChatFont;
  accent: Accent;
  /** JSON encoded user-authored palettes; stored as text so Electron's preference patch stays atomic. */
  customThemes: string;
  /** Selected Appearance palette id, or "elpis" for the built-in palette. */
  selectedPalette: string;
  /** Explicit character id; empty follows the palette for existing built-in selections. */
  selectedCharacter: string;
  /** A direct character pick for BB, independent of opening a saved Love Spot conversation. */
  pinnedCharacter: string;
  /** JSON encoded map from Love Spot chat id to its built-in or custom character id. */
  loveChatCharacters: string;
  /** Opening a Love Spot chat switches to that chat's character and theme. */
  themeFollowsLoveChat: boolean;
  /** The sidebar's page order (lib/nav-order.ts): page ids joined by commas; pages not listed keep their place at the end. */
  navOrder: string;
  /** Pages left out of the sidebar and the command menu: ids joined by commas. Empty here; the packaged app seeds "experimentLab,canvas" (desktop/preferences.cjs) until those pages work, and their code and tests stay. */
  hiddenPages: string;
  /** Sidebar pages shown as icons only, stored as comma-separated page ids. */
  sidebarIconPages: string;
  /** What Elpis calls the user. profileAsked is true once the name prompt was answered or skipped; the renderer default is true
   * (no prompt) and the packaged app seeds false (desktop/preferences.cjs) so it asks once. */
  profileName: string;
  profileAsked: boolean;
  /** Settings section and page order, using the same arranger as the sidebar. */
  settingsSectionOrder: string;
  settingsPageOrder: string;
  /** JSON page-id → section-id overrides. Unknown ids are ignored by Settings. */
  settingsPageGroups: string;
  /** JSON action-id → custom key combination (empty disables the binding). */
  shortcutBindings: string;
};
export const DEFAULT_PREFERENCES: Preferences = {
  selectedCharacter: "",
  pinnedCharacter: "",
  loveChatCharacters: "{}",
  themeFollowsLoveChat: false,
  speakMatildaReplies: true,
  softWrap: true,
  defaultFolder: "",
  sendShortcut: "enter",
  followUp: "steer",
  showContextUsage: true,
  hiddenComposerControls: "",
  composerControlLabels: "",
  zenComposerControls: "",
  showAgentRuns: false,
  colorfulChats: false,
  sidebarSectionIcons: true,
  sidebarProjects: true,
  sidebarPinned: true,
  sidebarRecents: true,
  sidebarBrowser: true,
  sidebarLove: true,
  sidebarWorkflows: true,
  confirmClose: false,
  closeToTray: false,
  confirmDeleteChats: true,
  turnNotifications: "unfocused",
  inputNotifications: true,
  zenMode: false,
  notificationSound: false,
  transcriptSize: "m",
  transcriptWidth: "s",
  transcriptWidthPx: 0,
  settingsWidthPx: 0,
  interfaceFont: "sans",
  interfaceFontName: "",
  chatFontName: "",
  codeFont: "",
  interfaceSize: "m",
  codeSize: "m",
  cornerStyle: "cut",
  preventSleep: false,
  chatFont: "default",
  accent: "amber",
  customThemes: "[]",
  selectedPalette: "elpis",
  navOrder: "",
  hiddenPages: "",
  sidebarIconPages: "",
  profileName: "",
  profileAsked: true,
  settingsSectionOrder: "",
  settingsPageOrder: "",
  settingsPageGroups: "{}",
  shortcutBindings: "{}",
};
export const PROFILE_NAME_MAX = 40;
export const PREFERENCES_KEY = "elpis-preferences-v1";
const choices: { [K in keyof Preferences]?: readonly Preferences[K][] } = PREFERENCE_CHOICES;

function parse(raw: string | null): Preferences {
  const result = { ...DEFAULT_PREFERENCES };
  let saved: Record<string, unknown> = {};
  try {
    const value = raw ? JSON.parse(raw) : {};
    if (value && typeof value === "object" && !Array.isArray(value)) saved = value;
  } catch {
    /* Defaults replace an unreadable value. */
  }
  for (const key of Object.keys(DEFAULT_PREFERENCES) as (keyof Preferences)[]) {
    const value = saved[key],
      allowed = choices[key] as readonly unknown[] | undefined;
    if (allowed ? allowed.includes(value) : typeof value === typeof DEFAULT_PREFERENCES[key])
      (result as Record<string, unknown>)[key] = value;
  }
  if (result.defaultFolder && !result.defaultFolder.startsWith("/")) result.defaultFolder = "";
  result.profileName = result.profileName.trim().slice(0, PROFILE_NAME_MAX);
  // Silver became Ice on 10 Nov; a saved Silver theme or character opens as Ice.
  if (result.selectedPalette === "palette-silver") result.selectedPalette = "palette-paper";
  if (result.selectedCharacter === "palette-silver") result.selectedCharacter = "palette-paper";
  return result;
}

let snapshot: Preferences | null = null;
let snapshotRaw: string | null = null;
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};
/** The current preferences; cheap to call from event handlers. */
export function readPreferences(): Preferences {
  if (typeof window === "undefined") return DEFAULT_PREFERENCES;
  try {
    const raw = appStorage().getItem(PREFERENCES_KEY);
    if (!snapshot || raw !== snapshotRaw) {
      snapshot = parse(raw);
      snapshotRaw = raw;
    }
  } catch {
    snapshot = { ...DEFAULT_PREFERENCES };
  }
  return snapshot;
}
export function savePreferences(patch: Partial<Preferences>) {
  const next = parse(JSON.stringify({ ...readPreferences(), ...patch }));
  const storage = window.elpisDesktop?.storage;
  if (storage?.patchItem) {
    const changes: Record<string, string | boolean | number> = {};
    for (const key of Object.keys(patch) as (keyof Preferences)[])
      if (Object.hasOwn(DEFAULT_PREFERENCES, key)) changes[key] = next[key];
    storage.patchItem(PREFERENCES_KEY, changes);
  } else appStorage().setItem(PREFERENCES_KEY, JSON.stringify(next));
  snapshot = null;
  notify();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  const other = (event: StorageEvent) => {
    if (event.key === PREFERENCES_KEY) {
      snapshot = null;
      notify();
    }
  };
  window.addEventListener("storage", other);
  const off = window.elpisDesktop?.storage?.onChange?.(key => {
    if (key === PREFERENCES_KEY) {
      snapshot = null;
      notify();
    }
  });
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", other);
    off?.();
  };
}
export function usePreferences(): Preferences {
  return useSyncExternalStore(subscribe, readPreferences, () => DEFAULT_PREFERENCES);
}

/** Subscribes the app to preference changes and applies window-level ones (a browser's close prompt;
 * the desktop window asks natively). Call once from the app page. */
export function useAppPreferences(): Preferences {
  const preferences = usePreferences();
  useEffect(() => {
    if (!preferences.confirmClose || window.elpisDesktop) return;
    const ask = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [preferences.confirmClose]);
  return preferences;
}

type Key = {
  key: string;
  code?: string;
  repeat?: boolean;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  nativeEvent?: { isComposing?: boolean };
};
/** Whether this composer key press sends, under Settings → General → Send shortcut. */
export function isSendKey(event: Key, preferences = readPreferences()) {
  if (event.key !== "Enter" || event.altKey || event.shiftKey || event.nativeEvent?.isComposing) return false;
  return preferences.sendShortcut === "enter" || event.ctrlKey || event.metaKey;
}
/** While a turn runs, as in Claude's desktop app: the send key follows Settings → General → Follow-up behavior, and
 * the same key with Ctrl (with Ctrl+Shift under the Ctrl+Enter shortcut) does the other, for that one message.
 * Returns what this key press does, or null when it does not send. */
export function followUpKey(event: Key, preferences = readPreferences()): Preferences["followUp"] | null {
  if (event.nativeEvent?.isComposing) return null;
  if (event.altKey) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.repeat) return null;
    return event.key === "Enter" || event.code === "KeyN" || event.key.toLowerCase() === "n" ? "queue" : null;
  }
  if (event.key !== "Enter") return null;
  const mod = event.ctrlKey || event.metaKey;
  const other = preferences.sendShortcut === "enter" ? mod && !event.shiftKey : mod && event.shiftKey;
  if (other) return preferences.followUp === "queue" ? "steer" : "queue";
  return isSendKey(event, preferences) ? preferences.followUp : null;
}
export type FollowUpChoice = {
  follow: Preferences["followUp"];
  /** Claude's wording for it. */ label: string;
  keys: string;
};
/** What the two send keys do while a turn runs, send key first. Claude: Enter sends into the run, Ctrl+Enter queues for
 * later. Settings → General → Follow-up behavior swaps them, so it is only the default; the other key does the other
 * thing for that one message. The send button's tooltip and menu, the composer's hint and Settings all read this. */
export function followUpChoices(preferences = readPreferences()): [FollowUpChoice, FollowUpChoice] {
  const [key, otherKey] =
    preferences.sendShortcut === "enter" ? ["Enter", "Ctrl+Enter"] : ["Ctrl+Enter", "Ctrl+Shift+Enter"];
  const [first, second]: [Preferences["followUp"], Preferences["followUp"]] =
    preferences.followUp === "queue" ? ["queue", "steer"] : ["steer", "queue"];
  const label = (follow: Preferences["followUp"], sendKey: boolean) =>
    follow === "queue" ? "Queue for later" : sendKey ? "Send" : "Send now";
  return [
    { follow: first, label: label(first, true), keys: key },
    { follow: second, label: label(second, false), keys: otherKey },
  ];
}
const followUpKeys = (choice: FollowUpChoice) =>
  choice.follow === "queue" ? `${choice.keys} or Alt+Enter` : choice.keys;

export function followUpHint(preferences = readPreferences()) {
  return followUpChoices(preferences)
    .map(choice => `${followUpKeys(choice)} to ${choice.label.toLowerCase()}`)
    .join(", ");
}
/** The send button's tooltip while a turn runs: one row per key, as Claude's. */
export function followUpTooltip(preferences = readPreferences()) {
  return followUpChoices(preferences)
    .map(choice => `${choice.label} (${followUpKeys(choice)})`)
    .join("\n");
}
/** Settings → General → Follow-up behavior says what each key does, so the setting and the per-message key read as one rule. */
export function followUpSummary(preferences = readPreferences()) {
  const [first, second] = followUpChoices(preferences);
  const effect = (choice: FollowUpChoice, it: string) =>
    choice.follow === "queue" ? `queues ${it} for later` : `sends ${it} into the current run`;
  return `While Elpis runs, ${followUpKeys(first)} ${effect(first, "the message")} and ${followUpKeys(second)} ${effect(second, "it")}.`;
}
/** The folder a new chat runs in: the selected project's, else Settings → General → Default folder, else Elpis's own. */
export function newChatFolder(projectFolder: string, preferences = readPreferences()) {
  return projectFolder.trim() || preferences.defaultFolder;
}
