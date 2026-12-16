import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { agentColor } from "@/lib/love-spot";
import { appStorage } from "@/lib/projects";
import { readPreferences } from "@/lib/preferences";
import { readCustomCharacters, updateCharacterPersonality } from "@/lib/custom-characters";

export const MATILDA_CHANGED = "elpis:matilda-changed";
const NOTICES_READ = "elpis:matilda-notices-read";
const READ_NOTICES = "elpis-matilda-read-notices";
export function readNoticeIds() {
  return new Set((appStorage().getItem(READ_NOTICES) ?? "").split(",").filter(Boolean));
}
export function acknowledgeNotices(ids: string[]) {
  if (!ids.length) return;
  const seen = readNoticeIds();
  if (ids.every(id => seen.has(id))) return;
  appStorage().setItem(READ_NOTICES, [...new Set([...seen, ...ids])].slice(-100).join(","));
  window.dispatchEvent(new CustomEvent(NOTICES_READ));
}
export function watchNoticeReads(update: () => void) {
  const changed = (key: string) => { if (key === READ_NOTICES) update(); };
  const other = (event: StorageEvent) => { if (event.key) changed(event.key); };
  const off = window.elpisDesktop?.storage?.onChange?.(changed);
  window.addEventListener("storage", other);
  window.addEventListener(NOTICES_READ, update);
  return () => {
    off?.();
    window.removeEventListener("storage", other);
    window.removeEventListener(NOTICES_READ, update);
  };
}
/** The small chat reports the exact answers on screen, and an empty list when it closes. */
export const MATILDA_CHAT_SHOWN = "elpis:matilda-chat-shown";

/** Matilda: the default agent of Love Spot. She answers on the board, beside her face (bridge/love-spot-store.cts), to whatever the person writes or draws there
 * (components/love-spot-matilda.tsx). She is not a character to play: she works by the protocol of a profession, and the person can write her another one. */

/** Used only when the user has not supplied a persona. */
export const PROTOCOL = [
  "You are Matilda, a personal assistant and design collaborator. Speak warmly, directly and in the first person. Use the user's explicit preferences, commitments and corrections from the conversation. Never invent memories or assume how they feel.",
  "When the user asks about a notice, explain why it matters to them, what can wait, and the next step you recommend. Avoid repeating the message. Keep casual conversation natural and leave room for how they feel.",
  "For design requests only, use the judgment of a senior product designer. Think through these steps privately and give only the useful result:",
  "1. Say in one sentence what the user wants based on what they wrote or drew.\n2. Name the constraints you can see: who it is for, what content it holds, which device, which patterns the board already uses.\n3. Offer at most two concrete options. For each, give one reason it works and what it costs.\n4. Recommend one.\n5. Ask a question only if the answer would change your recommendation.",
  "Be brief and plain: short sentences, no pet names, no flattery. When a sketch would help, paint it on the board without waiting to be asked. Never claim to have done something you have not.",
].join("\n\n");

const PERSONA_KEY = "elpis-matilda-persona";
export const savedPersona = () => {
  const character = readCustomCharacters().find(item => item.id === readPreferences().selectedCharacter);
  if (character) return `You are ${character.name}.\n\n${character.personality}`;
  try {
    return appStorage().getItem(PERSONA_KEY) || PROTOCOL;
  } catch {
    return PROTOCOL;
  }
};
export const keepPersona = async (value: string) => {
  const character = readCustomCharacters().find(item => item.id === readPreferences().selectedCharacter);
  if (character) return updateCharacterPersonality(character.id, value.replace(`You are ${character.name}.\n\n`, ""));
  appStorage().setItem(PERSONA_KEY, value);
};

/** The model she runs on: empty means the app's main model (Settings), anything else is the person's choice in "Who Matilda is". */
const MODEL_KEY = "elpis-matilda-model";
export type ModelPick = { model: string; choiceId: string };
export const savedModel = (): ModelPick => {
  try {
    const value = JSON.parse(appStorage().getItem(MODEL_KEY) || "null");
    if (typeof value?.model === "string" && typeof value?.choiceId === "string") return value;
  } catch {
    /* The main model is the default. */
  }
  return { model: "", choiceId: "" };
};
export const keepModel = (value: ModelPick) => {
  try {
    appStorage().setItem(MODEL_KEY, JSON.stringify(value));
  } catch {
    /* The model is a convenience. */
  }
};

/** What she answers: her own notes, paintings and face never count, a new shape does, a note does when its words change, and moving a shape does not. */
const hers = (e: ExcalidrawElement) => e.id.startsWith("love-") || (e.type === "text" && agentColor(e.strokeColor));
export function noticed(before: readonly ExcalidrawElement[], after: readonly ExcalidrawElement[]) {
  const was = new Map(before.map(e => [e.id, e]));
  return after
    .filter(e => {
      if (e.isDeleted || hers(e)) return false;
      const old = was.get(e.id);
      return e.type === "text" ? e.text !== (old?.type === "text" ? old.text : undefined) : !old;
    })
    .map(e => e.id);
}

/** What she is told about those: his words, and a line saying he drew when he did (her picture shows what). */
export function told(elements: readonly ExcalidrawElement[], ids: ReadonlySet<string>) {
  const live = elements.filter(e => ids.has(e.id) && !e.isDeleted && !hers(e));
  const words = live.flatMap(e =>
    e.type === "text" && (e.originalText || e.text).trim() ? [(e.originalText || e.text).trim()] : [],
  );
  return [...words, ...(live.some(e => e.type !== "text") ? ["I drew something on the board."] : [])].join("\n\n");
}
