"use strict";
// Reads the renderer's desktop preferences (lib/preferences.ts) from the workspace store.
type ReadStore = { read: () => Record<string, unknown> };
type SeedStore = ReadStore & {
  snapshot: () => { revision?: number };
  patch: (
    input: { key: string; changes: Record<string, unknown>; baseRevision: number },
    writer: null,
  ) => Promise<unknown>;
};
const { DEFAULT_SHORTCUT }: typeof import("./quick-entry.cts") = require("./quick-entry.cts");
const PREFERENCES_KEY_VALUE = "elpis-preferences-v1";
function saved(store: ReadStore | undefined): Record<string, unknown> {
  try {
    const value = store?.read()[PREFERENCES_KEY_VALUE];
    const parsed = typeof value === "string" ? (JSON.parse(value) as unknown) : null;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
const { fontTokens }: typeof import("../lib/reading-type.cts") = require("../lib/reading-type.cts");
// Resolve when shown so reused popups pick up a changed preference and never receive the workspace.
function windowTypeImpl(store: ReadStore | undefined) {
  const tokens = fontTokens(saved(store));
  const size = parseFloat(tokens["--interface-size"]);
  return {
    uiFont: tokens["--ui-font"], uiSize: `${size * 13 / 16}px`, captionSize: `${size * 12 / 16}px`,
    chatFont: tokens["--chat-font"], chatSize: tokens["--transcript-size"],
  };
}
export type WindowType = ReturnType<typeof windowTypeImpl>;
export declare const windowType: typeof windowTypeImpl;
const closeNeedsConfirmationImpl = (store: ReadStore) => saved(store).confirmClose === true;
/** Settings → General → Close to tray; off by default. */
const closesToTrayImpl = (store: ReadStore) => saved(store).closeToTray === true;
async function seedShippedDefaultsImpl(store: SeedStore) {
  if (Object.hasOwn(saved(store), "profileAsked")) return;
  await store.patch({ key: PREFERENCES_KEY_VALUE, changes: { profileAsked: false }, baseRevision: store.snapshot().revision as number }, null);
}
/** Settings → General → Quick Entry keyboard shortcut; empty when turned off. */
function quickEntryShortcutImpl(store: ReadStore | undefined) {
  const value = saved(store).quickEntryShortcut;
  return typeof value === "string" ? value : DEFAULT_SHORTCUT;
}
async function saveQuickEntryShortcutImpl(store: SeedStore | undefined, quickEntryShortcut: string) {
  const baseRevision = store?.snapshot().revision;
  if (!store || baseRevision === undefined) throw Error("Workspace unavailable");
  await store.patch({ key: PREFERENCES_KEY_VALUE, changes: { quickEntryShortcut }, baseRevision }, null);
}
export declare const saveQuickEntryShortcut: typeof saveQuickEntryShortcutImpl;
export declare const closeNeedsConfirmation: typeof closeNeedsConfirmationImpl;
export declare const closesToTray: typeof closesToTrayImpl;
export declare const quickEntryShortcut: typeof quickEntryShortcutImpl;
export declare const seedShippedDefaults: typeof seedShippedDefaultsImpl;

export declare const PREFERENCES_KEY: typeof PREFERENCES_KEY_VALUE;
module.exports = {
  windowType: windowTypeImpl,
  PREFERENCES_KEY: PREFERENCES_KEY_VALUE,
  closeNeedsConfirmation: closeNeedsConfirmationImpl,
  closesToTray: closesToTrayImpl,
  quickEntryShortcut: quickEntryShortcutImpl,
  saveQuickEntryShortcut: saveQuickEntryShortcutImpl,
  seedShippedDefaults: seedShippedDefaultsImpl,
};
