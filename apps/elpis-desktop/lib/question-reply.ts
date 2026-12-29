import type { Entry, Item } from "./api";
import { userContent } from "./user-content.ts";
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

type PendingQuestion = { id: string; source: Item; question: AsyncQuestion };
type Content = NonNullable<Item["content"]>;

// The transcript and composer share an immutable snapshot. Streaming replaces the
// array but reuses recorded content. Keep only IDs for past user messages.
const pendingBySnapshot = new WeakMap<Entry[], PendingQuestion[]>();
const answersByContent = new WeakMap<Content, readonly string[]>();
const noAnswers: readonly string[] = [];

function answerIds(content: Content | undefined, pending: boolean): readonly string[] {
  if (!content?.length) return noAnswers;
  const cached = !pending && answersByContent.get(content);
  if (cached) return cached;
  // A complete single block cannot be both an answer and a file. Avoid decoding ordinary history.
  const first = content[0];
  const text = content.length === 1 ? (first?.type === "text" ? first.text ?? "" : "") : userContent(content).text;
  const ids = questionReplies(text)?.map(reply => reply.questionItemId) ?? noAnswers;
  if (!pending) answersByContent.set(content, ids);
  return ids;
}

/** Questions stay pending across ordinary messages. Match by ID even if the answer replays first. */
function collectPending(entries: Entry[]): PendingQuestion[] {
  const answered = new Set<string>();
  const messages = new Map<string, Item & { questions: AsyncQuestion[] }>();
  let hasDraft = false;
  for (const { item, clientPending } of entries) {
    if (clientPending) hasDraft = true;
    if (item.type === "userMessage") {
      for (const id of answerIds(item.content, !!clientPending)) answered.add(id);
    } else if (isAsyncQuestion(item)) {
      messages.set(item.id, item);
    }
  }
  const questions: PendingQuestion[] = [];
  for (const [messageId, source] of messages) {
    if (answered.has(messageId)) continue;
    source.questions.forEach((question, index) => {
      const id = JSON.stringify(["request_user_input_async", messageId, index]);
      if (!answered.has(id)) questions.push({ id, source, question });
    });
  }
  if (!hasDraft) pendingBySnapshot.set(entries, questions);
  return questions;
}

export function pendingQuestions(entries: Entry[]): (Question & { source: Item })[] {
  const questions = pendingBySnapshot.get(entries) ?? collectPending(entries);
  // Callers own their cards and options. The source must retain transcript identity.
  return questions.map(({ id, source, question: { title, options } }) => ({
    id, source, header: title, question: title, isOther: true,
    options: options?.map(label => ({ label })) ?? null,
  }));
}

export function questionReplyMessage(replies: QuestionReply[]): string {
  return `<send_user_message_question_reply>\n${JSON.stringify(replies)}\n</send_user_message_question_reply>`;
}
