import { ElpisMarkIcon } from "@/components/elpis-icons";
import { agentParentId } from "@/lib/agent-runs.mts";
import { agentState } from "@/lib/agents";
import { api, type Thread } from "@/lib/api";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { errorText } from "@/lib/error-text.mts";

/**
 * The band at the top of the Elpis chat: its name and, in one line, what his chats are doing. It marks the chat as the
 * assistant's own place (11 Nov, Masih: "a different more attractive look ... so it's different from the rest") with
 * something he would otherwise ask for.
 */
export function ElpisBand({ threads, threadId, previousId, onOpen, onError }: {
  threads: Thread[];
  threadId: string;
  previousId?: string | undefined;
  onOpen: (thread: Thread) => Promise<void>;
  onError: (message: string) => void;
}) {
  const [clearing, setClearing] = useState(false);
  async function clear() {
    setClearing(true);
    try {
      const result = await api<{ thread: Thread }>("/mother-agent/clear", { threadId });
      await onOpen(result.thread);
    } catch (error) {
      onError(errorText(error));
    } finally {
      setClearing(false);
    }
  }
  // His own chats: not the Elpis chat, and not the agents a chat started.
  const chats = threads.filter(thread => !thread.motherAgent && !agentParentId(thread));
  const count = (state: ReturnType<typeof agentState>) => chats.filter(thread => agentState(thread) === state).length;
  const waiting = count("waiting"),
    working = count("working");
  const line = [
    waiting ? `${waiting} ${waiting === 1 ? "needs" : "need"} you` : "",
    `${working} working`,
    `${chats.length} ${chats.length === 1 ? "chat" : "chats"}`,
  ].filter(Boolean);
  return (
    <div className="elpis-band flex-wrap">
      <div className="mr-auto flex items-center gap-2" role="status" aria-label="Your chats">
        <ElpisMarkIcon size={16} />
        <strong>Elpis</strong>
        <span>{line.join(" · ")}</span>
      </div>
      {previousId && (
        <Button variant="ghost" size="sm" onClick={() => void onOpen({ id: previousId })}>Previous chat</Button>
      )}
      <Button variant="ghost" size="sm" onClick={() => void clear()} disabled={clearing}
        title="Start fresh and keep this conversation in Elpis history">
        {clearing ? "Clearing…" : "Clear chat"}
      </Button>
    </div>
  );
}
