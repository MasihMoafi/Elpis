import { announceScrollIntent } from "@/lib/scroll-intent";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { RestoreMode } from "@/components/rewind-dialog";
import { api, unreadable, type Entry, type Thread } from "@/lib/api";
import { replacementPendingKey, type replacementEligibility, type MessageVersion, type RewindTarget } from "@/lib/turn-replacement";
import { entryKey, type SubmittedMessage } from "@/lib/submitted-messages";
import type { useComposerState } from "@/lib/use-composer-state";
import type { useConversationList } from "@/lib/use-conversation-list";
import type { useDraftStore, useSubmitOnce } from "@/lib/use-drafts";
import type { useOpenConversation } from "@/lib/use-open-conversation";
import type { useRuntimeState } from "@/lib/use-runtime-state";
import type { useTranscriptHistory } from "@/lib/use-transcript-history";
import { without } from "@/lib/utils";
import type { NextTurn } from "@/lib/workspace-types";

type Setter<T> = Dispatch<SetStateAction<T>>;
type Inputs = {
  composer: ReturnType<typeof useComposerState>;
  conversations: ReturnType<typeof useConversationList>;
  drafts: ReturnType<typeof useDraftStore>;
  history: ReturnType<typeof useTranscriptHistory>;
  runtime: ReturnType<typeof useRuntimeState>;
  selectedRef: RefObject<Thread | null>;
  request: RefObject<number>;
  stickToBottom: RefObject<boolean>;
  rewindSwitch: RefObject<string | null>;
  replacementOptions: Map<string, ReturnType<typeof replacementEligibility>>;
  entries: Entry[];
  setSubmissions: Setter<SubmittedMessage[]>;
  nextTurn: Record<string, NextTurn>;
  submitDraft: ReturnType<typeof useSubmitOnce>["submit"];
  setRuntimeNotices: Setter<Record<string, string>>;
  setMessageEdits: Setter<Record<string, string>>;
  setNextTurn: Setter<Record<string, NextTurn>>;
  setEntries: Setter<Entry[]>;
  setThreads: Setter<Thread[]>;
  setRewindBusy: Setter<boolean>;
  setRewindActions: Setter<Record<string, "undo" | "redo" | undefined>>;
  setMessageVersions: Setter<Record<string, MessageVersion[]>>;
  loadThread: ReturnType<typeof useOpenConversation>["loadThread"];
  editDraft: (value: string) => void;
  focusComposer: () => void;
  restoreComposerFocus: (origin: Element | null) => void;
};

