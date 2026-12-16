import { useMemo, useState } from "react";
import { QuestionCard, type QuestionAnswers } from "@/components/approval-card";
import { Button } from "@/components/ui/button";
import type { Entry } from "@/lib/api";
import { attachFiles, fitAttachments, type Attachment } from "@/lib/attachments";
import type { createChatSend } from "@/lib/chat-send";
import { errorText } from "@/lib/error-text.mts";
import { pendingQuestions, questionReplyMessage } from "@/lib/question-reply";
import { questionState } from "@/lib/questions";

type Draft = {
  answers: QuestionAnswers;
  images: Record<string, Attachment[]>;
  reading: number;
  collapsed: string;
  error: string;
};
const empty: Draft = { answers: {}, images: {}, reading: 0, collapsed: "", error: "" };

/** Async questions are messages, so a response uses the chat's own send path, never an approval request. */
export function AsyncQuestions({
  entries,
  threadId,
  busy,
  send,
}: {
  entries: Entry[];
  threadId: string | null;
  busy: boolean;
  send: ReturnType<typeof createChatSend>;
}) {
  const questions = useMemo(() => pendingQuestions(entries), [entries]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  if (!threadId || !questions.length) return null;
  const owner = threadId;
  const key = JSON.stringify(questions.map(question => question.id));
  const draft = drafts[owner] ?? empty;
  const save = (update: (current: Draft) => Draft) =>
    setDrafts(previous => ({ ...previous, [owner]: update(previous[owner] ?? empty) }));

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
    if (busy || draft.reading) return;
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
    try {
      await send({ threadId: owner, text: questionReplyMessage(replies), files }, "steer");
      save(current => {
        const images = { ...current.images }, answers = { ...current.answers };
        for (const { id } of questions) {
          delete images[id];
          delete answers[id];
        }
        return { ...current, images, answers, error: "" };
      });
    } catch (error) {
      save(current => ({ ...current, error: errorText(error) }));
    }
  }
  return (
    <div className="async-questions mx-auto mb-2 w-full max-w-[var(--transcript-width,740px)]">
      {draft.collapsed === key ? (
        <Button size="sm" variant="ghost" onClick={() => save(current => ({ ...current, collapsed: "" }))}>
          {questions.length === 1 ? "Answer question" : `Answer ${questions.length} questions`}
        </Button>
      ) : (
        <QuestionCard
          key={JSON.stringify([owner, key])}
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
          onCollapse={() => save(current => ({ ...current, collapsed: key }))}
          onSubmit={() => void submit()}
        />
      )}
    </div>
  );
}
