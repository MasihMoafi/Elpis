type ReplacementEntry = { turnId: string; item: unknown };
type InputPart = Record<string, unknown>;
/** `prompt` is the typed text of the selected message; `kept` is everything else it carried (files, images,
 * quoted replies, mentions), resent unchanged after the edited text. `messageId` is the message that offers Edit. */
type ReplacementEligibility =
  { allowed: true; prompt: string; kept: InputPart[]; messageId: string; partial?: true } | { allowed: false; reason: string };

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const elementsOf = (part: InputPart) =>
  [part.textElements, part.text_elements].filter(elements => elements !== undefined);

/** An ordinary edit starts over from the first prompt. A delivered follow-up has its own cut point. */
export type RewindTarget = { turnId: string; beforeUserMessageId?: string; prompt: string };
export function replacementEligibility(
  entries: readonly ReplacementEntry[],
  turnId: string,
  { historyComplete, beforeUserMessageId }: { historyComplete: boolean; beforeUserMessageId?: string | undefined },
): ReplacementEligibility {
  const items = entries.filter(entry => entry.turnId === turnId).map(entry => entry.item);
  if (!items.length || items.some(item => !record(item) || typeof item.type !== "string"))
    return {
      allowed: false,
      reason: "The complete input for this turn is unavailable, so it cannot be replaced here.",
    };
  const users = items.filter((item): item is Record<string, unknown> => record(item) && item.type === "userMessage");
  const selected = beforeUserMessageId === undefined ? users[0] : users.find(item => item.id === beforeUserMessageId);
  if (beforeUserMessageId !== undefined && (!selected || selected === users[0]))
    return { allowed: false, reason: "This follow-up is no longer available. Reload the conversation." };
  if (!selected)
    return {
      allowed: false,
      reason: "The original user message is unavailable, so this turn cannot be replaced here.",
    };
  const content = selected.content;
  if (
    !Array.isArray(content) ||
    !content.length ||
    !content.every(part => record(part) && typeof part.type === "string")
  )
    return { allowed: false, reason: "The original user input is unavailable, so this turn cannot be replaced here." };
  const parts = content as InputPart[];
  if (
    parts.some(
      part =>
        part.type === "text" &&
        (typeof part.text !== "string" || elementsOf(part).some(elements => !Array.isArray(elements))),
    )
  )
    return { allowed: false, reason: "The original user input is unreadable, so this turn cannot be replaced here." };
  const typed = (part: InputPart) =>
    part.type === "text" && elementsOf(part).every(elements => (elements as unknown[]).length === 0);
  const prompt = parts
      .filter(typed)
      .map(part => part.text as string)
      .join("\n"),
    kept = parts.filter(part => !typed(part));
  if (!prompt.trim() && !kept.length) return { allowed: false, reason: "This message has no text to replace." };
  const messageId = typeof selected.id === "string" ? selected.id : "";
  if (!historyComplete) {
    // At a page boundary even the first visible message can be a follow-up.
    // The bridge resolves its exact position from the recorded turn before mutating.
    if (!messageId) return { allowed: false, reason: "This message has no saved identifier. Reopen the chat." };
    return { allowed: true, prompt, kept, messageId, partial: true };
  }
  return { allowed: true, prompt, kept, messageId };
}

/** A pending prompt blocks the turn. Recorded messages each keep their own text and attachments. */
export function messageOption(option: ReplacementEligibility | undefined, entry: ReplacementEntry) {
  if (!option?.allowed || !record(entry.item) || entry.item.id === option.messageId) return option;
  return replacementEligibility([entry], entry.turnId, { historyComplete: !option.partial });
}

export function editableMessage(option: ReplacementEligibility | undefined, messageId: unknown): boolean {
  return !!option?.allowed && option.messageId === messageId;
}
/** Renderer-only key for a replacement whose acknowledgement is still in flight. */
export const replacementPendingKey = (threadId: string, turnId: string) => `replace:${threadId}:${turnId}`;
export const isReplacementPendingKey = (key: string, threadId: string) => key.startsWith(`replace:${threadId}:`);

/** One edited message's place among its versions (bridge/message-versions.mts); `previous`/`next` are their chats. */
export type MessageVersion = { turnId: string; messageId?: string; index: number; count: number; previous?: string; next?: string };
export type VersionControl = { index: number; count: number; onPrevious?: () => void; onNext?: () => void };
export function versionControl(
  versions: readonly MessageVersion[] | undefined,
  turnId: string,
  option: ReplacementEligibility | undefined,
  messageId: unknown,
  enabled: boolean,
  show: (threadId: string) => void,
): VersionControl | undefined {
  const version = versions?.find(candidate =>
    candidate.turnId === turnId &&
      (candidate.messageId ?? (option?.allowed && !option.partial ? option.messageId : undefined)) === messageId,
  );
  if (!version || version.count < 2) return undefined;
  const { previous, next } = version;
  return {
    index: version.index,
    count: version.count,
    ...(enabled && previous ? { onPrevious: () => show(previous) } : {}),
    ...(enabled && next ? { onNext: () => show(next) } : {}),
  };
}
