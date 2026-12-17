import type { Preferences } from "./preferences";

export const controls = [
  ["add", "Add files and more"],
  ["plan", "Plan mode"],
  ["permissions", "Permissions"],
  ["context", "Context usage"],
  ["model", "Model"],
  ["effort", "Reasoning effort"],
  ["fast", "Fast mode"],
  ["voice", "Voice chat"],
  ["dictation", "Dictation"],
  ["stop", "Stop response"],
  ["send", "Send"],
  ["environment", "Environment"],
  ["project", "Project name"],
  ["branch", "Branch"],
  ["smartPrune", "Smart Prune"],
  ["subagents", "Subagents"],
  ["rag", "RAG"],
] as const;
export type Control = (typeof controls)[number][0];

type Visibility = Pick<Preferences, "hiddenComposerControls" | "showContextUsage">;
type Labels = Pick<Preferences, "composerControlLabels">;
type Overrides = Partial<Record<Control, boolean>>;

export function composerVisibility({ hiddenComposerControls, showContextUsage }: Visibility) {
  const hidden = new Set(hiddenComposerControls.split(","));
  return (key: Control) => key === "context" ? showContextUsage : !hidden.has(key);
}

/** Visibility is independent of the command, shortcut and feature state. */
export function setComposerVisible(prefs: Visibility, key: Control, visible: boolean): Partial<Preferences> {
  if (key === "context") return { showContextUsage: visible };
  const hidden = new Set(prefs.hiddenComposerControls.split(",").filter(Boolean));
  if (visible) hidden.delete(key);
  else hidden.add(key);
  return { hiddenComposerControls: [...hidden].join(",") };
}

const iconButtons = new Set<Control>(["add", "context", "fast", "voice", "dictation", "send"]);

/** Initial menu checks reflect the idle toolbar at full width. */
export function defaultComposerLabel(key: Control): boolean {
  return !iconButtons.has(key);
}

function parseLabels(raw: string): Overrides {
  if (!raw) return {};
  try {
    const saved: unknown = JSON.parse(raw);
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
    const labels: Overrides = {};
    for (const [key] of controls) {
      if (!Object.hasOwn(saved, key)) continue;
      const value: unknown = Reflect.get(saved, key);
      if (typeof value === "boolean") labels[key] = value;
    }
    return labels;
  } catch {
    return {};
  }
}

// All controls and menus read the same saved string while a draft is being edited.
let cached = { raw: "", labels: {} as Overrides };
function labelOverrides(raw: string): Readonly<Overrides> {
  if (cached.raw !== raw) cached = { raw, labels: parseLabels(raw) };
  return cached.labels;
}

/** An untouched control keeps its responsive behavior, including the follow-up Send label. */
export function composerLabel(prefs: Labels, key: Control): boolean | undefined {
  return labelOverrides(prefs.composerControlLabels)[key];
}

export function visibleComposerLabels(prefs: Visibility & Labels, show: boolean): Labels {
  const visible = composerVisibility(prefs);
  const labels = { ...labelOverrides(prefs.composerControlLabels) };
  for (const [key] of controls) {
    if (visible(key)) labels[key] = show;
  }
  return { composerControlLabels: JSON.stringify(labels) };
}

export function setComposerLabel(prefs: Visibility & Labels, key: Control, show: boolean): Partial<Preferences> {
  const labels = { ...labelOverrides(prefs.composerControlLabels), [key]: show };
  return {
    ...setComposerVisible(prefs, key, true),
    composerControlLabels: JSON.stringify(labels),
  };
}

/** The normal toolbar defaults to visible. Zen opts in per control, including future additions. */
export function composerDisplay(prefs: Preferences, zen: boolean): Preferences {
  if (!zen) return prefs;
  const enabled = parseLabels(prefs.zenComposerControls);
  const hidden = controls.filter(([key]) => enabled[key] === undefined).map(([key]) => key);
  return {
    ...prefs,
    hiddenComposerControls: hidden.join(","),
    showContextUsage: enabled.context !== undefined,
    composerControlLabels: JSON.stringify(Object.fromEntries(controls.map(([key]) => [key, enabled[key] ?? false]))),
  };
}

export function composerPatch(prefs: Preferences, zen: boolean, patch: Partial<Preferences>): Partial<Preferences> {
  if (!zen) return patch;
  const next = { ...composerDisplay(prefs, true), ...patch };
  const visible = composerVisibility(next);
  const enabled: Overrides = {};
  for (const [key] of controls) if (visible(key)) enabled[key] = composerLabel(next, key) ?? false;
  return { zenComposerControls: JSON.stringify(enabled) };
}
