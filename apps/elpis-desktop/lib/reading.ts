import { PREFERENCE_CHOICES, WIDTH_RANGE } from "./preference-choices.cts";

// AppearanceTokens applies these reading preferences to every renderer window.
export type ReadingStep = "s" | "m" | "l";
type Choices = typeof PREFERENCE_CHOICES;
export type TranscriptWidth = Choices["transcriptWidth"][number];
export type InterfaceFont = Choices["interfaceFont"][number];
export type ChatFont = Choices["chatFont"][number];
export type Reading = {
  transcriptSize: ReadingStep;
  transcriptWidth: TranscriptWidth;
  transcriptWidthPx: number;
  settingsWidthPx: number;
  interfaceFont: InterfaceFont;
  interfaceFontName: string;
  chatFontName: string;
  codeFont: string;
  chatFont: ChatFont;
  interfaceSize: ReadingStep;
  codeSize: ReadingStep;
};

const SYSTEM = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
export const SANS = `Inter, ${SYSTEM}`;
const SERIF = "var(--serif)";
export const MONO = '"JetBrains Mono", "DejaVu Sans Mono", ui-monospace, monospace';
const FONTS: Record<Exclude<InterfaceFont, "custom">, string> = {
  sans: SANS,
  serif: SERIF,
  mono: MONO,
  system: SYSTEM,
};
/** Medium is ChatGPT's thread size (14px text, specs/chatgpt-chat-style.md); Narrow keeps the 740px column. */
const SIZES: Record<ReadingStep, string> = { s: "13px", m: "14px", l: "16px" };
export const TRANSCRIPT_WIDTHS: Record<TranscriptWidth, string> = { compact: "600px", s: "740px", m: "900px", l: "1100px" };
export const { min: WIDTH_MIN, max: WIDTH_MAX, step: WIDTH_STEP } = WIDTH_RANGE;
export const SETTINGS_WIDTH_DEFAULT = 860;
const NAME_LIMIT = 80;
const ONE_NAME = /^[\p{L}\p{N} ._-]*$/u;

/** Why `name` cannot be a font, or null: one family name, so it can be quoted safely into a font list. */
export function codeFontProblem(name: string): string | null {
  const wanted = name.trim();
  if (wanted.length > NAME_LIMIT) return `Use ${NAME_LIMIT} characters or fewer.`;
  return ONE_NAME.test(wanted) ? null : "Use one font name: letters, digits, spaces, hyphens, underscores and dots.";
}

function family(name: unknown): string {
  return typeof name === "string" && !codeFontProblem(name) ? name.trim() : "";
}

export function textFont(choice: unknown, name: unknown, fallback: string): string {
  if (choice === "custom") {
    const local = family(name);
    return local ? `"${local}", ${SANS}` : fallback;
  }
  return typeof choice === "string" && Object.hasOwn(FONTS, choice) ? FONTS[choice as keyof typeof FONTS] : fallback;
}

const step = (value: unknown, fallback: ReadingStep): ReadingStep =>
  value === "s" || value === "m" || value === "l" ? value : fallback;
function columnWidth(value: unknown, fallback: string): string {
  if (value === -1) return "100%";
  return typeof value === "number" && value > 0 && PREFERENCE_CHOICES.transcriptWidthPx.includes(value)
    ? `${value}px`
    : fallback;
}
/** The CSS variables for these choices; a value that is not one of the choices, or a refused font name, is the default. */
export function readingStyle(choices: { [K in keyof Reading]?: unknown }) {
  const ui = textFont(choices.interfaceFont, choices.interfaceFontName, SANS);
  const code = family(choices.codeFont);
  const preset = choices.transcriptWidth === "compact" ? "compact" : step(choices.transcriptWidth, "s");
  return {
    "--interface-size": { s: "14px", m: "16px", l: "18px" }[step(choices.interfaceSize, "m")],
    "--code-size": { s: "12px", m: "13px", l: "16px" }[step(choices.codeSize, "m")],
    "--transcript-size": SIZES[step(choices.transcriptSize, "m")],
    "--transcript-width": columnWidth(choices.transcriptWidthPx, TRANSCRIPT_WIDTHS[preset]),
    "--settings-content-width": columnWidth(choices.settingsWidthPx, `${SETTINGS_WIDTH_DEFAULT}px`),
    "--ui-font": ui,
    "--chat-font": textFont(choices.chatFont, choices.chatFontName, ui),
    "--mono": code ? `"${code}", ${MONO}` : MONO,
  };
}
