"use strict";

// The allowed values of each multiple-choice preference, read by both the renderer and the desktop store.
const defaultHiddenPages = "experimentLab";
const fonts = ["sans", "serif", "mono", "system", "custom"] as const;
const widthRange = { min: 480, max: 1600, step: 10 } as const;
// -1 uses the available space. Zero preserves the existing preset or page default.
const widthChoices = [-1, 0, ...Array.from(
  { length: (widthRange.max - widthRange.min) / widthRange.step + 1 },
  (_, index) => widthRange.min + index * widthRange.step,
)];
const choices = {
  sendShortcut: ["enter", "modEnter"],
  followUp: ["steer", "queue"],
  turnNotifications: ["never", "unfocused", "always"],
  transcriptSize: ["s", "m", "l"],
  transcriptWidth: ["compact", "s", "m", "l"],
  transcriptWidthPx: widthChoices,
  settingsWidthPx: widthChoices,
  interfaceFont: fonts,
  interfaceSize: ["s", "m", "l"],
  codeSize: ["s", "m", "l"],
  cornerStyle: ["cut", "sharp", "rounded"],
  chatFont: ["default", ...fonts],
  accent: ["amber", "blue", "teal", "green", "violet", "rose", "orange"],
} as const;

export declare const PREFERENCE_CHOICES: typeof choices;
export declare const WIDTH_RANGE: typeof widthRange;
export declare const DEFAULT_HIDDEN_PAGES: typeof defaultHiddenPages;
module.exports = { PREFERENCE_CHOICES: choices, WIDTH_RANGE: widthRange, DEFAULT_HIDDEN_PAGES: defaultHiddenPages };
