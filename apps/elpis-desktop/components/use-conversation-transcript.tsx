import { isReplyDelta } from "@/lib/live-events";
import { memo, useCallback, useLayoutEffect, type ReactNode, useMemo, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { Button } from "@/components/ui/button";
import { useHiddenMessages } from "@/lib/use-hidden-messages";
import { ChatMessage, type DeleteControl } from "@/components/chat-message";
import { ImageReplyProvider, type ReplyImage } from "@/components/image-reply";
import { MatildaAutoVoice } from "@/components/matilda-auto-voice";
import { SelectionReply } from "@/components/message-reply";
import { Transcript, turnsOf } from "@/components/transcript";
import { ViewBoundary } from "@/components/view-boundary";
import type { ConversationSpeaker } from "@/lib/use-love-chat-characters";
import { mediaUrl, type Entry, type Thread } from "@/lib/api";
import type { createConversationActions } from "@/lib/conversation-actions";
import { errorText } from "@/lib/error-text.mts";
import type { createMessageActions } from "@/lib/message-actions";
import { entryKey, messageEditKey, pendingEditKey } from "@/lib/submitted-messages";
import { pendingQuestions } from "@/lib/question-reply";
import {
  editableMessage,
  messageOption,
  type RewindTarget,
  versionControl,
  type MessageVersion,
  type replacementEligibility,
} from "@/lib/turn-replacement";
import { without } from "@/lib/utils";

type Setter<T> = Dispatch<SetStateAction<T>>;
type Handlers = {
  openById: (id: string) => void;
  focusComposer: () => void;
  replaceFrom: ReturnType<typeof createMessageActions>["replaceFrom"];
  forkFrom: ReturnType<typeof createConversationActions>["forkFrom"];
  showVersion: ReturnType<typeof createMessageActions>["showVersion"];
  deleteFrom: ReturnType<typeof createMessageActions>["deleteFrom"];
  setRewindTurn: Setter<RewindTarget | null>;
  setMessageEdits: Setter<Record<string, string>>;
  setError: Setter<string>;
  beginReply: (entry: Entry, quote?: string) => void;
  beginImageReply: (entry: Entry, image: ReplyImage) => Promise<void>;
};
type Inputs = {
  speaker: ConversationSpeaker;
  live: RefObject<Handlers>;
  displayedThreadId: string | null;
  selected: Thread | null;
  shownEntries: Entry[];
  activeTurn: string | undefined;
  desktop: boolean;
  openChanges: () => void;
  threads: Thread[];
  messageEdits: Record<string, string>;
  pendingDrafts: Record<string, boolean>;
  editable: boolean;
  replaceable: boolean;
  replacementOptions: Map<string, ReturnType<typeof replacementEligibility>>;
  replacementOptionsKey: string;
  readOnlyRun: boolean;
  versionsShown: MessageVersion[] | undefined;
  newestPrompt: string | undefined;
  regenerate: { turnId: string; prompt: string; replyId: string } | null;
  connected: boolean;
  voiceBusy: boolean;
  loveSpotAudioReason: string | undefined;
};

type MessageRowProps = {
  entry: Entry;
  first: ReturnType<typeof replacementEligibility> | undefined;
  draw: (entry: Entry, first: MessageRowProps["first"]) => ReactNode;
};

// Eligibility is recomputed for the whole conversation. Compare the fields the
// controls use, including prompt text so rewind never restores an older edit.
const MessageRow = memo(function MessageRow({ entry, first, draw }: MessageRowProps) {
  return draw(entry, first);
}, (before, after) => {
  if (before.entry !== after.entry || before.draw !== after.draw) return false;
  const a = before.first, b = after.first;
  if (a === b) return true;
  if (!a || !b) return false;
  if (!a.allowed || !b.allowed) return !a.allowed && !b.allowed && a.reason === b.reason;
  return a.messageId === b.messageId && a.partial === b.partial && a.prompt === b.prompt;
});

export function useConversationTranscript({
  speaker,
  live,
  displayedThreadId,
  selected,
  shownEntries,
  activeTurn,
  desktop,
  openChanges,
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
}: Inputs) {
  const continued = !!selected?.forkedFromId && !selected.motherAgent && !readOnlyRun;
  const hidden = useHiddenMessages(displayedThreadId ?? undefined);
  const pendingMessages = useMemo(() => {
    // The card replaces only the latest prompt. Once the conversation moves on,
    // the original question belongs in history even while its card is unanswered.
    const pending = new Set(pendingQuestions(shownEntries).map(q => q.source));
    if (!pending.size) return pending;
    // A replayed item may arrive after a later turn. Follow the displayed order.
    const recent = new Set<Entry["item"]>();
    for (const turn of turnsOf(shownEntries)) {
      for (const { item } of turn.entries) {
        if (item.type === "userMessage") recent.clear();
        else if (pending.has(item)) recent.add(item);
      }
    }
    return recent;
  }, [shownEntries]);
  // Move an open draft to its durable identity as soon as the transcript matches the submission.
  useLayoutEffect(() => {
    if (!selected || displayedThreadId !== selected.id || !Object.keys(messageEdits).length) return;
    for (const entry of shownEntries) {
      if (!entry.clientKey || entry.clientPending) continue;
      const from = pendingEditKey(selected.id, entry.clientKey);
      if (messageEdits[from] === undefined) continue;
      const to = messageEditKey(selected.id, entry);
      live.current.setMessageEdits(previous => {
        if (previous[from] === undefined || previous[to] !== undefined) return previous;
        return { ...without(previous, from), [to]: previous[from] };
      });
    }
  }, [selected, displayedThreadId, shownEntries, messageEdits, live]);
  // The submitted bubble unmounts the editor. Keep a refusal with its draft across that transition.
  const [editErrors, setEditErrors] = useState<Record<string, string>>({});
  // A new delta replaces one entry, not the controls on all preceding messages.
  const drawMessage = useCallback((e: Entry, first: MessageRowProps["first"]) => {
    const editKey = messageEditKey(selected?.id ?? "", e);
    const reference = entryKey(e);
    const changeVisibility = (hide: boolean) =>
      void hidden.change(reference, hide).catch(() => live.current.setError("Could not save message visibility on this device."));
    if (hidden.ids?.has(reference))
      return (
        <div key={editKey} className="context-event" role="status">
          <span>Hidden only in this chat on this device.</span>{" "}
          <Button variant="link" size="xs" onClick={() => changeVisibility(false)}>Undo</Button>
        </div>
      );
    // The Elpis chat's messages are the router's: an edit sends the message again, and it has no turn to
    // rewind, delete from or fork at.
    const elpis = !!selected?.motherAgent;
    const model = e.item.type === "agentMessage" ? e.model : undefined;
    const onReply =
      selected &&
      !readOnlyRun &&
      !e.clientPending &&
      (e.item.type === "userMessage" || e.item.type === "agentMessage")
        ? () => live.current.beginReply(e)
        : undefined;
    const mediaBase = selected ? mediaUrl(selected.id, e) : undefined;
    const provisional = e.clientKey && selected ? messageEdits[pendingEditKey(selected.id, e.clientKey)] : undefined;
    const editDraft = pendingDrafts[editKey] ? undefined : messageEdits[editKey] ?? provisional;
    const option = e.item.type === "userMessage" ? messageOption(first, e) : undefined;
    const followUp = first?.allowed && (first.partial || first.messageId !== e.item.id) ? e.item.id : undefined;
    const onEdit =
      !e.clientPending &&
      editable &&
      e.item.type === "userMessage" &&
      editableMessage(option, e.item.id)
        ? async (text: string) => {
            setEditErrors(previous => without(previous, editKey));
            try {
              await live.current.replaceFrom(e.turnId, text, editKey, undefined, followUp);
            } catch (error) {
              setEditErrors(previous => ({ ...previous, [editKey]: errorText(error) }));
            }
          }
        : undefined;
    const editBlockedReason = editable && option && !option.allowed ? option.reason : undefined;
    const version =
      e.item.type === "userMessage"
        ? versionControl(
            versionsShown,
            e.turnId,
            first,
            e.item.id,
            replaceable,
            target => {
              live.current.showVersion(target).catch(error => live.current.setError(String(errorText(error))));
            },
          )
        : undefined;
    const time = e.item.type === "userMessage" ? e.startedAtMs : undefined;
    const onFork =
      selected && !elpis && !readOnlyRun && e.item.type === "agentMessage" && e.turnId !== activeTurn
        ? () => void live.current.forkFrom(selected, e.turnId, e.item.id)
        : undefined;
    const onRewind =
      !elpis && !e.clientPending && replaceable && option?.allowed && (followUp || e.item.id !== newestPrompt)
        ? () => live.current.setRewindTurn({
            turnId: e.turnId, prompt: option.prompt, ...(followUp ? { beforeUserMessageId: followUp } : {}),
          })
        : undefined;
    let onDelete: DeleteControl | undefined;
    if (selected && displayedThreadId === selected.id && !elpis && !e.clientPending) {
      if (continued) {
        if (e.item.type === "userMessage" ||
            (e.item.type === "agentMessage" && e.turnId !== activeTurn && e.item.status !== "inProgress"))
          onDelete = { hide: () => changeVisibility(true) };
      } else if (replaceable && option?.allowed) {
        onDelete = {
          label: e.item.id === newestPrompt ? "Delete message" : "Delete from here",
          run: () => {
            live.current.deleteFrom(e.turnId, followUp).catch(error => live.current.setError(String(errorText(error))));
          },
        };
      }
    }
    const onRegenerate =
      regenerate && e.item.id === regenerate.replyId
        ? () => {
            live.current
              .replaceFrom(regenerate.turnId, regenerate.prompt)
              .catch(error => live.current.setError(String(errorText(error))));
          }
        : undefined;
    return (
      <ChatMessage
        key={e.clientKey ?? editKey}
        item={e.item}
        completedAtMs={e.completedAtMs}
        {...(e.pendingImages ? { pendingImages: e.pendingImages } : {})}
        {...(model !== undefined ? { model } : {})}
        streaming={e.turnId === activeTurn && isReplyDelta(e.item)}
        readAloud={
          !e.clientPending &&
          (e.turnId !== activeTurn || e.completedAtMs !== undefined) &&
          e.item.status !== "inProgress"
        }
        reference={reference}
        {...(onReply ? { onReply } : {})}
        {...(mediaBase !== undefined ? { mediaBase } : {})}
        threads={threads}
        speaker={speaker}
        onOpenThread={id => live.current.openById(id)}
        {...(editDraft !== undefined ? { editDraft } : {})}
        editPending={!!pendingDrafts[editKey]}
        editAwaitingRecord={editable && !!e.canDraftPending && !!option?.allowed}
        editError={editErrors[editKey]}
        onEditDraftChange={value => {
          live.current.setMessageEdits(previous =>
            value === null ? without(previous, editKey) : { ...previous, [editKey]: value },
          );
          if (value === null) {
            setEditErrors(previous => without(previous, editKey));
            live.current.focusComposer();
          }
        }}
        {...(onEdit ? { onEdit } : {})}
        {...(editBlockedReason !== undefined ? { editBlockedReason } : {})}
        {...(elpis
          ? { editNote: "Sending puts this to Elpis as a new message; the messages above stay." }
          : {})}
        {...(version ? { version } : {})}
        {...(time !== undefined ? { time } : {})}
        {...(onFork ? { onFork } : {})}
        {...(onRewind ? { onRewind } : {})}
        {...(onDelete ? { onDelete } : {})}
        {...(onRegenerate ? { onRegenerate } : {})}
      />
    );
  }, [live, speaker, hidden, displayedThreadId, continued, activeTurn, selected, threads, messageEdits,
    editErrors, pendingDrafts, editable, replaceable, readOnlyRun, versionsShown, newestPrompt,
    regenerate?.turnId, regenerate?.replyId, regenerate?.prompt]);
  // The transcript redraws only when what it shows changes; its handlers read the current render through `live`.
  const conversation = useMemo(
    () => (
      <ViewBoundary label="The conversation" resetKey={selected?.id}>
        {selected && !readOnlyRun && (
          <SelectionReply
            key={selected.id}
            onQuote={(reference, text) => {
              const entry = shownEntries.find(entry => entryKey(entry) === reference);
              if (entry) live.current.beginReply(entry, text);
            }}
          />
        )}
        <Transcript
          entries={shownEntries}
          threadId={selected?.id}
          activeTurnId={activeTurn ?? null}
          wrapItem={(entry, node) => (
            <ImageReplyProvider
              reference={entryKey(entry)}
              {...(selected && !readOnlyRun && !entry.clientPending
                ? {
                    onReply: (image: ReplyImage) => {
                      void live.current.beginImageReply(entry, image);
                    },
                  }
                : {})}
            >
              {pendingMessages.has(entry.item) ? <div className="pending-question-message">{node}</div> : node}
            </ImageReplyProvider>
          )}
          {...(desktop && selected ? { onViewChanges: openChanges } : {})}
          mediaOf={e => (selected ? mediaUrl(selected.id, e) : undefined)}
          renderItem={entry => (
            <MessageRow entry={entry} first={replacementOptions.get(entry.turnId)} draw={drawMessage} />
          )}
        />
      </ViewBoundary>
    ),
    [
      drawMessage, live, shownEntries, pendingMessages, activeTurn, desktop, selected, openChanges,
      readOnlyRun, replacementOptionsKey,
    ],
  );
  return useMemo(
    () => (
      <>
        {selected && !loveSpotAudioReason && speaker.kind === "matilda" && (
          <MatildaAutoVoice
            key={selected.id}
            threadId={selected.id}
            activeTurnId={activeTurn ?? null}
            entries={shownEntries}
            disabled={!connected || voiceBusy}
          />
        )}
        {conversation}
      </>
    ),
    [selected, speaker.kind, connected, activeTurn, shownEntries, voiceBusy, conversation, loveSpotAudioReason],
  );
}
