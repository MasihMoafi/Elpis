import { ElpisMarkIcon, ExperimentLabIcon, LoveSpotIcon, WorkflowsIcon } from "@/components/elpis-icons";
import { Activity, Blocks, ListChecks } from "lucide-react";
import type { View } from "@/lib/workspace-types";

/** The sidebar's pages after New chat, in their default order; the person may rearrange them. */
export const NAV_PAGES = [
  { id: "experimentLab", name: "Lab", Icon: ExperimentLabIcon },
  { id: "canvas", name: "Workflows", Icon: WorkflowsIcon },
  { id: "loveSpot", name: "Love Spot", Icon: LoveSpotIcon },
  { id: "ledger", name: "Ledger", Icon: ListChecks },
  { id: "mother", name: "Elpis", Icon: ElpisMarkIcon },
  // 5 Nov: back, as the TUI's /dashboard page (DeepSeek's Trajectory), with the pulse icon he approved.
  { id: "observability", name: "Observability", Icon: Activity },
  { id: "customize", name: "Customize", Icon: Blocks },
] as const;
/** The shortcut whose key a sidebar row shows. Customize keeps its key without a label (Masih, 8 Nov). */
export const shownPageShortcut = (id: string) => (id === "customize" || id === "ledger" ? undefined : `go-${id}`);
/** Every page's name, for its heading and the command menu: the sidebar pages, the guide and Settings. */
export const PAGE_NAMES: Record<Exclude<View, "chat">, string> = {
  ...(Object.fromEntries(NAV_PAGES.map(page => [page.id, page.name])) as Record<
    (typeof NAV_PAGES)[number]["id"],
    string
  >),
  agentsGuide: "Guide to managing agents",
  settings: "Settings",
};
