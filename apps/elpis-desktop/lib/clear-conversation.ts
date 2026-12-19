import type { Dispatch, RefObject, SetStateAction } from "react";
import type { PermissionMode } from "@/components/composer-controls";
import { api, type Thread } from "@/lib/api";
import type { createChatNavigation } from "@/lib/chat-navigation";
import type { createConversationSettings } from "@/lib/conversation-settings";
import { errorText } from "@/lib/error-text.mts";
import { savedPersona } from "@/lib/matilda";
import type { useComposerState } from "@/lib/use-composer-state";
import type { useConversationList } from "@/lib/use-conversation-list";
import type { useLoveChatCharacters } from "@/lib/use-love-chat-characters";
import type { useOpenConversation } from "@/lib/use-open-conversation";
import type { useProjectState } from "@/lib/use-project-state";
import type { useRuntimeState } from "@/lib/use-runtime-state";

export async function freshLoveSpotChat(input: {
  threadId: string;
  model?: string;
  provider?: string;
  cwd?: string;
  permissions?: PermissionMode;
  persona: string;
}) {
  const result = await api<{ thread: Thread; permissions?: PermissionMode | null }>("/love-spot/talk/new", input);
  if (!result.thread?.id || typeof result.thread.id !== "string" || result.thread.id === input.threadId)
    throw new Error("Matilda could not start a fresh chat.");
  return result;
}

type Inputs = {
  composer: ReturnType<typeof useComposerState>;
  conversations: ReturnType<typeof useConversationList>;
  projectState: ReturnType<typeof useProjectState>;
  runtime: ReturnType<typeof useRuntimeState>;
  speakerFor: ReturnType<typeof useLoveChatCharacters>;
  selectedRef: RefObject<Thread | null>;
  request: RefObject<number>;
  setError: Dispatch<SetStateAction<string>>;
  threadModes: Record<string, PermissionMode>;
  permissionMode: PermissionMode;
  openNewChat: ReturnType<typeof createChatNavigation>["openNewChat"];
  loadThread: ReturnType<typeof useOpenConversation>["loadThread"];
  noteStartedMode: ReturnType<typeof createConversationSettings>["noteStartedMode"];
};

export function createClearConversation({
  composer,
  conversations,
  projectState,
  runtime,
  speakerFor,
  selectedRef,
  request,
  setError,
  threadModes,
  permissionMode,
  openNewChat,
  loadThread,
  noteStartedMode,
}: Inputs) {
  const { composerRef } = composer;
  const { settingsOf, upsertThread } = conversations;
  const { setProjectId, projectChatsRef, projectId, setCwd, cwd } = projectState;
  const { activeTurns } = runtime;
  return async () => {
    const previous = selectedRef.current;
    if (previous && speakerFor(previous).kind !== "agent") {
      if (activeTurns[previous.id]) {
        setError("Love Spot is already replying. Wait for this turn.");
        return;
      }
      const originalRequest = request.current;
      const settings = { ...previous, ...settingsOf.current[previous.id] };
      try {
        const result = await freshLoveSpotChat({
          threadId: previous.id,
          ...(settings.model ? { model: settings.model } : {}),
          ...(settings.modelProvider ? { provider: settings.modelProvider } : {}),
          ...(previous.cwd ? { cwd: previous.cwd } : {}),
          permissions: threadModes[previous.id] ?? permissionMode,
          persona: savedPersona(),
        });
        upsertThread(result.thread);
        noteStartedMode(result.thread.id, result.permissions ?? threadModes[previous.id] ?? permissionMode);
        setProjectId(projectChatsRef.current[previous.id] ?? projectId);
        setCwd(result.thread.cwd ?? previous.cwd ?? cwd);
        if (request.current === originalRequest) {
          await loadThread(result.thread);
          requestAnimationFrame(() => composerRef.current?.focus());
        }
      } catch (cause) {
        setError(errorText(cause));
      }
      return;
    }
    if (previous) {
      setCwd(previous.cwd || cwd);
      setProjectId(projectChatsRef.current[previous.id] ?? projectId);
    }
    openNewChat(`clear-${crypto.randomUUID()}`);
  };
}
