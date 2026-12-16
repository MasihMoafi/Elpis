import type { useComposerAttachments } from "./use-composer-attachments";
import type { useComposerState } from "./use-composer-state";
import type { useDraftStore } from "./use-drafts";

// While Clear is in flight, navigation saves the pending draft under the original chat.
// Keep the live composer in sync if either end of the move is already open.
export function moveClearedChatDraft(
  original: string,
  fresh: string,
  selectedId: string | undefined,
  drafts: ReturnType<typeof useDraftStore>,
  composer: ReturnType<typeof useComposerState>,
  attachments: ReturnType<typeof useComposerAttachments>,
) {
  const stillSelected = selectedId === original;
  const text = stillSelected ? composer.textRef.current : drafts.savedDraft(original);
  const files = stillSelected ? attachments.attachmentsRef.current : drafts.savedAttachments(original);
  const pending = attachments.pendingFileRead.current;
  if (!text && !files.length && pending?.draftKey !== original) return;
  const mentions = stillSelected ? [...composer.pickedMentions.current.values()] : drafts.savedMentions(original);
  // The destination may be open with its own image still decoding and no text yet.
  const occupied = (key: string) => pending?.draftKey === key || drafts.savedDraft(key) || drafts.savedAttachments(key).length;
  const target = occupied(fresh) ? `recovery-${fresh}` : fresh;
  if (target !== fresh && occupied(target)) return; // Leave the draft accessible through Previous chat.
  if (pending?.draftKey === original) {
    pending.draftKey = target;
    pending.chatId = fresh;
    attachments.sendAfterReading.current = null;
  }
  drafts.saveDraft(target, text, mentions);
  drafts.saveAttachments(target, files);
  drafts.saveDraft(original, "");
  drafts.saveAttachments(original, []);
  if (stillSelected) {
    composer.setText("");
    composer.pickedMentions.current.clear();
    attachments.setAttachments([]);
  } else if (selectedId === target) {
    composer.setText(text);
    composer.pickedMentions.current = new Map(mentions.map(mention => [mention.path, mention]));
    attachments.setAttachments(files);
  }
}
