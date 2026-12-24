import type React from "react";
import { Fragment, useEffect, useState } from "react";
import { CheckCheck, EyeOff } from "lucide-react";
import { MoreMenu, RightClickMenu } from "@/components/action-menu";
import type { useBrowser } from "@/components/browser-panel";
import { GroupAndSortMenu } from "@/components/chat-groups";
import { BrowserIcon, PinIcon } from "@/components/elpis-icons";
import { LoadOnScroll } from "@/components/load-on-scroll";
import { PendingImprovements } from "@/components/improvement-activity";
import { useReorder } from "@/components/reorder";
import { SectionOrder, SectionToggle, type Foldable } from "@/components/sidebar-group";
import { SidebarProjects } from "@/components/sidebar-projects";
import { Button } from "@/components/ui/button";
import type { Thread } from "@/lib/api";
import type { useBrowserPins } from "@/lib/browser-pins";
import type { useAppPreferences } from "@/lib/preferences";
import { arrange, move } from "@/lib/nav-order";
import { saveSidebarSectionOrder, setSidebarSection } from "@/lib/sidebar-sections";
import type { createProjectActions } from "@/lib/project-actions";
import { CHAT_DRAG_TYPE } from "@/lib/use-chat-reorder";
import type { useConversationList } from "@/lib/use-conversation-list";
import type { useProjectState } from "@/lib/use-project-state";
import type { useSidebarSearch } from "@/lib/use-sidebar-search";
import type { useChatAttention, useChatGroups, useSidebarFolds } from "@/lib/use-sidebar-state";
import type { useSidebarThreads } from "@/lib/use-sidebar-threads";
import type { View } from "@/lib/workspace-types";

type Props = {
  model: ReturnType<typeof useSidebarThreads>;
  projectState: ReturnType<typeof useProjectState>;
  search: ReturnType<typeof useSidebarSearch>;
  browser: ReturnType<typeof useBrowser>;
  browserPins: ReturnType<typeof useBrowserPins>;
  preferences: ReturnType<typeof useAppPreferences>;
  chatGroups: ReturnType<typeof useChatGroups>["chatGroups"];
  updateGroups: ReturnType<typeof useChatGroups>["updateGroups"];
  readChat: ReturnType<typeof useChatAttention>["markRead"];
  unread: string[];
  conversations: ReturnType<typeof useConversationList>;
  threadList: React.RefObject<HTMLDivElement | null>;
  listKeys: React.KeyboardEventHandler<HTMLDivElement>;
  collapsedSections: Record<string, boolean>;
  collapsedProjects: Record<string, boolean>;
  expanded: Record<string, boolean>;
  pins: string[];
  setCollapsedProjects: ReturnType<typeof useSidebarFolds>["setCollapsedProjects"];
  chatReorder: ReturnType<typeof useReorder>;
  projectReorder: ReturnType<typeof useReorder>;
  foldable: Foldable;
  addProject: ReturnType<typeof createProjectActions>["addProject"];
  removeProject: ReturnType<typeof createProjectActions>["removeProject"];
  selectProject: ReturnType<typeof createProjectActions>["selectProject"];
  chatRows: (thread: Thread) => React.ReactNode;
  threadRow: (thread: Thread, depth?: number, inOrigin?: boolean) => React.ReactNode;
  descendants: (id: string, depth: number) => React.ReactNode;
  threadBranch: (thread: Thread, depth?: number, seen?: Set<string>, inOrigin?: boolean) => React.ReactNode;
  runDescendants: (id: string, depth: number) => React.ReactNode;
  show: (view: View) => void;
  ready: boolean;
  busy: boolean;
  threads: Thread[];
  agentRunsOpen: boolean;
  setAgentRunsOpen: React.Dispatch<React.SetStateAction<boolean>>;
};

const sectionDrag = "text/x-elpis-sidebar-section";

function useChatDragScroll(threadList: Props["threadList"]) {
  useEffect(() => {
    const list = threadList.current;
    if (!list) return;
    let frame = 0, speed = 0, position = 0, last = 0;
    const atLimit = (direction: number) =>
      direction < 0 ? list.scrollTop <= 0 : list.scrollTop + list.clientHeight >= list.scrollHeight;
    const stop = () => {
      if (!frame) return;
      cancelAnimationFrame(frame);
      frame = 0;
      list.style.scrollSnapType = "";
    };
    const scroll = (now: number) => {
      position += speed * Math.min(32, Math.max(0, now - last)) / 1000;
      last = now;
      // Native drag scrolling can already have carried the list past this frame's destination.
      const gap = position - list.scrollTop;
      if (gap * speed > 0) list.scrollTop = position;
      else if (Math.abs(gap) > 1) position = list.scrollTop;
      if (atLimit(speed)) return stop();
      frame = requestAnimationFrame(scroll);
    };
    const over = (event: DragEvent) => {
      if (!event.dataTransfer?.types.some(type => type === CHAT_DRAG_TYPE || type === sectionDrag)) return;
      const { top, bottom, height } = list.getBoundingClientRect();
      const edge = Math.min(56, height / 3);
      const distance = Math.min(event.clientY - top, bottom - event.clientY);
      if (distance < 0 || distance >= edge) return stop();
      const direction = event.clientY < top + edge ? -1 : 1;
      if (atLimit(direction)) return stop();
      if (!frame || direction * speed < 0) {
        position = list.scrollTop;
        last = performance.now();
      }
      speed = direction * 600 * (1 - distance / edge);
      if (frame) return;
      list.style.scrollSnapType = "none";
      frame = requestAnimationFrame(scroll);
    };
    const leave = (event: DragEvent) => {
      if (!(event.relatedTarget instanceof Node && list.contains(event.relatedTarget))) stop();
    };
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    list.addEventListener("dragenter", over, options);
    list.addEventListener("dragover", over, options);
    list.addEventListener("dragleave", leave, options);
    window.addEventListener("dragend", stop, options);
    window.addEventListener("drop", stop, options);
    return () => {
      stop();
      controller.abort();
    };
  }, [threadList]);
}

