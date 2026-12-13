/** Which view the Workflows page shows: the project roadmap, the session map, the Board, or the Scheduled list. */
export type WorkflowTab = "roadmap" | "map" | "board" | "scheduled";

export const WORKFLOWS_VIEW_KEY = "elpis-workflows-view-v1";

/** Workflows opens on the roadmap, and after that on the view he last used. */
export function storedWorkflowTab(raw: string | null | undefined): WorkflowTab {
  return raw === "board" || raw === "scheduled" || raw === "map" ? raw : "roadmap";
}
