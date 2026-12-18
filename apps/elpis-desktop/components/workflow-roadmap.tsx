"use client";
import { useEffect, useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { LedgerFlow } from "@/components/ledger-flow";
import { CodebaseProjectPicker, useCodebaseProject } from "@/components/codebase-project-picker";
import type { RecordedWorkflow } from "@/components/workflow-chat";
import type { WorkflowCatalog } from "@/lib/workflow-identity";
import type { LedgerFlowTask } from "@/lib/ledger-flow";
import type { Project } from "@/lib/projects";
import { checkpoints, workflowStages } from "@/lib/roadmap";
import "./workflow-roadmap.css";

type Props = {
  catalog: WorkflowCatalog;
  projects: Project[];
  initialRoot: string | undefined;
  prepare: (root: string, tasks: LedgerFlowTask[]) => void;
  board: (run: RecordedWorkflow) => void;
  close: () => void;
};

export function PrepareTeam({ catalog, projects, initialRoot, prepare, board, close }: Props) {
  const { runs, identities, refresh } = catalog;
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 5000);
    return () => clearInterval(timer);
  }, [refresh]);
  const discovery = useCodebaseProject(undefined, true, "prepare");
  const [picked, choose] = useState(initialRoot);
  const project = picked ?? discovery.root ?? "";
  const repositories = discovery.projects;
  const folders = new Map(projects.map(p => [p.cwd, p.name]));
  for (const repo of repositories) if (!folders.has(repo.root)) folders.set(repo.root, repo.name);
  if (project && !folders.has(project)) folders.set(project, project.split("/").filter(Boolean).at(-1) || project);
  const isRepository = repositories.some(repo => repo.root === project);
  const nearby = repositories.filter(repo => repo.root.startsWith(project + "/") || project.startsWith(repo.root + "/"));
  const suggestion = nearby.length === 1 ? nearby[0] : undefined;

  function receipts(id: string) {
    const attempts = runs.filter(run => run.projectCwd === project).flatMap(workflowStages).flatMap(stage => {
      const step = checkpoints(stage).find(item => item.task.ledgerTaskId === id);
      return step ? [{ run: stage.run, continuation: stage.continuation, ...step }] : [];
    });
    if (!attempts.length) return null;
    return <div className="ledger-relations mt-3">
      <h3>Recorded runs</h3>
      <ul aria-label="Recorded runs">
        {attempts.map(({ run, task, state, continuation }) => {
          const result = typeof task.result === "object" ? task.result : null;
          return <li key={JSON.stringify([run.id, continuation])}>
            <Button size="content" variant="ghost" onClick={() => board(run)}>
              <span>Open <bdi>{identities[run.id]?.name || run.name || run.id}</bdi>{continuation && " · Next stage"}</span>
              <span data-blocked={state === "Blocked"}>
                {task.ledgerOutcomeUnknown ? "Outcome unknown" : task.status === "failed" ? "Failed" : state}
                {result?.candidateCommit && <> · <code>{result.candidateCommit.slice(0, 12)}</code></>}
                {task.failureReason && <> · <bdi>{task.failureReason}</bdi></>}
              </span>
            </Button>
          </li>;
        })}
      </ul>
    </div>;
  }

  return (
    <Dialog.Root open onOpenChange={visible => { if (!visible) close(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-[var(--resume-backdrop)]" />
        <Dialog.Popup className="hud-dialog prepare-team fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 outline-none">
          <header className="prepare-team-header">
            <Dialog.Title className="text-base font-semibold">Prepare team</Dialog.Title>
            <div className="prepare-team-project">
              <CodebaseProjectPicker
                root={project}
                onChoose={choose}
                projects={Array.from(folders, ([root, name]) => ({ root, name, usedAt: 0 }))}
              />
            </div>
            <Dialog.Close render={<Button variant="ghost" size="icon-sm" />}
              aria-label="Close team planner" title="Close team planner">
              <X aria-hidden />
            </Dialog.Close>
          </header>
          <div className="roadmap-body">
            {catalog.error && <p role="alert">{catalog.error}</p>}
            {isRepository ?
              <LedgerFlow key={project} root={project} runs={runs} prepare={tasks => prepare(project, tasks)} receipts={receipts} /> :
              <section className="ledger-flow" aria-label="Project delivery">
                <div className="flex items-center gap-2">
                  <h2>Project delivery</h2>
                  <Tooltip content="Refresh repositories">
                    <Button variant="ghost" size="icon-sm" aria-label="Refresh repositories"
                      disabled={discovery.loading} onClick={discovery.refresh}><RefreshCw aria-hidden /></Button>
                  </Tooltip>
                </div>
                {discovery.loading ? <p role="status">Finding Git repositories…</p> :
                  discovery.failed ? <p role="alert">Couldn’t load Git repositories. Refresh to try again.</p> :
                  <div className="flex flex-wrap items-center gap-2">
                    <p>{!project ? "Choose a project to see its delivery plan." :
                      suggestion ? "Open the Git repository to see its delivery plan." :
                      nearby.length ? "Choose a Git repository from the project menu to see its delivery plan." :
                      "This folder isn’t a known Git repository root. Choose a repository or start a chat in one and refresh."}</p>
                    {suggestion && <Button variant="outline" size="sm" className="max-w-full" title={suggestion.root}
                      onClick={() => choose(suggestion.root)}>Open <bdi className="truncate">{suggestion.name}</bdi></Button>}
                  </div>}
              </section>}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
