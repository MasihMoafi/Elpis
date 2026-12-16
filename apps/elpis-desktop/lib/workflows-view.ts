/** Which view the Workflows page shows: the session map, the Board, or the Scheduled list. */
export type WorkflowTab = "map" | "board" | "scheduled";

export const WORKFLOWS_VIEW_KEY = "elpis-workflows-view-v1";

/** Open the Board for new users and retired views, including Roadmap. */
export function storedWorkflowTab(raw: string | null | undefined): WorkflowTab {
  return raw === "scheduled" || raw === "map" ? raw : "board";
}
