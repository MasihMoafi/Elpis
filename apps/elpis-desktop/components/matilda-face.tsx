import { replyPortrait } from "@/bridge/matilda-face.cts";
import { useThemeCharacter } from "@/lib/theme-characters";
import { usePreferences } from "@/lib/preferences";
import { pinnedCharacterId } from "@/lib/use-love-chat-characters";

type FaceProps = { expression?: string | undefined; size: number; className?: string };

/** The pinned companion follows the current choice. Full chats pass their own saved portrait. */
export function MatildaFace(props: FaceProps) {
  const character = useThemeCharacter(pinnedCharacterId(usePreferences()));
  return <ReplyFace {...props} character={character} />;
}

export function ReplyFace({
  character,
  expression = "listening",
  size,
  className = "",
}: FaceProps & { character: { name: string; image: string | null } | null }) {
  if (character) {
    if (!character.image) return null;
    return (
      <span className={`relative block shrink-0 ${className}`} style={{ width: size, height: size }}>
        <img
          src={character.image}
          alt={character.name}
          data-character={character.name}
          width={size}
          height={size}
          className="matilda-theme-face absolute inset-0 h-full w-full object-contain"
        />
      </span>
    );
  }
  const portrait = replyPortrait(`<!--matilda:${expression}-->`);
  return (
    <span className={`relative block shrink-0 ${className}`} style={{ width: size, height: size }}>
      <img
        src={portrait.lightDataURL}
        alt="Matilda"
        width={size}
        height={size}
        className="absolute inset-0 h-full w-full object-contain dark:hidden"
      />
      <img
        src={portrait.dataURL}
        alt=""
        aria-hidden="true"
        width={size}
        height={size}
        className="absolute inset-0 hidden h-full w-full object-contain dark:block"
      />
    </span>
  );
}
