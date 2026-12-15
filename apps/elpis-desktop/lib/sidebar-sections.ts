import { recordChatStep } from "@/lib/chat-undo";
import { readPreferences, savePreferences } from "@/lib/preferences";

export const SIDEBAR_SECTIONS = [
  ["sidebarPinned", "Pinned"],
  ["sidebarProjects", "Projects"],
  ["sidebarBrowser", "Browser"],
  ["sidebarLove", "Love Spot"],
  ["sidebarWorkflows", "Workflows", "Show workflows in the sidebar"],
  ["sidebarRecents", "Recents"],
  ["showAgentRuns", "Agent runs", "Show Agent runs in sidebar"],
] as const;

export function setSidebarSection(key: (typeof SIDEBAR_SECTIONS)[number][0], visible: boolean) {
  const previous = readPreferences()[key];
  if (previous === visible) return;
  const save = (value: boolean) => savePreferences({ [key]: value });
  save(visible);
  const title = SIDEBAR_SECTIONS.find(([id]) => id === key)![1];
  recordChatStep({
    kind: "visibility",
    label: visible ? `showed ${title} in the sidebar` : `hid ${title} from the sidebar`,
    undo: () => Promise.resolve(save(previous)),
    redo: () => Promise.resolve(save(visible)),
  });
}
