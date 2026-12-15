import type { useConversationSession } from "@/lib/use-conversation-session";
import type { useChatAttention } from "@/lib/use-sidebar-state";
import type { useConversationOptions } from "@/lib/use-conversation-options";

export function createSidebarAttention(
  attentionState: ReturnType<typeof useChatAttention>,
  options: ReturnType<typeof useConversationOptions>,
  setReadIntent: ReturnType<typeof useConversationSession>["setReadIntent"],
) {
  const { attention, attentionOp, markRead } = attentionState,
    { setPlanAnswered } = options;
  return function attentionFor(id: string) {
    return {
      unread: attention.unread.includes(id),
      planReady: !!attention.plans[id],
      onToggleRead: () => {
        // A late history response must not undo a newer manual choice.
        setReadIntent(intent => intent?.id === id ? null : intent);
        if (attention.unread.includes(id)) markRead(id);
        else attentionOp({ kind: "unread", id });
      },
      onComplete: () => {
        setPlanAnswered(previous => ({ ...previous, [id]: attention.plans[id]! }));
        markRead(id);
        attentionOp({ kind: "clearPlan", id, turn: attention.plans[id]! });
      },
    };
  };
}
