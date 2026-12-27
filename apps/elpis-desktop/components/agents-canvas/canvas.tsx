import { useState } from "react";
import { BoardPrompt } from "./board-prompt";
import { ReactFlowProvider } from "@xyflow/react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { WorkflowSources } from "@/components/workflow-sources";
import { Props } from "./types";
import { CanvasHeader } from "./canvas-header";
import { SelectedAgent } from "./selected-agent";
import { SelectedAgents } from "./selected-agents";
import { MotherSettingsPanel } from "./mother-settings-panel";
import { Architectures } from "./architectures";
import { CanvasBoard } from "./canvas-board";
import { useCanvasController } from "./use-canvas-controller";

export function AgentsCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <Canvas key={props.recordedRun?.id ?? "draft"} {...props} />
    </ReactFlowProvider>
  );
}

function Canvas(props: Props) {
  const view = useCanvasController(props);
  const starter = view.graph.template === "split-parts" && !view.graph.planningPattern && !view.graph.mother?.brief;
  const [tools, setTools] = useState(!!props.draft && !props.draft.prompt);
  const compact = !tools && !view.run && !view.recordedRun && !view.scheduled;
  const promptOnly = compact && starter;
  const toggle = () => {
    if (tools) view.showPanel(false);
    setTools(!tools);
  };
  const {
    recordedRun,
    panelOpen,
    sourceId,
    setSourceId,
    selected,
    chosen,
    motherOpen,
    notice,
    historicalNotice,
    runReasonId,
    setNotice,
  } = view;
  const planNotice = /^(One agent does it|A team of \d+):/.test(notice);
  return (
    <section
      className="agents-canvas"
      aria-label="Workflows"
      data-recorded={recordedRun ? true : undefined}
      data-prompt={promptOnly ? "only" : compact ? "plan" : undefined}
      data-panel={!promptOnly && panelOpen ? "open" : "closed"}
    >
      {!compact && <CanvasHeader view={view} toggleTools={view.run || view.scheduled ? undefined : toggle} />}
      {!promptOnly && <CanvasBoard view={view} fitPlan={compact} />}
      {compact && <BoardPrompt view={view} starter={starter} toggle={toggle} />}
      {promptOnly || !panelOpen ? null : sourceId ? (
        <WorkflowSources id={sourceId} onBack={() => setSourceId(null)} />
      ) : selected ? (
        <SelectedAgent {...view} selected={selected} />
      ) : chosen.length > 1 ? (
        <SelectedAgents {...view} />
      ) : motherOpen ? (
        <MotherSettingsPanel {...view} />
      ) : (
        <Architectures {...view} />
      )}
      {notice && !historicalNotice && (
        <div id={runReasonId} className="canvas-notice canvas-error-notice"
          data-tone={planNotice ? "info" : undefined} role={planNotice ? "status" : "alert"}>
          <div className="canvas-error-details" role="region" aria-label={planNotice ? "Plan details" : "Workflow error details"} tabIndex={0}>
            {notice}
          </div>
          <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={() => setNotice("")}>
            <X size={13} />
          </Button>
        </div>
      )}
    </section>
  );
}
