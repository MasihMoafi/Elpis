import type { Attachment } from "./attachments";
import type { Mention } from "./mentions";
import type { useComposerAttachments } from "./use-composer-attachments";
import type { useDraftStore } from "./use-drafts";
import type { SubmittedMessage } from "./submitted-messages";

type Read = NonNullable<ReturnType<ReturnType<typeof useComposerAttachments>["claimPendingImages"]>>;

export type ImageRetry = {
  key: string;
  scope: string;
  text: string;
  files: Attachment[];
  mentions: Mention[];
  read: Read | null;
  started: boolean;
  queuedTurn?: string;
};

export function imageFailure(
  snapshot: Omit<ImageRetry, "started">,
  error: string,
  retry: (request: ImageRetry) => Promise<void>,
  unconfirmed: boolean,
): Partial<SubmittedMessage> {
  const request = { ...snapshot, started: false };
  return {
    failed: true,
    pendingImages: {
      state: "failed",
      files: snapshot.read?.files ?? [],
      error,
      unconfirmed,
      retry: () => void retry(request),
    },
  };
}

/** A switch before decoding cancels the send. Restore its payload only to the
 * originating draft, keeping a newer draft in that chat separate. */
export function restoreImageDraft(
  scope: string,
  text: string,
  files: Attachment[],
  mentions: Mention[],
  drafts: ReturnType<typeof useDraftStore>,
  hasNewDraft: boolean,
) {
  const occupied = (key: string) => drafts.savedDraft(key) || drafts.savedAttachments(key).length;
  const target = hasNewDraft || occupied(scope) ? `recovery-${scope}` : scope;
  if (occupied(target)) return false;
  drafts.saveDraft(target, text, mentions);
  drafts.saveAttachments(target, files);
  return target;
}
