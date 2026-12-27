"use client";
// What he has typed but not sent: message drafts and attachments per chat (kept across reloads), answers to an agent's
// questions, and the requests on their way, so one cannot be sent twice.
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { QuestionAnswers } from "@/components/approval-card";
import type { Approval } from "./api";
import { readAttachmentDraft, writeAttachmentDraft, type Attachment } from "./attachments";
import { readDraft, readDraftMentions, writeDraft } from "./drafts";
import { usedMentions, type Mention } from "./mentions";
import { forgetQuestionDrafts } from "@/lib/question-drafts";
import { without } from "./utils";

// Inline edits and the composer can both be open. Never put one in the other's slot.
const editSlot = "elpis-draft-v1:message-edits";
type MessageEdits = Record<string, string>;
function readEdits(): MessageEdits {
  const store = window.elpisDesktop?.storage ?? window.sessionStorage;
  const parsed: unknown = JSON.parse(store.getItem(editSlot) ?? "{}");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Unreadable edits");
  for (const [key, text] of Object.entries(parsed)) {
    const identity: unknown = JSON.parse(key);
    if (!Array.isArray(identity) || identity.length !== 3 || !identity.every(part => typeof part === "string")
      || typeof text !== "string") throw new Error("Invalid edit");
  }
  return parsed as MessageEdits;
}

function useMessageEdits(onError: (message: string) => void) {
  const [edits, setEdits] = useState<MessageEdits>(() => {
    if (typeof window === "undefined") return {};
    try { return readEdits(); } catch { return {}; }
  });
  const previous = useRef(edits);
  useLayoutEffect(() => {
    if (previous.current === edits) return;
    try {
      const store = window.elpisDesktop?.storage ?? window.sessionStorage;
      const saved = readEdits(), before = previous.current;
      // Merge only this window's changes. Keep another window's newer text on conflict.
      for (const key of new Set([...Object.keys(before), ...Object.keys(edits)])) {
        const value = edits[key];
        if (value === before[key] || value === saved[key]) continue;
        if (saved[key] !== before[key]) {
          onError("This message changed in another window. Copy your edit before reloading.");
          continue;
        }
        if (value === undefined) delete saved[key];
        else saved[key] = value;
      }
      if (Object.keys(saved).length) store.setItem(editSlot, JSON.stringify(saved));
      else store.removeItem(editSlot);
      previous.current = edits;
    } catch {
      onError("Could not save your message edit. Copy it before reloading.");
    }
  }, [edits, onError]);
  return [edits, setEdits] as const;
}

type Recovery = { key: string; uncertain: boolean };
const recoveryIndex = (id: string) => `recovery-list-${id}`;
const recoverySlot = (key: string) => `unsent-${key}`;
function readRecoveries(id: string): Recovery[] {
  try {
    const list: unknown = JSON.parse(readDraft(recoveryIndex(id)) || "[]");
    return Array.isArray(list) ? list.filter(item => item && typeof item.key === "string" &&
      /^[a-zA-Z0-9_-]{1,100}$/.test(item.key) && typeof item.uncertain === "boolean") : [];
  } catch { return []; }
}

