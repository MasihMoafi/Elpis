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
export type SidebarPageDisplay = "labeled" | "icon" | "hidden";
type PagePreferences = Pick<Preferences, "navOrder" | "hiddenPages" | "sidebarIconPages">;

export function orderedSidebarPages({ navOrder }: Pick<PagePreferences, "navOrder">) {
  return arrange(NAV_PAGES, navOrder.split(","));
}

export function sidebarPageVisible({ hiddenPages }: Pick<PagePreferences, "hiddenPages">, key: SidebarPageKey) {
  const hidden = hiddenPages.split(",");
  return !hidden.includes(key) && (key !== "schedule" || !hidden.includes("canvas"));
}

function visibleDisplay(prefs: PagePreferences, key: SidebarPageKey) {
  return key === "schedule" || prefs.sidebarIconPages.split(",").includes(key) ? "icon" : "labeled";
}

export function sidebarPageDisplay(prefs: PagePreferences, key: SidebarPageKey): SidebarPageDisplay {
  return sidebarPageVisible(prefs, key) ? visibleDisplay(prefs, key) : "hidden";
}

export function visibleSidebarPages(prefs: PagePreferences) {
  const keys: SidebarPageKey[] = [...NAV_PAGES.map(page => page.id), "schedule"];
  return keys.filter(key => sidebarPageVisible(prefs, key));
}

export function setVisiblePageIcons(iconsOnly: boolean) {
  const prefs = readPreferences();
  const icons = new Set(prefs.sidebarIconPages.split(",").filter(Boolean));
  for (const key of visibleSidebarPages(prefs)) {
    if (iconsOnly) icons.add(key);
    else icons.delete(key);
  }
  changePages(
    "visibility",
    iconsOnly ? "hid sidebar page labels" : "showed sidebar page labels",
    { sidebarIconPages: prefs.sidebarIconPages },
    { sidebarIconPages: [...icons].join(",") },
  );
}

export function saveSidebarSectionOrder(ids: string[]) {
  const { sidebarSectionOrder } = readPreferences();
  const next = ids.join(",");
  if (next === sidebarSectionOrder) return;
  const save = (order: string) => savePreferences({ sidebarSectionOrder: order });
  save(next);
  recordChatStep({
    kind: "move",
    label: "reordered sidebar sections",
    undo: () => Promise.resolve(save(sidebarSectionOrder)),
    redo: () => Promise.resolve(save(next)),
  });
}

function changePages(
  kind: "visibility" | "move",
  label: string,
  previous: Partial<PagePreferences>,
  next: Partial<PagePreferences>,
) {
  if (previous.navOrder === next.navOrder && previous.hiddenPages === next.hiddenPages && previous.sidebarIconPages === next.sidebarIconPages) return;
  savePreferences(next);
  recordChatStep({
    kind,
    label,
    undo: () => Promise.resolve(savePreferences(previous)),
    redo: () => Promise.resolve(savePreferences(next)),
  });
}

/** Quick hide and restore keep the last visible appearance. */
export function setSidebarPageVisible(key: SidebarPageKey, visible: boolean) {
  setSidebarPageDisplay(key, visible ? visibleDisplay(readPreferences(), key) : "hidden");
}

export function setSidebarPageDisplay(key: SidebarPageKey, display: SidebarPageDisplay) {
  const prefs = readPreferences();
  const previous = sidebarPageDisplay(prefs, key);
  if (previous === display) return;
  const hidden = new Set(prefs.hiddenPages.split(",").filter(Boolean));
  const icons = new Set(prefs.sidebarIconPages.split(",").filter(Boolean));
  if (display === "hidden") hidden.add(key);
  else {
    hidden.delete(key);
    if (key === "schedule") hidden.delete("canvas");
    if (display === "icon") icons.add(key);
    else icons.delete(key);
  }
  const title = key === "schedule" ? SCHEDULE_LABEL : PAGE_NAMES[key];
  const action = display === "hidden" ? "hid" : previous === "hidden" ? "showed" : "changed";
  changePages(
    "visibility",
    `${action} ${title} in the sidebar`,
    { hiddenPages: prefs.hiddenPages, sidebarIconPages: prefs.sidebarIconPages },
    { hiddenPages: [...hidden].join(","), sidebarIconPages: [...icons].join(",") },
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
  const { navOrder, hiddenPages, sidebarIconPages } = readPreferences();
  changePages("visibility", "reset sidebar pages", { navOrder, hiddenPages, sidebarIconPages }, { navOrder: "", hiddenPages: "", sidebarIconPages: "" });
}
