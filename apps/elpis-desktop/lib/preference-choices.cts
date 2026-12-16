"use strict";

// The allowed values of each multiple-choice preference, read by both the renderer and the desktop store.
const fonts = ["sans", "serif", "mono", "system", "custom"] as const;
const choices = {
  sendShortcut: ["enter", "modEnter"],
  followUp: ["steer", "queue"],
  turnNotifications: ["never", "unfocused", "always"],
  transcriptSize: ["s", "m", "l"],
  transcriptWidth: ["compact", "s", "m", "l"],
  interfaceFont: fonts,
  interfaceSize: ["s", "m", "l"],
  codeSize: ["s", "m", "l"],
  cornerStyle: ["cut", "sharp", "rounded"],
  chatFont: ["default", ...fonts],
  accent: ["amber", "blue", "teal", "green", "violet", "rose", "orange"],
} as const;

export declare const PREFERENCE_CHOICES: typeof choices;
module.exports = { PREFERENCE_CHOICES: choices };
