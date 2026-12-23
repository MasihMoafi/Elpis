import { messageEditKey } from "@/lib/submitted-messages";
import { messageOption } from "@/lib/turn-replacement";
import { flushSync } from "react-dom";
import type { Dispatch, SetStateAction } from "react";
import type { useComposerState } from "@/lib/use-composer-state";
import type { useConversationSession } from "@/lib/use-conversation-session";
import type { useTurnReplacementView } from "@/lib/use-turn-replacement-view";

type Inputs = {
  composer: ReturnType<typeof useComposerState>;
  session: ReturnType<typeof useConversationSession>;
  replacement: ReturnType<typeof useTurnReplacementView>;
  editDraft: (value: string) => void;
  setMessageEdits: Dispatch<SetStateAction<Record<string, string>>>;
  setSlashNotice: Dispatch<SetStateAction<string>>;
};

export function createPromptEditing({
  composer,
  session,
  replacement,
  editDraft,
  setMessageEdits,
  setSlashNotice,
}: Inputs) {
  const { composerRef } = composer;
  const { selected } = session;
  const { editable, replacementOptions, turnEntries } = replacement;
  /** Puts an earlier message (or the draft) in the box with the caret at its start or end, as the history keys do. */
  function writePrompt(value: string, caret: "start" | "end") {
    flushSync(() => editDraft(value));
    const at = caret === "end" ? value.length : 0;
    composerRef.current?.setSelectionRange(at, at);
  }
  /** Esc Esc in an empty box opens the newest message you sent for editing, as in Claude; one that cannot be replaced says why. */
  function editLastMessage() {
    if (!editable || !selected) return;
    const last = [...turnEntries.values()].flat().findLast(entry => entry.item.type === "userMessage");
    if (!last || (last.clientPending && !last.canDraftPending)) return;
    const option = messageOption(replacementOptions.get(last.turnId), last);
    if (!option?.allowed) {
      if (option) setSlashNotice(option.reason);
      return;
    }
    const key = messageEditKey(selected.id, last);
    setMessageEdits(previous => ({ ...previous, [key]: previous[key] ?? option.prompt }));
  }
  return { writePrompt, editLastMessage };
}
