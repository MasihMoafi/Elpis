// Native history stores the generated text files alongside the person's words.
// Recognize the complete bundle in send order, never an attachment by its name alone.
// Only app-owned names may leave the workspace. Never forward a title, path, selection or document.
export const pinnedPages: Readonly<Record<string, string>> = {
  chat: "Chat", canvas: "Workflows", agentsGuide: "Guide to managing agents", ledger: "Ledger", mother: "Elpis",
  loveSpot: "Love Spot", customize: "Customize", settings: "Settings", observability: "Observability",
  trajectory: "Observability / Trajectory", prune: "Observability / Smart Prune", codebase: "Observability / Codebase",
  code: "Observability / Codebase / Code",
  churn: "Observability / Codebase / Churn",
  docs: "Observability / Codebase / Docs",
  worktrees: "Observability / Codebase / Worktrees",
  review: "Observability / Codebase / Code review",
  ready: "Observability / Codebase / Repository setup",
  dups: "Observability / Codebase / Duplicates",
};
export const PAGE_FILE = "Elpis page.txt";
export const PAGE_ID = "elpis-current-page";
export const PAGE_LABEL = "Elpis · Current page";
export const pageText = (key: string) => "Current Elpis page: " + pinnedPages[key] + ".";
export const BOARD_NOTES_HEADER = "Current Love Spot board notes (by colour):\n";
export const UNCHANGED_DRAWING = "\nThe drawing is as it was in the last picture you saw.";
export const BOARD_ACTION_HEADER = "The app executed this direct request. Report the actual result briefly; do not execute it again. ";
export const BOARD_EXPORT_SIZE = 2400;
export const BOARD_PICTURE_ID = "love-spot-picture";
export const PAINTING_ID = "love-spot-painting";
export const PAINTING_FILE = "How to paint.txt";
export const PAINTING_SIGNATURE = "When you draw, include only new shapes that add to the existing artwork.";

// The engine drops file IDs. Retain the presence and position of the optional
// board picture in the display placeholder, outside the model's text and images.
const contextLabel = `Attachment: ${PAINTING_FILE} · board image `;
export const paintingPlaceholder = (offset: number) => contextLabel + offset;

function pictureOffset(part: unknown) {
  const file = part as { text_elements?: unknown; textElements?: unknown };
  const elements = file.text_elements ?? file.textElements;
  const label = Array.isArray(elements) && elements[0]?.placeholder;
  if (typeof label !== "string" || !label.startsWith(contextLabel)) return;
  const offset = Number(label.slice(contextLabel.length));
  if (Number.isSafeInteger(offset) && offset >= 0) return offset;
}

function fileText(part: unknown, name: string) {
  if (!part || typeof part !== "object" || !("type" in part) || part.type !== "text" ||
      !("text" in part) || typeof part.text !== "string") return;
  const prefix = `File: ${name}\n`;
  if (part.text.startsWith(prefix)) return part.text.slice(prefix.length);
}

// Old recordings have no image IDs. Board exports use a 2400 px PNG, while
// oversized uploads in the pin are converted to JPEG at 2048 px or below.
function boardExport(part: unknown) {
  if (!part || typeof part !== "object" || !("type" in part) || part.type !== "image" ||
      !("url" in part) || typeof part.url !== "string") return false;
  const prefix = "data:image/png;base64,";
  if (!part.url.startsWith(prefix + "iVBORw0KGgoAAAANSUhEUg")) return false;
  try {
    const header = atob(part.url.slice(prefix.length, prefix.length + 32));
    const size = new DataView(Uint8Array.from(header, byte => byte.charCodeAt(0)).buffer);
    return Math.max(size.getUint32(16), size.getUint32(20)) === BOARD_EXPORT_SIZE;
  } catch {
    return false;
  }
}

/** Original content indices, also used to look up genuine local media. */
export function loveSpotContextIndices(parts: readonly unknown[]) {
  const start = parts.findLastIndex(part => fileText(part, "Love Spot notes.txt")?.startsWith(BOARD_NOTES_HEADER));
  if (start < 0) {
    const page = parts.findIndex(part => {
      const body = fileText(part, PAGE_FILE);
      if (!body) return false;
      const file = part as { text_elements?: { placeholder?: string }[]; textElements?: { placeholder?: string }[] };
      return (file.text_elements ?? file.textElements)?.[0]?.placeholder === PAGE_LABEL &&
        Object.keys(pinnedPages).some(key => pageText(key) === body);
    });
    return page >= 0 ? new Set([page]) : undefined;
  }
  let end = start + 1;
  if (fileText(parts[end], "Matilda action result.txt")?.startsWith(BOARD_ACTION_HEADER)) end++;
  if (fileText(parts[end], "Who you are.txt") !== undefined) end++;
  const painting = fileText(parts[end], PAINTING_FILE);
  if (!painting?.includes(PAINTING_SIGNATURE)) return;
  const hidden = new Set<number>();
  for (let index = start; index <= end; index++) hidden.add(index);
  const offset = pictureOffset(parts[end]);
  const last = parts.at(-1);
  if (offset === undefined) {
    if (!fileText(parts[start], "Love Spot notes.txt")?.includes(UNCHANGED_DRAWING) && boardExport(last))
      hidden.add(parts.length - 1);
  } else if (offset > 0 && end + offset === parts.length - 1 && last && typeof last === "object" &&
      "type" in last && (last.type === "image" || last.type === "localImage")) {
    hidden.add(end + offset);
  }
  return hidden;
}
