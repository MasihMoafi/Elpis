import type { Entry, Item } from "./api";
import type { Question } from "./questions";

export type QuestionReply = { questionItemId: string; question: string; answer: string };

/** Match the engine's complete async-answer envelope, never tags quoted inside an ordinary message. */
export function questionReplies(text: string): QuestionReply[] | null {
  const match = /^<send_user_message_question_reply>([\s\S]*)<\/send_user_message_question_reply>$/.exec(text.trim());
  if (match?.[1] === undefined) return null;
  try {
    const value: unknown = JSON.parse(match[1]);
    const replies: unknown[] = Array.isArray(value) ? value : [value];
    const valid = (reply: unknown): reply is QuestionReply => {
      if (!reply || typeof reply !== "object" || Array.isArray(reply)) return false;
      const fields = reply as Record<string, unknown>;
      return (
        typeof fields.questionItemId === "string" &&
        typeof fields.question === "string" &&
        typeof fields.answer === "string"
      );
    };
    return replies.length && replies.every(valid) ? replies : null;
  } catch {
    return null;
  }
}

/** Plain text for copying and editing; storage and agent input keep the original envelope. */
export function questionReplyText(replies: QuestionReply[]): string {
  return replies.map(({ question, answer }) => `${question}\n${answer}`).join("\n\n");
}

type AsyncQuestion = { title: string; options?: string[] | null };

export function isAsyncQuestion(item: Item): item is Item & { questions: AsyncQuestion[] } {
  return item.type === "agentMessage" && item.delivery === "async" &&
    Array.isArray(item.questions) && item.questions.length > 0 &&
    item.questions.every((question: unknown) =>
      !!question && typeof question === "object" && "title" in question &&
      typeof question.title === "string" && !!question.title.trim() &&
      (!("options" in question) || question.options == null ||
        (Array.isArray(question.options) && question.options.every(label => typeof label === "string" && !!label.trim()))));
}

/** A normal follow-up moves on. A structured answer resolves only its own question, even on replay. */
export function pendingQuestions(entries: Entry[]): (Question & { source: Item })[] {
  const answered = new Set<string>();
  const messages = new Map<string, { turnId: string; source: Item & { questions: AsyncQuestion[] } }>();
  for (let at = entries.length - 1; at >= 0; at--) {
    const { turnId, item } = entries[at]!;
    if (item.type === "userMessage") {
      const text = item.content?.filter(part => part.type === "text").map(part => part.text).join("\n") ?? "";
      const replies = questionReplies(text);
      if (!replies) {
        // A delayed completion from before this request can arrive at the end of the live feed.
        for (const [id, message] of messages) {
          if (message.turnId !== turnId && entries.some((row, i) => i < at && row.turnId === message.turnId))
            messages.delete(id);
        }
        break;
      }
      for (const reply of replies) answered.add(reply.questionItemId);
    } else if (isAsyncQuestion(item)) {
      messages.set(item.id, { turnId, source: item });
    }
  }
  return [...messages].reverse().flatMap(([messageId, { source }]) =>
    source.questions.flatMap(({ title, options }, index) => {
      const id = JSON.stringify(["request_user_input_async", messageId, index]);
      if (answered.has(id) || answered.has(messageId)) return [];
      return [{ id, source, header: title, question: title, isOther: true, options: options?.map(label => ({ label })) ?? null }];
    }),
  );
}

export function questionReplyMessage(replies: QuestionReply[]): string {
  return `<send_user_message_question_reply>\n${JSON.stringify(replies)}\n</send_user_message_question_reply>`;
}