export function SidebarChatList({
  model,
  projectState,
  search,
  browser,
  browserPins,
  preferences,
  chatGroups,
  updateGroups,
  readChat,
  unread,
  conversations,
  threadList,
  listKeys,
  collapsedSections,
  collapsedProjects,
  expanded,
  pins,
  setCollapsedProjects,
  chatReorder,
  projectReorder,
  foldable,
  addProject,
  removeProject,
  selectProject,
  chatRows,
  threadRow,
  descendants,
  threadBranch,
  runDescendants,
  show,
  ready,
  busy,
  threads,
  agentRunsOpen,
  setAgentRunsOpen,
}: Props) {
  useChatDragScroll(threadList);
  const {
    workflowCatalog,
    ordinaryThreads,
    sidebarParent,
    ownChat,
    pinnedChats,
    grouped,
    loveChats,
    workflowChats,
    recentChats,
    ordinaryUnread,
    filtered,
    agentRuns,
    unlinked,
    runActions,
    topLevelAgentRuns,
    chatListOrder,
  } = model;
  const { nextCursor, moreLoading, loadMoreConversations } = conversations;
  const searchTerm = search.searchTerm;
  const runCount = agentRuns.length + unlinked.length;
  const markRead = !searchTerm && ordinaryUnread.length > 0 && (
    <Button variant="ghost" size="icon-xs" aria-label="Mark all as read" title="Mark all as read" onClick={() => unread.forEach(readChat)}>
      <CheckCheck size={16} />
    </Button>
  );
  const [orderError, setOrderError] = useState(false);
  const sections = arrange([
    { id: "pinned", node: pinnedChats.length > 0 && (
        <section aria-label="Pinned">
          <div className="section-label-row">{foldable("pinned", pinnedChats.length)}</div>
          {(searchTerm || !collapsedSections.pinned) && pinnedChats.map(chatRows)}
        </section>
      ) },
    { id: "projects", node: !searchTerm && preferences.sidebarProjects && (
        <SidebarProjects
          projectState={projectState}
          collapsedSections={collapsedSections}
          collapsedProjects={collapsedProjects}
          ordinaryThreads={ordinaryThreads}
          sidebarParent={sidebarParent}
          pins={pins}
          ownChat={ownChat}
          chatReorder={chatReorder}
          projectReorder={projectReorder}
          setCollapsedProjects={setCollapsedProjects}
          foldable={foldable}
          addProject={addProject}
          removeProject={removeProject}
          selectProject={selectProject}
          ready={ready}
          busy={busy}
          chatRows={chatRows}
        />
      ) },
    { id: "browser", node: !searchTerm && preferences.sidebarBrowser && browserPins.pins.length > 0 && (
        <section aria-label="Pinned browser pages">
          <div className="section-label-row">{foldable("browser", browserPins.pins.length)}</div>
          {!collapsedSections.browser &&
            browserPins.pins.map(pin => (
              <div key={pin.url} className="thread-row">
                <Button
                  variant="ghost"
                  className="thread-name min-w-0 flex-1 justify-start"
                  title={`${pin.title}\n${pin.url}\nOpen in this chat’s browser`}
                  onClick={() => {
                    show("chat");
                    void browser.command("new", { url: pin.url });
                  }}
                >
                  <BrowserIcon size={14} />
                  <span className="truncate">{pin.title}</span>
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Unpin ${pin.title} from sidebar`}
                  title="Unpin from sidebar"
                  onClick={() => void browserPins.toggle(pin)}
                >
                  <PinIcon size={14} />
                </Button>
              </div>
            ))}
        </section>
      ) },
    { id: "love", node: loveChats.length > 0 && (
        <section role="group" aria-label="Love Spot">
          <div className="section-label-row">{foldable("love", loveChats.length)}</div>
          {!collapsedSections.love &&
            loveChats.map(thread => (
              <div key={thread.id}>
                {threadRow(thread, 0, true)}
                {expanded[thread.id] && descendants(thread.id, 1)}
              </div>
            ))}
        </section>
      ) },
    { id: "workflows", node: workflowChats.length > 0 && (
        <section role="group" aria-label="Workflows">
          <div className="section-label-row">
            {foldable("workflows", workflowChats.length)}
            <Button
              variant="ghost"
              size="icon-xs"
              className="section-hide"
              aria-label="Hide Workflows from the sidebar"
              title="Hide Workflows from the sidebar · Restore in Sidebar sections"
              onClick={() => {
                try {
                  setSidebarSection("sidebarWorkflows", false);
                  threadList.current?.focus();
                } catch {
                  /* the section stays */
                }
              }}
            >
              <EyeOff size={14} />
            </Button>
          </div>
          {!collapsedSections.workflows && workflowChats.map(thread => threadBranch(thread, 0, new Set(), true))}
        </section>
      ) },
    { id: "recents", node: recentChats.length > 0 && (
        <section
          aria-label={searchTerm ? "Results" : "Recents"}
          {...(!searchTerm ? chatReorder.targetProps("recents", true) : {})}
        >
          <div className="section-label-row" {...(grouped ? chatReorder.targetProps("recents", true) : {})}>
            {searchTerm ? <div className="section-label">Results</div> : foldable("recents", recentChats.length)}
            {markRead}
            {!searchTerm && (
              <GroupAndSortMenu
                state={chatGroups}
                onChange={change => updateGroups(state => ({ ...state, ...change }))}
              />
            )}
          </div>
          {(searchTerm || !collapsedSections.recents) && recentChats.map(chatRows)}
        </section>
      ) },
    { id: "agentRuns", node: !searchTerm && preferences.showAgentRuns && runCount > 0 && (
        <section aria-label="Background runs">
          <RightClickMenu actions={runActions} area={<div className="section-label-row" />}>
            <SectionToggle
              section="agentRuns"
              icons={preferences.sidebarSectionIcons}
              count={runCount}
              open={agentRunsOpen}
              onToggle={() => setAgentRunsOpen(open => !open)}
            />
            <MoreMenu actions={runActions} label="Agent runs actions" title="Hide Agent runs or delete their history" />
          </RightClickMenu>
          {agentRunsOpen && (
            <div id="agent-runs" role="region" aria-label="Agent runs">
              {topLevelAgentRuns.map(thread => (
                <div key={thread.id}>
                  {threadRow(thread, 1)}
                  {expanded[thread.id] && runDescendants(thread.id, 2)}
                </div>
              ))}
              {unlinked.map(thread => threadBranch(thread, 1))}
            </div>
          )}
        </section>
      ) },
  ], preferences.sidebarSectionOrder.split(","));
  const sectionReorder = useReorder({
    dragType: sectionDrag,
    order: () => sections.filter(({ id, node }) => node && (id !== "projects" || projectState.projects.length)).map(({ id }) => id),
    onMove: (id, place) => {
      try {
        saveSidebarSectionOrder(move(sections.map(section => section.id), id, place));
        setOrderError(false);
      } catch {
        setOrderError(true);
      }
    },
  });
  return (
    <div className="thread-list" ref={threadList} tabIndex={-1} onKeyDown={listKeys} {...chatListOrder.pointer}>
      {!searchTerm && <PendingImprovements />}
      {!recentChats.length && markRead && <div className="section-label-row justify-end">{markRead}</div>}
      {workflowCatalog.error && (
        <p role="alert" className="px-2 text-xs text-destructive">
          {workflowCatalog.error}
        </p>
      )}
      {orderError && <p role="alert" className="px-2 text-sm text-destructive">Could not save section order. Try again.</p>}
      <SectionOrder.Provider value={searchTerm ? null : sectionReorder}>
        {sections.map(({ id, node }) => <Fragment key={id}>{node}</Fragment>)}
      </SectionOrder.Provider>
      {ready && !threads.length && (
        <p className="px-2 text-xs text-muted-foreground">Your conversations will appear here.</p>
      )}
      {search.results?.loading && (
        <p role="status" className="px-2 py-3 text-xs text-muted-foreground">
          Searching saved conversations…
        </p>
      )}
      {search.results?.error && (
        <p role="alert" className="px-2 py-3 text-xs text-destructive">
          Could not search saved conversations: {search.results?.error}
        </p>
      )}
      {search.results && !search.results.loading && !search.results.error && !filtered.length && (
        <p className="px-2 py-3 text-xs text-muted-foreground">No matching conversations.</p>
      )}
      {searchTerm
        ? search.results?.nextCursor && (
            <LoadOnScroll
              className="thread-more"
              loading={search.results.loading}
              label="Loading more search results"
              onLoad={() => void search.loadMore()}
            />
          )
        : nextCursor && (
            <LoadOnScroll
              className="thread-more"
              loading={moreLoading}
              label="Loading more chats"
              onLoad={() => void loadMoreConversations()}
            />
          )}

    </div>
  );
}
