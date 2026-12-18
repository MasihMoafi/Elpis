import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import type { CanvasController } from "./use-canvas-controller";
import { Button } from "@/components/ui/button";

/**
 * The bar under the board adds an agent by hand and opens the guide. Notes, the command bar and arranging left it on
 * 11 Nov (Masih: "does anyone ever use such a feature?"); they stay on the board's right-click menu and their keys.
 */
export function CanvasToolbar({ view }: { view: CanvasController }) {
  const { run, addAgent, savedRecord, onEditRequest, openMotherChat } = view;
  if (run) {
    const record = savedRecord?.id === run.graphId ? savedRecord : view.workflowCatalog.runs.find(item => item.id === run.graphId);
    const goal = record?.goal || (!view.recordedRun ? view.requestText : "");
    return (
      <div className="workflow-request-bar" role="group" aria-label="Workflow conversation">
        {goal && <Disclosure>
          <DisclosureSummary aria-label="Original request">
            <span className="shrink-0 font-medium">Original request</span>
            <span className="workflow-request-preview truncate text-muted-foreground" dir="auto">{goal}</span>
          </DisclosureSummary>
          <p className="whitespace-pre-wrap select-text [overflow-wrap:anywhere]" dir="auto">{goal}</p>
        </Disclosure>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {savedRecord?.goal && (savedRecord.projectCwd || view.cwd) && onEditRequest && (
            <Button size="sm" variant="outline" onClick={() => onEditRequest(savedRecord)}>Edit request</Button>
          )}
          <Button size="sm" onClick={openMotherChat} disabled={!openMotherChat}>Mother chat</Button>
        </div>
      </div>
    );
  }
  return (
    <div className="canvas-toolbar" role="toolbar" aria-label="Add to Workflows">
      <span className="canvas-toolbar-label">Add</span>
      <Button
        variant="ghost"
        size="sm"
        aria-label="Add agent"
        title="An agent that writes: give it a prompt and the folders it may write; Elpis checks its work after it"
        onClick={() => addAgent()}
      >
        <i className="canvas-kind" data-kind="agent" />
        Agent <kbd aria-hidden="true">A</kbd>
      </Button>
      {/* The guide to managing agents mounts here (components/canvas-guide-help.tsx), always one click away. */}
      <section className="canvas-guide" aria-label="Guide" />
    </div>
  );
}
