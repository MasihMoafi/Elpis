import type { Entry, Item, PendingImages } from "./api";
import type { Attachment } from "./attachments";
import { isPortraitInstruction } from "../bridge/matilda-face.cts";
import { loveSpotContextIndices } from "./love-spot-context.mts";

/** Renderer-only identity, kept across the bridge's acknowledgement and recorded user item. */
export type SubmittedMessage = {
  key: string;
  scope: string;
  content: NonNullable<Item["content"]>;
  previousKeys: string[];
  turnId?: string;
  newTurn: boolean;
  accepted?: boolean;
  // Hide only the old branch while an inline edit is in flight. Its entries remain intact for refusal.
  replaces?: ReadonlySet<string>;
  failed?: boolean;
  pendingImages?: PendingImages | undefined;
  recorded?: string | undefined;
};
export const entryKey = (entry: Entry) => JSON.stringify([entry.turnId, entry.item.id]);
// A local draft must follow its submission even when both the turn and message IDs change.
export const pendingEditKey = (thread: string, key: string) => JSON.stringify([thread, "", key]);
export const messageEditKey = (thread: string, entry: Entry) =>
  entry.clientPending && entry.clientKey
    ? pendingEditKey(thread, entry.clientKey)
    : JSON.stringify([thread, entry.turnId, entry.item.id]);

export function submittedContent(text: string, files: Attachment[]): NonNullable<Item["content"]> {
  return [
    ...(text.trim() ? [{ type: "text", text }] : []),
    ...files.map(file => {
      if (file.type === "image") return { type: "image", name: file.name, url: file.dataUrl };
      const contents = `File: ${file.name}\n${file.text}`;
      return {
        type: "text",
        text: contents,
        text_elements: [
          {
            byteRange: { start: 0, end: new TextEncoder().encode(contents).length },
            placeholder: `Attachment: ${file.name}`,
          },
        ],
      };
    }),
  ];
}
// The bridge adds this exact internal note after submission. It is guidance, not another user message.
function textParts(content: Item["content"]) {
  const context = content && loveSpotContextIndices(content);
  return JSON.stringify(content?.filter((part, index) =>
    part.type === "text" && !context?.has(index) && !isPortraitInstruction(part)).map(part => part.text) ?? []);
}
// The bridge forwards the already resized image unchanged. A saved localImage
// has no comparable bytes, so it can only be matched by position and count.
const imageSources = (content: Item["content"]) =>
  (content ?? [])
    .filter(part => part.type === "image" || part.type === "localImage")
    .map(part => "url" in part && typeof part.url === "string" && part.url.startsWith("data:image/") ? part.url : undefined);
function sameImages(recorded: Item["content"], submitted: Item["content"]) {
  const actual = imageSources(recorded), expected = imageSources(submitted);
  return actual.length === expected.length &&
    actual.every((url, index) => !url || !expected[index] || url === expected[index]);
}
/** A page fetched backwards predates all waiting submissions, even if its text is identical. */
export function excludeEarlierPrompts(submissions: SubmittedMessage[], scope: string, page: Entry[]) {
  const keys = page.filter(entry => entry.item.type === "userMessage").map(entryKey);
  if (!keys.length || !submissions.some(sent => sent.scope === scope && !sent.recorded)) return submissions;
  return submissions.map(sent => sent.scope === scope && !sent.recorded
    ? { ...sent, previousKeys: [...keys, ...sent.previousKeys] } : sent);
}

function matchingEntry(entries: Entry[], sent: SubmittedMessage, used: Set<string>) {
  // A paste still being read has not reached the server. Its caption alone must
  // never claim another message. A failed send, however, may already be recorded.
  const preview = sent.pendingImages;
  if (preview?.state === "preparing" || (preview?.state === "failed" && preview.files.length)) return;
  return entries.find(
    entry =>
      entry.item.type === "userMessage" &&
      !used.has(entryKey(entry)) &&
      (!sent.turnId || sent.turnId === entry.turnId) &&
      (sent.recorded
        ? entryKey(entry) === sent.recorded
        : !sent.previousKeys.includes(entryKey(entry)) &&
          textParts(entry.item.content) === textParts(sent.content) &&
          sameImages(entry.item.content, sent.content)),
  );
}

