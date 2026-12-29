import { isPortraitInstruction } from "../bridge/matilda-face.cts";
import { loveSpotContextIndices } from "./love-spot-context.mts";

type Part = Record<string, unknown>;

/** Only an attachment placeholder covering the complete UTF-8 block identifies a file. */
export function fileAttachment(part: Part): string | null {
  if (part.type !== "text") return null;
  const elements = part.text_elements ?? part.textElements;
  if (!Array.isArray(elements) || elements.length !== 1) return null;
  const { placeholder, byteRange } = elements[0] ?? {};
  if (typeof placeholder !== "string" || !placeholder.startsWith("Attachment: ")) return null;
  const name = placeholder.slice(12);
  const contents = part.text;
  return name && typeof contents === "string" && contents.startsWith(`File: ${name}\n`) &&
    byteRange?.start === 0 && byteRange.end === new TextEncoder().encode(contents).length ? name : null;
}

/** Keep indices for media, but parse answers only from the same typed text that the transcript displays. */
export function userContent(parts: Part[]) {
  const context = loveSpotContextIndices(parts);
  const content: Part[] = [];
  const attached: { part: Part; index: number; file: string | null }[] = [];
  const words: string[] = [];
  parts.forEach((part, index) => {
    if (context?.has(index) || isPortraitInstruction(part)) return;
    content.push(part);
    const file = fileAttachment(part);
    if (part.type !== "text" || file) attached.push({ part, index, file });
    else words.push(typeof part.text === "string" ? part.text : "");
  });
  return { content, attached, text: words.join("\n") };
}
