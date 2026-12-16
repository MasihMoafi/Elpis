import type { ChatWiring } from "@/lib/chat-wiring";
import type { Dispatch, SetStateAction } from "react";
import { title, type Thread } from "@/lib/api";
import {
  activate,
  activeTab,
  addBackgroundTab,
  addTab,
  closeTab,
  cycle,
  makeTab,
  newChatDraftKey,
  rememberClearedDraft,
  tabFor,
  type ChatTab,
} from "@/lib/chat-tabs";
import type { useNavHistory } from "@/lib/nav-history";
import type { useComposerState } from "@/lib/use-composer-state";
import type { useProjectState } from "@/lib/use-project-state";
import type { View } from "@/lib/workspace-types";

type Setter<T> = Dispatch<SetStateAction<T>>;
type NavigationInputs = ChatWiring & {
  projectState: ReturnType<typeof useProjectState>;
  composer: ReturnType<typeof useComposerState>;
  setError: Setter<string>;
  setView: Setter<View>;
  setSidebar: Setter<boolean>;
  find: (id?: string | null) => Thread | undefined;
  openThread: (thread: Thread) => Promise<void>;
  loadThread: (thread: Thread) => Promise<void>;
  showChat: () => void;
  browser: { closeSession: (id: string) => void };
  navHistory: ReturnType<typeof useNavHistory>;
  show: (view: View) => void;
};

export function createChatNavigation({
  projectState,
  composer,
  conversations,
  history,
  drafts,
  attachments,
  tabsRef,
  updateTabs,
  session,
  newDraftKey,
  setError,
  setView,
  setSidebar,
  find,
  openThread,
  loadThread,
  showChat,
  browser,
  navHistory,
  show,
}: NavigationInputs) {
  const {
    selectedRef,
    request,
    stickToBottom,
    followingBottom,
    restoreScroll,
    setEntries,
    setDisplayedThreadId,
    setReadIntent,
    setLoading,
  } = session;
  const { setProjectId, setCwd } = projectState;
  const { textRef, setText, composerRef, pickedMentions } = composer;
  const { select, upsertThread, hidden } = conversations;
  const { setItemCursor } = history;
  const { saveDraft, savedDraft, savedMentions } = drafts;
  const { restoreAttachments } = attachments;
  function openNewChat(draftKey = newDraftKey.current, intent: "new" | "restore" = "new") {
    saveDraft(selectedRef.current?.id || newDraftKey.current, textRef.current, [...pickedMentions.current.values()]);
    // An explicit New chat can reuse a key before the first send has a thread id.
    // Reopening the same tab still needs its pending image or its Retry action.
    session.setSubmissions(previous => {
      const kept = previous.filter(sent => sent.scope !== draftKey || (intent === "restore" && sent.pendingImages));
      return kept.length === previous.length ? previous : kept;
    });
    updateTabs(rememberClearedDraft(tabsRef.current, draftKey));
    newDraftKey.current = draftKey;
    request.current++;
    stickToBottom.current = true;
    followingBottom.current = false;
    restoreScroll.current = null;
    select(null);
    setEntries([]);
    setDisplayedThreadId(null);
    setReadIntent(null);
    setItemCursor(null);
    setText(savedDraft(draftKey));
    pickedMentions.current = new Map(savedMentions(draftKey).map(mention => [mention.path, mention]));
    setError("");
    restoreAttachments(draftKey);
    setLoading(false);
    setView("chat");
    setSidebar(false);
    requestAnimationFrame(() => composerRef.current?.focus());
  }
  const newChat = () => {
    setProjectId(null);
    setCwd("");
    openNewChat(newChatDraftKey(activeTab(tabsRef.current)!));
  };
  /** An empty tab keeps its unsent text under its own key; the first one uses the project's new-chat draft. */
  const tabDraftKey = (tab: ChatTab) => tab.draftKey ?? "new";
  /** Puts the tab's chat (or empty chat) on screen. */
  function openTab(tab: ChatTab) {
    if (tab.threadId)
      void openThread(
        find(tab.threadId) ?? ({ id: tab.threadId, ...(tab.title ? { name: tab.title } : {}) } as Thread),
      );
    else {
      setProjectId(null);
      setCwd("");
      openNewChat(tabDraftKey(tab), "restore");
    }
  }
  function showTab(tab: ChatTab) {
    if (tab.id === tabsRef.current.activeId) {
      if (tab.threadId && selectedRef.current?.id === tab.threadId) void openThread(selectedRef.current);
      else showChat();
      return;
    }
    updateTabs(activate(tabsRef.current, tab.id));
    openTab(tab);
  }
  /** The "+" and Ctrl+T: a new empty chat beside the others (a sibling chat, never an agent or a fork). */
  function newChatTab() {
    const tab = makeTab();
    updateTabs(addTab(tabsRef.current, tab));
    setProjectId(null);
    setCwd("");
    openNewChat(tabDraftKey(tab));
  }
  function closeChatTab(ids: string | string[]) {
    const before = tabsRef.current, closing = new Set(typeof ids === "string" ? [ids] : ids);
    const closed = before.tabs.filter(tab => closing.has(tab.id));
    if (!closed.length) return;
    const next = closed.reduce((state, tab) => closeTab(state, tab.id), before);
    for (const tab of closed) browser.closeSession(tab.threadId ?? `draft:${tab.id}`);
    updateTabs(next);
    if (next.activeId !== before.activeId) openTab(activeTab(next)!);
  }
  function cycleTabs(delta: number) {
    const next = cycle(tabsRef.current, delta);
    if (next !== tabsRef.current) {
      updateTabs(next);
      openTab(activeTab(next)!);
    }
  }
  /** Back (-1) or Forward (1): to the previous or next place visited, skipping chats that are gone. */
  function goHistory(delta: -1 | 1) {
    const place = navHistory.go(delta, place => !place.threadId || !hidden.current.has(place.threadId));
    if (!place) return;
    const { view: target, threadId } = place;
    if (target !== "chat") show(target as View);
    else if (threadId === (selectedRef.current?.id ?? null)) show("chat");
    else if (threadId) void loadThread(find(threadId) ?? ({ id: threadId } as Thread));
    else openNewChat(newDraftKey.current, "restore");
  }
  /** Middle-click on a chat in the sidebar: its own tab (or the one it already has). */
  function openInNewTab(thread: Thread) {
    const owner = tabFor(tabsRef.current, thread.id);
    if (owner) {
      showTab(owner);
      return;
    }
    updateTabs(addTab(tabsRef.current, makeTab(thread.id, title(thread))));
    void loadThread(thread);
  }
  /** A workflow owns a chat tab as soon as it starts, while its board stays on screen. */
  function keepWorkflowTab(thread: Thread) {
    upsertThread(thread);
    if (!tabFor(tabsRef.current, thread.id))
      updateTabs(addBackgroundTab(tabsRef.current, makeTab(thread.id, title(thread))));
  }
  return {
    openNewChat,
    newChat,
    showTab,
    newChatTab,
    closeChatTab,
    cycleTabs,
    goHistory,
    openInNewTab,
    keepWorkflowTab,
  };
}
