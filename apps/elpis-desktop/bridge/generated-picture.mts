import path from "node:path";
import { elpisHome } from "./client-paths.mts";
import { BridgeError } from "./validate.mts";

type Picture = { type?: string; id?: string; status?: string; savedPath?: string; result?: string; failure?: unknown };

// Live notifications omit the bytes. A native completed generation is the only
// source of a preview. Its recorded path is a claim to check, never a file to open.
export function generatedPicture(thread: unknown, item: Picture) {
  if (typeof thread !== "string" || !/^[\w-]+$/.test(thread) || item?.type !== "imageGeneration" ||
      item.status !== "completed" || item.failure || typeof item.id !== "string" || !/^[\w-]{1,200}$/.test(item.id) ||
      item.savedPath !== path.join(elpisHome(), "generated_images", thread, item.id + ".png")) return null;
  return { type: "imageGeneration", id: item.id };
}

export function recordedPicture(thread: unknown, item: Picture) {
  const data = item.result;
  if (generatedPicture(thread, item) && typeof data === "string" && data.length <= 22_369_624 &&
      data.startsWith("iVBORw0KGgo") && /^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    const bytes = Buffer.from(data, "base64");
    if (bytes.length >= 33 && bytes.length <= 16 * 1024 * 1024 && bytes.toString("base64") === data &&
        bytes.toString("ascii", 12, 16) === "IHDR") return { bytes, mimeType: "image/png" };
  }
  throw new BridgeError("This generated picture is unavailable.", 404);
}
