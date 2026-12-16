import { recordChatStep } from "@/lib/chat-undo";
import { arrange } from "@/lib/nav-order";
import { readPreferences, savePreferences, type Preferences } from "@/lib/preferences";
import { NAV_PAGES, PAGE_NAMES } from "@/lib/workspace-navigation-pages";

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

export type SidebarPageId = (typeof NAV_PAGES)[number]["id"];
export const SCHEDULE_LABEL = "Schedule";
export type SidebarPageKey = SidebarPageId | "schedule";
type PagePreferences = Pick<Preferences, "navOrder" | "hiddenPages">;

export function orderedSidebarPages({ navOrder }: Pick<PagePreferences, "navOrder">) {
  return arrange(NAV_PAGES, navOrder.split(","));
}

export function sidebarPageVisible({ hiddenPages }: Pick<PagePreferences, "hiddenPages">, key: SidebarPageKey) {
  const hidden = hiddenPages.split(",");
  return !hidden.includes(key) && (key !== "schedule" || !hidden.includes("canvas"));
}

function changePages(
  kind: "visibility" | "move",
  label: string,
  previous: Partial<PagePreferences>,
  next: Partial<PagePreferences>,
) {
  if (previous.navOrder === next.navOrder && previous.hiddenPages === next.hiddenPages) return;
  savePreferences(next);
  recordChatStep({
    kind,
    label,
    undo: () => Promise.resolve(savePreferences(previous)),
    redo: () => Promise.resolve(savePreferences(next)),
  });
}

export function setSidebarPageVisible(key: SidebarPageKey, visible: boolean) {
  const prefs = readPreferences();
  if (sidebarPageVisible(prefs, key) === visible) return;
  const hidden = new Set(prefs.hiddenPages.split(",").filter(Boolean));
  if (visible) {
    hidden.delete(key);
    if (key === "schedule") hidden.delete("canvas");
  } else hidden.add(key);
  const title = key === "schedule" ? SCHEDULE_LABEL : PAGE_NAMES[key];
  changePages(
    "visibility",
    visible ? `showed ${title} in the sidebar` : `hid ${title} from the sidebar`,
    { hiddenPages: prefs.hiddenPages },
    { hiddenPages: [...hidden].join(",") },
  );
}

export function saveSidebarPageOrder(ids: readonly string[]) {
  const prefs = readPreferences();
  const current = orderedSidebarPages(prefs).map(page => page.id);
  const known = new Set<string>(current);
  const requested = [...new Set(ids.filter(id => known.has(id)))];
  // The live sidebar submits only visible pages. Settings can move hidden pages too.
  let index = 0;
  const next = current.map(id => requested.includes(id) ? requested[index++]! : id);
  if (next.every((id, i) => id === current[i])) return;
  changePages("move", "reordered sidebar pages", { navOrder: prefs.navOrder }, { navOrder: next.join(",") });
}

export function resetSidebarPages() {
  const { navOrder, hiddenPages } = readPreferences();
  changePages("visibility", "reset sidebar pages", { navOrder, hiddenPages }, { navOrder: "", hiddenPages: "" });
}
