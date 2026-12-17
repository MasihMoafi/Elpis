import type { Thread } from "./api";

/** Keep saved names intact. Only Matilda's summaries can disambiguate identical single-word titles. */
export function chatTopics(chats: readonly Thread[], summaries: ReadonlyMap<string, string>) {
  const counts = new Map<string, number>();
  for (const chat of chats) {
    const name = chat.name?.trim().normalize("NFC");
    if (name && !/\s/u.test(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const topics = new Map<string, string>();
  for (const chat of chats) {
    const name = chat.name?.trim().normalize("NFC");
    const summary = summaries.get(chat.id);
    if (name && summary && summary !== name && (counts.get(name) ?? 0) > 1) topics.set(chat.id, summary);
  }
  return topics;
}
