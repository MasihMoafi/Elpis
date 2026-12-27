"use client";

import "@/components/settings/settings.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSteadyRowList } from "@/lib/whole-rows";
import { AppearanceSettings, type ThemeChoice } from "@/components/appearance-settings";
import { ArchivedView } from "@/components/archived-view";
import { McpSettings } from "@/components/mcp-settings";
import { ProvidersSettings } from "@/components/providers-settings";
import { ConfigurationSettings } from "@/components/settings/configuration-settings";
import { GeneralSettings } from "@/components/settings/general-settings";
import { AboutSettings } from "@/components/settings/about-settings";
import { GitSettings } from "@/components/settings/git-settings";
import { HooksSettings } from "@/components/settings/hooks-settings";
import { ImportSettings } from "@/components/settings/import-settings";
import { NotificationSettings } from "@/components/settings/notification-settings";
import { PersonalizationSettings } from "@/components/settings/personalization-settings";
import { ShortcutSettings } from "@/components/settings/shortcut-settings";
import { UsageSettings } from "@/components/settings/usage-settings";
import { VoiceSettings } from "@/components/settings/voice-settings";
import { ArrowLeft, ChevronLeft, ChevronRight, Info } from "lucide-react";
import {
  ModelsIcon,
  ArchiveIcon,
  BellIcon,
  BranchIcon,
  ChatIcon,
  ContextIcon,
  FileEditIcon,
  KeyboardIcon,
  MicIcon,
  PersonIcon,
  SettingsIcon,
  ThemeIcon,
  ToolIcon,
  WorkflowsIcon,
} from "@/components/elpis-icons";
import { Button } from "@/components/ui/button";
import { SearchField } from "@/components/ui/search-field";
import { SCHEDULE_LABEL, SIDEBAR_SECTIONS } from "@/lib/sidebar-sections";
import { NAV_PAGES } from "@/lib/workspace-navigation-pages";
import { useSettingsRowFilter } from "@/lib/use-settings-row-filter";
import { ViewBoundary } from "@/components/view-boundary";
import { SettingRow, SettingsGroup } from "@/components/settings/rows";
import { configDestination, SECTIONS, type ConfigSectionId } from "@/lib/config-sections";
import type { Thread } from "@/lib/api";
import { reloadSettings, settingsLoaded } from "@/lib/settings-store";

