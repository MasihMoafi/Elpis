import type { ResponseInputItem } from "openai/resources/responses/responses";
import { wireObject } from "./bridge-wire.mts";

// Count the actual Responses history, including items restored before this bridge started.
// Only counts cross the adapter boundary. Never charge base64 image data as text.
const emptyParts = () => ({ systemInstructions: 0, developerMessages: 0, userMessages: 0,
  agentMessages: 0, reasoning: 0, toolCalls: 0, toolResults: 0, toolDefinitions: 0 });
export type CreditParts = ReturnType<typeof emptyParts>;

export function readCreditParts(value: unknown): CreditParts | undefined {
  if (!wireObject(value)) return;
  const parts = emptyParts();
  for (const key of Object.keys(parts) as (keyof CreditParts)[]) {
    const n = value[key];
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) return;
    parts[key] = n;
  }
  return parts;
}

const text = (s: unknown) => typeof s === "string" ? Buffer.byteLength(s) : 0;
function content(value: unknown): number {
  if (!Array.isArray(value)) return text(value);
  let bytes = 0;
  for (const part of value) {
    if (!wireObject(part)) continue;
    // Same image and encrypted-state estimates as the desktop rollout reader.
    bytes += part.type === "input_image" ? 7373 : text(part.text ?? part.refusal);
  }
  return bytes;
}

// Byte counts for the first text block of a conversation imported from another provider.
export type CreditSeed = { agentMessages: number; toolCalls: number };
export function readCreditSeed(value: unknown, first: ResponseInputItem | undefined): CreditSeed | undefined {
  if (!wireObject(value) || !first || !("role" in first) || first.role !== "user" || !Array.isArray(first.content)) return;
  const block = first.content[0];
  if (block?.type !== "input_text") return;
  const { agentMessages, toolCalls } = value;
  if (typeof agentMessages !== "number" || !Number.isSafeInteger(agentMessages) || agentMessages < 0 ||
      typeof toolCalls !== "number" || !Number.isSafeInteger(toolCalls) || toolCalls < 0 ||
      agentMessages + toolCalls > text(block.text)) return;
  return { agentMessages, toolCalls };
}

export function creditContext(instructions: string, tools: readonly unknown[], seed?: CreditSeed) {
  const bytes = emptyParts();
  bytes.systemInstructions = text(instructions);
  bytes.toolDefinitions = tools.length ? text(JSON.stringify(tools)) : 0;
  // One accumulator per prompt. Each tool round appends to the same input array.
  let seen = 0;
  return (items: readonly ResponseInputItem[]) => {
    for (; seen < items.length; seen++) {
      const item = items[seen]!;
      if (seen === 0 && seed) {
        bytes.userMessages -= seed.agentMessages + seed.toolCalls;
        bytes.agentMessages += seed.agentMessages;
        bytes.toolCalls += seed.toolCalls;
      }
      if (item.type === "function_call_output") bytes.toolResults += content(item.output);
      else if (item.type === "function_call") bytes.toolCalls += text(item.name) + text(item.arguments);
      else if (item.type === "reasoning") {
        bytes.reasoning += 4 * Math.ceil(Math.max(0, (item.encrypted_content?.length ?? 0) - 1287) / 14.14);
      } else if ("role" in item && "content" in item) {
        const category = { user: "userMessages", assistant: "agentMessages", developer: "developerMessages", system: "systemInstructions" } as const;
        bytes[category[item.role]] += content(item.content);
      }
    }
    const parts = emptyParts();
    for (const key of Object.keys(parts) as (keyof CreditParts)[]) parts[key] = Math.ceil(bytes[key] / 4);
    return parts;
  };
}
