import { useEffect, useMemo, useRef } from "react";
import { isAgent, type Thread } from "@/lib/api";
import { savePreferences, type Preferences } from "@/lib/preferences";
import type { CustomCharacter } from "./custom-character-types.mts";
import { customCharacterImage, THEME_CHARACTERS } from "@/lib/theme-characters";
import { useCustomCharacters } from "@/lib/custom-characters";
import { characterChoice } from "./character-choice.mts";

/** The name the app gives a Love Spot conversation; the character it was started with is what a person reads. */
const LOVE_SPOT_CHAT = "Love Spot";
const MATILDA = "elpis";

function savedCharacters(text: string): Record<string, string> {
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value))
      return Object.fromEntries(
        Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      );
  } catch {
    /* Unreadable saved names fall back to Matilda. */
  }
  return {};
}

/** Older preferences mixed manual picks with the character restored by opening a conversation.
 * Keep independent picks. A saved chat alone never chooses the owner of the BB pin. */
export function pinnedCharacterId(preferences: Pick<Preferences, "pinnedCharacter" | "selectedCharacter" | "loveChatCharacters">) {
  if (preferences.pinnedCharacter) return preferences.pinnedCharacter;
  const previous = preferences.selectedCharacter;
  return previous && !Object.values(savedCharacters(preferences.loveChatCharacters)).includes(previous) ? previous : MATILDA;
}

export type ConversationSpeaker =
  | { kind: "agent"; name: string }
  | { kind: "matilda"; name: "Matilda" }
  | { kind: "character"; name: string; image: string | null };

const isMatilda = (id: string) => !id.startsWith("custom-") && !THEME_CHARACTERS[id];
const dedicatedChat = (thread: Thread) => !isAgent(thread) && thread.name === LOVE_SPOT_CHAT;

export function conversationSpeaker(
  thread: Thread | null,
  saved: Readonly<Record<string, string>>,
  characters: readonly CustomCharacter[],
): ConversationSpeaker {
  const agent = { kind: "agent", name: thread?.agentNickname?.trim() || "" } as const;
  if (!thread || isAgent(thread)) return agent;
  const id = Object.hasOwn(saved, thread.id) ? saved[thread.id] : undefined;
  if (!id && !dedicatedChat(thread)) {
    const card = thread.name?.match(/^Love Spot · (.+)$/u)?.[1]?.trim();
    if (card !== "Matilda") return card ? { kind: "agent", name: card } : agent;
  }
  if (!id || isMatilda(id)) return { kind: "matilda", name: "Matilda" };
  const custom = characters.find(item => item.id === id);
  const character = THEME_CHARACTERS[id];
  // A custom portrait may still be loading. Never substitute Matilda's face or voice.
  return custom
    ? { kind: "character", name: custom.name, image: customCharacterImage(custom) }
    : { kind: "character", name: character?.name ?? LOVE_SPOT_CHAT, image: character?.image ?? null };
}

/** The pinned companion follows the current character. A saved chat keeps its own speaker. */
export function speaksAsMatilda(
  preferences: Pick<Preferences, "loveChatCharacters" | "selectedCharacter" | "selectedPalette">,
  threadId?: string,
) {
  const saved = threadId && savedCharacters(preferences.loveChatCharacters)[threadId];
  const character = saved || preferences.selectedCharacter || preferences.selectedPalette;
  return isMatilda(character);
}

/** Each Love Spot chat keeps the character it started with: the newest unrecorded chat takes the current one, older ones were Matilda's. */
export function assignCharacters(
  chats: readonly Pick<Thread, "id" | "createdAt">[],
  saved: Readonly<Record<string, string>>,
  current: string,
): Record<string, string> | null {
  const unknown = chats.filter(chat => !saved[chat.id]);
  if (!unknown.length) return null;
  const newest = chats.reduce((best, chat) => ((chat.createdAt ?? 0) > (best.createdAt ?? 0) ? chat : best));
  return { ...saved, ...Object.fromEntries(unknown.map(chat => [chat.id, chat.id === newest.id ? current : MATILDA])) };
}

export function useLoveChatCharacters(
  threads: Thread[],
  selected: Thread | null,
  preferences: Pick<
    Preferences,
    "loveChatCharacters" | "selectedPalette" | "selectedCharacter" | "themeFollowsLoveChat" | "pinnedCharacter"
  >,
) {
  const { characters, loaded } = useCustomCharacters();
  const saved = useMemo(() => savedCharacters(preferences.loveChatCharacters), [preferences.loveChatCharacters]);
  const chats = useMemo(() => threads.filter(dedicatedChat), [threads]);
  // Opening a saved chat can change the visible theme. New conversations retain the chosen companion.
  const current = preferences.pinnedCharacter || preferences.selectedCharacter
    ? pinnedCharacterId(preferences)
    : preferences.selectedPalette;
  const assigned = useMemo(() => assignCharacters(chats, saved, current), [chats, saved, current]);
  const identities = assigned ?? saved;
  const latest = useRef(preferences);
  latest.current = preferences;
  useEffect(() => {
    if (assigned) savePreferences({ loveChatCharacters: JSON.stringify(assigned) });
  }, [assigned]);
  // Only on opening a chat, so choosing another theme while in it is not undone.
  const id = selected && !isAgent(selected) ? saved[selected.id] : undefined;
  // Loading custom portraits must not replay a built-in selection after a manual switch.
  const character = id?.startsWith("custom-") && !loaded ? undefined : id;
  useEffect(() => {
    const now = latest.current;
    if (!character) return;
    if (character === MATILDA || THEME_CHARACTERS[character] || character.startsWith("custom-")) {
      const patch = characterChoice(character, characters, now.themeFollowsLoveChat);
      if (
        patch.selectedCharacter !== now.selectedCharacter ||
        (patch.selectedPalette && patch.selectedPalette !== now.selectedPalette)
      )
        savePreferences({ ...patch, pinnedCharacter: pinnedCharacterId(now) });
    }
  }, [selected?.id, character]);
  return useMemo(
    () => (thread: Thread | null) => conversationSpeaker(thread, identities, characters),
    [identities, characters],
  );
}
