import type { Dispatch, RefObject, SetStateAction } from "react";
import { PanelLeft, Pause, Play } from "lucide-react";
import { StopIcon, ZenLeaf } from "@/components/elpis-icons";
import { useReadAloud } from "@/components/read-aloud";
import { AppMenus } from "@/components/app-menus";
import { AppUpdate } from "@/components/app-update";
import { WindowControls } from "@/components/window-controls";
import { MatildaCompanion } from "@/components/matilda-companion";
import { NavButtons } from "@/components/nav-buttons";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import type { createChatNavigation } from "@/lib/chat-navigation";
import type { useNavHistory } from "@/lib/nav-history";
import type { useAppPreferences } from "@/lib/preferences";
import type { createProjectActions } from "@/lib/project-actions";
import { shortcutTitle } from "@/lib/shortcuts";
import type { View } from "@/lib/workspace-types";

type Props = {
  chatExpanded: boolean;
  showZen: boolean;
  zenSession: { active: boolean; toggle: () => void };
  noticeCount: number;
  setReadingHost: (host: HTMLSpanElement | null) => void;
  desktop: boolean;
  preferences: ReturnType<typeof useAppPreferences>;
  navHistory: ReturnType<typeof useNavHistory>;
  sidebar: boolean;
  sidebarCollapsed: boolean;
  panelShown: boolean;
  panelDrawer: boolean;
  setError: Dispatch<SetStateAction<string>>;
  newChat: ReturnType<typeof createChatNavigation>["newChat"];
  goHistory: ReturnType<typeof createChatNavigation>["goHistory"];
  addProject: ReturnType<typeof createProjectActions>["addProject"];
  show: (view: View) => void;
  showSidebar: (open: boolean) => void;
  narrow: () => boolean;
  shortcutAction: RefObject<(id: string, index?: number) => void>;
};

/** Keep playback reachable while the message that started it is off screen. */
export function ReadingControls() {
  const speech = useReadAloud();
  if (!speech?.background) return null;
  const label = speech.paused ? "Resume reading aloud" : "Pause reading aloud";
  return (
    <>
      {speech.canPause && (
        <Button variant="ghost" size="icon-xs" aria-label={label} title={label} onClick={speech.paused ? speech.resume : speech.pause}>
          {speech.paused ? <Play /> : <Pause />}
        </Button>
      )}
      <Button variant="ghost" size="icon-xs" aria-label="Stop reading aloud" title="Stop reading aloud" onClick={speech.stop}>
        <StopIcon />
      </Button>
    </>
  );
}

export function WorkspaceTitleBar({
  chatExpanded,
  showZen,
  zenSession,
  noticeCount,
  setReadingHost,
  desktop,
  preferences,
  navHistory,
  sidebar,
  sidebarCollapsed,
  panelShown,
  panelDrawer,
  setError,
  newChat,
  goHistory,
  addProject,
  show,
  showSidebar,
  narrow,
  shortcutAction,
}: Props) {
  const zen = showZen && (
    <Tooltip
      side="bottom"
      content={zenSession.active ? "Turn off Zen" : "Turn on Zen"}
      detail={zenSession.active ? "Return to the previous view" : "Show one chat and hide workspace controls"}
    >
      <Button
        variant={zenSession.active ? "secondary" : "ghost"}
        size="icon-sm"
        aria-label="Zen"
        aria-pressed={zenSession.active}
        onClick={zenSession.toggle}
        className="zen-session-toggle"
      >
        <ZenLeaf enabled={zenSession.active} />
      </Button>
    </Tooltip>
  );
  return (
    <>
      {desktop && (
        <div className="title-bar">
          <div className="title-bar-history">
            <NavButtons
              preferences={preferences}
              canBack={navHistory.canBack}
              canForward={navHistory.canForward}
              onBack={() => goHistory(-1)}
              onForward={() => goHistory(1)}
            />
          </div>
          {!chatExpanded && (sidebarCollapsed || !sidebar) && (
            <Button
              className={sidebarCollapsed || (panelShown && panelDrawer) ? undefined : "sidebar-open-narrow"}
              variant="ghost"
              size="icon-sm"
              aria-label="Open sidebar"
              title={shortcutTitle("Open sidebar", "sidebar", preferences)}
              onClick={() => showSidebar(true)}
            >
              <PanelLeft size={16} />
            </Button>
          )}
          <AppMenus
            preferences={preferences}
            onError={setError}
            onNewChat={newChat}
            onOpenFolder={() => void addProject()}
            onSettings={() => show("settings")}
            onToggleSidebar={() => showSidebar(narrow() ? !sidebar : sidebarCollapsed)}
            onBack={() => goHistory(-1)}
            onForward={() => goHistory(1)}
            canGoBack={navHistory.canBack}
            canGoForward={navHistory.canForward}
            onShortcuts={() => shortcutAction.current("shortcuts")}
          />
          <div className="title-bar-actions">
            <span className="contents" ref={setReadingHost} />
            {zen}
            <MatildaCompanion noticeCount={noticeCount} />
            <AppUpdate inTitleBar />
            <WindowControls />
          </div>
        </div>
      )}
      {!desktop && (
        <div className="title-bar">
          <div className="title-bar-actions">
            <span className="contents" ref={setReadingHost} />
            {zen}
            <MatildaCompanion noticeCount={noticeCount} />
          </div>
        </div>
      )}
    </>
  );
}