/** Message text and attachments per chat (or new-chat key), read once from the store and written through. */
export function useDraftStore(onError: (message: string) => void) {
  const [messageEdits, setMessageEdits] = useMessageEdits(onError);
  // Only edits restored at startup have lost the temporary submission that owned them.
  // Never bind these to an older message on text equality.
  const [unbound] = useState(() => Object.keys(messageEdits).filter(key => JSON.parse(key)[1] === ""));
  const drafts = useRef<Record<string, string>>({});
  const mentions = useRef<Record<string, Mention[]>>({});
  const attachmentDrafts = useRef<Record<string, Attachment[]>>({});
  const savedDraft = useCallback((id: string) => drafts.current[id] ?? readDraft(id), []);
  const savedMentions = useCallback((id: string) => mentions.current[id] ?? (mentions.current[id] = readDraftMentions(id)), []);
  const saveDraft = useCallback((id: string, value: string, picked?: Mention[]) => {
    drafts.current[id] = value;
    mentions.current[id] = usedMentions(value, picked ?? savedMentions(id));
    const saved = writeDraft(id, value, undefined, mentions.current[id]);
    if (!saved) onError("Draft recovery is unavailable. Your text is kept in this window; copy it before reloading.");
    return saved;
  }, []);
  const savedAttachments = useCallback(
    (id: string) => attachmentDrafts.current[id] ?? (attachmentDrafts.current[id] = readAttachmentDraft(id)),
    [],
  );
  const saveAttachments = useCallback((id: string, value: Attachment[]) => {
    attachmentDrafts.current[id] = value;
    const saved = writeAttachmentDraft(id, value);
    if (!saved) onError("Attachment recovery is unavailable. Your files are kept in this window; save them before reloading.");
    return saved;
  }, []);
  /** Attachments already read for a key, without reading the store. */
  const heldAttachments = (id: string) => attachmentDrafts.current[id];
  // Keep the index small. Each submission uses the regular text, mention and file codecs.
  const indexes = useRef(new Map<string, Recovery[]>());
  const [, refresh] = useState(0);
  const recoveries = useCallback((scope: string) => {
    if (!indexes.current.has(scope)) indexes.current.set(scope, readRecoveries(scope));
    return indexes.current.get(scope)!;
  }, []);
  const updateIndex = useCallback((scope: string, rows: Recovery[]) => {
    indexes.current.set(scope, rows);
    refresh(value => value + 1);
    return saveDraft(recoveryIndex(scope), rows.length ? JSON.stringify(rows) : "", []);
  }, [saveDraft]);
  const keepRecovery = useCallback((
    scope: string, key: string, text: string, files: Attachment[], picked: Mention[], uncertain: boolean,
  ) => {
    const slot = recoverySlot(key);
    const textSaved = saveDraft(slot, text, picked);
    const filesSaved = saveAttachments(slot, files);
    const rows = recoveries(scope).filter(row => row.key !== key);
    return updateIndex(scope, [...rows, { key, uncertain }]) && textSaved && filesSaved;
  }, [recoveries, saveAttachments, saveDraft, updateIndex]);
  const removeRecovery = useCallback((scope: string, key?: string) => {
    if (key) {
      const current = recoveries(scope);
      if (!current.some(row => row.key === key)) return;
      if (!updateIndex(scope, current.filter(row => row.key !== key))) return;
    }
    const slot = key ? recoverySlot(key) : `recovery-${scope}`;
    saveDraft(slot, "");
    saveAttachments(slot, []);
    if (!key) refresh(value => value + 1);
  }, [recoveries, saveAttachments, saveDraft, updateIndex]);
  const recoveryRows = (scope: string) => {
    const legacy = `recovery-${scope}`;
    const rows: { key?: string; slot: string; uncertain: boolean; edit?: string }[] =
      recoveries(scope).map(row => ({ ...row, slot: recoverySlot(row.key) }));
    if (savedDraft(legacy) || heldAttachments(legacy)?.length) rows.unshift({ slot: legacy, uncertain: false });
    for (const slot of unbound) {
      const edit = messageEdits[slot];
      if (edit && JSON.parse(slot)[0] === scope) rows.push({ slot, edit, uncertain: false });
    }
    return rows;
  };
  const forget = useCallback((ids: Iterable<string>) => {
    for (const id of ids) {
      forgetQuestionDrafts(id);
      const slots = recoveries(id).map(row => recoverySlot(row.key));
      indexes.current.delete(id);
      for (const key of [id, `recovery-${id}`, recoveryIndex(id), ...slots]) {
        delete drafts.current[key];
        delete mentions.current[key];
        writeDraft(key, "");
        delete attachmentDrafts.current[key];
        writeAttachmentDraft(key, []);
      }
    }
  }, [recoveries]);
  return {
    savedDraft, saveDraft, savedMentions, savedAttachments, saveAttachments, heldAttachments, forget,
    keepRecovery, removeRecovery, recoveryRows, messageEdits, setMessageEdits,
  };
}

/** Each request key goes out once at a time; `pending[key]` is true while it does. */
export function useSubmitOnce() {
  const submitting = useRef(new Set<string>());
  const [pending, setPending] = useState<Record<string, boolean>>({});
  async function submit<T>(key: string, send: () => Promise<T>): Promise<T> {
    if (submitting.current.has(key)) throw new Error("This request is already being sent.");
    submitting.current.add(key);
    setPending(previous => ({ ...previous, [key]: true }));
    try {
      return await send();
    } finally {
      submitting.current.delete(key);
      setPending(previous => without(previous, key));
    }
  }
  return { pending, submit };
}

/** One approval card's identity: the same request id can come from two chats. */
export const approvalDraftKey = (approval: Approval) => JSON.stringify([approval.ownerThreadId, approval.id]);

/** The answers picked on each approval card before it is sent. */
export function useApprovalDrafts() {
  const [drafts, setDrafts] = useState<Record<string, { id: string; answers: QuestionAnswers }>>({});
  const answersFor = (approval: Approval) => drafts[approvalDraftKey(approval)]?.answers ?? {};
  const draftAnswer = (approval: Approval, id: string, value: string[]) => {
    const key = approvalDraftKey(approval);
    setDrafts(previous => ({
      ...previous,
      [key]: { id: approval.id, answers: { ...previous[key]?.answers, [id]: value } },
    }));
  };
  /** A request answered or withdrawn: its drafts go, in every chat. */
  const clearApprovalDraft = useCallback(
    (id: string) =>
      setDrafts(previous => {
        const keys = Object.keys(previous).filter(key => previous[key]?.id === id);
        if (!keys.length) return previous;
        const next = { ...previous };
        for (const key of keys) delete next[key];
        return next;
      }),
    [],
  );
  return { answersFor, draftAnswer, clearApprovalDraft };
}
