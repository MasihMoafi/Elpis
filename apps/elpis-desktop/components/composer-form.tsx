import type React from "react";
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ZenSession } from "@/components/use-zen-session";
import { useComposerHeight } from "@/lib/use-composer-height";
import { X } from "lucide-react";
import { AttachmentChips } from "@/components/attachment-chips";
import { MentionMenu, type useMentionMenu } from "@/components/mention-menu";
import { PromptStatusLine } from "@/components/prompt-status";
import { SlashMenu, type useSlashMenu } from "@/components/slash-menu";
import { Button } from "@/components/ui/button";
import { DisclosureChevron } from "@/components/ui/disclosure-summary";
import { Input } from "@/components/ui/input";
import { DraftMath, draftOffset } from "@/components/sent-text";
import { MessageInput } from "@/components/message-input";
import type { Thread } from "@/lib/api";
import { ATTACHMENT_ACCEPT, transferFiles } from "@/lib/attachments";
import { DRAWING_NOTE } from "@/lib/browser-notes";
import type { createChatSend } from "@/lib/chat-send";
import type { useDraftStore } from "@/lib/use-drafts";
import type { usePromptKeys } from "@/lib/prompt-history";
import type { useComposerAttachments } from "@/lib/use-composer-attachments";
import type { useComposerState } from "@/lib/use-composer-state";

type Props = {
  composer: ReturnType<typeof useComposerState>;
  attachmentsState: ReturnType<typeof useComposerAttachments>;
  drafts: ReturnType<typeof useDraftStore>;
  selectedRef: React.RefObject<Thread | null>;
  newDraftKey: React.RefObject<string>;
  slash: ReturnType<typeof useSlashMenu>;
  mention: ReturnType<typeof useMentionMenu>;
  promptKeys: ReturnType<typeof usePromptKeys>;
  send: ReturnType<typeof createChatSend>;
  onComposerChange: React.ChangeEventHandler<HTMLTextAreaElement>;
  onComposerPaste: React.ClipboardEventHandler<HTMLTextAreaElement>;
  onComposerKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>, edited: boolean) => void;
  composerPlaceholder: string;
  composerNotice: string;
  busy: boolean;
  projectChanging: boolean;
  focusComposer: () => void;
  children: React.ReactNode;
};

/** Clicking empty space leaves focus on the document, even in a different pane. */
function useChatTyping(composerRef: React.RefObject<HTMLTextAreaElement | null>) {
  useEffect(() => {
    let inChat = true;
    const rememberPane = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      inChat = !!target.closest(".chat-view") && !target.closest(".side-chat");
    };
    const resumeTyping = (event: KeyboardEvent) => {
      if (
        !inChat || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.ctrlKey || event.metaKey || event.altKey || [...event.key].length !== 1
      ) return;
      const target = event.target;
      // Reply anchors and folded messages take focus themselves. Never redirect a key
      // from an interactive descendant such as a link, a disclosure or an inline editor.
      if (target !== document.body && !(target instanceof Element &&
          target.matches(".chat-scroll, .message.agent, .user-turn, .message-body[data-clamped]"))) return;
      const box = composerRef.current;
      if (!box || box.readOnly || box.disabled || !box.getClientRects().length) return;
      if (document.querySelector('.message.editing, [role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"]')) return;
      // Focus before Chromium dispatches the text input. Native insertion keeps the caret and undo history.
      box.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", rememberPane, true);
    document.addEventListener("focusin", rememberPane, true);
    window.addEventListener("keydown", resumeTyping);
    return () => {
      document.removeEventListener("pointerdown", rememberPane, true);
      document.removeEventListener("focusin", rememberPane, true);
      window.removeEventListener("keydown", resumeTyping);
    };
  }, [composerRef]);
}

