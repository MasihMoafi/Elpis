"use client";

import { useEffect, useSyncExternalStore } from "react";
import { api, unreadable, type PermissionRequirements } from "./api.ts";
import { errorText } from "./error-text.mts";

/** The bridge's /settings snapshot. Every config-backed Settings page shares this one copy,
 * so a save on one page gives the others the new config version. */
export type Background = { model: string | null; provider: string | null };
export type Memory = {
  enabled?: boolean | null;
  generate: boolean | null;
  use: boolean | null;
  skipExternalContext?: boolean | null;
  extractionModel: string | null;
  consolidationModel: string | null;
};
export type ConfigOptions = {
  subagentLimit?: number | null;
  reasoningEffort?: string | null;
  defaultPermissions: string | null;
  webSearch: string | null;
  verbosity: string | null;
  reasoningSummary: string | null;
  serviceTier: string | null;
  developerInstructions: string | null;
  projectRootMarkers: string[] | null;
  worktreeRoot: string | null;
};
export type ElpisSettings = {
  version?: string | null;
  main: Background;
  background: Background;
  providers?: { id: string; displayName: string }[];
  smartPrune: {
    enabled: boolean | null;
    explicitOverride: {
      available?: boolean;
      model?: string | null;
      provider?: string | null;
      reasoningEffort?: string | null;
      version?: string;
      reason?: string;
    };
  };
  memory: Memory;
  options?: ConfigOptions;
  /** How many agents a work graph may use: in all, and at once (bridge/elpis-features.mjs `agentLimits`). */
  agents?: { graph: number; atOnce: number; source: string; chatDefault?: number };
  features?: {
    available: boolean;
    reason?: string;
    data: { key: string; title: string; description: string; enabled: boolean; reason?: string | null }[];
  };
  managed?: PermissionRequirements & { modelProvider?: string | null; allowedWebSearchModes?: string[] | null };
  write: { available?: boolean; reason: string };
};
type SettingsPatch = {
  version: ElpisSettings["version"];
  main?: Partial<Background>;
  background?: Partial<Background>;
  memory?: Partial<Memory>;
  options?: Partial<ConfigOptions> & { automaticPruning?: boolean };
  features?: Record<string, boolean>;
};
type PrunerPatch = Required<
  Pick<ElpisSettings["smartPrune"]["explicitOverride"], "model" | "provider" | "reasoningEffort">
> & {
  version: string | undefined;
};
type Save = ["/settings", SettingsPatch] | ["/pruner", PrunerPatch];
export type SettingsPreview = ElpisSettings & { catalogProvider?: string | null };
type State = { data: ElpisSettings | null; preview: SettingsPreview | null; error: string; loading: boolean };

let state: State = { data: null, preview: null, error: "", loading: false };
let request = 0;
let write = 0;
const pending = new Map<number, Save>();
const listeners = new Set<() => void>();

// Preview only in Settings. Routing, permissions and new chats still read the acknowledged snapshot.
function previewSettings(data: ElpisSettings | null): SettingsPreview | null {
  if (!data || !pending.size) return data;
  const next: SettingsPreview = { ...data, catalogProvider: data.main.provider };
  for (const [path, patch] of pending.values()) {
    if (path === "/pruner") {
      const { model, provider, reasoningEffort } = patch;
      next.smartPrune = {
        ...next.smartPrune,
        explicitOverride: { ...next.smartPrune.explicitOverride, model, provider, reasoningEffort },
      };
      continue;
    }
    if (patch.main) next.main = { ...next.main, ...patch.main };
    if (patch.background) next.background = { ...next.background, ...patch.background };
    if (patch.memory) next.memory = { ...next.memory, ...patch.memory };
    if (patch.options) {
      const { automaticPruning, ...options } = patch.options;
      if (next.options) next.options = { ...next.options, ...options };
      if (automaticPruning !== undefined) next.smartPrune = { ...next.smartPrune, enabled: automaticPruning };
    }
    const flags = patch.features;
    if (flags && next.features) {
      next.features = {
        ...next.features,
        data: next.features.data.map(item => ({ ...item, enabled: flags[item.key] ?? item.enabled })),
      };
    }
  }
  return next;
}

const update = (next: Partial<Omit<State, "preview">>) => {
  const snapshot = { ...state, ...next };
  state = { ...snapshot, preview: previewSettings(snapshot.data) };
  for (const listener of listeners) listener();
};
const message = (error: unknown) => errorText(error);

function readSettings(data: ElpisSettings): ElpisSettings {
  if (
    ![data.main, data.background, data.smartPrune, data.memory, data.write].every(
      part => part && typeof part === "object" && !Array.isArray(part),
    )
  )
    throw unreadable("settings");
  return data;
}

export async function reloadSettings() {
  const id = ++request;
  update({ loading: true });
  try {
    const data = readSettings(await api<ElpisSettings>("/settings"));
    if (id === request) update({ data, error: "", loading: false });
    return data;
  } catch (error) {
    if (id === request) update({ error: message(error), loading: false });
    throw error;
  }
}
/** The bridge returns a full snapshot. Reapply later edits and let the initiating form report errors. */
export async function saveSettings(...change: Save) {
  const id = ++write;
  const before = state.data;
  pending.set(id, change);
  update({});
  try {
    const data = readSettings(await api<ElpisSettings>(change[0], change[1]));
    if (pending.has(id)) {
      for (const [key, [path]] of pending) if (key <= id && path === change[0]) pending.delete(key);
      // Pruning overrides have a separate version. An overlapping save can return an older copy of the other file.
      const current = state.data;
      let confirmed = data;
      if (current && current !== before) {
        const [config, pruner] = change[0] === "/settings" ? [data, current] : [current, data];
        confirmed = {
          ...config,
          smartPrune: { ...config.smartPrune, explicitOverride: pruner.smartPrune.explicitOverride },
        };
      }
      ++request;
      update({ data: confirmed, error: "", loading: false });
    }
    return data;
  } catch (error) {
    if (pending.delete(id)) update({});
    throw error;
  }
}
/** Whether a page has loaded the snapshot yet (a reload is then worth doing). */
export const settingsLoaded = () => state.data !== null;
export const editable = (data: ElpisSettings | null): boolean =>
  data?.write?.available === true && typeof data.version === "string";

export function workflowCapacity(settings: ElpisSettings | null) {
  return settings?.agents ?? { graph: 256, atOnce: 6, source: "Elpis default" };
}

export function useElpisSettings() {
  const snapshot = useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => state,
    () => state,
  );
  useEffect(() => {
    if (!state.data && !state.loading) reloadSettings().catch(() => {});
  }, []);
  return snapshot;
}

/** Saves one group of options, keeping its own pending/feedback state. */
export async function saveOptions(data: ElpisSettings, options: Partial<ConfigOptions>) {
  return saveSettings("/settings", { version: data.version, options });
}
