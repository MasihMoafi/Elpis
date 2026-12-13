import { newElementWith } from "@excalidraw/excalidraw";
import type { ExcalidrawElement, FileId } from "@excalidraw/excalidraw/element/types";
import type { BinaryFileData, BinaryFiles } from "@excalidraw/excalidraw/types";
import { boardPortraits } from "./love-characters";
import { characters, type Character } from "./agent-characters";

function savedPreset(e: ExcalidrawElement) {
  const a: unknown = e.customData?.loveAgent;
  if (e.isDeleted || e.type !== "rectangle" || !a || typeof a !== "object") return;
  const data = a as Record<string, unknown>;
  if (typeof data.preset !== "string") return;
  if (!["name", "prompt", "task", "model", "provider"].every(key => typeof data[key] === "string")) return;
  return data.preset;
}
function portraitFile(character: Character): BinaryFileData {
  return {
    id: `love-portrait-v2-${character.id}` as FileId,
    mimeType: "image/png",
    dataURL: boardPortraits[character.id] as BinaryFileData["dataURL"],
    created: Date.now(),
  };
}
/** Upgrade only the old preset-owned portrait; user drawings and custom image geometry stay intact. */
export function upgradeAgentArt(elements: readonly ExcalidrawElement[], files: BinaryFiles) {
  const byId = new Map(elements.map(e => [e.id, e])),
    replacements = new Map<string, ExcalidrawElement>();
  const added: BinaryFiles = {};
  for (const card of elements) {
    const preset = savedPreset(card);
    const character = preset && characters.find(c => c.id === preset);
    if (!character) continue;
    const image = byId.get(`${card.id}-portrait`);
    if (!image || image.isDeleted || image.type !== "image" || image.fileId !== `love-portrait-${character.id}`)
      continue;
    const file = portraitFile(character);
    added[file.id] = file;
    replacements.set(
      image.id,
      newElementWith(image, {
        fileId: file.id,
        ...([72, 96].includes(image.width) && image.height === image.width
          ? { x: image.x - (128 - image.width) / 2, width: 128, height: 128 }
          : {}),
      }),
    );
  }
  if (replacements.size)
    return { elements: elements.map(e => replacements.get(e.id) ?? e), files: { ...files, ...added } };
}
