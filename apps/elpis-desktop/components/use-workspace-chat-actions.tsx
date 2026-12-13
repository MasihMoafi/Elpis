"use client";

import { useRef, useState } from "react";
import { useConversationTranscript } from "@/components/use-conversation-transcript";
import type { View } from "@/lib/workspace-types";
import { api, type Thread } from "@/lib/api";
import { errorText } from "@/lib/error-text.mts";
import { createChatSend } from "@/lib/chat-send";
import { createProjectActions } from "@/lib/project-actions";
import { createEarlierMessages } from "@/lib/earlier-messages";
import { createMessageActions } from "@/lib/message-actions";
import { createConversationSettings } from "@/lib/conversation-settings";
import { createConversationActions } from "@/lib/conversation-actions";
import { createReplyActions } from "@/lib/reply-actions";
import { createApprovalActions } from "@/lib/approval-actions";
import { createShellSend } from "@/lib/shell-send";
import { useDesktopEntryPoints } from "@/lib/use-desktop-entry-points";
import { createSideChatActions } from "@/lib/side-chat-actions";
import { useLoveScreenshots } from "@/lib/use-love-screenshots";
import { sessionWindowApi } from "@/lib/use-desktop-capabilities";
import { createWorkspaceControls } from "@/lib/workspace-controls";
import type { WorkspaceConversation } from "./use-workspace-conversation";

