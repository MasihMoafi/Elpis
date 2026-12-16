import type { CustomCharacter } from './custom-character-types.mts';

/** Only a linked custom palette or an explicit chat preference can change the theme. */
export function characterChoice(
  id: string,
  custom: readonly CustomCharacter[],
  followTheme?: boolean,
): { selectedCharacter: string; selectedPalette?: string } {
  if (id.startsWith('custom-')) {
    const character = custom.find(item => item.id === id);
    if (!character) return { selectedCharacter: 'elpis' };
    return followTheme !== false && character.themeId
      ? { selectedCharacter: id, selectedPalette: character.themeId }
      : { selectedCharacter: id };
  }
  return followTheme ? { selectedCharacter: '', selectedPalette: id } : { selectedCharacter: id };
}
