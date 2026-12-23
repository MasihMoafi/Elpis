"use client";
import { OptionSelect } from "@/components/ui/option-select";

import { routerMessageText } from "@/lib/router-message-text";
import { CollabAgentStep, SubAgentStep } from "@/components/chat-message-agent-steps";
import {
  copyAction,
  deleteAction,
  copyTextAction,
  replyAction,
  rewindAction,
  menuActions,
  MessageButtons,
  UserMessage,
} from "./user-message";
import type { MessageAction, DeleteControl } from "./user-message";
export type { DeleteControl } from "./user-message";
import {
  object,
  text,
  list,
  readable,
  attachmentLabel,
  fileAttachment,
  RecordedAttachment,
  Activity,
  WorkflowNoticeStep,
  promptEvidence,
  CommandStep,
} from "./chat-message-parts";
export { CommandStep } from "./chat-message-parts";
import { TextOutput, ToolResult } from "@/components/tool-result";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { SmartPruneLine } from "@/components/smart-prune";
import { useContext, useRef } from "react";
import { ZenSession } from "@/components/use-zen-session";
import { BranchIcon, PlanIcon, StopIcon } from "@/components/elpis-icons";
import { BrowserComments } from "@/components/browser-comments";
import { BROWSER_COMMENTS, DRAWING_NOTE } from "@/lib/browser-notes";
import { CircleCheck, CircleX, Signpost, RefreshCw, Pause, Play } from "lucide-react";
import { SoundIcon } from "@/components/elpis-icons";
import { RightClickMenu } from "@/components/action-menu";

import { StreamingReply } from "@/components/streaming-reply";
import { MarkdownText } from "@/components/markdown-text";
import { ImageViewStep } from "@/components/image-view-step";

import { FilePathText } from "@/components/file-ref";
import { ItemEdits } from "@/components/edit-rows";

import { unreadable, type Item, type PendingImages, type Thread } from "@/lib/api";
import { ImageSendStatus, PendingImage, pendingImageFiles } from "@/components/pending-images";

import { plainText } from "@/lib/message-copy";
import { useReadAloud } from "@/components/read-aloud";
import "@/components/message-actions.css";
import { InkRow } from "@/components/ink-row";
import "@/components/message-body.css";
import { ReplyPreview } from "@/components/message-reply";
import { messageDomId, readReply } from "@/lib/message-reply";
import { questionReplies, questionReplyText } from "@/lib/question-reply";
import type { VersionControl } from "@/lib/turn-replacement";
import { noticeOf } from "@/lib/workflow-notice";
import { reasoningOf, stepLabel, summarize } from "@/lib/steps";
// Built into the page, as the board has it: no request that can fail or arrive late (Masih, 23 Oct).
import { isPortraitInstruction, replyPortrait } from "@/bridge/matilda-face.cts";
import { loveSpotContextIndices } from "@/lib/love-spot-context.mts";
import type { ConversationSpeaker } from "@/lib/use-love-chat-characters";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Message, MessageAvatar, MessageContent, MessageFooter } from "@/components/ui/message";
import { ReplyFace } from "@/components/matilda-face";
import { runCard } from "@/lib/run-card";
const replyClock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

function ReplyTime({ at }: { at?: number | undefined }) {
  if (!at || at < 0 || !Number.isFinite(at) || at > 8.64e15) return null;
  const time = new Date(at);
  return (
    <time className="message-finished" dateTime={time.toISOString()} title={time.toLocaleString()}
      aria-label={`Finished at ${replyClock.format(time)}`}>
      {replyClock.format(time)}
    </time>
  );
}