export function ComposerForm({
  composer,
  attachmentsState,
  drafts,
  selectedRef,
  newDraftKey,
  slash,
  mention,
  promptKeys,
  send,
  onComposerChange,
  onComposerPaste,
  onComposerKeyDown,
  composerPlaceholder,
  composerNotice,
  busy,
  projectChanging,
  focusComposer,
  children,
}: Props) {
  const { textRef, shellMode, composerRef, filePickerRef, setCaret } = composer;
  const { attachments, attachmentsRef, attaching, setAttachments, fileNotice, setFileNotice, addFiles } =
    attachmentsState;
  const { saveAttachments } = drafts;
  const draftOwner = selectedRef.current?.id || newDraftKey.current;
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  const zen = useContext(ZenSession);
  const collapsed = !zen && hiddenFor === draftOwner && !composer.dictating && !composer.voiceBusy;
  const toggleLabel = collapsed ? "Show chat box" : "Hide chat box";
  const { editor } = composer;
  const draft = useSyncExternalStore(editor.subscribe, editor.read, editor.read);
  useChatTyping(composerRef);
  // Tabbing through a restored draft must never submit it.
  const editedBox = useRef<HTMLTextAreaElement | null>(null);
  const restoreFocus = useRef(false);
  const bindComposer = useCallback((box: HTMLTextAreaElement | null) => {
    if (!box) restoreFocus.current = document.activeElement === composerRef.current;
    composerRef.current = box;
    if (box && restoreFocus.current) {
      restoreFocus.current = false;
      box.focus({ preventScroll: true });
    }
  }, [composerRef]);
  // React's controlled textarea updates defaultValue on every key, breaking Chromium's native undo groups.
  // Native edits already update textRef through onChange; synchronize only restored or replaced drafts.
  useLayoutEffect(() => {
    const box = composerRef.current;
    if (box && box.value !== textRef.current) box.value = textRef.current;
  }); // A command can restore the same state value while changing the DOM, such as stripping the initial "!".
  useComposerHeight(composerRef, draftOwner, draft.text);
  // The page's HTML shows this box before its script runs, and starting replaces the text with the chat's saved draft:
  // what was typed before then was lost (a split pane typed in at once). The box takes typing only once the window has
  // started; this effect's update renders after every start-up effect of the same commit.
  const dragging = useRef(false);
  const [literal, setLiteral] = useState(false);
  const [started, setStarted] = useState(false);
  useEffect(() => setStarted(true), []);
  return (
    <form
      className="composer"
      data-collapsed={collapsed || undefined}
      onSubmit={e => {
        e.preventDefault();
        if (collapsed || (!shellMode && slash.submit())) return;
        void send();
      }}
      onDragOver={e => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={e => {
        const files = transferFiles(e.dataTransfer);
        if (files.length || e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setHiddenFor(null);
          void addFiles(files);
        }
      }}
    >
      {!zen && (
        <Button
          className="composer-toggle"
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={toggleLabel}
          disabled={composer.dictating || composer.voiceBusy}
          title={toggleLabel}
          aria-expanded={!collapsed}
          onClick={() => {
            setHiddenFor(collapsed ? null : draftOwner);
            if (collapsed) requestAnimationFrame(() => focusComposer());
          }}
        >
          <DisclosureChevron className={collapsed ? "-rotate-90" : "rotate-90"} />
        </Button>
      )}
      {!collapsed && !shellMode && (
        <>
          <SlashMenu menu={slash} />
          <MentionMenu menu={mention} />
        </>
      )}
      <Input
        ref={filePickerRef}
        type="file"
        multiple
        accept={ATTACHMENT_ACCEPT}
        className="hidden"
        aria-label="Choose files"
        onChange={e => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          setHiddenFor(null);
          void addFiles(files);
        }}
      />
      <AttachmentChips
        attachments={attachments}
        disabled={busy || attaching}
        onRemove={id => {
          const removed = attachmentsRef.current.find(item => item.id === id),
            next = attachmentsRef.current.filter(
              item =>
                item.id !== id &&
                item.id !== `reply-image-${id}` &&
                !(item.name === DRAWING_NOTE && removed?.name === "Page drawing.jpg"),
            );
          setAttachments(next);
          saveAttachments(selectedRef.current?.id || newDraftKey.current, next);
          focusComposer();
        }}
      />
      {attaching && (
        <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
          {attachmentsState.hasPendingImages(draftOwner) ? "Preparing image…" : "Reading files…"}
        </p>
      )}
      {shellMode && (
        <p role="status" className="bash-mode-notice">
          <span className="composer-pill">bash</span>
          <span>Bash mode. Press Escape to return to chat.</span>
        </p>
      )}
      {!shellMode && promptKeys.status && <PromptStatusLine status={promptKeys.status} />}
      <div className="draft-editor">
        {!shellMode && draft.text.length > 0 && <DraftMath key={"ink-" + draftOwner} draft={draft} literal={literal} />}
        <MessageInput
          emoji={!shellMode && !slash.open && !mention.open}
          key={draftOwner}
          ref={bindComposer}
          aria-label="Message Elpis"
          {...(mention.open ? mention.inputProps : slash.inputProps)}
          onBlur={() => {
            setLiteral(false);
            editedBox.current = null;
            slash.close();
            mention.close();
            promptKeys.cancel();
          }}
          onWheel={event => {
            const ink = event.currentTarget.parentElement?.querySelector(".draft-ink");
            if (ink) ink.scrollTop += event.deltaY;
          }}
          onCompositionStart={() => setLiteral(true)}
          onCompositionEnd={() => setLiteral(false)}
          onMouseDown={event => {
            if (event.button !== 0 || event.detail !== 1 || event.shiftKey) return;
            const field = event.currentTarget;
            const offset = draftOffset(field, event.clientX, event.clientY);
            if (offset === null) return;
            event.preventDefault();
            dragging.current = true;
            field.focus({ preventScroll: true });
            field.setSelectionRange(offset, offset);
            setCaret(offset);
            const drag = (move: MouseEvent) => {
              if (!(move.buttons & 1)) return;
              const end = draftOffset(field, move.clientX, move.clientY);
              if (end !== null) field.setSelectionRange(Math.min(offset, end), Math.max(offset, end), end < offset ? "backward" : "forward");
            };
            const finish = () => {
              dragging.current = false;
              window.removeEventListener("mousemove", drag);
              window.removeEventListener("blur", finish);
              window.removeEventListener("mouseup", finish);
              setLiteral(field.selectionStart !== field.selectionEnd);
            };
            window.addEventListener("mousemove", drag);
            window.addEventListener("mouseup", finish);
            window.addEventListener("blur", finish);
          }}
          onSelect={event => {
            const field = event.currentTarget;
            if (!dragging.current) setLiteral(field.selectionStart !== field.selectionEnd);
            setCaret(field.selectionStart);
          }}
          placeholder={composerPlaceholder}
          onChange={event => {
            editedBox.current = event.currentTarget;
            onComposerChange(event);
          }}
          onPaste={onComposerPaste}
          aria-busy={projectChanging}
          readOnly={!started}
          onKeyDown={event => onComposerKeyDown(event, editedBox.current === event.currentTarget)}
        />
      </div>
      {composerNotice && (
        <div className="flex min-w-0 items-start gap-2 py-1 text-sm text-destructive" role="alert">
          <span className="max-h-[min(15dvh,5rem)] min-w-0 overflow-y-auto whitespace-pre-line wrap-anywhere">{composerNotice}</span>
          {fileNotice && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Dismiss file notice"
              onClick={() => setFileNotice("")}
            >
              <X size={14} />
            </Button>
          )}
        </div>
      )}
      {children}
    </form>
  );
}
