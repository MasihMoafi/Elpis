import { announceScrollIntent } from "@/lib/scroll-intent";
import { startThread } from "@/lib/start-thread";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { PermissionMode } from "@/components/composer-controls";
import { api, subscriptionOf, title, unconfirmedDelivery, type ProviderChoice, type Thread } from "@/lib/api";
import { TEXT_ONLY_NOTICE, type Attachment } from "@/lib/attachments";
import { BROWSER_COMMENTS, DRAWING_NOTE } from "@/lib/browser-notes";
import type { ChatTabs } from "@/lib/chat-tabs";
import { errorText } from "@/lib/error-text.mts";
import {
  awaitingCompaction, deliverAfterCompletion, finishQueuedImages, queueFollowUp, removeFollowUp,
  reserveQueuedImages, sendAllFollowUps, type FollowUpOptions,
} from "@/lib/follow-ups";
import { imageFailure, restoreImageDraft, type ImageRetry } from "@/lib/image-submission";
import { usedMentions } from "@/lib/mentions";
import { newChatFolder, type Preferences } from "@/lib/preferences";
import { entryKey, submittedContent, type SubmittedMessage } from "@/lib/submitted-messages";
import type { useConversationSession } from "@/lib/use-conversation-session";
import type { useConversationOptions } from "@/lib/use-conversation-options";
import type { useConversationList } from "@/lib/use-conversation-list";
import type { useComposerState } from "@/lib/use-composer-state";
import type { useComposerAttachments } from "@/lib/use-composer-attachments";
import type { useDraftStore } from "@/lib/use-drafts";
import type { useRuntimeState } from "@/lib/use-runtime-state";
import type { useProjectState } from "@/lib/use-project-state";
import { without } from "@/lib/utils";
import type { NextTurn } from "@/lib/workspace-types";

type QuestionSubmission = { threadId: string; text: string; files: Attachment[] };
type Setter<T> = Dispatch<SetStateAction<T>>;
type Ref<T> = RefObject<T>;
type SendInputs = {
  projectState: ReturnType<typeof useProjectState>;
  composer: ReturnType<typeof useComposerState>;
  conversations: ReturnType<typeof useConversationList>;
  runtime: ReturnType<typeof useRuntimeState>;
  attachments: ReturnType<typeof useComposerAttachments>;
  drafts: ReturnType<typeof useDraftStore>;
  session: ReturnType<typeof useConversationSession>;
  options: ReturnType<typeof useConversationOptions>;
  readOnlyRun: boolean;
  sendShell: () => Promise<void>;
  editDraft: (value: string) => void;
  askSideQuestion: (question?: string) => void;
  canSendFollowUp: boolean;
  imageBlocked: boolean;
  modelRejectsImages: boolean;
  retryImage: (retry: ImageRetry) => Promise<void>;
  missingChoiceNotice: string;
  needsModelId: boolean;
  setError: Setter<string>;
  newDraftKey: Ref<string>;
  tabsRef: Ref<ChatTabs>;
  activeTurn: string | undefined;
  continues: boolean;
  preferences: Preferences;
  newChoice: ProviderChoice | undefined;
  newWorktree: boolean;
  noteStartedMode: (id: string, mode: PermissionMode | null | undefined) => void;
  browser: { adoptSession: (from: string, to: string) => Promise<void> };
  assignProject: (ids: string | string[], destination: string | null | undefined) => Promise<void>;
  pending: NextTurn | undefined;
  turnEffort: string;
  loadThread: (thread: Thread) => Promise<void>;
  restoreComposerFocus: (origin: Element | null) => number;
  sendAfterFiles: (followUp?: Preferences["followUp"]) => Promise<void>;
};

const retryQuestion = "Chat history is being shortened. Submit your answer again when it finishes.";

