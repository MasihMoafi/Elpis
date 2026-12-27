import { readAttachmentDraft, writeAttachmentDraft, type Attachment } from "./attachments";
import { readDraft, writeDraft } from "./drafts";

export type QuestionDraft = {
  answers: Record<string, string[]>;
  images: Record<string, Attachment[]>;
  collapsed: string;
  reading: number;
  error: string;
  saved: string;
};
const slot = (owner: string) => `question-replies-${owner}`;
const empty: QuestionDraft = { answers: {}, images: {}, collapsed: "", reading: 0, error: "", saved: "" };

function stringLists(value: unknown): value is Record<string, string[]> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.values(value).every(list => Array.isArray(list) && list.every(item => typeof item === "string"));
}

/** Only question IDs referenced by the pending card are displayed or submitted. Older questions may still be paging in. */
export function readQuestionDraft(owner: string): QuestionDraft {
  const key = slot(owner);
  const saved = readDraft(key);
  if (!saved) return empty;
  try {
    const record: unknown = JSON.parse(saved);
    if (!record || typeof record !== "object" ||
        !("answers" in record) || !stringLists(record.answers) ||
        !("files" in record) || !stringLists(record.files) ||
        !("collapsed" in record) || typeof record.collapsed !== "string") throw Error();
    const images: QuestionDraft["images"] = {};
    const draft = { ...empty, answers: record.answers, collapsed: record.collapsed, saved, images };
    try {
      const byId = new Map(readAttachmentDraft(key).map(file => [file.id, file]));
      for (const [id, ids] of Object.entries(record.files)) {
        images[id] = ids.map(fileId => {
          const file = byId.get(fileId);
          if (file?.type !== "image") throw Error();
          byId.delete(fileId);
          return file;
        });
      }
      return draft;
    } catch {
      return { ...draft, error: "Some answer images could not be restored. Check them before submitting." };
    }
  } catch {
    return { ...empty, saved, error: "Could not restore the saved answers. Check them before submitting." };
  }
}

/** Keep image bytes in the private attachment store. Editing text only writes the small list of file IDs. */
export function saveQuestionDraft(owner: string, before: QuestionDraft, next: QuestionDraft): QuestionDraft {
  if (before.answers === next.answers && before.images === next.images && before.collapsed === next.collapsed) return next;
  const key = slot(owner);
  if (readDraft(key) !== before.saved)
    return { ...next, error: "These answers changed in another window. Copy your changes before reloading." };
  const answers = Object.fromEntries(Object.entries(next.answers).filter(([, values]) => values.some(Boolean)));
  const files = Object.fromEntries(Object.entries(next.images).filter(([, list]) => list.length)
    .map(([id, list]) => [id, list.map(file => file.id)]));
  const saved = next.collapsed || Object.keys(answers).length || Object.keys(files).length
    ? JSON.stringify({ answers, files, collapsed: next.collapsed }) : "";
  const imagesSaved = before.images === next.images || writeAttachmentDraft(key, Object.values(next.images).flat());
  if (!writeDraft(key, saved, undefined, []))
    return { ...next, error: "Could not save your answers. Copy them before reloading." };
  return imagesSaved ? { ...next, saved } : { ...next, saved, error: "Could not save answer images. Keep a copy before reloading." };
}

export function forgetQuestionDrafts(owner: string) {
  writeAttachmentDraft(slot(owner), []);
  writeDraft(slot(owner), "");
}
