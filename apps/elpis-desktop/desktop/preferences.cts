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
  PREFERENCES_KEY: PREFERENCES_KEY_VALUE,
  closeNeedsConfirmation: closeNeedsConfirmationImpl,
  closesToTray: closesToTrayImpl,
  quickEntryShortcut: quickEntryShortcutImpl,
  saveQuickEntryShortcut: saveQuickEntryShortcutImpl,
  seedShippedDefaults: seedShippedDefaultsImpl,
};
