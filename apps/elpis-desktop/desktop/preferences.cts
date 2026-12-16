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
const { DEFAULT_HIDDEN_PAGES }: typeof import("../lib/preference-choices.cts") = require("../lib/preference-choices.cts");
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
const SHIPPED_DEFAULTS_VALUE = { hiddenPages: DEFAULT_HIDDEN_PAGES, profileAsked: false };
/** A previous Reset saved the same empty list as deliberately showing Lab. Migrate once,
 * atomically with the list, so later choices (including an empty list) survive restarts. */
async function seedShippedDefaultsImpl(store: SeedStore) {
  const current = saved(store);
  const changes: Record<string, unknown> = {};
  if (!Object.hasOwn(current, "profileAsked")) changes.profileAsked = SHIPPED_DEFAULTS_VALUE.profileAsked;
  if (!Object.hasOwn(current, "sidebarDefaultsVersion")) {
    const savedPages = typeof current.hiddenPages === "string" ? current.hiddenPages : "";
    // Only the original shipped pair should restore Workflows.
    const hidden = new Set(savedPages === "experimentLab,canvas" ? [] : savedPages.split(",").filter(Boolean));
    hidden.add(DEFAULT_HIDDEN_PAGES);
    changes.hiddenPages = [...hidden].join(",");
    changes.sidebarDefaultsVersion = 1;
  }
  if (Object.keys(changes).length)
    await store.patch({ key: PREFERENCES_KEY_VALUE, changes, baseRevision: store.snapshot().revision as number }, null);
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
export declare const SHIPPED_DEFAULTS: typeof SHIPPED_DEFAULTS_VALUE;
module.exports = {
  PREFERENCES_KEY: PREFERENCES_KEY_VALUE,
  SHIPPED_DEFAULTS: SHIPPED_DEFAULTS_VALUE,
  closeNeedsConfirmation: closeNeedsConfirmationImpl,
  closesToTray: closesToTrayImpl,
  quickEntryShortcut: quickEntryShortcutImpl,
  saveQuickEntryShortcut: saveQuickEntryShortcutImpl,
  seedShippedDefaults: seedShippedDefaultsImpl,
};