/** Once observed, a recorded item can later disappear through rewind or compaction without reviving its optimistic copy. */
export function rememberSubmittedMessages(
  entries: Entry[],
  submissions: SubmittedMessage[],
  scope: string,
): SubmittedMessage[] {
  let changed = false;
  const used = new Set<string>();
  const next = submissions.map(sent => {
    if (sent.scope !== scope) return sent;
    const found = matchingEntry(entries, sent, used);
    if (!found) return sent;
    const recorded = entryKey(found);
    used.add(recorded);
    if (sent.recorded === recorded) return sent;
    changed = true;
    return {
      ...sent,
      recorded,
      pendingImages: undefined,
      turnId: found.turnId,
      previousKeys: sent.newTurn ? [] : sent.previousKeys.slice(-1),
    };
  });
  return changed ? next : submissions;
}

/** Overlay only this chat's submissions. Old identical prompts cannot consume a fresh submission. */
export function withSubmittedMessages(entries: Entry[], submissions: SubmittedMessage[], scope: string): Entry[] {
  let result = entries;
  const used = new Set<string>(),
    earlier = new Set<string>();
  for (const sent of submissions) {
    if (sent.scope !== scope) continue;
    const found = matchingEntry(entries, sent, used);
    const replaced = sent.replaces;
    if (replaced?.size && !sent.failed && (!sent.recorded || found))
      result = result.filter(entry => !replaced.has(entry.turnId));
    earlier.add(sent.key);
    if (found && sent.newTurn) {
      used.add(entryKey(found));
      result = result.map(entry =>
        entryKey(entry) === entryKey(found)
          ? { ...entry, clientKey: sent.key, ...(sent.newTurn ? { clientTurnKey: sent.key } : {}) }
          : sent.newTurn && entry.turnId === found.turnId
            ? { ...entry, clientTurnKey: sent.key }
            : entry,
      );
    } else if (found || (!sent.recorded && (!sent.failed || sent.pendingImages?.state === "failed"))) {
      let pending: Entry;
      if (found) {
        const key = entryKey(found);
        used.add(key);
        pending = { ...(result.find(entry => entryKey(entry) === key) ?? found), clientKey: sent.key };
        result = result.filter(entry => entryKey(entry) !== key);
      } else
        pending = {
          turnId: sent.turnId ?? sent.key,
          clientKey: sent.key,
          ...(sent.newTurn ? { clientTurnKey: sent.key } : {}),
          clientPending: true,
          canDraftPending: !sent.replaces && !sent.failed && !sent.pendingImages,
          ...(sent.pendingImages ? { pendingImages: sent.pendingImages } : {}),
          item: { id: sent.key, type: "userMessage", content: sent.content },
        };
      // A new turn opens with its message; a message sent into a running turn sits right below what was shown when it
      // was sent, including the messages sent before it (R2, R4), so what the agent writes afterwards follows it.
      const seen = new Set(sent.previousKeys);
      const firstWork = sent.turnId && sent.newTurn ? result.findIndex(entry => entry.turnId === sent.turnId) : -1;
      const afterShown = result.reduce(
        (last, entry, index) =>
          seen.has(entryKey(entry)) ||
          (entry.clientKey !== undefined && entry.clientKey !== sent.key && earlier.has(entry.clientKey))
            ? index + 1
            : last,
        0,
      );
      const at = firstWork >= 0 ? firstWork : sent.newTurn ? result.length : afterShown;
      result = [...result.slice(0, at), pending, ...result.slice(at)];
      if (sent.newTurn && sent.turnId)
        result = result.map(entry => (entry.turnId === sent.turnId ? { ...entry, clientTurnKey: sent.key } : entry));
    }
  }
  return result;
}
