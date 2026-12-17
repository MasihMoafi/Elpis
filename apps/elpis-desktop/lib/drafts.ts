// Desktop drafts use the app's private store, independent of its loopback port.
// The optional web renderer retains the existing per-window session behavior.
import type {} from "./desktop";
import { usedMentions, type Mention } from "./mentions.ts";
const prefix = "elpis-draft-v1:";
const recordPrefix = "elpis-draft-v2:";
type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function readRecord(id: string, storage?: DraftStorage): { text: string; mentions: Mention[] } {
  try {
    const target = storage ?? window.elpisDesktop?.storage ?? window.sessionStorage;
    const text = target.getItem(prefix + id);
    let saved: string | null;
    try { saved = target.getItem(recordPrefix + id); } catch { return { text: text ?? "", mentions: [] }; }
    if (saved !== null) {
      let record: unknown;
      try { record = JSON.parse(saved); } catch { record = null; }
      if (record && typeof record === "object" && "text" in record && typeof record.text === "string") {
        if (text === null && "v1Required" in record && record.v1Required === true) return { text: "", mentions: [] };
        // v1 is the interoperable text. Bindings belong only to the exact text that was saved with them.
        if (text !== null && text !== record.text) return { text, mentions: [] };
        const values = "mentions" in record && Array.isArray(record.mentions) ? record.mentions : [];
        const mentions = values.filter((value: unknown): value is Mention => {
          if (!value || typeof value !== "object") return false;
          const item = value as Record<string, unknown>;
          return typeof item.name === "string" && !!item.name && typeof item.path === "string" && !!item.path &&
            (item.kind === undefined || item.kind === "skill") && Object.keys(item).every(key => ["name", "path", "kind"].includes(key));
        });
        return { text: record.text, mentions: usedMentions(record.text, mentions) };
      }
    }
    return { text: text ?? "", mentions: [] };
  } catch {
    return { text: "", mentions: [] };
  }
}
export const readDraft = (id: string, storage?: DraftStorage) => readRecord(id, storage).text;
export const readDraftMentions = (id: string, storage?: DraftStorage) => readRecord(id, storage).mentions;

export function writeDraft(id: string, text: string, storage?: DraftStorage, mentions?: Mention[]): boolean {
  try {
    const target = storage ?? window.elpisDesktop?.storage ?? window.sessionStorage;
    if (text && mentions?.length === 0) {
      // Ordinary keystrokes need one durable write. A previous binding must never
      // reappear when an unbound draft later has the same spelling.
      const hasBindings = target.getItem(recordPrefix + id) !== null;
      const sameText = hasBindings && target.getItem(prefix + id) === text;
      if (sameText) target.removeItem(recordPrefix + id);
      target.setItem(prefix + id, text);
      if (hasBindings && !sameText) target.removeItem(recordPrefix + id);
      return true;
    }
    if (text) {
      const existing = readDraftMentions(id, target);
      const selected = usedMentions(text, mentions ?? existing);
      // When the text stays identical, invalidate changed bindings first. If the replacement write fails, an older
      // selection with the same display name must not be silently reattached on the next launch.
      if (target.getItem(prefix + id) === text && JSON.stringify(existing) !== JSON.stringify(selected))
        target.removeItem(recordPrefix + id);
      target.setItem(prefix + id, text);
      target.setItem(recordPrefix + id, JSON.stringify({ text, mentions: selected, v1Required: true }));
    }
    else {
      target.removeItem(recordPrefix + id);
      target.removeItem(prefix + id);
    }
    return true;
  } catch {
    return false;
  }
}
