import type React from "react";
import type { useMentionMenu } from "@/components/mention-menu";
import type { useSlashMenu } from "@/components/slash-menu";
import { transferFiles } from "@/lib/attachments";
import type { createChatSend } from "@/lib/chat-send";
import { followUpKey, isSendKey, type useAppPreferences } from "@/lib/preferences";
import type { usePromptKeys } from "@/lib/prompt-history";
import type { useComposerAttachments } from "@/lib/use-composer-attachments";
import type { useComposerState } from "@/lib/use-composer-state";
import type { useRuntimeState } from "@/lib/use-runtime-state";

type Inputs = {
  composer: ReturnType<typeof useComposerState>;
  attachmentsState: ReturnType<typeof useComposerAttachments>;
  runtime: ReturnType<typeof useRuntimeState>;
  preferences: ReturnType<typeof useAppPreferences>;
  promptKeys: ReturnType<typeof usePromptKeys>;
  mention: ReturnType<typeof useMentionMenu>;
  slash: ReturnType<typeof useSlashMenu>;
  turnEfforts: string[];
  hasPendingQuestions: boolean;
  sendBlocked: boolean;
  activeTurn: string | undefined;
  continues: boolean;
  editDraft: (value: string) => void;
  stepEffort: (by: -1 | 1) => void;
  cycleMode: () => void;
  sendShell: () => Promise<void>;
  send: ReturnType<typeof createChatSend>;
};

export function createComposerHandlers({
  composer,
  attachmentsState,
  runtime,
  preferences,
  promptKeys,
  mention,
  slash,
  turnEfforts,
  hasPendingQuestions,
  sendBlocked,
  activeTurn,
  continues,
  editDraft,
  stepEffort,
  cycleMode,
  sendShell,
  send,
}: Inputs) {
  const { shellMode, textRef, setShellMode, setCaret } = composer;
  const { attachmentsRef, addFiles } = attachmentsState;
  const { ready, connected } = runtime;
  const onComposerChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value;
    // "!" at the start of an empty box switches to Bash mode, as in the TUI.
    if (!shellMode && !textRef.current && value.startsWith("!") && !attachmentsRef.current.length && !attachmentsState.readingFiles.current) {
      setShellMode(true);
      promptKeys.cancel();
      editDraft(value.slice(1));
      setCaret(value.length - 1);
    } else {
      editDraft(value);
      setCaret(e.target.selectionStart);
    }
  };
  const onComposerPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = transferFiles(e.clipboardData);
    if (files.length) {
      if (!e.clipboardData.getData("text/plain")) e.preventDefault();
      void addFiles(files);
    }
  };
  const onComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>, edited: boolean) => {
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
    // Esc, or Backspace in an empty box, leaves Bash mode.
    if (shellMode && (e.key === "Escape" || (e.key === "Backspace" && !textRef.current))) {
      e.preventDefault();
      e.stopPropagation();
      setShellMode(false);
      promptKeys.cancel();
      return;
    }
    if (!ready || !connected) {
      if (isSendKey(e, preferences)) e.preventDefault();
      return;
    }
    if (shellMode) {
      if (isSendKey(e, preferences)) {
        e.preventDefault();
        void sendShell();
      }
      return;
    }
    // Leave Shift+arrows to text selection whenever there is anything to edit.
    if (e.shiftKey && plain && turnEfforts.length && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      if (e.currentTarget.value || textRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) stepEffort(e.key === "ArrowUp" ? 1 : -1);
      return;
    }
    if (mention.onKeyDown(e) || slash.onKeyDown(e) || promptKeys.onKeyDown(e)) return;
    if (e.defaultPrevented) return;
    // A held queue shortcut must never flush the draft it just queued.
    if (
      e.key === "Enter" && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey &&
      !e.currentTarget.value && !textRef.current && !attachmentsRef.current.length &&
      !attachmentsState.attaching && !attachmentsState.readingFiles.current
    ) {
      e.preventDefault();
      if (!e.repeat && !e.nativeEvent.isComposing && e.keyCode !== 229 && !composer.dictating && !composer.voiceBusy)
        void send(undefined, "send-all");
      return;
    }
    // Leave both directions of native traversal available to the question card or its reopen button.
    if (e.key === "Tab" && hasPendingQuestions) return;
    // Shift+Tab cycles the permission mode.
    if (e.key === "Tab" && e.shiftKey && plain) {
      e.preventDefault();
      cycleMode();
      return;
    }
    if (activeTurn && !continues) {
      const box = e.currentTarget;
      if (
        e.key === "Tab" && plain && !e.shiftKey && !e.repeat && !e.defaultPrevented &&
        !e.nativeEvent.isComposing && e.keyCode !== 229 && window.elpisDesktop && edited &&
        !sendBlocked && !mention.open && !slash.open && !promptKeys.status &&
        box.selectionStart === box.value.length && box.value.trim() && !box.value.trimStart().startsWith("/")
      ) {
        e.preventDefault();
        void send(undefined, "queue");
        return;
      }
      const followUp = followUpKey(e, preferences);
      if (followUp) {
        e.preventDefault();
        void send(undefined, followUp);
      }
    } else if (isSendKey(e, preferences)) {
      e.preventDefault();
      void send();
    }
  };
  return { onComposerChange, onComposerPaste, onComposerKeyDown };
}
