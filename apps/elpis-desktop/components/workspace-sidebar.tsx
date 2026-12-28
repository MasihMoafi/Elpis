import type React from "react";
import { useState } from "react";
import { CalendarClock, PanelLeft, SlidersHorizontal } from "lucide-react";
import { BrandWordmark } from "@/components/brand-wordmark";
import { sectionHeadings } from "@/components/sidebar-group";
import { NewChatIcon, SettingsIcon, ThemeIcon } from "@/components/elpis-icons";
import { ReorderItem, type useReorder } from "@/components/reorder";
import { AccountRow } from "@/components/account-row";
import { UsagePanel } from "@/components/provider-usage";
import { ResizeEdge } from "@/components/resize-edge";
import type { SettingsDestination } from "@/components/settings-view";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SearchField } from "@/components/ui/search-field";
import type { Thread } from "@/lib/api";
import type { createChatNavigation } from "@/lib/chat-navigation";
import { savePreferences, type useAppPreferences } from "@/lib/preferences";
import {
  orderedSidebarPages,
  resetSidebarPages,
  SCHEDULE_LABEL,
  setSidebarPageVisible,
  setSidebarSection,
  sidebarPageDisplay,
  sidebarPageVisible,
  SIDEBAR_SECTIONS,
  type SidebarPageKey,
} from "@/lib/sidebar-sections";
import { shortcutHint, shortcutTitle } from "@/lib/shortcuts";
import { SIDEBAR, type useAppearance } from "@/lib/use-appearance";
import type { useLoveActivity } from "@/lib/use-love-activity";
import type { useRuntimeState } from "@/lib/use-runtime-state";
import type { useSidebarSearch } from "@/lib/use-sidebar-search";
import type { useSidebarKeys } from "@/lib/use-workspace-navigation";
import type { useWorkspacePagesState } from "@/lib/use-workspace-pages-state";
import { shownPageShortcut, type NAV_PAGES } from "@/lib/workspace-navigation-pages";
import type { View } from "@/lib/workspace-types";

type Props = {
  sidebar: boolean;
  sidebarKeys: ReturnType<typeof useSidebarKeys>;
  appearance: ReturnType<typeof useAppearance>;
  pages: ReturnType<typeof useWorkspacePagesState>;
  preferences: ReturnType<typeof useAppPreferences>;
  runtime: ReturnType<typeof useRuntimeState>;
  loveActivity: ReturnType<typeof useLoveActivity>;
  search: ReturnType<typeof useSidebarSearch>;
  searchInput: React.RefObject<HTMLInputElement | null>;
  selected: Thread | null;
  arrangedPages: (typeof NAV_PAGES)[number][];
  pageReorder: ReturnType<typeof useReorder>;
  show: (view: View) => void;
  showSidebar: (open: boolean) => void;
  focusComposer: () => void;
  openSettings: (tab: SettingsDestination) => void;
  newChat: ReturnType<typeof createChatNavigation>["newChat"];
  children: React.ReactNode;
};

const sectionKeys = {
  sidebarPinned: "pinned", sidebarProjects: "projects", sidebarBrowser: "browser", sidebarLove: "love",
  sidebarWorkflows: "workflows", sidebarRecents: "recents", showAgentRuns: "agentRuns",
} satisfies Record<(typeof SIDEBAR_SECTIONS)[number][0], keyof typeof sectionHeadings>;

function SectionIcon({ section }: { section: keyof typeof sectionKeys }) {
  const Icon = sectionHeadings[sectionKeys[section]][1];
  return <Icon size={16} aria-hidden="true" />;
}