export function createChatSend({
  projectState,
  composer,
  conversations,
  runtime,
  attachments,
  drafts,
  session,
  options,
  sendShell,
  askSideQuestion,
  restoreComposerFocus,
  readOnlyRun,
  editDraft,
  canSendFollowUp,
  imageBlocked,
  modelRejectsImages,
  retryImage,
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
  turnEffort,
  loadThread,
  sendAfterFiles,
}: SendInputs) {
  const { selected, busy, sending, setBusy, request, stickToBottom, setSubmissions, entries, selectedRef, setDisplayedThreadId } =
    session;
  const { model, newMode, newPlan, setThreadPlans, setNewPlan, setNextTurn } = options;
  const { draftCheck, cwd, projectId } = projectState;
  const { shellMode, textRef, setText, pickedMentions, dictating } = composer;
  const { select, settingsOf, patchThread, upsertThread } = conversations;
  const { ready, connected, markTurnStarted, setRuntimeNotices } = runtime;
  const { attaching, attachmentsRef, setAttachments } = attachments;
  const { saveDraft, savedDraft, saveAttachments, savedAttachments } = drafts;
  return async function send(own?: string | QuestionSubmission, followUp?: Preferences["followUp"] | "send-all", retry?: ImageRetry) {
    const question = typeof own === "object" ? own : undefined;
    if (question && (!ready || !connected || readOnlyRun || session.loading ||
      selected?.id !== question.threadId || selectedRef.current?.id !== question.threadId))
      throw Error("The chat changed or is unavailable. Try again when it is ready.");
    if (!ready || !connected || readOnlyRun) return;
    if (followUp === "send-all") {
      if (!selected || session.loading || selectedRef.current?.id !== selected.id) return;
      try {
        await sendAllFollowUps(selected.id, activeTurn);
      } catch (error) {
        if (selectedRef.current?.id === selected.id) setError(errorText(error));
      }
      return;
    }
    const originalId = selected?.id || newDraftKey.current;
    const preparing = !retry && own === undefined && attachments.hasPendingImages(originalId);
    if (retry && (retry.started || retry.scope !== originalId || !session.submissions.some(sent =>
      sent.key === retry.key && sent.pendingImages?.state === "failed" && !sent.recorded))) return;
    if (!retry && !preparing && own === undefined && (attaching || attachments.readingFiles.current)) {
      const owner = selectedRef.current?.id || newDraftKey.current;
      const revision = request.current, draft = textRef.current;
      // Keep the first Enter while a paste is decoding. Resume through the current render so
      // model support, busy state and connection checks use the state after the file arrives.
      attachments.sendAfterReading.current ??= () => {
        if ((selectedRef.current?.id || newDraftKey.current) !== owner || request.current !== revision || textRef.current !== draft) return;
        void sendAfterFiles(followUp);
      };
      return;
    }
    if (!retry && own === undefined && shellMode) {
      await sendShell();
      return;
    }
    const sideQuestion = !retry && !preparing && own === undefined ? /^\/btw(?:[\s:,.]\s*([\s\S]*))?$/i.exec(textRef.current.trim()) : null;
    if (sideQuestion) {
      if (selected) editDraft("");
      askSideQuestion(sideQuestion[1]);
      return;
    }
    const outgoing = retry?.text ?? (typeof own === "string" ? own : question?.text) ?? textRef.current,
      files = retry?.files ?? question?.files ?? (own === undefined ? attachmentsRef.current : []);
    const withImages = preparing || !!retry || files.some(file => file.type === "image");
    if ((!outgoing.trim() && !files.length && !withImages) || (busy && !canSendFollowUp) || dictating || draftCheck?.error) {
      if (question) throw Error(draftCheck?.error || "Wait for the chat to be ready and submit again.");
      return;
    }
    if ((withImages && modelRejectsImages) || (!retry && imageBlocked && own === undefined)) {
      if (question) throw Error(TEXT_ONLY_NOTICE);
      return;
    }
    if (missingChoiceNotice) {
      if (question) throw Error(missingChoiceNotice);
      return;
    }
    if (needsModelId && !model.trim()) {
      if (question) throw Error("Enter a model ID for the selected provider.");
      setError("Enter a model ID for the selected provider.");
      return;
    }
    if (retry) retry.started = true;
    let read = retry?.read ?? (preparing ? attachments.claimPendingImages(originalId) : null);
    sending.current++;
    setBusy(true);
    setError("");
    const sentText = outgoing,
      sentAttachments = [...files];
    const sentMentions = retry?.mentions ?? (own === undefined ? usedMentions(outgoing, [...pickedMentions.current.values()]) : []);
    const originalRequest = request.current,
      browserDraft = `draft:${tabsRef.current.activeId}`;
    const submissionKey = retry?.key ?? crypto.randomUUID();
    const clearsComposer = !retry && own === undefined;
    const queued = activeTurn && !continues && (followUp ?? preferences.followUp) === "queue";
    const queuedTurn = retry?.queuedTurn ?? (!retry && read && queued ? activeTurn : undefined);
    if (!queued || withImages) {
      stickToBottom.current = true;
      announceScrollIntent();
      const submission: SubmittedMessage = {
        key: submissionKey,
        scope: originalId,
        content: submittedContent(sentText, sentAttachments),
        previousKeys: entries.map(entryKey),
        newTurn: !activeTurn || continues,
        ...(activeTurn && !continues ? { turnId: activeTurn } : {}),
        ...(withImages ? { pendingImages: read ? { state: "preparing", files: read.files } : { state: "sending", files: [] } } : {}),
      };
      setSubmissions(previous => retry ? previous.map(sent => sent.key === submissionKey ? submission : sent) : [
        ...previous.filter(sent => sent.scope === originalId || sent.pendingImages ||
          (!sent.recorded && (sent.replaces || (!sent.newTurn && !sent.failed)))),
        submission,
      ]);
    }
    const updateSubmission = (patch: Partial<SubmittedMessage>) =>
      setSubmissions(previous =>
        previous.map(sent =>
          sent.key === submissionKey
            ? {
                ...sent,
                ...(patch.turnId && sent.turnId && patch.turnId !== sent.turnId ? { recorded: undefined } : {}),
                ...patch,
              }
            : sent,
        ),
      );
    const originalFocus = document.activeElement;
    let errorThreadId = selected?.id;
    let checkingFolder = !!draftCheck;
    let unconfirmed = false;
    // A restart between the post and its receipt must look uncertain. The live
    // image bubble owns Retry until it is reconciled or the renderer is closed.
    const protectImage = selected && withImages && !queued && !queuedTurn && !question && (clearsComposer || retry);
    let protectedImage = false;
    const saveImage = async () => {
      if (!drafts.keepRecovery(originalId, submissionKey, sentText, sentAttachments, sentMentions, true))
        throw Error("Could not save your image. Check available storage and try again.");
      await window.elpisDesktop?.storage?.flush?.();
      protectedImage = true;
    };
    try {
      if (protectImage && !read) {
        try {
          await saveImage();
        } catch (error) {
          if (!clearsComposer) throw error;
          drafts.removeRecovery(originalId, submissionKey);
          setSubmissions(previous => previous.filter(sent => sent.key !== submissionKey));
          setError(`Message not sent. Could not save your image. ${errorText(error)}`);
          return;
        }
        if (clearsComposer && (request.current !== originalRequest || selectedRef.current?.id !== originalId ||
          textRef.current !== sentText || attachmentsRef.current !== files || attachments.readingFiles.current)) {
          drafts.removeRecovery(originalId, submissionKey);
          setSubmissions(previous => previous.filter(sent => sent.key !== submissionKey));
          return;
        }
      }
      if (clearsComposer) {
        pickedMentions.current = new Map();
        setText("");
        saveDraft(originalId, "");
        setAttachments([]);
        saveAttachments(originalId, []);
      }
      if (read) {
        if (queuedTurn && !retry)
          reserveQueuedImages(originalId, submissionKey, sentText, sentAttachments, read.files, sentMentions);
        const result = await (retry ? read.retry() : read.ready);
        if (result.problems.length) throw Error(result.problems.join("\n"));
        sentAttachments.push(...result.added);
        read = null;
        updateSubmission({ content: submittedContent(sentText, sentAttachments), pendingImages: { state: "sending", files: [] } });
        const here = (selectedRef.current?.id || newDraftKey.current) === originalId;
        if (originalRequest !== request.current || !here) {
          const occupied = here && !!(textRef.current || attachmentsRef.current.length || attachments.readingFiles.current);
          const target = restoreImageDraft(originalId, sentText, sentAttachments, sentMentions, drafts, occupied);
          if (!target) throw Error("Chat changed before sending. Your other drafts were kept.");
          if (queuedTurn) removeFollowUp(originalId, submissionKey);
          if (here && target === originalId) {
            setText(sentText);
            setAttachments(sentAttachments);
            pickedMentions.current = new Map(sentMentions.map(mention => [mention.path, mention]));
          }
          setSubmissions(previous => previous.filter(sent => sent.key !== submissionKey));
          return;
        }
      }
      if (protectImage && !protectedImage) await saveImage();
      const attached = {
        ...(sentAttachments.length ? { attachments: sentAttachments } : {}),
        ...(sentMentions.length ? { mentions: sentMentions } : {}),
      };
      // Compaction or file preparation can finish before the message reaches the queue.
      // Once queued, failures belong to the tray, never a second copy in the composer.
      const queuedWhileBusy = (threadId: string, turnId?: string) => {
        if (!queued || withImages) setSubmissions(previous => previous.filter(sent => sent.key !== submissionKey));
        if (turnId) void deliverAfterCompletion(threadId, turnId).catch(error =>
          setRuntimeNotices(previous => ({ ...previous, [threadId]: errorText(error) })),
        );
      };
      let thread = selected;
      if (!thread) {
        // Enter paints above, but only a verified folder can receive the actual request.
        if (draftCheck) await draftCheck.ready;
        checkingFolder = false;
        const result = await startThread(newMode, model, newChoice?.provider, newChatFolder(cwd), newWorktree);
        thread = result.thread;
        errorThreadId = thread.id;
        noteStartedMode(result.thread.id, result.permissions ?? newMode);
        updateSubmission({ scope: thread.id });
        if (originalRequest === request.current) {
          // Only the still-open composer moves to the new thread. The failure path owns the submitted copy.
          saveDraft(thread.id, textRef.current, [...pickedMentions.current.values()]);
          saveAttachments(thread.id, attachmentsRef.current);
          saveDraft(originalId, "");
          saveAttachments(originalId, []);
          select(thread);
          setDisplayedThreadId(thread.id);
        }
        // Move the message and the visible draft together before waiting on desktop services.
        upsertThread(thread);
        await browser.adoptSession(browserDraft, thread.id);
        if (projectId) await assignProject(thread.id, projectId);
      }
      const used: NextTurn | undefined = selected ? pending : newPlan ? { plan: true } : undefined;
      // Native models share the chat's saved effort. Bridged connections keep their own copy.
      const needsEffort = !selected || (used?.model && (
        subscriptionOf(used.model) || subscriptionOf(selected.model) || turnEffort !== (selected.reasoningEffort ?? "")
      ));
      const requestedEffort = needsEffort ? turnEffort : conversations.savingEfforts.current.get(thread.id)?.value;
      const turnOptions: FollowUpOptions = {
        ...(used?.model ? { model: used.model } : {}),
        ...(requestedEffort ? { effort: requestedEffort } : {}),
        ...(used?.plan !== undefined ? { mode: used.plan ? "plan" : "default" } : {}),
      };
      const compacting = awaitingCompaction(thread.id);
      // The card owns an unanswered question until the server accepts it. Never also put it in the queue.
      if (question && compacting && !continues) throw Error(retryQuestion);
      if (queuedTurn) {
        const ready = finishQueuedImages(thread.id, submissionKey, sentAttachments, {
          ...turnOptions, ...(sentMentions.length ? { mentions: sentMentions } : {}),
        });
        if (ready) queuedWhileBusy(thread.id, queuedTurn);
        else setSubmissions(previous => previous.filter(sent => sent.key !== submissionKey));
      } else if (
        (activeTurn || compacting) &&
        !continues &&
        queueFollowUp(
          thread.id,
          sentText,
          sentAttachments,
          { ...turnOptions, ...(sentMentions.length ? { mentions: sentMentions } : {}) },
          compacting ? "queue" : followUp,
        )
      ) {
        queuedWhileBusy(thread.id, activeTurn);
      } else if (activeTurn && !continues) {
        const steered = await api<{ turn?: { id: string }; turnId?: string; compacting?: boolean }>(
          `/threads/${encodeURIComponent(thread.id)}/steer`,
          { text: sentText, expectedTurnId: activeTurn, ...attached },
        );
        // The running turn compacts the history and takes no message: it waits in the queue for the compaction's end.
        if (steered.compacting) {
          if (question) throw Error(retryQuestion);
          queueFollowUp(
            thread.id,
            sentText,
            sentAttachments,
            { ...turnOptions, ...(sentMentions.length ? { mentions: sentMentions } : {}) },
            "queue",
          );
          queuedWhileBusy(thread.id, activeTurn);
          // The turn shown as running had ended, so the message started a new one.
        } else if (steered.turn?.id) {
          updateSubmission({ turnId: steered.turn.id, newTurn: true });
          markTurnStarted(thread!.id, steered.turn!.id);
        } else updateSubmission({ turnId: steered.turnId || activeTurn, accepted: true });
      } else {
        const result = await api<{
          turn?: { id: string };
          thread?: Thread;
          continuedFrom?: string;
          sendError?: string;
          routed?: boolean;
        }>(`/threads/${encodeURIComponent(thread.id)}/turns`, {
          text: sentText,
          ...attached,
          ...turnOptions,
          ...(continues ? { continueAs: `${title(thread)} (continued)` } : {}),
        });
        if (result.thread && result.sendError) {
          if (question) {
            upsertThread(result.thread);
            throw Error(result.sendError);
          }
          updateSubmission({ failed: true, pendingImages: undefined });
          const forkDraft = savedDraft(result.thread.id);
          const hasNewerForkDraft =
            (!!forkDraft.trim() && forkDraft !== sentText) || savedAttachments(result.thread.id).length > 0;
          if (hasNewerForkDraft)
            drafts.keepRecovery(result.thread.id, submissionKey, sentText, sentAttachments, sentMentions, false);
          else {
            saveDraft(result.thread.id, sentText, sentMentions);
            saveAttachments(result.thread.id, sentAttachments);
          }
          upsertThread(result.thread);
          setRuntimeNotices(previous => ({
            ...previous,
            [result.thread!.id]:
              result.sendError +
              (hasNewerForkDraft ? " Your current draft is kept; recover the unsent message below." : ""),
          }));
          if (selectedRef.current?.id === thread.id && request.current === originalRequest)
            await loadThread(result.thread);
          return;
        }
        if (!result.turn?.id) {
          unconfirmed = true;
          throw new Error("Elpis did not acknowledge the new turn. Check the conversation before retrying.");
        }
        updateSubmission({ turnId: result.turn.id, ...(result.thread ? { scope: result.thread.id } : {}) });
        if (!result.routed) markTurnStarted(result.thread?.id || thread!.id, result.turn!.id);
        if (used?.plan !== undefined) {
          setThreadPlans(prev => ({ ...prev, [result.thread?.id || thread!.id]: used.plan! }));
          if (!selected) setNewPlan(false);
        }
        if (selected && used) {
          setNextTurn(prev => without(prev, selected.id));
          const effective = {
            ...settingsOf.current[thread.id],
            ...(used.model ? { model: used.model, reasoningEffort: turnEffort || null } : {}),
          };
          settingsOf.current[thread.id] = effective;
          patchThread(thread.id, effective);
        }
        if (result.thread) {
          if (protectedImage) drafts.removeRecovery(originalId, submissionKey);
          if (withImages) updateSubmission({ pendingImages: undefined });
          upsertThread(result.thread);
          if (selectedRef.current?.id === thread.id && request.current === originalRequest)
            await loadThread(result.thread);
          return;
        }
      }
      if (protectedImage) drafts.removeRecovery(originalId, submissionKey);
      if (withImages) updateSubmission({ pendingImages: undefined });
    } catch (e) {
      if (question) {
        // The card owns the original draft and retry. Remove only its optimistic bubble.
        setSubmissions(previous => previous.filter(sent => sent.key !== submissionKey));
        if (unconfirmedDelivery(e)) throw Error("Delivery is uncertain. Check the conversation before retrying.");
        throw e;
      }
      // Restore rejected annotations and detached first messages as editable drafts in their own chat.
      const scope = errorThreadId || originalId;
      const shown = (selectedRef.current?.id || newDraftKey.current) === scope;
      const occupied = (key: string) => !!savedDraft(key) || savedAttachments(key).length > 0;
      const newer = occupied(scope) || (shown && !!(textRef.current || attachmentsRef.current.length || attachments.readingFiles.current));
      const browserNote = sentAttachments.some(file => file.type === "text" && (file.name === BROWSER_COMMENTS || file.name === DRAWING_NOTE));
      const uncertain = unconfirmed || (!!errorThreadId && unconfirmedDelivery(e));
      const restore = browserNote || (!selected && errorThreadId && !shown);
      if (withImages && (!restore || uncertain || read || retry)) {
        if (!read && !queuedTurn)
          drafts.keepRecovery(scope, submissionKey, sentText, sentAttachments, sentMentions, uncertain);
        if (queuedTurn && !finishQueuedImages(scope, submissionKey, null)) {
          setSubmissions(previous => previous.filter(sent => sent.key !== submissionKey));
          return;
        }
        if (!queuedTurn && read && originalRequest === request.current && !textRef.current && !attachmentsRef.current.length) {
          setText(sentText);
          pickedMentions.current = new Map(sentMentions.map(mention => [mention.path, mention]));
        }
        const snapshot = { key: submissionKey, scope, text: sentText, files: sentAttachments, mentions: sentMentions, read, ...(queuedTurn ? { queuedTurn } : {}) };
        updateSubmission(imageFailure(snapshot, errorText(e), retryImage, uncertain));
        return;
      }
      updateSubmission({ failed: true, pendingImages: undefined });
      if (clearsComposer) {
        if (shown && !newer) {
          setText(sentText);
          setAttachments(sentAttachments);
          pickedMentions.current = new Map(sentMentions.map(mention => [mention.path, mention]));
        }
        if (newer) drafts.keepRecovery(scope, submissionKey, sentText, sentAttachments, sentMentions, uncertain);
        else {
          saveDraft(scope, sentText, sentMentions);
          saveAttachments(scope, sentAttachments);
          if (protectedImage) drafts.removeRecovery(originalId, submissionKey);
        }
      }
      if (errorThreadId) setRuntimeNotices(previous => ({ ...previous, [errorThreadId!]: errorText(e) }));
      else if (!checkingFolder && originalRequest === request.current) setError(errorText(e));
    } finally {
      sending.current--;
      setBusy(sending.current > 0);
      if (
        !question && request.current === originalRequest &&
        (errorThreadId ? selectedRef.current?.id === errorThreadId : !selectedRef.current)
      )
        restoreComposerFocus(originalFocus);
    }
  };
}
