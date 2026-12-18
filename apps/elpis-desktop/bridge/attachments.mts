import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { BOARD_PICTURE_ID, PAINTING_FILE, PAINTING_ID, paintingPlaceholder, PAGE_FILE, PAGE_ID, PAGE_LABEL } from "../lib/love-spot-context.mts";

type NativeInput =
  | { type: "text"; text: string; text_elements: { byteRange: { start: number; end: number }; placeholder: string }[] }
  | { type: "image"; url: string }
  | { type: "mention" | "skill"; name: string; path: string };

const MiB = 1024 * 1024;
/** What one message carries, the same numbers as lib/attachments.ts (a test compares them; see the reasons there).
 * fileBytes bounds a PDF taken for text; imageBytes, all the pictures of a message; textChars, what the engine takes
 * of text in a turn (MAX_USER_INPUT_TEXT_CHARS), the message's own words included. */
export const ATTACHMENT_LIMITS = { count: 20, fileBytes: 30 * MiB, imageBytes: 4 * MiB, textChars: 1 << 20 };
const IMAGE_LIMIT = ATTACHMENT_LIMITS.imageBytes;
/** A send holds the most a message can: its pictures as base64 and its text at up to four bytes a character. */
export const ATTACHMENT_BODY_LIMIT = 16 * MiB;
/** A PDF to extract travels as base64 with its name. */
export const PDF_BODY_LIMIT = Math.ceil(ATTACHMENT_LIMITS.fileBytes / 3) * 4 + 4096;
const mebibytes = (bytes: number) => `${Number((bytes / MiB).toFixed(1))} MiB`;
const quoted = (value: unknown) => `\u201c${value}\u201d`;
/** Characters as the engine counts them (Unicode scalar values), not UTF-16 units or bytes. */
function characters(value: string) {
  let count = 0;
  for (const _ of value) count++;
  return count;
}
export class AttachmentError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}
function fields(value: unknown, allowed: string[]): asserts value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some(key => !allowed.includes(key))
  )
    throw new AttachmentError("Invalid attachment fields");
}
function name(value: unknown): asserts value is string {
  if (typeof value !== "string" || !value.trim() || value.length > 200 || /[\x00-\x1f\x7f]/.test(value))
    throw new AttachmentError("Invalid attachment name");
}
function dataBytes(value: unknown, mime: string, limit: number, label: string) {
  const prefix = `data:${mime};base64,`;
  if (typeof value !== "string" || !value.startsWith(prefix))
    throw new AttachmentError("Attachment encoding does not match its type");
  const encoded = value.slice(prefix.length);
  const large = new AttachmentError(`${quoted(label)} is larger than ${mebibytes(limit)}`, 413);
  if (encoded.length > Math.ceil(limit / 3) * 4) throw large;
  if (!encoded || encoded.length % 4 || /[^A-Za-z0-9+/=]/.test(encoded))
    throw new AttachmentError(`${quoted(label)} is not valid attachment data`);
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length > limit) throw large;
  if (bytes.toString("base64") !== encoded) throw new AttachmentError(`${quoted(label)} is not valid attachment data`);
  return bytes;
}
export function imageMime(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString("ascii"))) return "image/gif";
  if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP")
    return "image/webp";
  return null;
}
/** The @-mentions of a message as native `mention` input items (name and path), validated as a batch. They are
 * references recorded with the message, never content: a message of mentions alone is empty. */
