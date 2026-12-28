"use strict";
// Electron windows and React share the same validated choices, even without an open workspace window.
import type { Reading, ReadingStep } from "./reading.ts";

const SYSTEM = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const sans = `Inter, ${SYSTEM}`;
const SERIF = 'ui-serif, "Iowan Old Style", "Source Serif 4", Georgia, "DejaVu Serif", serif';
const mono = '"JetBrains Mono", "DejaVu Sans Mono", ui-monospace, monospace';
const FONTS: Record<Exclude<Reading["interfaceFont"], "custom">, string> = {
  sans,
  serif: SERIF,
  mono,
  system: SYSTEM,
};
/** Medium is ChatGPT's thread size (14px text, specs/chatgpt-chat-style.md). */
const SIZES: Record<ReadingStep, string> = { s: "13px", m: "14px", l: "16px" };
const NAME_LIMIT = 80;
const ONE_NAME = /^[\p{L}\p{N} ._-]*$/u;

/** Why `name` cannot be a font, or null: one family name, so it can be quoted safely into a font list. */
function codeFontProblemImpl(name: string): string | null {
  const wanted = name.trim();
  if (wanted.length > NAME_LIMIT) return `Use ${NAME_LIMIT} characters or fewer.`;
  return ONE_NAME.test(wanted) ? null : "Use one font name: letters, digits, spaces, hyphens, underscores and dots.";
}

function family(name: unknown): string {
  return typeof name === "string" && !codeFontProblemImpl(name) ? name.trim() : "";
}

function textFontImpl(choice: unknown, name: unknown, fallback: string): string {
  if (choice === "custom") {
    const local = family(name);
    return local ? `"${local}", ${sans}` : fallback;
  }
  return typeof choice === "string" && Object.hasOwn(FONTS, choice) ? FONTS[choice as keyof typeof FONTS] : fallback;
}

const step = (value: unknown, fallback: ReadingStep): ReadingStep =>
  value === "s" || value === "m" || value === "l" ? value : fallback;

function fontTokensImpl(choices: { [K in keyof Reading]?: unknown }) {
  const ui = textFontImpl(choices.interfaceFont, choices.interfaceFontName, sans);
  const code = family(choices.codeFont);
  return {
    "--interface-size": { s: "14px", m: "16px", l: "18px" }[step(choices.interfaceSize, "m")],
    "--code-size": { s: "12px", m: "13px", l: "16px" }[step(choices.codeSize, "m")],
    "--transcript-size": SIZES[step(choices.transcriptSize, "m")],
    "--ui-font": ui,
    "--chat-font": textFontImpl(choices.chatFont, choices.chatFontName, ui),
    "--mono": code ? `"${code}", ${mono}` : mono,
  };
}

export declare const MONO: typeof mono;
export declare const SANS: typeof sans;
export declare const codeFontProblem: typeof codeFontProblemImpl;
export declare const textFont: typeof textFontImpl;
export declare const fontTokens: typeof fontTokensImpl;
module.exports = {
  MONO: mono, SANS: sans, textFont: textFontImpl, codeFontProblem: codeFontProblemImpl, fontTokens: fontTokensImpl,
};
