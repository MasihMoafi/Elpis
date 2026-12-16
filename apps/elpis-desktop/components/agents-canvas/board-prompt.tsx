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

export function BoardPrompt({ view, starter, toggle }: {
  view: CanvasController;
  starter: boolean;
  toggle: () => void;
}) {
  const { mother, planning, starting, ready, cwd, requestText } = view;
  const changed = !starter && view.graph.planningPattern === "auto" && requestText.trim() !== mother.brief.trim();
  const disabled = !ready || !cwd || !!planning || starting || !requestText.trim();
  return (
    <div className="board-prompt">
      <form className="composer w-full" aria-label="New workflow" onSubmit={event => {
        event.preventDefault();
        if (!disabled) void view.letElpis(requestText, undefined, true, false, true);
      }}>
        <Textarea
          aria-label="Workflow request"
          placeholder="What should this workflow do?"
          dir="auto"
          maxLength={8000}
          value={requestText}
          onChange={event => {
            const request = event.currentTarget.value;
            view.setGraph(current => ({ ...current, request }));
          }}
          onKeyDown={event => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.altKey) return;
            event.preventDefault();
            if (!event.repeat && !disabled) event.currentTarget.form?.requestSubmit();
          }}
        />
        <div className="composer-controls">
          <BoardTools open={false} toggle={toggle} />
          {view.projectMenu}
          <OptionSelect aria-label="Mother agent model" size="sm" className="min-w-0 max-w-full"
            disabled={!!planning || starting}
            value={mother.model ? `${mother.provider ?? ""}|${mother.model}` : ""}
            onChange={event => {
              const patch = view.modelPatch(event.target.value);
              view.setMother({ model: patch.model ?? null, provider: patch.provider ?? null });
            }}>
            {view.modelOptions()}
            {view.subscriptions.flatMap(choice => view.subscriptionOptions(choice.id))}
          </OptionSelect>
          <div className="ml-auto flex items-center gap-2">
            {!starter && (
              <Button type="button" variant="outline" size="sm" disabled={!ready || starting || !!planning || changed}
                title={changed ? "Design the changed request before running it" : "Run this plan"}
                onClick={() => void view.start()}>
                <Play />{starting ? "Starting…" : "Run graph"}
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
      {(!ready || !cwd || planning) && (
        <p role="status" id={view.offlineReasonId} className="mt-2 text-center text-sm text-muted-foreground">
          {!ready ? OFFLINE_WORKFLOW : !cwd ? "Choose a project to design a workflow." : "Designing workflow…"}
        </p>
      )}
    </div>
  );
}
