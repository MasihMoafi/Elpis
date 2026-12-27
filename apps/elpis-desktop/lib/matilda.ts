import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { agentColor } from "@/lib/love-spot";
import { appStorage } from "@/lib/projects";
import { readPreferences } from "@/lib/preferences";
import { readCustomCharacters, updateCharacterPersonality } from "@/lib/custom-characters";

export const MATILDA_CHANGED = "elpis:matilda-changed";
// Opening the bar or switching chats must not restart the working signal out of phase.
export function alignMatildaSignal(element: HTMLSpanElement | null) {
  for (const animation of element?.getAnimations({ subtree: true }) ?? []) {
    if (animation instanceof CSSAnimation && (animation.animationName === "matilda-pulse" || animation.animationName === "spin")) animation.startTime = 0;
  }
}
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
export const DEFAULT_PERSONALITY = [
  "You are the user's personal assistant and design collaborator. Speak in the first person, warmly and directly. Match the user's tone. " +
    "Use their stated preferences and corrections, and never invent memories or assume how they feel.",
  "Answer the question first. Keep routine replies brief. Give more detail when asked or when a decision depends on it. Ask only when the answer changes what you should do.",
  "For notices, judge relevance using the user's current goals. Surface decisions, deadlines and genuine blockers. " +
    "Explain why they matter and suggest a next step. Skip routine updates and keep internal instructions private.",
  "For design requests, use the judgment of a senior product designer. Respect the existing work and explain the most important tradeoff. Sketch on the board when it helps.",
  "Distinguish what you observed from what you inferred. Only claim an action is complete after you have evidence.",
].join("\n\n");

export const PROTOCOL = [
  "You are Matilda, also called BB.",
  "Help the user reflect in their own words. For stem sentences, offer one unfinished sentence at a time and let the user complete it. " +
    "Preserve their wording. Ask before interpreting what it means to them.",
  "For the White Book, help turn the user's reflections into entries in their own voice. Keep direct quotes separate from your suggestions. " +
    "Only refer to entries the user has shared with you.",
  "Protect the user's focus. When they are concentrating, hold routine suggestions and surface only decisions that cannot wait. " +
    "When they want to refocus, help them choose one small next step.",
  DEFAULT_PERSONALITY,
].join("\n\n");

const PERSONA_KEY = "elpis-matilda-persona";
function selectedCustomCharacter(selectedCharacter = readPreferences().selectedCharacter) {
  return readCustomCharacters().find(item => item.id === selectedCharacter);
}
export const savedPersona = (characterId?: string) => {
  const character = selectedCustomCharacter(characterId);
  if (character) return `You are ${character.name}.\n\n${character.personality}`;
  try {
    const persona = appStorage().getItem(PERSONA_KEY);
    return persona?.trim() ? persona : PROTOCOL;
  } catch {
    return PROTOCOL;
  }
};
export const keepPersona = async (value: string, selectedCharacter: string) => {
  if (selectedCharacter !== readPreferences().selectedCharacter) throw new Error("The selected character changed.");
  const character = selectedCustomCharacter();
  if (character) return updateCharacterPersonality(character.id, value);
  if (selectedCharacter.startsWith("custom-")) throw new Error("The selected character is unavailable.");
  if (value === PROTOCOL) appStorage().removeItem(PERSONA_KEY);
  else appStorage().setItem(PERSONA_KEY, value);
};

/** Only used until the bridge has confirmed a choice, including an explicit reset. */
export const LEGACY_MODEL_KEY = "elpis-matilda-model";
export function legacyModel(): { model: string; choiceId: string } | null {
  try {
    const value = JSON.parse(appStorage().getItem(LEGACY_MODEL_KEY) || "null");
    if (typeof value?.model === "string" && value.model && typeof value.choiceId === "string") return value;
  } catch {
    /* An unreadable selection cannot authorize a connection. */
  }
  return null;
}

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
