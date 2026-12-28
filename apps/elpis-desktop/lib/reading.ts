import { PREFERENCE_CHOICES, WIDTH_RANGE } from "./preference-choices.cts";
import { fontTokens } from "./reading-type.cts";
export { SANS, MONO, textFont, codeFontProblem } from "./reading-type.cts";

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

export const TRANSCRIPT_WIDTHS: Record<TranscriptWidth, string> = { compact: "600px", s: "740px", m: "900px", l: "1100px" };
export const { min: WIDTH_MIN, max: WIDTH_MAX, step: WIDTH_STEP } = WIDTH_RANGE;
export const SETTINGS_WIDTH_DEFAULT = 860;
function columnWidth(value: unknown, fallback: string): string {
  if (value === -1) return "100%";
  return typeof value === "number" && value > 0 && PREFERENCE_CHOICES.transcriptWidthPx.includes(value)
    ? `${value}px`
    : fallback;
}
/** The CSS variables for these choices; a value that is not one of the choices, or a refused font name, is the default. */
export function readingStyle(choices: { [K in keyof Reading]?: unknown }) {
  const width = choices.transcriptWidth;
  const preset = width === "compact" || width === "m" || width === "l" ? width : "s";
  return {
    ...fontTokens(choices),
    "--transcript-width": columnWidth(choices.transcriptWidthPx, TRANSCRIPT_WIDTHS[preset]),
    "--settings-content-width": columnWidth(choices.settingsWidthPx, `${SETTINGS_WIDTH_DEFAULT}px`),
  };
}