function SidebarSections({ preferences }: Pick<Props, "preferences">) {
  const [error, setError] = useState("");
  function update(action: string, save: () => void) {
    try {
      save();
      setError("");
    } catch {
      setError(`Could not ${action}. Try again.`);
    }
  }
  function pageItem(id: SidebarPageKey, name: string, Icon: React.ElementType) {
    return (
      <DropdownMenuCheckboxItem
        key={id}
        checked={sidebarPageVisible(preferences, id)}
        closeOnClick={false}
        onCheckedChange={visible => update(`save ${name}`, () => setSidebarPageVisible(id, visible))}
      >
        <Icon size={16} aria-hidden="true" />
        {name}
      </DropdownMenuCheckboxItem>
    );
  }
  return (
    <>
      <DropdownMenuGroup>
        <DropdownMenuLabel>Sidebar sections</DropdownMenuLabel>
        {SIDEBAR_SECTIONS.map(([key, title]) => (
          <DropdownMenuCheckboxItem
            key={key}
            checked={preferences[key]}
            closeOnClick={false}
            onCheckedChange={visible => update(`save ${title}`, () => setSidebarSection(key, visible))}
          >
            <SectionIcon section={key} />
            {title}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuSub>
        <DropdownMenuSubTrigger><PanelLeft aria-hidden="true" />Pages</DropdownMenuSubTrigger>
        <DropdownMenuSubContent aria-label="Pages" className="max-h-(--available-height) w-56 max-w-(--available-width) overflow-y-auto">
          {orderedSidebarPages(preferences).map(({ id, name, Icon }) =>
            id === "canvas" ? [pageItem(id, name, Icon), pageItem("schedule", SCHEDULE_LABEL, CalendarClock)] : pageItem(id, name, Icon),
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem closeOnClick={false} onClick={() => update("reset pages", resetSidebarPages)}>
            <SettingsIcon />Reset pages
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuCheckboxItem
        checked={preferences.sidebarSectionIcons}
        closeOnClick={false}
        onCheckedChange={sidebarSectionIcons => update("save section icons", () => savePreferences({ sidebarSectionIcons }))}
      >
        <SlidersHorizontal aria-hidden="true" />Use section icons
      </DropdownMenuCheckboxItem>
      {error && <p role="alert" className="px-2 text-xs text-destructive">{error}</p>}
    </>
  );
}

function SidebarMenu({ preferences }: Pick<Props, "preferences">) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon-sm" aria-label="Sidebar sections" title="Sidebar sections" />}
      >
        <SlidersHorizontal aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-(--available-height) w-56 max-w-(--available-width) overflow-y-auto">
        <SidebarSections preferences={preferences} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function WorkspaceSidebar({
  sidebar,
  sidebarKeys,
  appearance,
  pages,
  preferences,
  runtime,
  loveActivity,
  search,
  searchInput,
  selected,
  arrangedPages,
  pageReorder,
  show,
  showSidebar,
  focusComposer,
  openSettings,
  newChat,
  children,
}: Props) {
  const { dark, setTheme, sidebarWidth, resizeSidebar } = appearance;
  const { view } = pages;
  const showSchedule = sidebarPageVisible(preferences, "schedule");
  const { accountRefresh, connected } = runtime;
  return (
    <ContextMenu>
    <ContextMenuTrigger render={<aside className={`sidebar${sidebar ? " open" : ""}`} aria-label="Workspace navigation" onKeyDown={sidebarKeys} />}>
      <div className="brand">
        <Button
          type="button"
          variant="ghost"
          size="logo"
          className="brand-home"
          aria-label="Elpis home"
          onClick={() => show("chat")}
        >
          <BrandWordmark dark={dark} width={73} height={36} />
        </Button>
        <div className="ms-auto flex items-center gap-1">
          <SidebarMenu preferences={preferences} />
          <Button
            className="sidebar-toggle"
            variant="ghost"
            size="icon-sm"
            aria-label="Close sidebar"
            title={shortcutTitle("Close sidebar", "sidebar", preferences)}
            onClick={() => showSidebar(false)}
          >
            <PanelLeft size={16} />
          </Button>
        </div>
      </div>
      <nav className="nav-list" aria-label="Workspace">
        <Button
          data-slot="nav-row"
          className="new-chat"
          variant="ghost"
          aria-label="New chat"
          title={shortcutTitle("New chat", "new-chat", preferences)}
          data-shortcut={shortcutHint("new-chat", preferences)}
          aria-current={view === "chat" && !selected ? "page" : undefined}
          onClick={newChat}
        >
          <NewChatIcon size={16} />
          New chat
        </Button>
        {arrangedPages.map(page => {
          const iconOnly = sidebarPageDisplay(preferences, page.id) === "icon";
          const scheduleTab = page.id === "canvas" && pages.workflowTab === "scheduled";
          const shortcut = shownPageShortcut(page.id) ?? "";
          const showShortcut = !iconOnly && !(page.id === "canvas" && showSchedule && sidebarWidth < 304);
          const row = <ReorderItem
            key={page.id}
            reorder={pageReorder}
            itemId={page.id}
            render={
              <Button
                data-slot="nav-row"
                variant="ghost"
                data-nav-page={page.id}
                className={page.id === "loveSpot" ? "accent-scope" : undefined}
                aria-label={page.name}
                aria-description={page.id === "loveSpot" && loveActivity.unread ? "Unread board reply" : undefined}
                data-shortcut={showShortcut ? shortcutHint(shortcut, preferences) : undefined}
                aria-current={
                  (view === page.id && (!scheduleTab || !showSchedule)) || (page.id === "mother" && view === "chat" && selected?.motherAgent)
                    ? "page"
                    : undefined
                }
                onClick={() => {
                  if (scheduleTab) pages.setWorkflowTab("board");
                  show(page.id);
                }}
                title={`${shortcutTitle(page.name, shortcut, preferences)} (drag, or Alt+Up/Down, to reorder)`}
              >
                <page.Icon size={16} />
                {!iconOnly && page.name}
                {page.id === "loveSpot" && loveActivity.unread > 0 && (
                  <span className="love-unread" role="status" aria-label="Unread board reply" />
                )}
              </Button>
            }
          />;
          if (page.id !== "canvas" || !showSchedule) return row;
          return <div key={page.id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-0.5">
            {row}
            <Button data-nav-action="" variant="ghost" aria-label={SCHEDULE_LABEL} title="Schedule automations"
              aria-current={view === "canvas" && scheduleTab ? "page" : undefined}
              onClick={() => { pages.setWorkflowTab("scheduled"); show("canvas"); }}>
              <CalendarClock size={16} />
            </Button>
          </div>;
        })}
      </nav>
      <SearchField
        ref={searchInput}
        hint={shortcutHint("search", preferences)}
        title={shortcutTitle("Search chats", "search", preferences)}
        aria-label="Search conversations"
        placeholder="Search chats"
        maxLength={200}
        value={search.search}
        onChange={e => search.setSearch(e.target.value)}
        onKeyDown={e => {
          if (e.key === "Escape") {
            e.preventDefault();
            search.setSearch("");
            focusComposer();
          }
        }}
      />
      {children}
      <UsagePanel refreshKey={accountRefresh} onOpen={() => openSettings("usage")} />
      <div className="sidebar-footer">
        <AccountRow refreshKey={accountRefresh} />
        <div className="sidebar-status">
          <span className={connected ? "sr-only" : "status-line"} role="status" title={connected ? undefined : "Disconnected"}>
            <i className={`status-dot${connected ? " connected" : ""}`} aria-hidden="true" />
            <span className={connected ? undefined : "sr-only"}>{connected ? "Connected" : "Disconnected"}</span>
          </span>
          <span className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={dark ? "Use light theme" : "Use dark theme"}
              title={dark ? "Use light theme" : "Use dark theme"}
              onClick={() => setTheme(dark ? "light" : "dark")}
            >
              <ThemeIcon size={14} />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Settings"
              title="Settings (Ctrl+,)"
              onClick={() => openSettings("general")}
            >
              <SettingsIcon size={14} />
            </Button>
          </span>
        </div>
      </div>
      <ResizeEdge
        label="Resize sidebar"
        width={sidebarWidth}
        min={SIDEBAR.min}
        max={SIDEBAR.max}
        initial={SIDEBAR.initial}
        grows="right"
        onResize={resizeSidebar}
        onClose={() => showSidebar(false)}
      />
    </ContextMenuTrigger>
    <ContextMenuContent aria-label="Sidebar sections" className="max-h-(--available-height) w-56 max-w-(--available-width) overflow-y-auto">
      <SidebarSections preferences={preferences} />
      <DropdownMenuSeparator />
    </ContextMenuContent>
    </ContextMenu>
  );
}