export function useWorkspaceChatActions(previous: WorkspaceConversation) {
  const approvalInsteadRecoveries = useRef<Record<string, string>>({}),
    approvalFailures = useRef<Record<string, string>>({});
  const {
    setError,
    projectState,
    conversations,
    runtime,
    chatGroupsRef,
    commitGroups,
    setMarked,
    viewRef,
    selected,
    openNewChat,
    ready,
    show,
    selectedRef,
    request,
    setBusy,
    loadThread,
    loadChildren,
    removeThreads,
    noteKept,
    options,
    connected,
    busy,
    projectChanging,
    planMode,
    permissionMode,
    composer,
    attachmentState,
    draftStore,
    session,
    readOnlyRun,
    editDraft,
    canSendFollowUp,
    imageBlocked,
    missingChoiceNotice,
    needsModelId,
    newDraftKey,
    tabsRef,
    activeTurn,
    continues,
    preferences,
    newChoice,
    newWorktree,
    browser,
    pending,
    history,
    stickToBottom,
    rewindSwitch,
    replacementOptions,
    entries,
    nextTurn,
    submitDraft,
    setRuntimeNotices,
    setMessageEdits,
    setNextTurn,
    setEntries,
    setThreads,
    setRewindBusy,
    setRewindActions,
    setMessageVersions,
    approvalDrafts,
    approvalSubmissions,
    setLoading,
    scroll,
    restoreScroll,
    openThread,
    threads,
    related,
    panels,
    pages,
    workspacePanels,
    cwd,
    newChat,
    setRewindTurn,
    messageVersions,
    shownEntries,
    desktop,
    side,
    messageEdits,
    pendingDrafts,
    editable,
    replaceable,
    replacementOptionsKey,
    newestPrompt,
    regenerate,
    voiceBusy,
    loveSpotAudioReason,
    sideRequests,
    setSideChat,
    textRef,
    turnEfforts,
    turnEffort,
    turnModel,
    models,
    providerSettings,
    commandNoticeOwner,
    fastNoticeOwner,
    setSlashNotice,
    setEffort,
    setPanel,
    queuedCompact,
    setQueuedCompact,
    selectedModel,
    setRenameRequest,
    clearChat,
    setResumeOpen,
    team,
    panelShown,
    openAgentsPanel,
    text,
    caret,
    pickedMentions,
    setCaret,
    composerRef,
    view,
    forward,
  } = previous;
  const openSessionWindow = (thread?: Thread) => {
    void sessionWindowApi()?.(thread?.id).catch(cause => setError(String(cause)));
  };
  const projectActions = createProjectActions({
    projectState,
    conversations,
    runtime,
    chatGroupsRef,
    commitGroups,
    placementReveal: (...args) => forward.placementReveal(...args),
    revealPlacement: (...args) => forward.revealPlacement(...args),
    setMarked,
    viewRef,
    selected,
    openNewChat,
    setError,
    getNativeParents: () => forward.nativeParents,
  });
  const {
    assignProject,
    selectProject,
    newProjectFrom,
    workIn,
    addProject,
    moveChat,
    moveChatToFolder,
    removeProject,
  } = projectActions;
  useLoveScreenshots(ready, show, setError);
  const { forkFrom, continueHere, stop, deleteThread, renameThread, archiveThread, unarchived } =
    createConversationActions({
      conversations,
      runtime,
      selectedRef,
      request,
      setBusy,
      setError,
      loadThread,
      loadChildren,
      restoreComposerFocus: origin => restoreComposerFocus(origin),
      removeThreads,
      noteKept,
    });
  const conversationSettings = createConversationSettings({
    selected,
    selectedRef,
    request,
    runtime,
    conversations,
    options,
    ready,
    connected,
    busy,
    projectChanging,
    planMode,
    permissionMode,
    setError,
    focusComposer: () => focusComposer(),
    restoreComposerFocus: origin => restoreComposerFocus(origin),
  });
  const { rememberModes, setPlan, answerPlan, saveEffort } = conversationSettings;
  const noteStartedMode: typeof conversationSettings.noteStartedMode = (id, mode) => {
    // A brand-new root has no existing team. Keep the prompt and composer painted
    // while the normal child refresh runs, including for shell and Love Spot chats.
    previous.checkedChildren.current.add(id);
    conversationSettings.noteStartedMode(id, mode);
  };
  const latestSend = useRef<ReturnType<typeof createChatSend> | null>(null);
  /** Sends the composer's message, or `own`: a command's message (such as /init's prompt), sent without the composer's files.
   * While a turn runs, `followUp` steers or queues this one message instead of following Settings (Ctrl+Enter). */
  const send = createChatSend({
    projectState,
    composer,
    conversations,
    runtime,
    attachments: attachmentState,
    drafts: draftStore,
    session,
    options,
    sendShell: () => sendShell(),
    sendAfterFiles: followUp => latestSend.current!(undefined, followUp),
    askSideQuestion: question => askSideQuestion(question),
    restoreComposerFocus: origin => restoreComposerFocus(origin),
    readOnlyRun,
    editDraft,
    canSendFollowUp,
    imageBlocked,
    missingChoiceNotice,
    needsModelId,
    setError,
    newDraftKey,
    tabsRef,
    activeTurn,
    continues,
    preferences,
    newChoice,
    newWorktree,
    noteStartedMode,
    browser,
    assignProject,
    pending,
    loadThread,
  });
  latestSend.current = send;
  const sendShell = createShellSend({
    composer,
    attachments: attachmentState,
    conversations,
    drafts: draftStore,
    projectState,
    runtime,
    session,
    options,
    newDraftKey,
    tabsRef,
    setError,
    newChoice,
    noteStartedMode,
    assignProject,
    browser,
    focusComposer: () => focusComposer(),
  });
  const { replaceFrom, rewindFrom, deleteFrom, switchRewind, loadVersions, showVersion } = createMessageActions({
    composer,
    conversations,
    drafts: draftStore,
    history,
    runtime,
    selectedRef,
    request,
    stickToBottom,
    rewindSwitch,
    replacementOptions,
    entries,
    nextTurn,
    submitDraft,
    setRuntimeNotices,
    setMessageEdits,
    setNextTurn,
    setEntries,
    setThreads,
    setRewindBusy,
    setRewindActions,
    setMessageVersions,
    loadThread,
    editDraft,
    focusComposer: () => focusComposer(),
    restoreComposerFocus: origin => restoreComposerFocus(origin),
  });
  const { approvalCardProps } = createApprovalActions({
    approvals: approvalDrafts,
    submissions: approvalSubmissions,
    runtime,
    request,
    restoreComposerFocus: origin => restoreComposerFocus(origin),
    insteadRecoveries: approvalInsteadRecoveries,
    failures: approvalFailures,
  });
  const earlier = createEarlierMessages({
    history,
    selected,
    selectedRef,
    request,
    setLoading,
    setError,
    setEntries,
    stickToBottom,
    scroll,
    restoreScroll,
  });
  const [clearingChatId, setClearingChatId] = useState<string | null>(null);
  const clearingRequest = useRef(false);
  async function clearElpisChat() {
    const original = selectedRef.current;
    if (!original?.motherAgent || clearingRequest.current) return;
    clearingRequest.current = true;
    setClearingChatId(original.id);
    try {
      const result = await api<{ thread: Thread }>("/mother-agent/clear", { threadId: original.id });
      conversations.patchThread(original.id, { motherAgent: false });
      conversations.upsertThread(result.thread);
      if (selectedRef.current?.id === original.id && viewRef.current === "chat") {
        setClearingChatId(result.thread.id);
        await openThread(result.thread);
      }
    } catch (error) {
      setError(errorText(error));
    } finally {
      clearingRequest.current = false;
      setClearingChatId(null);
    }
  }
  const openById = (id: string) => openThread(threads.find(thread => thread.id === id) || related[id] || { id });
  // The sidebar's Elpis opens its chat like any chat; the panel is reached from that chat's header.
  const showPage = (next: View) => {
    const chat = next === "mother" ? threads.find(thread => thread.motherAgent) : undefined;
    if (chat) void openThread(chat);
    else show(next);
  };
  const { openInTui, openSettings, focusComposer, restoreComposerFocus, openComposerControl, closePanel } =
    createWorkspaceControls({ session, composer, panels, pages, workspacePanels, cwd, openThread });
  const setDesktopPrompt = useDesktopEntryPoints({
    pages,
    composer,
    attachments: attachmentState,
    projectState,
    runtime,
    selected,
    busy,
    openById,
    newChat,
    send,
  });
  const { beginReply, beginImageReply, editQueued } = createReplyActions({
    composer,
    attachmentsState: attachmentState,
    drafts: draftStore,
    runtime,
    selectedRef,
    newDraftKey,
    readOnlyRun,
    focusComposer,
    editDraft,
  });
  // The transcript is redrawn only when what it shows changes, not on every keystroke in the message box; its
  // handlers call the current render's functions through a ref, so a reused row never calls a stale one.
  const live = useRef({
    openById,
    focusComposer,
    replaceFrom,
    forkFrom,
    showVersion,
    setRewindTurn,
    deleteFrom,
    setMessageEdits,
    setError,
    beginReply,
    beginImageReply,
  });
  live.current = {
    openById,
    focusComposer,
    replaceFrom,
    forkFrom,
    showVersion,
    setRewindTurn,
    deleteFrom,
    setMessageEdits,
    setError,
    beginReply,
    beginImageReply,
  };
  const versionsShown = selected ? messageVersions[selected.id] : undefined;
  const pendingRouterTurn = selected?.motherAgent && busy
    ? shownEntries.findLast(entry => entry.clientPending && entry.clientTurnKey)?.turnId
    : undefined;
  const chatConversation = useConversationTranscript({
    live,
    selected,
    shownEntries,
    activeTurn: activeTurn ?? pendingRouterTurn,
    desktop,
    openChanges: side.openChanges,
    threads,
    messageEdits,
    pendingDrafts,
    editable,
    replaceable,
    replacementOptions,
    replacementOptionsKey,
    readOnlyRun,
    versionsShown,
    newestPrompt,
    regenerate,
    connected,
    voiceBusy,
    loveSpotAudioReason,
  });
  const { askSideQuestion, recapConversation } = createSideChatActions({
    session,
    readOnlyRun,
    sideRequests,
    setSideChat,
    setError,
  });
  const lastTurn = entries.at(-1)?.turnId;
  return {
    clearingChatId,
    clearElpisChat,
    setError,
    conversations,
    runtime,
    selected,
    ready,
    selectedRef,
    setBusy,
    connected,
    busy,
    planMode,
    permissionMode,
    composer,
    session,
    readOnlyRun,
    editDraft,
    activeTurn,
    continues,
    newChoice,
    entries,
    threads,
    panels,
    cwd,
    newChat,
    desktop,
    side,
    textRef,
    turnEfforts,
    turnEffort,
    turnModel,
    models,
    providerSettings,
    commandNoticeOwner,
    fastNoticeOwner,
    setSlashNotice,
    setEffort,
    setPanel,
    queuedCompact,
    setQueuedCompact,
    selectedModel,
    setRenameRequest,
    clearChat,
    setResumeOpen,
    team,
    panelShown,
    openAgentsPanel,
    text,
    caret,
    pickedMentions,
    setCaret,
    composerRef,
    view,
    forward,
    openSessionWindow,
    projectActions,
    assignProject,
    selectProject,
    newProjectFrom,
    workIn,
    addProject,
    moveChat,
    moveChatToFolder,
    removeProject,
    forkFrom,
    continueHere,
    stop,
    deleteThread,
    renameThread,
    archiveThread,
    unarchived,
    conversationSettings,
    rememberModes,
    setPlan,
    answerPlan,
    noteStartedMode,
    saveEffort,
    send,
    sendShell,
    replaceFrom,
    rewindFrom,
    switchRewind,
    loadVersions,
    approvalCardProps,
    earlier,
    openById,
    showPage,
    openInTui,
    openSettings,
    focusComposer,
    restoreComposerFocus,
    openComposerControl,
    closePanel,
    setDesktopPrompt,
    editQueued,
    chatConversation,
    askSideQuestion,
    recapConversation,
    lastTurn,
    previous,
  };
}

export type WorkspaceChatActions = ReturnType<typeof useWorkspaceChatActions>;
