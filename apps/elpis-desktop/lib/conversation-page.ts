import { isAgentRun, type Thread } from "./api";

type ThreadPage = { data: Thread[]; nextCursor: string | null };

// A list read covers every new chat. Share it, including the retries while
// another window is still saving its first message.
export function discoverConversations(listed: (id: string) => boolean, refresh: () => Promise<void>) {
  const missing = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = async () => {
    for (const [id, remaining] of missing) {
      if (!remaining || listed(id)) missing.delete(id);
      else missing.set(id, remaining - 1);
    }
    if (!missing.size) {
      timer = undefined;
      return;
    }
    const current = timer;
    await refresh().catch(() => {});
    if (current === timer) timer = setTimeout(() => void check(), 1000);
  };
  return {
    track(id: string) {
      if (listed(id) || missing.has(id)) return;
      missing.set(id, 5);
      timer ??= setTimeout(() => void check(), 50);
    },
    cancel() {
      clearTimeout(timer);
      timer = undefined;
      missing.clear();
    },
  };
}

export async function loadConversationPage(
  request: (path: string) => Promise<ThreadPage>,
  cursor?: string | null,
): Promise<ThreadPage> {
  const [chats, runs] = await Promise.all([
    request(`/threads?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : "&includePinned=true"}`),
    cursor ? null : request("/threads?limit=100&includeAgentRuns=true"),
  ]);
  if (!Array.isArray(chats.data) || (runs && !Array.isArray(runs.data)))
    throw new Error("The conversation list is unreadable");
  return {
    ...chats,
    nextCursor: chats.nextCursor ?? null,
    data: [...chats.data, ...(runs?.data.filter(isAgentRun) ?? [])],
  };
}