function mentionInput(mentions: unknown): NativeInput[] {
  if (mentions === undefined) return [];
  if (!Array.isArray(mentions) || mentions.length > 10)
    throw new AttachmentError("Invalid mentions: at most ten per message");
  return (mentions as unknown[]).map(mention => {
    if (
      !mention ||
      typeof mention !== "object" ||
      Array.isArray(mention) ||
      Object.keys(mention).some(key => !["name", "path", "kind"].includes(key))
    )
      throw new AttachmentError("Invalid mention fields");
    const item = mention as Record<string, unknown>;
    if (item.kind !== undefined && item.kind !== "skill") throw new AttachmentError("Invalid mention kind");
    if (
      typeof item.name !== "string" ||
      !item.name.trim() ||
      item.name.length > 200 ||
      /[\x00-\x1f\x7f]/.test(item.name)
    )
      throw new AttachmentError("Invalid mention name");
    if (
      typeof item.path !== "string" ||
      !item.path.trim() ||
      item.path.length > 4096 ||
      /[\x00-\x1f\x7f]/.test(item.path)
    )
      throw new AttachmentError("Invalid mention path");
    if (item.kind === "skill" && !/(?:^|[\\/])SKILL\.md$/i.test(item.path))
      throw new AttachmentError("Invalid skill mention path");
    return { type: item.kind === "skill" ? "skill" : "mention", name: item.name, path: item.path };
  });
}
/** Construct native input only after validating the entire attachment batch. */
export function attachmentInput(message: unknown, attachments: unknown = [], mentions?: unknown) {
  if (message === undefined) message = "";
  if (typeof message !== "string" || message.length > 32000) throw new AttachmentError("Invalid message");
  if (!Array.isArray(attachments) || attachments.length > ATTACHMENT_LIMITS.count)
    throw new AttachmentError(`Attach at most ${ATTACHMENT_LIMITS.count} files per message`);
  const input: NativeInput[] = message.trim() ? [{ type: "text", text: message, text_elements: [] }] : [];
  const referenced = mentionInput(mentions);
  input.push(...referenced);
  const ids = new Set();
  let imageSize = 0,
    textSize = characters(message);
  for (const file of attachments as unknown[]) {
    const candidate = file as { type?: unknown } | null;
    fields(file, ["id", "name", "type", "mimeType", ...(candidate?.type === "image" ? ["dataUrl"] : ["text"])]);
    if (typeof file.id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(file.id) || ids.has(file.id))
      throw new AttachmentError("Invalid or duplicate attachment ID");
    ids.add(file.id);
    name(file.name);
    if (file.type === "image") {
      if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.mimeType as string))
        throw new AttachmentError(`${quoted(file.name)} is not a PNG, JPEG, WebP or GIF image`);
      const bytes = dataBytes(file.dataUrl, file.mimeType as string, IMAGE_LIMIT, file.name);
      imageSize += bytes.length;
      if (imageSize > IMAGE_LIMIT)
        throw new AttachmentError(
          `${quoted(file.name)} would take the images past ${mebibytes(IMAGE_LIMIT)} for one message`,
          413,
        );
      if (imageMime(bytes) !== file.mimeType)
        throw new AttachmentError(`${quoted(file.name)}: image contents do not match its file type`);
      input.push({ type: "image", url: file.dataUrl as string });
    } else if (file.type === "text") {
      if (
        file.mimeType !== "text/plain" ||
        typeof file.text !== "string" ||
        !file.text.trim() ||
        file.text.includes("\0")
      )
        throw new AttachmentError(`${quoted(file.name)}: text attachment is empty or invalid`);
      const contents = `File: ${file.name}\n${file.text}`;
      textSize += characters(contents);
      if (textSize > ATTACHMENT_LIMITS.textChars)
        throw new AttachmentError(
          `${quoted(file.name)} would take the text past ${ATTACHMENT_LIMITS.textChars.toLocaleString("en-US")} characters for one message`,
          413,
        );
      let placeholder = `Attachment: ${file.name}`;
      if (file.id === PAGE_ID && file.name === PAGE_FILE) placeholder = PAGE_LABEL;
      if (file.id === PAINTING_ID && file.name === PAINTING_FILE) {
        const last = attachments.at(-1);
        const offset = last?.type === "image" && last.id === BOARD_PICTURE_ID ? attachments.length - 1 - attachments.indexOf(file) : 0;
        placeholder = paintingPlaceholder(offset);
      }
      input.push({
        type: "text",
        text: contents,
        text_elements: [
          { byteRange: { start: 0, end: Buffer.byteLength(contents) }, placeholder },
        ],
      });
    } else throw new AttachmentError("Unsupported attachment type");
  }
  if (input.length === referenced.length) throw new AttachmentError("Write a message or attach a file");
  return input;
}

