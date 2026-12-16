import { readPreferences, usePreferences } from "@/lib/preferences";
import { THEME_CHARACTER_IMAGES } from "@/lib/theme-character-images";
import { readCustomCharacters, useCustomCharacters } from "@/lib/custom-characters";
import { BUILT_IN_THEMES, parseCustomThemes } from "@/lib/theme-palettes";
import { MATILDA_SHOTS } from "../bridge/matilda-face.cts";
import type { CustomCharacter } from "./custom-character-types.mts";

export type ThemeCharacter = { id: string; theme: string; name: string; image: string };

/** Matilda's look follows the colour palette (5–7 Nov, Masih: "we added new characters that should change with the theme").
 * Every built-in palette has its own character in the pixel style he chose (#32 on the "Matilda's sisters" Love Spot page).
 * Elpis (the default) and custom palettes keep Matilda; Silver's theme and character were replaced by Ice (10 Nov, Masih). Sources and prompts: ~/Work/tries/theme-characters. */
export const THEME_CHARACTER_LIST: readonly ThemeCharacter[] = [
  { id: "palette-plum", theme: "Plum", name: "Punk rocker", image: THEME_CHARACTER_IMAGES.plum },
  { id: "palette-midnight", theme: "Midnight", name: "Detective", image: THEME_CHARACTER_IMAGES.midnight },
  { id: "palette-paper", theme: "Ice", name: "Ice", image: THEME_CHARACTER_IMAGES.paper },
  { id: "palette-teal", theme: "Teal", name: "Teal", image: THEME_CHARACTER_IMAGES.teal },
  { id: "palette-gold", theme: "Gold", name: "Gold", image: THEME_CHARACTER_IMAGES.gold },
  { id: "palette-violet", theme: "Violet", name: "Violet", image: THEME_CHARACTER_IMAGES.violet },
  { id: "palette-coral", theme: "Coral", name: "Coral", image: THEME_CHARACTER_IMAGES.coral },
  { id: "palette-green", theme: "Green", name: "Green", image: THEME_CHARACTER_IMAGES.green },
  { id: "palette-blue", theme: "Blue", name: "Blue", image: THEME_CHARACTER_IMAGES.blue },
  { id: "palette-rose", theme: "Rose", name: "Rose", image: THEME_CHARACTER_IMAGES.rose },
  { id: "palette-ink", theme: "Ink", name: "Ink", image: THEME_CHARACTER_IMAGES.ink },
];

export const THEME_CHARACTERS: Record<string, { name: string; image: string; theme: string }> = Object.fromEntries(
  THEME_CHARACTER_LIST.map(({ id, name, image, theme }) => [id, { name, image, theme }]),
);

export const OPEN_CHARACTER_PICKER = "elpis-open-character-picker";
export function customCharacterImage(character: CustomCharacter) {
  return "url" in character.portrait ? character.portrait.url : THEME_CHARACTERS[character.portrait.builtin]?.image ?? MATILDA_SHOTS.softSmile;
}
/** Embed the same chosen picture on the board, including a locally stored custom portrait. */
export async function selectedBoardPortrait(characterId?: string): Promise<string | undefined> {
  const preferences = readPreferences();
  const selectedCharacter = characterId ?? preferences.selectedCharacter;
  const { selectedPalette } = preferences;
  const custom = readCustomCharacters().find(item => item.id === selectedCharacter);
  const source = custom ? customCharacterImage(custom) : THEME_CHARACTERS[selectedCharacter || selectedPalette]?.image;
  if (source?.startsWith("data:image/svg+xml")) return undefined;
  if (!source || source.startsWith("data:")) return source;
  const response = await fetch(source);
  if (!response.ok) throw new Error("Character portrait could not be loaded.");
  const blob = await response.blob();
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Character portrait could not be read."));
    reader.onerror = () => reject(new Error("Character portrait could not be read."));
    reader.readAsDataURL(blob);
  });
}
/** An explicit companion takes precedence over the palette default. */
export function useThemeCharacter(characterId?: string) {
  const { selectedPalette, selectedCharacter: selected, customThemes } = usePreferences(), { characters } = useCustomCharacters();
  const selectedCharacter = characterId ?? selected;
  const custom = characters.find(item => item.id === selectedCharacter);
  if (custom) return {
    name: custom.name,
    image: customCharacterImage(custom),
    theme: [...BUILT_IN_THEMES, ...parseCustomThemes(customThemes)].find(theme => theme.id === custom.themeId)?.name ?? "Current theme",
  };
  return THEME_CHARACTERS[selectedCharacter || selectedPalette] ?? null;
}
/** Who the person is talking to in Love Spot. */
export const useCompanionName = () => useThemeCharacter()?.name ?? "Matilda";
