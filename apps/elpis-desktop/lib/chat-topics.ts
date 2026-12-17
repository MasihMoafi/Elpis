import { publicChatPreview } from "./love-activity.ts";
import type { Thread } from "./api";

const fold = (text: string) => text.normalize("NFKC").toLowerCase();
const filler = /^(?:a|an|the|and|or|in|on|of|to|for|with|this|that|my|i|me|can|you|could|please|fix|add|update|make|check|و|در|را|این|لطفا|برای|کن)$/iu;

function topicWords(preview: string, name: string) {
  const request = preview.split("## My request for Codex:").at(-1)?.trim() ?? "";
  if (/^(?:hey|hello|hi|سلام)(?:[\s,،!.]|$)/iu.test(request)) return [];
  if (/^(?:# AGENTS\.md|## Open tabs:|<environment_context>|<INSTRUCTIONS>)/iu.test(request)) return [];
  const prose = request.slice(0, 320).replace(/\S*[/@=]\S*|`[^`]*`/gu, " ");
  const words = prose.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}_\u200c-]*/gu) ?? [];
  return words.filter(word => word.length <= 24 && fold(word) !== name && !filler.test(word));
}

/** Older generated and chosen titles share the same name field. Keep the name intact and
 * give only colliding single-word labels a display hint from their own preview. */
export function chatTopics(chats: readonly Thread[]) {
  const groups = new Map<string, Thread[]>(), topics = new Map<string, string>();
  for (const chat of chats) {
    const name = chat.name?.trim();
    if (!name || /\s/u.test(name)) continue;
    // Capitalization is part of the chosen name, including for product names.
    const key = name.normalize("NFC");
    const group = groups.get(key);
    if (group) group.push(chat);
    else groups.set(key, [chat]);
  }
  for (const [name, group] of groups) {
    if (group.length < 2) continue;
    const counts = new Map<string, number>();
    const candidates = group.map(chat => {
      const words = topicWords(publicChatPreview(chat), fold(name));
      for (const key of new Set(words.map(fold))) counts.set(key, (counts.get(key) ?? 0) + 1);
      return { chat, words };
    });
    for (const { chat, words } of candidates) {
      // Prefer words specific to this chat, even after a long shared introduction.
      const frequency = (word: string) => counts.get(fold(word)) ?? group.length;
      const rarest = Math.min(group.length, ...words.map(frequency));
      if (rarest === group.length) continue;
      const start = words.findIndex(word => frequency(word) === rarest);
      const topic = words.slice(start, start + 2).filter(word => frequency(word) === rarest).join(" ");
      topics.set(chat.id, topic.length > 28 ? words[start]! : topic);
    }
  }
  return topics;
}
