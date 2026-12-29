import { useMemo, useRef, useState } from "react";
import { QuestionCard } from "@/components/approval-card";
import { Button } from "@/components/ui/button";
import type { Entry } from "@/lib/api";
import { attachFiles, fitAttachments, type Attachment } from "@/lib/attachments";
import type { createChatSend } from "@/lib/chat-send";
import { errorText } from "@/lib/error-text.mts";
import { readQuestionDraft, saveQuestionDraft, type QuestionDraft } from "@/lib/question-drafts";
import { pendingQuestions, questionReplyMessage } from "@/lib/question-reply";
import { questionState } from "@/lib/questions";

export function usePendingQuestions(threadId: string | null, entries: Entry[]) {
  return useMemo(() => {
    if (!threadId) return null;
    const questions = pendingQuestions(entries);
    return questions.length ? { threadId, questions } : null;
  }, [threadId, entries]);
}

/** Async questions are messages, so a response uses the chat's own send path, never an approval request. */
export function AsyncQuestions({
  pending,
  busy,
  send,
}: {
  pending: ReturnType<typeof usePendingQuestions>;
  busy: boolean;
  send: ReturnType<typeof createChatSend>;
}) {
  const [drafts, setDrafts] = useState<Record<string, QuestionDraft>>({});
  const latest = useRef(drafts);
  const sending = useRef(new Set<string>());
  const threadId = pending?.threadId;
  const restored = useMemo(() => threadId ? readQuestionDraft(threadId) : null, [threadId]);
  if (!pending || !restored) return null;
  const { threadId: owner, questions } = pending;
  const collapseKey = JSON.stringify(questions.map(question => question.id));
  const draft = drafts[owner] ?? restored;
  const save = (update: (current: QuestionDraft) => QuestionDraft) => {
    // Paste and submission may finish after a switch. Always update the initiating chat's latest draft.
    const before = latest.current[owner] ?? restored;
    const next = saveQuestionDraft(owner, before, update(before));
    latest.current = { ...latest.current, [owner]: next };
    setDrafts(latest.current);
  };

  async function add(id: string, files: File[]) {
    save(current => ({ ...current, reading: current.reading + 1, error: "" }));
    const result = await attachFiles([], files);
    // Recheck the whole reply after decoding. Another paste, removal or edit may have finished first.
    save(current => {
      const existing = questions.flatMap(question => current.images[question.id] ?? []);
      const fit = fitAttachments(existing, result.added);
      const added = fit.kept.slice(existing.length);
      return {
        ...current,
        images: { ...current.images, [id]: [...(current.images[id] ?? []), ...added] },
        reading: current.reading - 1,
        error: [...result.problems, ...fit.problems].join("\n"),
      };
    });
  }

  async function submit() {
    if (busy || draft.reading || sending.current.has(owner)) return;
    const files: Attachment[] = [];
    const replies = questions.map(question => {
      const value = draft.answers[question.id];
      const state = questionState(question, value);
      const text = state.choice === "other" ? state.other.trim() : value?.[0] ?? "";
      const images = draft.images[question.id] ?? [];
      const numbers = images.map((_, index) => files.length + index + 1);
      files.push(...images);
      // One message carries all the images, so number them when answering several questions.
      const reference = questions.length > 1 ? ` ${numbers.join(", ")}` : "";
      const note = `See attached image${images.length > 1 ? "s" : ""}${reference}.`;
      const includeNote = images.length && (!text.trim() || questions.length > 1);
      return {
        questionItemId: question.id,
        question: question.question,
        answer: includeNote ? [text.trim(), note].filter(Boolean).join(" ") : text,
      };
    });
    sending.current.add(owner);
    try {
      await send({ threadId: owner, text: questionReplyMessage(replies), files }, "steer");
      save(current => {
        const images = { ...current.images }, answers = { ...current.answers };
        for (const { id } of questions) {
          if (current.answers[id] !== draft.answers[id] || current.images[id] !== draft.images[id]) continue;
          delete images[id];
          delete answers[id];
        }
        return { ...current, images, answers, error: "" };
      });
    } catch (error) {
      save(current => ({ ...current, error: errorText(error) }));
    } finally {
      sending.current.delete(owner);
    }
  }
  return (
    <div className="composer-card async-questions mb-2">
      {draft.collapsed === collapseKey ? (
        <Button size="sm" variant="ghost" onClick={() => save(current => ({ ...current, collapsed: "" }))}>
          {questions.length === 1 ? "Answer question" : `Answer ${questions.length} questions`}
        </Button>
      ) : (
        <QuestionCard
          key={owner}
          className="approval"
          busy={busy}
          error={draft.error}
          globalKeys={false}
          questions={questions}
          answers={draft.answers}
          images={{
            files: draft.images,
            reading: draft.reading > 0,
            add: (id, files) => void add(id, files),
            remove: (id, fileId) => save(current => ({
              ...current,
              images: { ...current.images, [id]: (current.images[id] ?? []).filter(file => file.id !== fileId) },
              error: "",
            })),
          }}
          onChange={(id, value) => save(current => ({ ...current, answers: { ...current.answers, [id]: value }, error: "" }))}
          onCollapse={() => save(current => ({ ...current, collapsed: collapseKey }))}
          onSubmit={() => void submit()}
        />
      )}
    </div>
  );
}
