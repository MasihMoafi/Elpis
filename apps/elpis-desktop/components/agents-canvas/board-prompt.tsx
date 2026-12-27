import { WorkflowHistory } from "@/components/workflow-history";
import { requestChanged } from "./graph-key";
import { SlidersHorizontal, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { OptionSelect } from "@/components/ui/option-select";
import { SendIcon, StopIcon } from "@/components/elpis-icons";
import { OFFLINE_WORKFLOW } from "./run-state";
import type { CanvasController } from "./use-canvas-controller";

export function BoardTools({ open, toggle }: { open: boolean; toggle: () => void }) {
  return (
    <Button type="button" variant="ghost" size="icon-sm" aria-label="Board tools"
      aria-expanded={open} title={open ? "Back to workflow prompt" : "Board tools"} onClick={toggle}>
      <SlidersHorizontal />
    </Button>
  );
}

export function BoardRequest({ view, tools, describedBy }: {
  view: CanvasController;
  tools?: boolean;
  describedBy?: string | undefined;
}) {
  return (
    <Textarea
      aria-label="Workflow request"
      aria-describedby={describedBy}
      className={tools ? "min-h-7 max-h-40 min-w-0 resize-none py-1 leading-snug" : undefined}
      placeholder={tools ? "Fix the failing login test." : "What should this workflow do?"}
      dir="auto"
      rows={1}
      maxLength={8000}
      value={view.requestText}
      onChange={event => view.editRequest(event.currentTarget.value)}
      onKeyDown={event => {
        if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.altKey) return;
        event.preventDefault();
        if (!event.ctrlKey && !event.metaKey && !event.repeat) event.currentTarget.form?.requestSubmit();
      }}
    />
  );
}

export function BoardPrompt({ view, starter, toggle }: {
  view: CanvasController;
  starter: boolean;
  toggle: () => void;
}) {
  const { mother, planning, starting, ready, cwd, requestText } = view;
  const changed = !starter && requestChanged(view.graph);
  let status = "";
  if (!ready) status = OFFLINE_WORKFLOW;
  else if (!cwd) status = "Choose a project to design a workflow.";
  else if (planning) status = "Designing workflow…";
  else if (changed)
    status = requestText.trim()
      ? "The request changed. Press Enter to create a new plan before running."
      : "Enter a request to create a new plan before running.";
  const reviews = view.graph.nodes.filter(node => node.type === "agent" && node.data.ledgerReview);
  const held = reviews.filter(node => node.type === "agent" && node.data.muted).length;
  const disabled = !ready || !cwd || !!planning || starting || !requestText.trim();
  return (
    <div className="board-prompt">
      {starter && !requestText.trim() && (
        <div className="mb-2 flex justify-center">
          <Button size="sm" variant="outline" disabled={!ready || !cwd || !!planning || starting}
            onClick={() => void view.letElpis("Draw a workflow from the Ledger for all unfinished items.", undefined, true, false, true)}>
            Draw from Ledger
          </Button>
        </div>
      )}
      {!changed && !!reviews.length && (
        <p role="status" className="mb-2 text-center text-sm text-muted-foreground">
          {reviews.length} Ledger items · {held} on hold · {reviews.every(node =>
            node.type === "agent" && !node.data.writeScopes.length) ? "Reports only. " : ""}
          Select a card to edit its task and folders.
        </p>
      )}
      <form className="composer w-full" aria-label="New workflow" onSubmit={event => {
        event.preventDefault();
        if (!disabled) void view.letElpis(requestText, undefined, true, false, true);
      }}>
        <BoardRequest view={view} describedBy={status ? view.offlineReasonId : undefined} />
        <div className="composer-controls">
          <div className="composer-right">
            <BoardTools open={false} toggle={toggle} />
            {view.workflowCatalog.runs.length > 0 && (
              <WorkflowHistory catalog={view.workflowCatalog} onOpenChat={view.onOpenChat}
                {...(view.onOpenRecordedRun ? { onOpenCanvas: view.onOpenRecordedRun } : {})} />
            )}
            {view.projectMenu}
            <OptionSelect aria-label="Mother agent model" size="sm" className="min-w-0 max-w-full"
              disabled={!!planning || starting}
              value={mother.model ? `${mother.provider ?? ""}|${mother.model}` : ""}
              onChange={event => {
                const patch = view.modelPatch(event.target.value);
                view.setMother({ model: patch.model ?? null, provider: patch.provider ?? null });
              }}>
              {view.motherModelOptions()}
            </OptionSelect>
          </div>
          <div className="composer-actions">
            {!starter && (
              <Button type="button" variant="outline" size="sm" disabled={!ready || !cwd || starting || !!planning || changed}
                aria-describedby={status ? view.offlineReasonId : undefined}
                aria-label={starting ? "Starting…" : "Run graph"}
                title={changed ? "Design the changed request before running it" : "Run this plan"}
                onClick={() => void view.start()}>
                <Play /><span className="board-run-label">{starting ? "Starting…" : "Run graph"}</span>
              </Button>
            )}
            {planning ? (
              <Button type="button" size="icon-sm" aria-label="Stop designing" onClick={view.stopPlanning}><StopIcon /></Button>
            ) : (
              <Button type="submit" size="icon-sm" aria-label="New workflow" title="Design a workflow" disabled={disabled}>
                <SendIcon size={18} />
              </Button>
            )}
          </div>
        </div>
      </form>
      {status && (
        <p role="status" id={view.offlineReasonId} className="mt-2 text-center text-sm text-muted-foreground">
          {status}
        </p>
      )}
    </div>
  );
}