/** Existing control pages stay mounted so each control has one owner and unsaved drafts survive navigation. */
const TABS = [
  {
    id: "general",
    label: "General",
    group: "personal",
    Icon: SettingsIcon,
    words: [
      "name profile default folder love spot theme sleep confirm delete chats close window speed send shortcut follow-up queue steer context system tray quick entry global hotkey",
      "sidebar sections composer confirmations chat preferences context window usage",
      "pages order reorder hide restore reset section icons display icon only labels",
      SCHEDULE_LABEL,
      ...NAV_PAGES.map(page => page.name),
      ...SIDEBAR_SECTIONS.map(([, title]) => title),
    ].join(" "),
  },
  {
    id: "appearance",
    label: "Appearance",
    group: "personal",
    Icon: ThemeIcon,
    words: [
      "theme dark light system corners style smooth edges rounded sharp cut palette accent colour color colorful",
      "sidebar chats fonts interface transcript text size width code settings pages reading compact wide composer messages",
      "layout dimensions full narrow medium reset pixels slider typeface",
    ].join(" "),
  },
  {
    id: "notifications",
    label: "Notifications",
    group: "personal",
    Icon: BellIcon,
    words: "alerts sound turn completion approvals questions zen mode desktop permission blocked chime when to notify send test",
  },
  {
    id: "shortcuts",
    label: "Keyboard shortcuts",
    group: "personal",
    Icon: KeyboardIcon,
    words: "keys hotkeys",
  },
  {
    id: "voice",
    label: "Voice",
    group: "personal",
    Icon: MicIcon,
    words: "dictate dictation transcription microphone whispertype fallback voice chat openrouter advanced custom model",
  },
  {
    id: "personalization",
    label: "Personalization",
    group: "personal",
    Icon: PersonIcon,
    words: "custom instructions memories memory current chat context ledger",
  },
  {
    id: "about",
    label: "About",
    group: "personal",
    Icon: Info,
    words: "version commit update restart releases notes community",
  },
  {
    id: "mcp",
    label: "MCP servers",
    group: "integrations",
    Icon: ToolIcon,
    words: "tools servers rag connectors hosted local import credentials",
  },
  {
    id: "providers",
    label: "Models & accounts",
    group: "integrations",
    Icon: ModelsIcon,
    words: "providers api key sign in chatgpt anthropic openrouter gemini current chat model advanced connections add api provider",
  },
  {
    id: "usage",
    label: "Usage & limits",
    group: "integrations",
    Icon: ContextIcon,
    words: "limits plan quota",
  },
  {
    id: "import",
    label: "Import chats",
    group: "integrations",
    Icon: ChatIcon,
    words: "import claude code codex fx bring chats history sessions",
  },
  { id: "hooks", label: "Hooks", group: "coding", Icon: WorkflowsIcon, words: "hook trust" },
  {
    id: "git",
    label: "Git & worktrees",
    group: "coding",
    Icon: BranchIcon,
    words: "project detection root markers worktree folder repository",
  },
  {
    id: "configuration",
    label: "Configuration",
    group: "coding",
    Icon: FileEditIcon,
    words: [
      "default model provider new chats approval sandbox web search output reasoning background model smart prune pruning",
      "config file advanced custom configuration network proxy connection permissions conversation defaults",
      "codex main choices parallel subagents helper limit system",
    ].join(" "),
  },
  {
    id: "archived",
    label: "Archived chats",
    group: "archived",
    Icon: ArchiveIcon,
    words: "archive restore delete",
  },
] as const;
export type Tab = (typeof TABS)[number]["id"];
export type SettingsDestination = Tab | ConfigSectionId | "sections" | "worktrees";
const settingsTab = (destination: SettingsDestination): Tab =>
  TABS.find(page => page.id === destination)?.id ?? configDestination(destination);
// Pages that edit the shared Elpis config snapshot refresh it when opened, so their saves use the current version.
const CONFIG_PAGES: Tab[] = ["general", "personalization", "git", "configuration"];

/** Settings sections side by side, as in ChatGPT: one nav, one page at a time. Visited pages stay mounted to keep unsaved edits. */
type Props = {
  onOpenMother?: (() => void) | undefined;
  initialTab?: SettingsDestination;
  navigationKey?: number;
  /** Retained controls refresh when Settings becomes visible again. */
  active?: boolean;
  threadId?: string;
  accountRefresh: number;
  onProvidersChanged?: () => Promise<void> | void;
  theme: ThemeChoice;
  onTheme: (theme: ThemeChoice) => void;
  onUnarchived: (thread: Thread, restored: string[]) => void;
  onImported?: () => void;
  onDeleteThread: (thread: Thread) => Promise<void>;
  onBack?: () => void;
  onCustomize?: () => void;
  onChatContext?: () => void;
  onChatPermissions?: () => void;
  onChatModel?: () => void;
  modelChangeReason?: string;
  currentModel?: string | null;
  currentPermission?: string | null;
};

