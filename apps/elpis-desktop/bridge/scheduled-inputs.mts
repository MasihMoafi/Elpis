import { createHash } from "node:crypto";
import { ragMessage } from "./rag-command.mts";
import type { EngineItem } from "./client-thread-decorate.mts";

// Survives bridge object spreads but never crosses the JSON boundary.
export const scheduledFirstInput = Symbol("scheduled first input");

const digest = (text: string) => createHash("sha256").update(text.trim()).digest("base64url");

// The active provider preview is clipped before the first turn is saved.
const fingerprint = (prompt: string) => {
  const text = ragMessage(prompt).trim();
  return text.length > 500 ? digest(text) + "." + digest(text.slice(0, 500)) : digest(text);
};

// Keep receipts separate from the rolling list of results. An edit or deletion
// must not turn a previous automatic delivery into a human message.
export class ScheduledInputs {
  readonly #receipts = new Map<string, Map<string, string>>();
  readonly #pending = new Map<string, (() => void)[]>();

  restore(rows: unknown) {
    if (!Array.isArray(rows)) return;
    for (const row of rows)
      if (Array.isArray(row) && row.length === 3 && row.every(value => typeof value === "string" && value))
        this.#record(row[0], row[1], row[2]);
  }

  toJSON() {
    return [...this.#receipts].flatMap(([thread, turns]) => [...turns].map(([turn, hash]) => [thread, turn, hash]));
  }

  #record(thread: string, turn: string, hash: string) {
    const turns = this.#receipts.get(thread) ?? new Map<string, string>();
    if (!turns.has(turn)) turns.set(turn, hash);
    this.#receipts.set(thread, turns);
  }

  previous(thread: string, turn: string, text: string) {
    if (thread && turn && typeof text === "string") this.#record(thread, turn, fingerprint(text));
  }

  // Called inside the client’s per-chat mutation queue. The runtime can report
  // the input before turn/start returns its identity.
  async start<T extends { turn: { id: string } }>(thread: string, text: string, run: () => Promise<T>) {
    const waiting: (() => void)[] = [];
    this.#pending.set(thread, waiting);
    try {
      const result = await run();
      this.previous(thread, result.turn.id, text);
      return result;
    } finally {
      this.#pending.delete(thread);
      for (const emit of waiting) emit();
    }
  }

  defer(thread: string, emit: () => void) {
    return this.#pending.get(thread)?.push(emit);
  }

  async settled(thread: string) {
    while (this.#pending.has(thread))
      await new Promise<void>(resolve => this.defer(thread, resolve));
  }

  hidden(thread: string, turn: string, raw: unknown) {
    const hash = this.#receipts.get(thread)?.get(turn);
    if (!hash) return false;
    const item = raw as EngineItem | undefined;
    const part = item?.type === "userMessage" && item.content?.length === 1 ? item.content[0] : null;
    return !!part && typeof part !== "string" && part.type === "text" && typeof part.text === "string" &&
      digest(part.text) === hash.split(".", 1)[0];
  }

  project<T extends {
    id: string;
    preview?: string | null | undefined;
    name?: string | null | undefined;
    turns?: { id: string; items: unknown[] }[] | undefined;
  }>(thread: T): T {
    const turns = this.#receipts.get(thread.id);
    if (!turns) return thread;
    const preview = thread.preview && digest(thread.preview);
    const hidden = preview && [...turns.values()].some(hash => hash.split(".").includes(preview));
    return {
      ...thread,
      ...(hidden ? { [scheduledFirstInput]: true, preview: "", ...(thread.name === thread.preview ? { name: null } : {}) } : {}),
      ...(thread.turns ? { turns: thread.turns.map(turn => ({
        ...turn, items: turn.items.filter(item => !this.hidden(thread.id, turn.id, item)),
      })) } : {}),
    };
  }
}
