import type { Entry } from "./api.ts";

type Transcript = { entries: Entry[]; held?: Entry[] | undefined; cursor: string | null; liveKeys?: ReadonlySet<string> };
const MAX_CHARS = 2 * 1024 * 1024;
const MAX_CHATS = 4;

function textSize(value: unknown, remaining: number): number {
  if (typeof value === "string") return value.length;
  if (!value || typeof value !== "object") return 0;
  let total = 0;
  for (const part of Object.values(value)) {
    total += textSize(part, remaining - total);
    if (total > remaining) break;
  }
  return total;
}

/** Recently viewed transcripts are an optional accelerator; disk history owns older or oversized chats. */
export class TranscriptCache {
  private readonly values = new Map<string, { transcript: Transcript; chars: number }>();
  private readonly maxChats: number;
  private readonly maxChars: number;
  private chars = 0;
  constructor(options?: { maxChats?: number; maxChars?: number }) {
    this.maxChats = options?.maxChats ?? MAX_CHATS;
    this.maxChars = options?.maxChars ?? MAX_CHARS;
  }
  has(id: string) {
    return this.values.has(id);
  }
  get(id: string) {
    const value = this.values.get(id);
    if (value) {
      this.values.delete(id);
      this.values.set(id, value);
    }
    return value?.transcript;
  }
  delete(id: string) {
    const value = this.values.get(id);
    if (value) {
      this.chars -= value.chars;
      this.values.delete(id);
    }
  }
  set(id: string, transcript: Transcript) {
    this.delete(id);
    if (transcript.entries.length + (transcript.held?.length ?? 0) > 2000) return;
    const chars = textSize([transcript.entries, transcript.held], this.maxChars);
    if (chars > this.maxChars) return;
    this.values.set(id, { transcript, chars });
    this.chars += chars;
    while (this.values.size > this.maxChats || this.chars > this.maxChars) {
      const oldest = this.values.keys().next().value;
      if (oldest === undefined) break;
      this.delete(oldest);
    }
  }
}
