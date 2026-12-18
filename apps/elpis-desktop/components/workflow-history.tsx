"use client";

import { useCallback, useEffect, useState } from "react";
import { History, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { api, unreadable } from "@/lib/api";
import { WorkflowMark } from "@/components/workflow-identity";
import { resumeMother, type WorkflowCatalog, type WorkflowRun as CatalogRun } from "@/lib/workflow-identity";
import { errorText } from "@/lib/error-text.mts";
import { runFailure, type FailedRun } from "@/lib/workflow-failure";
import { reviewState } from "@/lib/roadmap";
import type { RecordedWorkflow } from "@/components/workflow-chat";

type WorkflowRun = FailedRun & Pick<CatalogRun, "mother"> & Pick<RecordedWorkflow, "review" | "repair"> & {
  id: string;
  name?: string;
  removable?: boolean;
  removalReason?: string;
};
export function WorkflowHistory({
  revision,
  onOpenChat,
  catalog,
  onOpenCanvas,
}: {
  revision?: string;
  onOpenChat: (id: string, from?: Pick<CatalogRun, "id" | "rootThreadId">) => void;
  catalog?: WorkflowCatalog;
  onOpenCanvas?: (run: Pick<CatalogRun, "id" | "rootThreadId">) => void;
}) {
  const [open, setOpen] = useState(false),
    [runs, setRuns] = useState<WorkflowRun[]>([]),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false);
  const [canUndo, setCanUndo] = useState(false),
    [pending, setPending] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await api<{ data: WorkflowRun[]; canUndo?: boolean }>("/workflows/history");
      if (!Array.isArray(result.data)) throw unreadable("saved workflows");
      setRuns(result.data);
      setCanUndo(result.canUndo === true);
    } catch (e) {
      setError(errorText(e, "Could not load workflows"));
    } finally {
      setLoading(false);
    }
  }, []);
  const change = async (id?: string) => {
    setPending(id ?? "undo");
    setError("");
    try {
      const result = await api<{ canUndo: boolean }>(
        id ? `/workflows/history/${encodeURIComponent(id)}/remove` : "/workflows/history/undo",
        {},
      );
      setCanUndo(result.canUndo);
      await refresh();
      window.dispatchEvent(new Event("elpis:workflow-history"));
    } catch (cause) {
      setError(errorText(cause, "Could not change workflow history"));
    } finally {
      setPending(null);
    }
  };
  useEffect(() => {
    if (open) void refresh();
  }, [open, revision, refresh]);
  return (
    <div className="workflow-history">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={<Button variant="ghost" size="sm" />}>
          <History size={15} />
          History
        </PopoverTrigger>
        <PopoverContent role="region" className="workflow-history-list hud-menu" aria-label="Workflow history">
          <div className="flex items-center justify-between gap-3">
            <strong>Workflow history</strong>
            <Button
              variant="ghost"
              size="icon-xs"
              disabled={loading || pending !== null}
              aria-label="Refresh workflows"
              onClick={() => void refresh()}
            >
              <RefreshCw size={14} />
            </Button>
          </div>
          {loading && <p role="status">Loading workflows…</p>}
          {error && <p role="alert">{error}</p>}
          {canUndo && (
            <Button
              variant="ghost"
              size="xs"
              disabled={pending !== null || loading}
              onClick={() => void change()}
              aria-label="Undo history removal"
            >
              Undo removal
            </Button>
          )}
          {!loading && !error && !runs.length && <p>No workflows in history.</p>}
          <ul>
            {runs.map(run => {
              const identity = catalog?.identities[run.id],
                name = identity?.name || run.name || "Workflow";
              const openFolder = typeof window === "undefined" ? undefined : window.elpisDesktop?.openFolder;
              const failure = runFailure(run, Boolean(openFolder)),
                step = failure?.step;
              return (
                <li key={run.id}>
                  <div>
                    <strong>
                      {identity && <WorkflowMark identity={identity} neutral />}
                      {name}
                    </strong>
                    <small>
                      {reviewState(run) ?? run.status}
                      {run.tasks
                        ? ` · ${run.tasks.filter(task => task.status === "succeeded" || task.status === "completed").length}/${run.tasks.length} tasks complete`
                        : ""}
                      {run.removalReason && ` · ${run.removalReason}`}
                    </small>
                    {failure && step && (
                      <>
                        <p className="workflow-history-reason">{failure.reason}</p>
                        <Button
                          variant="outline"
                          size="xs"
                          className="justify-self-start"
                          onClick={() => {
                            if ("folder" in step) {
                              openFolder?.(step.folder).catch(cause => setError(errorText(cause)));
                              return;
                            }
                            setOpen(false);
                            onOpenChat(step.chat, run);
                          }}
                        >
                          {step.label}
                        </Button>
                      </>
                    )}
                  </div>
                  {onOpenCanvas && (
                    <Button variant="ghost" size="xs" onClick={() => {
                      setOpen(false);
                      onOpenChat(resumeMother(run, identity), run);
                    }}>
                      Mother chat
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      setOpen(false);
                      if (onOpenCanvas) onOpenCanvas(run);
                      else onOpenChat(run.rootThreadId);
                    }}
                  >
                    {onOpenCanvas ? "Open workflow" : "Open chat"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    aria-label={`Remove ${name} from history`}
                    disabled={run.removable !== true || pending !== null || loading}
                    onClick={() => void change(run.id)}
                  >
                    {pending === run.id ? "Removing…" : "Remove"}
                  </Button>
                </li>
              );
            })}
          </ul>
        </PopoverContent>
      </Popover>
    </div>
  );
}