export function ChatMessage({
  item,
  completedAtMs,
  model,
  speaker = { kind: "agent", name: "" },
  threads = [],
  onOpenThread,
  onEdit,
  onRegenerate,
  onFork,
  onRewind,
  onDelete,
  time,
  editBlockedReason,
  editNote,
  editDraft,
  onEditDraftChange,
  editPending,
  editAwaitingRecord,
  editError,
  mediaBase,
  pendingImages,
  activityLabel,
  onReply,
  reference,
  streaming = false,
  readAloud = false,
  version,
}: {
  version?: VersionControl;
  onDelete?: DeleteControl;
  streaming?: boolean;
  readAloud?: boolean;
  onReply?: () => void;
  reference?: string;
  item: Item;
  completedAtMs?: number | undefined;
  model?: string;
  speaker?: ConversationSpeaker;
  threads?: Thread[];
  onOpenThread?: (id: string) => void;
  onEdit?: (text: string) => Promise<void>;
  onRegenerate?: () => void;
  onFork?: () => void;
  onRewind?: () => void;
  time?: number;
  editBlockedReason?: string;
  editNote?: string;
  editDraft?: string;
  onEditDraftChange?: (value: string | null) => void;
  editError?: string | undefined;
  editAwaitingRecord?: boolean | undefined;
  editPending?: boolean;
  mediaBase?: string;
  pendingImages?: PendingImages;
  activityLabel?: string;
}) {
  const speech = useReadAloud();
  const zen = useContext(ZenSession);
  const selectedSpeech = useRef("");
  const notice = noticeOf(item);
  if (notice) return <WorkflowNoticeStep notice={notice} />;
  if (item.type === "userMessage") {
    const recorded = list(item.content).map(object),
      context = loveSpotContextIndices(recorded),
      visible = recorded.map((part, index) => ({ part, index }))
        .filter(({ part, index }) => !context?.has(index) && !isPortraitInstruction(part)),
      content = visible.map(({ part }) => part),
      attached = visible
        .map(({ part, index }) => ({ part, index, file: fileAttachment(part) }))
        .filter(({ part, file }) => part.type !== "text" || file),
      previews = pendingImageFiles(pendingImages).map(file => ({
        file, label: attachmentLabel({ type: "image", name: file.name }),
      })),
      previewLabels = previews.map(preview => preview.label),
      attachments = [...attached.map(({ part, file }) => file || attachmentLabel(part)), ...previewLabels];
    const replies = attached.flatMap(({ part, file }) => {
      const reply = file
        ? readReply({ name: file, type: "text", text: text(part.text).slice(`File: ${file}\n`.length) })
        : null;
      return reply ? [reply] : [];
    });
    const reason = editBlockedReason;
    const shown = attached.filter(
        ({ part, file }) =>
          file !== DRAWING_NOTE &&
          (!file || !readReply({ name: file, type: "text", text: text(part.text).slice(`File: ${file}\n`.length) })),
      ),
      attachmentContent = shown.length || pendingImages ? (
        <ul className="mt-2 space-y-3 text-sm" aria-label="Message attachments">
          {shown.map(({ part, index, file }) => (
            <li key={index}>
              {file === BROWSER_COMMENTS ? (
                <BrowserComments text={text(part.text).slice(`File: ${file}\n`.length)} />
              ) : file ? (
                <Disclosure className="max-w-full rounded-md border border-border p-2">
                  <DisclosureSummary className="cursor-pointer break-all">{file}</DisclosureSummary>
                  <pre className="mt-2 max-h-80 max-w-full overflow-auto whitespace-pre-wrap break-words text-left">
                    {text(part.text).slice(`File: ${file}\n`.length)}
                  </pre>
                </Disclosure>
              ) : (
                <RecordedAttachment key={text(part.type)} part={part} index={index} mediaBase={mediaBase} />
              )}
            </li>
          ))}
          {previews.map(({ file, label }, index) => (
            <li key={`preview-${index}`}>
              <PendingImage file={file} label={label} />
            </li>
          ))}
          {pendingImages && <li><ImageSendStatus pending={pendingImages} /></li>}
        </ul>
      ) : undefined;
    const originalBody = routerMessageText(
        content
          .filter(part => part.type === "text" && !fileAttachment(part))
          .map(part => text(part.text))
          .join("\n"),
      ),
      answers = questionReplies(originalBody);
    const body = answers ? questionReplyText(answers) : originalBody;
    const evidence = answers ? null : promptEvidence(originalBody);
    const bodyContent = evidence ? (
      <div className="space-y-2">
        <p className="whitespace-pre-wrap" dir="auto">
          {evidence.text}
        </p>
        <Disclosure>
          <DisclosureSummary>{evidence.label}</DisclosureSummary>
          <pre className="step-output">
            <code>{evidence.json}</code>
          </pre>
        </Disclosure>
      </div>
    ) : answers ? (
      <div className="space-y-3">
        {answers.map((reply, index) => (
          <div key={index} className="space-y-1">
            <p className="text-sm text-muted-foreground" dir="auto">
              {reply.question}
            </p>
            <p dir="auto">{reply.answer}</p>
          </div>
        ))}
      </div>
    ) : undefined;
    const copyText = answers
      ? [
          body,
          ...content
            .filter(part => part.type !== "text" || fileAttachment(part))
            .map(part => (part.type === "text" ? text(part.text) : attachmentLabel(part))),
        ].join("\n")
      : content.map(part => (part.type === "text" ? text(part.text) : attachmentLabel(part))).join("\n");
    const edit =
      reason || !onEdit
        ? undefined
        : answers
          ? (value: string) => onEdit(value === body ? originalBody : value)
          : onEdit;
    return (
      <UserMessage
        onReply={onReply}
        reference={reference}
        replyContent={replies.map(reply => (
          <ReplyPreview key={reply.reference} reply={reply} />
        ))}
        body={body}
        bodyContent={bodyContent}
        copyText={previewLabels.length ? [copyText, ...previewLabels].filter(Boolean).join("\n") : copyText}
        attachments={attachments}
        attachmentContent={attachmentContent}
        onEdit={edit}
        onRewind={onRewind}
        onDelete={onDelete}
        editBlockedReason={reason}
        editNote={editNote}
        editDraft={editDraft}
        onEditDraftChange={onEditDraftChange}
        editPending={editPending}
        editAwaitingRecord={editAwaitingRecord}
        editError={editError}
        time={time}
        version={version}
      />
    );
  }
  if (item.type === "agentMessage") {
    if (item.text !== undefined && typeof item.text !== "string") throw unreadable("message");
    const portrait = speaker.kind !== "agent" ? replyPortrait(item.text) : null;
    if (portrait) item = { ...item, text: portrait.text };
    const speechId = reference ?? item.id,
      speaking = speech?.active === speechId,
      verdict = runCard(item.text || "");
    const spokenText = readAloud ? plainText(item.text || "") : "";
    const captureSelection = (area: HTMLElement) => {
      const selection = window.getSelection(),
        body = area.querySelector(".message-body");
      selectedSpeech.current =
        selection &&
        body &&
        !selection.isCollapsed &&
        body.contains(selection.anchorNode) &&
        body.contains(selection.focusNode) &&
        selection.toString().trim()
          ? selection.toString()
          : "";
    };
    const speechAction: MessageAction[] =
      speech && (speaking || (readAloud && spokenText.trim()))
        ? [
            {
              id: "read-aloud",
              label: speaking ? (speech.canPause ? (speech.paused ? "Resume" : "Pause") : "Stop") : "Read aloud",
              title: speaking ? (speech.canPause ? (speech.paused ? "Resume reading aloud" : "Pause reading aloud") : "Stop reading aloud") : "Read aloud · selected voice",
              icon: speaking ? (speech.canPause ? (speech.paused ? <Play size={14} /> : <Pause size={14} />) : <StopIcon size={14} />) : <SoundIcon size={14} />,
              run: () => {
                const selected = selectedSpeech.current;
                selectedSpeech.current = "";
                if (speaking) {
                  if (!speech.canPause) speech.stop();
                  else if (speech.paused) speech.resume();
                  else speech.pause();
                }
                else void speech.play(speechId, selected || spokenText, !!selected);
              },
            },
          ]
        : [];
    if (speaking && speech?.canPause) speechAction.push({
      id: "stop-read-aloud", label: "Stop reading aloud", icon: <StopIcon size={14} />, run: speech.stop,
    });
    const zenReader = zen && speechAction.length > 0;
    const actions: MessageAction[] = item.text
      ? [
          ...(zenReader ? speechAction : []),
          ...replyAction(onReply),
          copyTextAction(() => item.text || ""),
          copyAction("Copy reply", () => item.text || ""),
          ...(!zenReader ? speechAction : []),
          ...(onRegenerate
            ? [
                {
                  id: "regenerate",
                  label: "Regenerate reply",
                  title: "Regenerate",
                  icon: <RefreshCw size={14} />,
                  run: onRegenerate,
                },
              ]
            : []),
          ...deleteAction(onDelete),
          ...rewindAction(onRewind),
          ...(onFork
            ? [{ id: "fork", label: "Fork chat from here", icon: <BranchIcon size={14} />, run: onFork }]
            : []),
        ]
      : [];
    const body = (
      <>
        {speaker.name && speaker.name !== "Elpis" && <div className="speaker">{speaker.name}</div>}
        <div className="message-body">
          {verdict ? (
            <section
              className={verdict.failed ? "plan-card check-failed accent-scope" : "plan-card"}
              aria-label={verdict.label}
            >
              <p className="plan-card-heading">
                {verdict.mother ? (
                  <Signpost size={14} aria-hidden="true" />
                ) : verdict.failed ? (
                  <CircleX size={14} aria-hidden="true" />
                ) : (
                  <CircleCheck size={14} aria-hidden="true" />
                )}
                {verdict.heading}
              </p>
              <MarkdownText text={verdict.text} reply />
            </section>
          ) : (
            <StreamingReply text={item.text || ""} live={streaming} />
          )}
        </div>
      </>
    );
    const footer = (
      <>
        {speech?.error?.id === speechId && (
          <p role="alert" className="text-sm text-destructive">
            {speech.error.message}
          </p>
        )}
        {(actions.length > 0 || model) && (
          <InkRow className="message-actions">
            {model && <span className="message-model" title={`Model: ${model}`}>{model}</span>}
            {!streaming && <ReplyTime at={completedAtMs} />}
            <MessageButtons actions={actions} />
            {speaking && speech && (
              <OptionSelect size="sm" aria-label="Read aloud speed" value={String(speech.speed)} onChange={event => speech.setSpeed(Number(event.target.value))}>
                {[0.5, 0.75, 1, 1.1, 1.25, 1.3, 1.4, 1.5, 1.75, 2].map(value => <option key={value} value={String(value)}>{value}×</option>)}
              </OptionSelect>
            )}
          </InkRow>
        )}
      </>
    );
    return (
      <RightClickMenu
        actions={menuActions(actions)}
        area={
          <article
            className={speaker.kind !== "agent" ? "message agent matilda-message flow-root" : "message agent"}
            id={reference ? messageDomId(reference) : undefined}
            data-message-reference={onReply ? reference : undefined}
            tabIndex={zenReader ? 0 : reference ? -1 : undefined}
            aria-keyshortcuts={zenReader ? "Shift+F10" : undefined}
            {...(speechAction.length
              ? {
                  onPointerEnter: () => speech?.warm(),
                  onFocus: () => speech?.warm(),
                  onPointerDownCapture: (event: React.PointerEvent<HTMLElement>) => {
                    if (event.currentTarget.contains(event.target as Node)) captureSelection(event.currentTarget);
                  },
                  onKeyDownCapture: (event: React.KeyboardEvent<HTMLElement>) => {
                    if (
                      (event.key === "Enter" || event.key === " ") &&
                      event.currentTarget.contains(event.target as Node)
                    )
                      captureSelection(event.currentTarget);
                  },
                }
              : {})}
          />
        }
      >
        {speaker.kind === "agent" ? <>{body}{footer}</> : (
          <Message className="companion-reply grid grid-cols-[auto_minmax(0,1fr)] items-end">
            <MessageAvatar className="col-start-1 row-start-1 empty:hidden">
              <ReplyFace
                character={speaker.kind === "character" ? speaker : null}
                expression={portrait?.expression}
                size={40}
              />
            </MessageAvatar>
            <MessageContent className="col-start-2 row-start-1">
              <Bubble variant="outline"><BubbleContent>{body}</BubbleContent></Bubble>
            </MessageContent>
            <MessageFooter className="col-start-2 row-start-2 px-0">{footer}</MessageFooter>
          </Message>
        )}
      </RightClickMenu>
    );
  }
  if (item.type === "smartPrune")
    return <SmartPruneLine value={item.prune} {...(mediaBase === undefined ? {} : { mediaBase })} />;
  if (item.type === "commandExecution") return <CommandStep item={item} />;
  if (item.type === "fileChange") return <ItemEdits item={item} />;
  if (item.type === "mcpToolCall" || item.type === "dynamicToolCall") {
    const result = object(item.result);
    const contents = list(item.type === "mcpToolCall" ? result.content : item.contentItems);
    const output = contents
      .map(part => text(object(part).text))
      .filter(Boolean)
      .join("\n");
    const error = object(item.error);
    const label = item.type === "mcpToolCall" ? stepLabel(item) : `Used ${text(item.tool) || "a tool"}`;
    return (
      <Activity
        label={label}
        status={item.status}
        time={typeof item.durationMs === "number" ? item.durationMs : undefined}
      >
        {text(error.message) && (
          <p role="alert" className="step-note step-error">
            <FilePathText text={text(error.message)} />
          </p>
        )}
        {output || result.structuredContent != null ? (
          <ToolResult value={output || result.structuredContent} />
        ) : contents.length ? (
          <p className="step-note">Non-text output is recorded for this tool.</p>
        ) : null}
        {item.arguments !== undefined && (
          <Disclosure className="step-input">
            <DisclosureSummary>Input</DisclosureSummary>
            <TextOutput value={item.arguments} />
          </Disclosure>
        )}
      </Activity>
    );
  }
  if (item.type === "subAgentActivity")
    return <SubAgentStep item={item} threads={threads} onOpenThread={onOpenThread} />;
  if (item.type === "collabAgentToolCall")
    return <CollabAgentStep item={item} threads={threads} onOpenThread={onOpenThread} activityLabel={activityLabel} />;
  if (item.type === "reasoning") {
    const reasoning = reasoningOf(item);
    return reasoning ? (
      <Activity label="Reasoning" open>
        <MarkdownText text={reasoning} />
      </Activity>
    ) : null;
  }
  if (item.type === "webSearch") {
    const results = list(item.results);
    // Nothing to open when the search recorded no results: the row alone says what was searched.
    return (
      <Activity label={stepLabel(item)} status={item.status}>
        {results.length > 0 && (
          <div className="step-results">
            {results.map((value, index) => {
              const result = object(value);
              const href = text(result.url);
              return /^https?:\/\//i.test(href) ? (
                <p key={index}>
                  <a href={href} target="_blank" rel="noreferrer">
                    {text(result.title) || href}
                  </a>
                  {text(result.snippet) && <span>{text(result.snippet)}</span>}
                </p>
              ) : (
                <TextOutput key={index} value={value} />
              );
            })}
          </div>
        )}
      </Activity>
    );
  }
  if (item.type === "functionCallOutput")
    return (
      <Activity label={text(item.name) || "Tool output"}>
        <ToolResult value={list(item.output).map(value => text(object(value).text)).filter(Boolean).join("\n") || item.output} />
      </Activity>
    );
  if (item.type === "plan")
    return (
      <section className="plan-card" aria-label="Proposed plan">
        <p className="plan-card-heading">
          <PlanIcon size={14} aria-hidden="true" />
          Plan
        </p>
        <MarkdownText text={item.text || ""} />
      </section>
    );
  if (item.type === "imageView") return <ImageViewStep path={text(item.path)} mediaBase={mediaBase} />;
  // One quiet line in the transcript: a compaction, a router note or the start of a review.
  const event: Record<string, () => string | undefined> = {
    contextCompaction: () => summarize([item]),
    routerNote: () => item.text,
    enteredReviewMode: () => `Review started${typeof item.review === "string" && item.review ? `: ${item.review}` : ""}`,
  };
  if (event[item.type]) return <div className="context-event">{event[item.type]!()}</div>;
  if (item.type === "exitedReviewMode")
    return (
      <article className={speaker.kind !== "agent" ? "message agent matilda-message flow-root" : "message agent"}>
        <MarkdownText text={typeof item.review === "string" ? item.review : ""} />
      </article>
    );
  return (
    <Activity label={readable(item.type)}>
      <Disclosure className="step-input">
        <DisclosureSummary>Recorded details</DisclosureSummary>
        <TextOutput value={item} />
      </Disclosure>
    </Activity>
  );
}
