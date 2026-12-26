import { useLayoutEffect, useRef } from "react";
import { SectionToggle, type Foldable } from "@/components/sidebar-group";
import { useBookmarks, useChatAttention, usePins, useSidebarFolds, useChatGroups } from "@/lib/use-sidebar-state";
import { useWorkspaceDialogState } from "@/lib/use-workspace-dialog-state";
import { useWorkspaceNotices } from "@/lib/use-workspace-notices";
import { useSidebarSelection } from "@/lib/use-sidebar-selection";
import type { useConversationSession } from "@/lib/use-conversation-session";
import type { useConversationOptions } from "@/lib/use-conversation-options";
import type { Thread } from "@/lib/api";

export function useWorkspaceSidebarState(
  session: ReturnType<typeof useConversationSession>,
  options: ReturnType<typeof useConversationOptions>,
  sidebarSectionIcons: boolean,
  openSplit: (thread: Thread) => void,
  openThread: (thread: Thread, focusDraft: boolean) => Promise<void>,
) {
  const notices = useWorkspaceNotices(), { setError } = notices;
  const { pins, togglePinned } = usePins(setError);
  const { bookmarks, toggleBookmarked } = useBookmarks(setError);
  // The sidebar's order is declared further down; groups release it through this ref.
  const releaseChatOrder = useRef(() => {});
  const groups = useChatGroups(
    message => setError(message),
    () => releaseChatOrder.current(),
  );
  const dialogs = useWorkspaceDialogState();
  const attentionState = useChatAttention(options.planAnswered, setError);
  const selection = useSidebarSelection({ selected: session.selected, openSplit, openThread });
  const foldsState = useSidebarFolds();
  const { folds, changeFolds } = foldsState,
    collapsedProjects = folds.projects,
    collapsedSections = folds.sections;
  // Once rows appear, the focused heading can become the browser's new scroll snap target.
  // Restore the pre-toggle offset before paint. The browser clamps it if the list shrank.
  const beforeFold = useRef<number | undefined>(undefined);
  const { threadList } = selection;
  useLayoutEffect(() => {
    if (threadList.current && beforeFold.current !== undefined) threadList.current.scrollTop = beforeFold.current;
    beforeFold.current = undefined;
  }, [collapsedSections, threadList]);
  /** The heading of a sidebar section: every one of them folds its list the same way. */
  const foldable: Foldable = (key, count) => (
    <SectionToggle
      section={key}
      icons={sidebarSectionIcons}
      count={count}
      open={!collapsedSections[key]}
      onToggle={() => {
        beforeFold.current = threadList.current?.scrollTop;
        changeFolds(value => ({ ...value, sections: { ...value.sections, [key]: !value.sections[key] } }));
      }}
    />
  );
  return {
    pins,
    togglePinned,
    bookmarks,
    toggleBookmarked,
    releaseChatOrder,
    groups,
    dialogs,
    notices,
    attentionState,
    selection,
    foldsState,
    collapsedProjects,
    collapsedSections,
    foldable,
  };
}
