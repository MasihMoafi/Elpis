import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { errorText } from "@/lib/error-text.mts";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { MatildaMiniChat, useMatildaMiniChat } from "@/components/matilda-mini-chat";
import { LoveSpotIcon } from "@/components/elpis-icons";

function FirstConversation() {
  const chat = useMatildaMiniChat(true);
  return <MatildaMiniChat chat={chat} />;
}

export function LoveSpotChatButton({ openById }: { openById: (id: string) => Promise<void> }) {
  const request = useRef<AbortController | null>(null);
  const [first, setFirst] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => request.current?.abort(), []);
  async function open() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError("");
    try {
      const current = await api<{ threadId?: string | null }>("/love-spot/companion?page=global", undefined, controller.signal);
      if (controller.signal.aborted) return;
      if (current.threadId) await openById(current.threadId);
      else setFirst(true);
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorText(cause, "Could not open Love Spot chat. Try again."));
    } finally {
      request.current = null;
    }
  }
  return (
    <Popover open={first || !!error} onOpenChange={value => {
      if (value) void open();
      else { setFirst(false); setError(""); }
    }}>
      <PopoverTrigger render={<Button type="button" className="order-2 shrink-0" variant="outline" size="sm" />}
        aria-label="Love Spot chat" title="Love Spot chat">
        <LoveSpotIcon size={16} aria-hidden="true" />Chat
      </PopoverTrigger>
      <PopoverContent className={first ? "love-first-chat" : "p-3"}>
        {error ? <span role="alert">{error}</span> : first && <FirstConversation />}
      </PopoverContent>
    </Popover>
  );
}