export function SettingsView({
  initialTab = "providers",
  navigationKey = 0,
  active = true,
  accountRefresh,
  onProvidersChanged,
  theme,
  onTheme,
  onUnarchived,
  onImported,
  onDeleteThread,
  onBack,
  onCustomize,
  onOpenMother,
  onChatContext,
  onChatPermissions,
  onChatModel,
  modelChangeReason,
  currentModel,
  currentPermission,
  threadId,
}: Props) {
  // One standard order, the same for everyone (Masih, 23 Oct: the section titles "wouldn't make sense if I could just change
  // the order"; "Don't make users change them"). Chats keep their drag order; Settings has none.
  const groups = SECTIONS,
    pages = TABS;
  const [query, setQuery] = useState("");
  // As in the ChatGPT app, Back, the title and Search stay put and only the list scrolls, on the sidebar's steady
  // whole-row grid (10 Nov recording: the list jumped at its end under the old snapping).
  const list = useRef<HTMLDivElement>(null);
  useSteadyRowList(list, '[role="tab"], .settings-section-link');
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const settingsPage = useRef<HTMLDivElement>(null);
  useSettingsRowFilter(settingsPage, terms);
  const groupLabel = (id: ConfigSectionId | undefined) => groups.find(group => group.id === id)?.label;
  const shown = pages.filter(item =>
    terms.every(term =>
      `${item.label} ${item.words} ${groupLabel(item.group)}`
        .toLowerCase()
        .includes(term),
    ),
  );
  const visibleGroups = groups.filter(group => shown.some(item => item.group === group.id));
  const [tab, setTab] = useState<Tab>(() => settingsTab(initialTab));
  // Read the layout chosen by the workspace container query, including in a split window.
  const [horizontal, setHorizontal] = useState(false);
  useLayoutEffect(() => {
    const tabs = list.current;
    if (!tabs) return;
    const sync = () => {
      const sideways = getComputedStyle(tabs).display === "flex";
      setHorizontal(sideways);
      tabs.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    const observer = new ResizeObserver(sync);
    observer.observe(tabs);
    sync();
    return () => observer.disconnect();
  }, [tab, query]);
  // The tabs share a scroll container. A long page must not hide the next page's first controls.
  useLayoutEffect(() => {
    if (settingsPage.current) settingsPage.current.scrollTop = 0;
  }, [tab]);
  const [visited, setVisited] = useState<Tab[]>(() => [settingsTab(initialTab)]);
  const selectTab = (destination: SettingsDestination) => {
    const next = settingsTab(destination);
    // Links between pages can lead outside the current search (Voice and MCP servers).
    if (!shown.some(item => item.id === next)) setQuery("");
    setVisited(previous => (previous.includes(next) ? previous : [...previous, next]));
    setTab(next);
    if (settingsLoaded() && CONFIG_PAGES.includes(next)) reloadSettings().catch(() => {});
  };
  const selectedIndex = shown.findIndex(item => item.id === tab);
  const adjacentTab = (direction: -1 | 1) => {
    const next = selectedIndex < 0 ? undefined : shown[selectedIndex + direction];
    const label = direction < 0 ? "Previous settings page" : "Next settings page";
    const Icon = direction < 0 ? ChevronLeft : ChevronRight;
    return (
      <Button
        className="settings-nav-step"
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={label}
        title={next?.label ?? label}
        disabled={!next}
        onClick={() => next && selectTab(next.id)}
      >
        <Icon aria-hidden="true" />
      </Button>
    );
  };
  const matches = shown.map(item => item.id).join(" ");
  useEffect(() => {
    if (!terms.length || !shown[0] || shown.some(item => item.id === tab)) return;
    // Prefer a page named by the search over an incidental match in another page’s controls.
    const named = shown.find(item => terms.every(term => item.label.toLowerCase().includes(term)));
    selectTab((named ?? shown[0]).id);
  }, [query, tab, matches]);
  useEffect(() => {
    setQuery("");
    selectTab(initialTab);
  }, [initialTab, navigationKey]);
  const page = (section: Tab) => {
    switch (section) {
      case "general":
        return <GeneralSettings onAppearance={() => { setQuery(""); selectTab("appearance"); }} />;
      case "about":
        return <AboutSettings />;
      case "notifications":
        return <NotificationSettings />;
      case "appearance":
        return <AppearanceSettings theme={theme} onTheme={onTheme} />;
      case "shortcuts":
        return <ShortcutSettings />;
      case "voice":
        return (
          <VoiceSettings
            active={active && tab === "voice"}
            refreshKey={accountRefresh}
            onOpenMcp={() => selectTab("mcp")}
          />
        );
      case "personalization":
        return (
          <>
            <PersonalizationSettings active={active && tab === "personalization"} />
            {threadId && onChatContext && (
              <SettingsGroup title="Current chat">
                <SettingRow
                  title="Context Ledger"
                  description="Choose what this chat admits into context."
                  scope="this chat"
                >
                  <Button variant="outline" onClick={onChatContext}>
                    Open Context Ledger
                  </Button>
                </SettingRow>
              </SettingsGroup>
            )}
          </>
        );
      case "providers":
        return (
          <>
            <ProvidersSettings
              refreshKey={accountRefresh}
              active={active && tab === "providers"}
              {...(onProvidersChanged ? { onChanged: onProvidersChanged } : {})}
            />
            {threadId && onChatModel && (
              <SettingsGroup title="Current chat">
                <SettingRow
                  title="Current chat model"
                  description={modelChangeReason ?? currentModel ?? "Not reported"}
                  scope="this chat"
                >
                  <Button variant="outline" disabled={!!modelChangeReason} onClick={onChatModel}>
                    Change this chat model
                  </Button>
                </SettingRow>
              </SettingsGroup>
            )}
          </>
        );
      case "mcp":
        return (
          <>
            <McpSettings onOpenVoice={() => selectTab("voice")} onCustomize={onCustomize} />
          </>
        );
      case "usage":
        return <UsageSettings refreshKey={accountRefresh} />;
      case "git":
        return <GitSettings />;
      case "hooks":
        return <HooksSettings />;
      case "configuration":
        return (
          <>
            <ConfigurationSettings onOpenMother={onOpenMother} />
            {threadId && onChatPermissions && (
              <SettingsGroup title="Current chat">
                <SettingRow
                  title="Current permissions"
                  description={currentPermission ?? "Not reported"}
                  scope="this chat"
                >
                  <Button variant="outline" onClick={onChatPermissions}>
                    Change this chat permissions
                  </Button>
                </SettingRow>
              </SettingsGroup>
            )}
          </>
        );
      case "import":
        return <ImportSettings active={active && tab === "import"} {...(onImported ? { onImported } : {})} />;
      case "archived":
        return <ArchivedView onUnarchived={onUnarchived} onDelete={onDeleteThread} />;
    }
  };
  return (
    <div className="settings-layout">
      <nav className="settings-nav" aria-label="Settings navigation">
        {onBack && (
          <Button variant="surface" data-slot="nav-row" type="button" className="back-link" aria-label="Back to app" title="Back to app" onClick={onBack}>
            <ArrowLeft size={18} aria-hidden="true" />
            <span>Back to app</span>
          </Button>
        )}
        <h1 className="settings-title">Settings</h1>
        <SearchField
          aria-label="Search settings"
          placeholder="Search settings"
          value={query}
          maxLength={80}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            if (event.key === "Escape" && query) {
              event.preventDefault();
              setQuery("");
            } else if (event.key === "ArrowDown" || event.key === "Enter") {
              const selected = list.current?.querySelector<HTMLElement>('[aria-selected="true"]');
              if (!selected) return;
              event.preventDefault();
              selected.focus();
            }
          }}
        />
        {adjacentTab(-1)}
        <div
          ref={list}
          role="tablist"
          aria-label="Settings sections"
          aria-orientation={horizontal ? "horizontal" : "vertical"}
        >
          {visibleGroups.map(group => {
            const items = shown.filter(item => item.group === group.id);
            return (
              <div key={group.id} className="settings-nav-group">
                <p className="section-label settings-section-link flex items-center">{group.label}</p>
                {items.map(item => (
                  <Button
                    key={item.id}
                    data-slot="nav-row"
                    variant="ghost"
                    role="tab"
                    type="button"
                    id={`settings-tab-${item.id}`}
                    tabIndex={tab === item.id ? 0 : -1}
                    aria-selected={tab === item.id}
                    aria-controls={`settings-panel-${item.id}`}
                    className={tab === item.id ? "active" : ""}
                    onClick={() => selectTab(item.id)}
                  >
                    <item.Icon size={15} aria-hidden="true" />
                    {item.label}
                  </Button>
                ))}
              </div>
            );
          })}
          {!visibleGroups.length && <p role="status" className="settings-nav-empty">No setting matches.</p>}
        </div>
        {adjacentTab(1)}
      </nav>
      <div className="settings-page" ref={settingsPage}>
        {visited.map(section => (
          <div
            key={section}
            role="tabpanel"
            id={`settings-panel-${section}`}
            aria-labelledby={`settings-tab-${section}`}
            data-search-group={groupLabel(pages.find(item => item.id === section)?.group)}
            hidden={tab !== section || !shown.some(item => item.id === section)}
          >
            <ViewBoundary resetKey={navigationKey}>
              {page(section)}
            </ViewBoundary>
          </div>
        ))}
      </div>
    </div>
  );
}
