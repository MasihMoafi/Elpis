import { Button } from "@/components/ui/button";
import { WorkspaceNotices } from "@/components/workspace-notices";
import { WorkspaceRecovery } from "@/components/workspace-recovery";
import { without } from "@/lib/utils";
import { refusedOffline } from "@/lib/workspace-types";
import type { useWorkspaceNotices } from "@/lib/use-workspace-notices";
import type { useConversationSession } from "@/lib/use-conversation-session";
import type { useRuntimeState } from "@/lib/use-runtime-state";
import type { useComposerState } from "@/lib/use-composer-state";
import type { useComposerAttachments } from "@/lib/use-composer-attachments";
import type { useDraftStore } from "@/lib/use-drafts";
import type { useRewindState } from "@/lib/use-rewind-state";
import type { createMessageActions } from "@/lib/message-actions";

type Props = {
  notices: ReturnType<typeof useWorkspaceNotices>;
  session: ReturnType<typeof useConversationSession>;
  runtime: ReturnType<typeof useRuntimeState>;
  composer: ReturnType<typeof useComposerState>;
  attachments: ReturnType<typeof useComposerAttachments>;
  drafts: ReturnType<typeof useDraftStore>;
  rewind: ReturnType<typeof useRewindState>;
  loadingModels: boolean;
  activeTurn: string | undefined;
  switchRewind: ReturnType<typeof createMessageActions>["switchRewind"];
  editDraft: (value: string) => void;
};

export function WorkspaceAlertArea({
  notices,
  session,
  runtime,
  composer,
  attachments,
  drafts,
  rewind,
  loadingModels,
  activeTurn,
  switchRewind,
  editDraft,
}: Props) {
  const { error, setError } = notices;
  const { selected } = session,
    { connected, ready, connectionStatus, runtimeNotices, setRuntimeNotices } = runtime;
  const { rewindActions, rewindBusy } = rewind;
  const connection = !ready || !connected ? connectionStatus : undefined;
  const visibleError = error && !(refusedOffline(error) && !connected) ? error : undefined;
  const stopError = selected ? runtime.stopRequests[selected.id]?.error : undefined;
  const conversationError = stopError ?? (selected ? runtimeNotices[selected.id] : undefined);
  return (
    <WorkspaceNotices
      threadId={selected?.id}
      {...(connection !== undefined ? { connection } : {})}
      rewind={
        selected &&
        rewindActions[selected.id] && (
          <div className="error-banner notice rewind-notice" role="status">
            <span className="min-w-0 flex-1">Your files stay as they are.</span>
            <Button
              variant="outline"
              size="sm"
              disabled={rewindBusy || !!activeTurn}
              onClick={() =>
                void switchRewind({ action: rewindActions[selected.id]! }).catch(cause => setError(String(cause)))
              }
            >
              {rewindActions[selected.id] === "undo" ? "Undo rewind" : "Redo rewind"}
            </Button>
          </div>
        )
      }
      {...(visibleError !== undefined ? { error: visibleError } : {})}
      onDismissError={() => setError("")}
      loadingModels={loadingModels}
      {...(conversationError !== undefined ? { conversationError } : {})}
      onDismissConversationError={() => {
        if (!selected) return;
        if (stopError) runtime.dismissStopError(selected.id);
        else setRuntimeNotices(prev => without(prev, selected.id));
      }}
      recovery={
        <WorkspaceRecovery
          session={session}
          composer={composer}
          attachmentsState={attachments}
          drafts={drafts}
          editDraft={editDraft}
        />
      }
    />
  );
}
