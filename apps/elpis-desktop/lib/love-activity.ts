export type LoveReply = { threadId: string; turnId: string };
export function boardNoticeId(element: { id: string; type?: string; isDeleted?: boolean }) {
  return !element.isDeleted && element.type === "text" && /^love-reply-notice-[a-f0-9]{32}$/.test(element.id)
    ? element.id.slice("love-reply-".length)
    : null;
}
/** A mirrored chat note and a local notice also have a portrait. Only board answers carry their originating thread. */
export function loveActivity(elements: unknown) {
  const threads: Record<string, string> = Object.create(null);
  const answers: LoveReply[] = [];
  const notices: string[] = [];
  for (const element of Array.isArray(elements) ? elements : []) {
    if (!element || element.isDeleted || typeof element.id !== "string") continue;
    const agent = element.customData?.loveAgent;
    if (typeof agent?.threadId === "string" && typeof agent.name === "string") threads[agent.threadId] = agent.name;
    const notice = boardNoticeId(element);
    if (notice) notices.push(notice);
    const threadId = element.customData?.boardAnswerThread;
    if (typeof threadId === "string" && element.type === "image" && element.id.startsWith("love-face-") && !element.customData.streaming)
      answers.push({ threadId, turnId: element.id.slice("love-face-".length) });
  }
  return { threads, answers, notices: notices.slice(-100) };
}

export function pendingLoveReplies(answers: LoveReply[], pending: Record<string, string[]>) {
  return answers.filter(({ threadId, turnId }) => Object.hasOwn(pending, threadId) && pending[threadId]?.includes(turnId));
}

export function chatOrigin(
  thread: { id: string; name?: string | null; cwd?: string | null; preview?: string | null },
  loveThreads: Readonly<Record<string, string>> = {},
): "Love Spot" | "Workflows" | undefined {
  if (
    typeof loveThreads[thread.id] === "string" ||
    /^Love Spot(?:\s*[·:]|$)/i.test(thread.name ?? "") ||
    /(?:^|\/)love-spot\/?$/i.test(thread.cwd ?? "") ||
    /(?:File:\s*Love Spot notes\.txt|Current Love Spot board notes)/i.test(thread.preview ?? "")
  )
    return "Love Spot";
  if (/^Workflows\s*[·:]/i.test(thread.name ?? "")) return "Workflows";
}

/** Non-chat surfaces must never inherit companion conversations or attachment bodies. */
export function publicChatPreview(thread: Parameters<typeof chatOrigin>[0]) {
  if (chatOrigin(thread) === "Love Spot") return "";
  const preview = thread.preview ?? "";
  if (/(?:File: |<environment_context>|<INSTRUCTIONS>|^# AGENTS\.md|^## Open tabs:)/iu.test(preview)) return "";
  return preview.trim();
}

export function originLabel(origin: string | null | undefined, name: string): string | undefined {
  return origin && origin.trim().toLowerCase() !== name.trim().toLowerCase() ? origin : undefined;
}
