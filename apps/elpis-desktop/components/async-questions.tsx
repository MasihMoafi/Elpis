import { useMemo, useState } from "react";
import { QuestionCard, type QuestionAnswers } from "@/components/approval-card";
import { Button } from "@/components/ui/button";
import type { Entry } from "@/lib/api";
import type { createChatSend } from "@/lib/chat-send";
import { pendingQuestions, questionReplyMessage } from "@/lib/question-reply";
import { questionState } from "@/lib/questions";

type Draft = { answers: QuestionAnswers; collapsed?: string };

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
  const key = JSON.stringify(questions.map(question => question.id));
  const draft = drafts[threadId];
  const answers: QuestionAnswers = {};
  for (const { id } of questions) {
    const value = draft?.answers[id];
    if (value) answers[id] = value;
  }
  const save = (next: Draft) => setDrafts(previous => ({ ...previous, [threadId]: next }));
  function submit() {
    const replies = questions.map(question => {
      const value = answers[question.id];
      const state = questionState(question, value);
      return {
        questionItemId: question.id,
        question: question.question,
        answer: state.choice === "other" ? state.other.trim() : value?.[0] ?? "",
      };
    });
    void send(questionReplyMessage(replies), "steer");
  }
  return (
    <div className="async-questions mx-auto max-h-[35vh] w-full max-w-[var(--transcript-width,740px)] overflow-y-auto">
      {draft?.collapsed === key ? (
        <Button size="sm" variant="ghost" onClick={() => save({ answers })}>
          {questions.length === 1 ? "Answer question" : `Answer ${questions.length} questions`}
        </Button>
      ) : (
        <QuestionCard
          key={JSON.stringify([threadId, key])}
          className="approval"
          busy={busy}
          error=""
          globalKeys={false}
          questions={questions}
          answers={answers}
          onChange={(id, value) => save({ answers: { ...answers, [id]: value } })}
          onCollapse={() => save({ answers, collapsed: key })}
          onSubmit={submit}
        />
      )}
    </div>
  );
}