export function createMessageActions({
  composer,
  conversations,
  drafts,
  history,
  runtime,
  selectedRef,
  request,
  stickToBottom,
  rewindSwitch,
  replacementOptions,
  entries,
  setSubmissions,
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
  focusComposer,
  restoreComposerFocus,
}: Inputs) {
  const { textRef } = composer;
  const { hidden, upsertThread } = conversations;
  const { savedDraft, savedAttachments, saveDraft } = drafts;
  const { transcripts } = history;
  const { markTurnStarted } = runtime;
  /** Edit-and-resend and regenerate: Elpis replaces the turn and every later one, then runs the new text. */
  async function replaceFrom(
    turnId: string, replacement: string, editKey?: string, retryModel?: string, beforeUserMessageId?: string,
  ) {
    const thread = selectedRef.current;
    if (!thread) return;
    const option = replacementOptions.get(turnId);
    const target = beforeUserMessageId ?? (option?.allowed && option.partial ? option.messageId : undefined);
    const replace = () => replaceMessage(thread, turnId, replacement, editKey, retryModel, target);
    return target ? withArchiveGuard(thread, replace) : replace();
  }
  async function replaceMessage(
    thread: Thread, turnId: string, replacement: string, editKey?: string, retryModel?: string, beforeUserMessageId?: string,
  ) {
    const originalFocus = document.activeElement,
      originalRequest = request.current;
    if (savedDraft(`recovery-${thread.id}`) || savedAttachments(`recovery-${thread.id}`).length)
      throw new Error("Recover the saved edited message before replacing another turn.");
    const eligibility = replacementOptions.get(turnId);
    if (!eligibility?.allowed)
      throw new Error(
        eligibility && !eligibility.allowed ? eligibility.reason : "The complete input for this turn is unavailable.",
      );
    const index = entries.findIndex(entry => entry.turnId === turnId);
    const stale = new Set(entries.slice(Math.max(index, 0)).map(entry => entry.turnId));
    const overrides = retryModel ? { ...nextTurn[thread.id], model: retryModel } : nextTurn[thread.id];
    const sendReplacement = () =>
      api<{ thread?: Thread; turn?: { id: string }; rewound?: boolean; sendError?: string; undo?: "undo"; kept?: boolean }>(
        `/threads/${encodeURIComponent(thread.id)}/revert`,
        {
          beforeTurnId: turnId, text: replacement,
          ...(beforeUserMessageId ? { beforeUserMessageId } : {}),
          ...(overrides?.model ? { model: overrides.model } : {}),
        },
      );
    // Follow-ups switch to a new native branch. Keep the current transcript intact until it is ready.
    const key = editKey && !beforeUserMessageId ? crypto.randomUUID() : undefined;
    const result = await submitDraft(editKey ?? replacementPendingKey(thread.id, turnId), async () => {
      if (!key) return sendReplacement();
      stickToBottom.current = true;
      announceScrollIntent();
      const pending: SubmittedMessage = {
        key,
        scope: thread.id,
        newTurn: true,
        previousKeys: entries.map(entryKey),
        content: [{ type: "text", text: replacement }, ...(eligibility.kept as SubmittedMessage["content"])],
        replaces: thread.motherAgent ? new Set() : stale,
      };
      setSubmissions(previous => [...previous, pending]);
      let acknowledged = false;
      try {
        const response = await sendReplacement();
        acknowledged = !!response.turn && !(response.rewound && response.sendError);
        return response;
      } finally {
        if (!acknowledged) setSubmissions(previous => previous.filter(sent => sent.key !== key));
      }
    });
    const destination = result.thread ?? thread;
    if (result.rewound && result.sendError) {
      saveDraft(`recovery-${destination.id}`, replacement);
      if (selectedRef.current?.id === thread.id) await replaceShownChat(thread, destination);
      setRewindActions(prev => ({ ...prev, [destination.id]: result.undo }));
      setRuntimeNotices(prev => ({
        ...prev,
        [destination.id]: `${result.sendError} Your edited message is saved separately below; your composer draft is unchanged.`,
      }));
      return;
    }
    if (!result.turn)
      throw new Error("Elpis did not acknowledge the replacement turn. Check the conversation before retrying.");
    if (editKey)
      setMessageEdits(previous => (previous[editKey] === replacement ? without(previous, editKey) : previous));
    const startedTurn = result.turn;
    if (key)
      setSubmissions(previous => previous.map(sent => {
        if (sent.key !== key) return sent;
        return {
          ...sent,
          turnId: startedTurn.id,
          ...(sent.turnId && sent.turnId !== startedTurn.id ? { recorded: undefined } : {}),
          replaces: result.kept ? new Set<string>() : stale,
        };
      }));
    if (overrides) setNextTurn(prev => without(prev, thread.id));
    if (selectedRef.current?.id === thread.id) {
      stickToBottom.current = true;
      announceScrollIntent();
      // The Elpis chat sends an edit as a new message and keeps what is above it.
      if (destination.id !== thread.id) {
        const draft = textRef.current;
        await replaceShownChat(thread, destination, true);
        if (selectedRef.current?.id === destination.id && draft.trim() && !textRef.current.trim()) editDraft(draft);
      } else if (!result.kept) setEntries(prev => prev.filter(entry => !stale.has(entry.turnId)));
    }
    if (destination.id === thread.id) markTurnStarted(thread.id, startedTurn.id);
    loadVersions(destination.id);
    if (request.current === originalRequest && selectedRef.current?.id === thread.id)
      restoreComposerFocus(originalFocus);
  }
  /** "Rewind to here": Elpis drops the turn and every later one (thread/revert, as edit-and-resend does) without sending anything;
   * the turn's prompt returns to an empty message box when it can be resent as text. */
  async function rewindFrom({ turnId, beforeUserMessageId, prompt }: RewindTarget, mode: RestoreMode, version?: string) {
    const thread = selectedRef.current;
    if (!thread) return;
    const restored = await switchRewind(
      {
        action: "restore",
        beforeTurnId: turnId,
        ...(beforeUserMessageId ? { beforeUserMessageId } : {}),
        mode,
        ...(mode !== "code" ? { keepVersion: true } : {}),
        ...(version ? { version } : {}),
      },
      mode === "code",
    );
    if (!restored) return;
    if (prompt && !textRef.current.trim()) editDraft(prompt);
    focusComposer();
  }
  // 3 Nov, Masih: "delete should be available too - to delete messages". The conversation goes back to before this
  // message (the engine can only cut a conversation at a point); files stay; Undo brings it back until the next send.
  async function deleteFrom(turnId: string, beforeUserMessageId?: string) {
    const thread = selectedRef.current;
    if (!thread) return;
    if (beforeUserMessageId) {
      await switchRewind({ action: "restore", beforeTurnId: turnId, beforeUserMessageId, mode: "conversation" });
      focusComposer();
      return;
    }
    const index = entries.findIndex(entry => entry.turnId === turnId);
    if (index < 0) throw new Error("This message is no longer in the conversation.");
    const stale = new Set(entries.slice(index).map(entry => entry.turnId));
    const before = entries;
    stickToBottom.current = true;
    announceScrollIntent();
    setEntries(prev => prev.filter(entry => !stale.has(entry.turnId)));
    try {
      await switchRewind({ action: "restore", beforeTurnId: turnId, mode: "conversation" });
    } catch (error) {
      if (selectedRef.current?.id === thread.id) setEntries(before);
      throw error;
    }
    focusComposer();
  }
  /** The chat on screen gives way to `next` (a rewound copy or another version): read afresh, and the old one leaves the list. */
  async function replaceShownChat(previous: Thread, next: Thread, afterReplacement = false) {
    transcripts.current.delete(next.id);
    hidden.current.delete(next.id);
    upsertThread(next);
    if (next.id !== previous.id) {
      hidden.current.add(previous.id);
      setThreads(prev => prev.filter(item => item.id !== previous.id));
    }
    setEntries([]);
    await loadThread(next, { afterReplacement });
  }
  async function switchRewind(
    body: { action: string; beforeTurnId?: string; beforeUserMessageId?: string; mode?: RestoreMode; version?: string; keepVersion?: boolean },
    filesOnly = false,
  ) {
    const thread = selectedRef.current;
    if (!thread) return;
    rewindSwitch.current = thread.id;
    setRewindBusy(true);
    const finish = () => {
      rewindSwitch.current = null;
      setRewindBusy(false);
    };
    let refreshing = false;
    try {
      const result = await api<{ thread?: Thread; undo?: "undo" | "redo" }>(
        `/threads/${encodeURIComponent(thread.id)}/rewind`,
        body,
      );
      if (filesOnly || selectedRef.current?.id !== thread.id) return;
      const next = result.thread ?? thread;
      // loadThread binds the destination and its draft synchronously. Release the dialog
      // after confirmation, keeping sends and Undo locked through the live reconnect.
      const draft = textRef.current;
      const refresh = replaceShownChat(thread, next);
      if (selectedRef.current?.id !== next.id) return await refresh;
      if (draft.trim() && !textRef.current.trim()) editDraft(draft);
      setRewindActions(prev => ({ ...prev, [thread.id]: undefined, [next.id]: result.undo }));
      refreshing = true;
      void refresh.catch(error => {
        setRuntimeNotices(prev => ({ ...prev, [next.id]: String(error) }));
      }).finally(finish);
      return true;
    } finally {
      if (!refreshing) finish();
    }
  }
  function loadVersions(id: string, stale = () => false) {
    api<{ versions?: MessageVersion[] }>(`/threads/${encodeURIComponent(id)}/versions`, { action: "list" })
      .then(result => {
        if (!stale()) setMessageVersions(prev => ({ ...prev, [id]: result.versions ?? [] }));
      })
      .catch(() => {});
  }
  // The old chat can be archived before the replacement arrives. Keep it selected until the switch completes.
  async function withArchiveGuard<T>(thread: Thread, switchChat: () => Promise<T>) {
    rewindSwitch.current = thread.id;
    try {
      return await switchChat();
    } finally {
      if (rewindSwitch.current === thread.id) rewindSwitch.current = null;
    }
  }
  /** ‹ / ›: the chat shows another version of an edited message; that version's chat takes this one's place. */
  async function showVersion(target: string) {
    const thread = selectedRef.current;
    if (!thread) return;
    return withArchiveGuard(thread, async () => {
      const result = await api<{ thread: Thread }>(`/threads/${encodeURIComponent(thread.id)}/versions`, {
        action: "switch",
        threadId: target,
      });
      if (!result.thread || typeof result.thread.id !== "string") throw unreadable("version");
      if (selectedRef.current?.id !== thread.id) return;
      await replaceShownChat(thread, result.thread);
    });
  }
  return { replaceFrom, rewindFrom, deleteFrom, switchRewind, loadVersions, showVersion };
}
