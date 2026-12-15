// AppearanceTokens applies these reading preferences to every renderer window.
export type ReadingStep = "s" | "m" | "l";
export type InterfaceFont = "sans" | "serif";
export type ChatFont = "default" | "sans" | "serif" | "mono" | "system";
export type Reading = {
  transcriptSize: ReadingStep;
  transcriptWidth: ReadingStep;
  interfaceFont: InterfaceFont;
  codeFont: string;
  chatFont: ChatFont;
  interfaceSize: ReadingStep;
  codeSize: ReadingStep;
};

const SYSTEM = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
export const SANS = `Inter, ${SYSTEM}`;
const SERIF = "var(--serif)";
export const MONO = '"JetBrains Mono", "DejaVu Sans Mono", ui-monospace, monospace';
const CHAT_FONTS: Record<Exclude<ChatFont, "default">, string> = {
  sans: SANS,
  serif: SERIF,
  mono: MONO,
  system: SYSTEM,
};
/** Medium is ChatGPT's thread size (14px text, specs/chatgpt-chat-style.md); Narrow keeps the 740px column. */
const SIZES: Record<ReadingStep, string> = { s: "13px", m: "14px", l: "16px" };
const WIDTHS: Record<ReadingStep, string> = { s: "740px", m: "900px", l: "1100px" };
const NAME_LIMIT = 80;
const ONE_NAME = /^[\p{L}\p{N} ._-]*$/u;

/** Why `name` cannot be the code font, or null: one family name, so it can be quoted safely into a font list. */
export function codeFontProblem(name: string): string | null {
  const wanted = name.trim();
  if (wanted.length > NAME_LIMIT) return `Use ${NAME_LIMIT} characters or fewer.`;
  return ONE_NAME.test(wanted) ? null : "Use one font name: letters, digits, spaces, hyphens, underscores and dots.";
}

const step = (value: unknown, fallback: ReadingStep): ReadingStep =>
  value === "s" || value === "m" || value === "l" ? value : fallback;
/** The CSS variables for these choices; a value that is not one of the choices, or a refused font name, is the default. */
export function readingStyle(choices: { [K in keyof Reading]?: unknown }): Record<string, string> {
  const ui = choices.interfaceFont === "serif" ? SERIF : SANS;
  const chat = choices.chatFont;
  const code =
    typeof choices.codeFont === "string" && !codeFontProblem(choices.codeFont) ? choices.codeFont.trim() : "";
  return {
    "--interface-size": { s: "14px", m: "16px", l: "18px" }[step(choices.interfaceSize, "m")],
    "--code-size": { s: "12px", m: "13px", l: "16px" }[step(choices.codeSize, "m")],
    "--transcript-size": SIZES[step(choices.transcriptSize, "m")],
    "--transcript-width": WIDTHS[step(choices.transcriptWidth, "s")],
    "--ui-font": ui,
    "--chat-font": typeof chat === "string" && Object.hasOwn(CHAT_FONTS, chat) ? CHAT_FONTS[chat as keyof typeof CHAT_FONTS] : ui,
    "--mono": code ? `"${code}", ${MONO}` : MONO,
  };
}