/** PDF conversion is an explicit upload, never a renderer-supplied filesystem path. */
export async function extractPdf(
  request: unknown,
  { command = "/usr/bin/pdftotext", timeoutMs = 5000 }: { command?: string; timeoutMs?: number } = {},
) {
  fields(request, ["name", "mimeType", "dataUrl"]);
  name(request.name);
  if (request.mimeType !== "application/pdf") throw new AttachmentError("Only PDF extraction is supported");
  const bytes = dataBytes(request.dataUrl, "application/pdf", ATTACHMENT_LIMITS.fileBytes, request.name);
  if (bytes.subarray(0, 5).toString("ascii") !== "%PDF-")
    throw new AttachmentError(`${quoted(request.name)}: file contents are not a PDF`);
  const text = await new Promise<string>((resolve, reject) => {
    const child = spawn(command, ["-layout", "-", "-"], { stdio: ["pipe", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    let size = 0,
      settled = false;
    const finish = (error: Error | null, result?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result as string);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new AttachmentError("PDF extraction timed out", 422));
    }, timeoutMs);
    child.stdout.on("data", chunk => {
      size += chunk.length;
      if (size > ATTACHMENT_LIMITS.textChars) {
        child.kill();
        finish(
          new AttachmentError(
            `${quoted(request.name)} has more text than a message takes (about 1 MiB); attach a smaller document`,
            413,
          ),
        );
      } else chunks.push(chunk);
    });
    child.on("error", () => finish(new AttachmentError("PDF text extraction is unavailable", 503)));
    child.on("close", code => {
      if (code !== 0)
        return finish(
          new AttachmentError("Could not extract PDF text; encrypted or scanned PDFs may need conversion first", 422),
        );
      const result = Buffer.concat(chunks).toString("utf8");
      if (!result.trim()) return finish(new AttachmentError("This PDF contains no extractable text", 422));
      finish(null, result);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(bytes);
  });
  return { attachment: { id: randomUUID(), name: request.name, type: "text", mimeType: "text/plain", text } };
}

/** Only call with a path taken from an actual native user-input item. */
export async function recordedMedia(input: { type?: unknown; path?: unknown } | null | undefined) {
  if (!["localImage", "localAudio"].includes(input?.type as string) || typeof input?.path !== "string")
    throw new AttachmentError("No local media recorded here", 404);
  let file;
  try {
    file = await fs.open(input.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024)
      throw new AttachmentError("Recorded media is unavailable or too large to preview", 413);
    const chunks = [];
    let size = 0;
    while (size <= 16 * 1024 * 1024) {
      const chunk = Buffer.alloc(64 * 1024),
        { bytesRead } = await file.read(chunk);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > 16 * 1024 * 1024) throw new AttachmentError("Recorded media is too large to preview", 413);
      chunks.push(chunk.subarray(0, bytesRead));
    }
    const bytes = Buffer.concat(chunks);
    let mimeType: string | null = imageMime(bytes);
    if (input.type === "localAudio") {
      mimeType =
        bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WAVE"
          ? "audio/wav"
          : bytes.subarray(0, 4).toString("ascii") === "OggS"
            ? "audio/ogg"
            : bytes.subarray(0, 3).toString("ascii") === "ID3" || (bytes[0] === 255 && (bytes[1]! & 224) === 224)
              ? "audio/mpeg"
              : bytes.subarray(4, 8).toString("ascii") === "ftyp"
                ? "audio/mp4"
                : bytes.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163]))
                  ? "audio/webm"
                  : null;
    }
    if (!mimeType || !mimeType.startsWith(input.type === "localImage" ? "image/" : "audio/"))
      throw new AttachmentError("Recorded media format cannot be previewed", 415);
    return { bytes, mimeType };
  } catch (error) {
    if (error instanceof AttachmentError) throw error;
    throw new AttachmentError("Recorded media is no longer available", 404);
  } finally {
    await file?.close();
  }
}

export { fields as attachmentFields, name as attachmentName, dataBytes as attachmentBytes };
