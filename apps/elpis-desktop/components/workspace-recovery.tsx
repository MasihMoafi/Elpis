import { useEffect } from "react";
import { without } from "@/lib/utils";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/markdown-text";
import type { useConversationSession } from "@/lib/use-conversation-session";
import type { useComposerState } from "@/lib/use-composer-state";
import type { useComposerAttachments } from "@/lib/use-composer-attachments";
import type { useDraftStore } from "@/lib/use-drafts";

type Props = {
  session: ReturnType<typeof useConversationSession>;
  composer: ReturnType<typeof useComposerState>;
  attachmentsState: ReturnType<typeof useComposerAttachments>;
  drafts: ReturnType<typeof useDraftStore>;
  editDraft: (value: string) => void;
};

export function WorkspaceRecovery({ session, composer, attachmentsState, drafts }: Props) {
  const { selected, submissions } = session;
  const { pickedMentions, occupied, setShellMode, setText } = composer;
  const { attachments, attaching, setAttachments } = attachmentsState;
  const { savedDraft, savedMentions, saveDraft, savedAttachments, saveAttachments, removeRecovery } = drafts;
  // A late recorded echo resolves an uncertain image even if the request itself failed.
  useEffect(() => {
    for (const sent of submissions) if (sent.recorded) removeRecovery(sent.scope, sent.key);
  }, [submissions, removeRecovery]);
  if (!selected) return null;
  const rows = drafts.recoveryRows(selected.id).filter(row =>
    !submissions.some(sent => sent.key === row.key && (sent.pendingImages || sent.recorded)),
  );
  const busy = occupied || attachments.length > 0 || attaching || session.loading;
  return rows.map(({ key, slot, uncertain, edit }, index) => {
    const text = edit ?? savedDraft(slot);
    let files: ReturnType<typeof savedAttachments>;
    try {
      files = edit !== undefined ? [] : savedAttachments(slot);
    } catch {
      return <div key={slot} className="error-banner">Could not read the unsent files. The saved message was kept.</div>;
    }
    const restore = async () => {
      if (session.selectedRef.current?.id !== selected.id || composer.textRef.current ||
        attachmentsState.attachmentsRef.current.length || attachmentsState.readingFiles.current || session.loading) return;
      const mentions = edit !== undefined ? [] : savedMentions(slot);
      setShellMode(false);
      pickedMentions.current = new Map(mentions.map(mention => [mention.path, mention]));
      setText(text);
      setAttachments(files);
      const textSaved = saveDraft(selected.id, text, mentions);
      const filesSaved = saveAttachments(selected.id, files);
      if (!textSaved || !filesSaved) return;
      try {
        await window.elpisDesktop?.storage?.flush?.();
      } catch {
        // The desktop reports write failures. Retain the original for another attempt.
        return;
      }
      if (edit !== undefined) drafts.setMessageEdits(previous => previous[slot] === edit ? without(previous, slot) : previous);
      else removeRecovery(selected.id, key);
    };
    return (
      <div key={slot} className="error-banner notice draft-recovery">
        <Disclosure className="min-w-0 w-full" onToggle={event => {
          if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: "nearest" });
        }}>
          <DisclosureSummary>
            {edit !== undefined ? "Recover unsent edit" : "Recover unsent message"}{rows.length > 1 ? ` ${index + 1}` : ""}
          </DisclosureSummary>
          {uncertain && <p>Delivery unconfirmed. Check the conversation before sending again.</p>}
          <pre className="whitespace-pre-wrap break-words py-2 [font:inherit]" dir="auto">{text}</pre>
          {files.length > 0 && <p>Files: {files.map(part => part.name).join(", ")}</p>}
          <div className="flex flex-wrap items-center gap-2">
            {text && <CopyButton label="Copy unsent message" text={() => text} />}
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              title={busy ? "Keep or clear your current draft before restoring this message." : undefined}
              onClick={() => void restore()}
            >
              Use in composer
            </Button>
            {busy && <span className="text-muted-foreground">Your current draft is kept. Clear it to restore this message.</span>}
          </div>
        </Disclosure>
      </div>
    );
  });
}
