"use client";
import { useEffect, useMemo } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { CheckCircle2, Circle, CircleAlert, CircleDot, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { Tooltip } from "@/components/ui/tooltip";
import { LedgerFlow } from "@/components/ledger-flow";
import { CodebaseProjectPicker, type useCodebaseProject } from "@/components/codebase-project-picker";
import { RoadmapConnections, useExchanges } from "@/components/roadmap-connections";
import type { RecordedWorkflow } from "@/components/workflow-chat";
import type { WorkflowCatalog } from "@/lib/workflow-identity";
import { agentState } from "@/lib/agents";
import type { LedgerFlowTask } from "@/lib/ledger-flow";
import type { Thread } from "@/lib/api";
import { TaskList, type TaskPlan } from "@/components/task-list";
import type { Project } from "@/lib/projects";
import { checkpoints, connections, owner, workflowStages } from "@/lib/roadmap";
import "./workflow-roadmap.css";

type Props = {
  catalog: WorkflowCatalog;
  plans: Record<string, TaskPlan>;
  pending: ReadonlySet<string>;
  threads: Thread[];
  projects: Project[];
  membership: Record<string, string>;
  project: string;
  discovery: Pick<ReturnType<typeof useCodebaseProject>, "projects" | "loading" | "failed" | "refresh">;
  choose: (root: string) => void;
  open: (id: string) => void;
  prepare: (tasks: LedgerFlowTask[]) => void;
  board: (run?: RecordedWorkflow) => void;
  close: () => void;
};
const folderName = (root: string) => root.split("/").filter(Boolean).at(-1) || root;

export function ProjectActivity({
  catalog, threads, projects, membership, project, discovery, choose, open, prepare, board, plans, pending, close,
}: Props) {
  const { messages, earlier, error } = useExchanges();
  const { runs, identities, refresh } = catalog;
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 5000);
    return () => clearInterval(timer);
  }, [refresh]);
  const byId = useMemo(() => new Map(threads.map(t => [t.id, t])), [threads]);
  const labels = new Map<string, string>();
  const stages = runs.flatMap(workflowStages);
  for (const { run, rootThreadId, tasks, continuation } of stages) {
    const title = identities[run.id]?.name || run.name || "Coordinator";
    labels.set(rootThreadId, continuation && rootThreadId !== run.rootThreadId ? title + " · Next stage" : title);
    for (const task of tasks) {
      const id = owner(task);
      if (id) labels.set(id, task.title || task.id);
    }
  }
  const name = (id: string) => {
    const thread = byId.get(id);
    return thread?.agentNickname || thread?.name || thread?.workflowTaskTitle || labels.get(id) || thread?.preview?.slice(0, 60) || "Chat " + id.slice(-8);
  };
  const rootFor = (id: string) => projects.find(p => p.id === membership[id])?.cwd || byId.get(id)?.cwd;
  const rootOf = (run: RecordedWorkflow) => run.projectCwd || rootFor(run.rootThreadId);
  const repositories = discovery.projects;
  const folders = new Map(projects.map(p => [p.cwd, p.name]));
  for (const repo of repositories) if (!folders.has(repo.root)) folders.set(repo.root, repo.name);
  for (const root of [project, ...runs.map(rootOf), ...threads.map(t => t.cwd)]) {
    if (root && !folders.has(root)) folders.set(root, folderName(root));
  }
  const inProject = (root?: string) => !project || root === project || root?.startsWith(project + "/");
  const isRepository = repositories.some(repo => repo.root === project);
  const nearby = repositories.filter(repo => inProject(repo.root) || project.startsWith(repo.root + "/"));
  const suggestion = nearby.length === 1 ? nearby[0] : undefined;
  const selected = stages.filter(({ run }) => inProject(rootOf(run)));
  const members = new Set(selected.flatMap(({ rootThreadId, tasks }) => [rootThreadId, ...tasks.flatMap(t => t.threads ?? []),
    ...tasks.map(owner)]));
  const included = (id: string) => members.has(id) || inProject(rootFor(id));
  const links = connections(selected, messages.filter(m => included(m.from) || included(m.to)));
  const groups = selected.map(stage => ({
    ...stage, milestones: checkpoints(stage), key: JSON.stringify([stage.run.id, stage.continuation]),
  }));
  function receipts(id: string) {
    const attempts = groups.flatMap(({ run, milestones, key, continuation }) => {
      if (run.projectCwd !== project) return [];
      const step = milestones.find(item => item.task.ledgerTaskId === id);
      return step ? [{ run, key, continuation, ...step }] : [];
    });
    if (!attempts.length) return null;
    return <div className="ledger-relations mt-3">
      <h3>Recorded runs</h3>
      <ul aria-label="Recorded runs">
        {attempts.map(({ run, task, state, key, continuation }) => {
          const result = typeof task.result === "object" ? task.result : null;
          return <li key={key}>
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
  const steps = groups.flatMap(group => group.milestones);
  // Project chats also carry work outside recorded runs. An idle chat has no proof of completion.
  const tracked = new Set(steps.map(step => owner(step.task)));
  const chats = threads.filter(thread =>
    !tracked.has(thread.id) && !thread.archivedAt && !thread.motherAgent && !!thread.name?.trim() &&
    inProject(rootFor(thread.id)) && (project || membership[thread.id] || thread.workflowTaskTitle),
  ).map(thread => {
    const status = agentState(thread, pending);
    const state = status === "waiting" ? "Needs you" : status === "working" ? "In progress" :
      status === "error" ? "Blocked" : "Needs review";
    return { thread, state };
  }).sort((a, b) => {
    const order = ["Needs you", "Blocked", "In progress", "Needs review"];
    return order.indexOf(a.state) - order.indexOf(b.state) || (b.thread.updatedAt ?? 0) - (a.thread.updatedAt ?? 0);
  });
  const next = steps.find(s => s.state === "In progress") ?? steps.find(s => s.state === "Blocked") ?? steps.find(s => s.state !== "Verified");
  const body = (
    <div className="roadmap-body">
      {!project || isRepository ?
        <LedgerFlow key={project} root={project} runs={runs} prepare={prepare} receipts={receipts} /> :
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
              <p>{suggestion ? "Open the Git repository to see its delivery plan." :
                nearby.length ? "Choose a Git repository from the project menu to see its delivery plan." :
                "This folder isn’t a known Git repository root. Choose a repository or start a chat in one and refresh."}</p>
              {suggestion && <Button variant="outline" size="sm" className="max-w-full" title={suggestion.root}
                onClick={() => choose(suggestion.root)}>Open <bdi className="truncate">{suggestion.name}</bdi></Button>}
            </div>}
        </section>}
      {catalog.error && <p role="alert">{catalog.error}</p>}
      {next && <p className="roadmap-next"><strong>Next checkpoint</strong> {next.task.title || next.task.id} · {next.next}</p>}
      <div className="roadmap-columns">
        <section aria-label="Milestones">
          <h2>Milestones</h2>
          {!!chats.length && <article aria-label="Chat checkpoints">
            <h3>Chat checkpoints</h3>
            <ol>
              {chats.map(({ thread, state }) => {
                const plan = plans[thread.id];
                const Icon = state === "In progress" ? CircleDot : state === "Needs review" ? Circle : CircleAlert;
                return <li key={thread.id} data-stage={state}>
                  <Icon size={17} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <Button variant="link" size="sm" className="h-auto whitespace-normal p-0 text-left"
                        onClick={() => open(thread.id)}>{thread.name}</Button>
                      <span className="roadmap-state">{state}</span>
                    </div>
                    {plan?.steps.length ? <TaskList plan={plan} running={state === "In progress" || state === "Needs you"} /> :
                      thread.preview && thread.preview !== thread.name && <p className="line-clamp-2">{thread.preview}</p>}
                  </div>
                </li>;
              })}
            </ol>
          </article>}
          {!steps.length && !chats.length && <p className="text-muted-foreground">No milestones yet. Plan the steps, owners and acceptance checks on the Board.</p>}
          {groups.map(({ run, milestones, tasks, key, continuation }) => <article key={key}>
            <div className="flex items-center justify-between gap-2">
              <h3>{identities[run.id]?.name || run.name || name(run.rootThreadId)}{continuation && " · Next stage"}</h3>
              <Button size="sm" variant="ghost" onClick={() => board(run)}>Inspect run</Button>
            </div>
            <ol>
              {milestones.map(({ task, state, criteria, evidence, next: action }) => {
                const agent = state === "Starting" ? undefined : owner(task);
                const Icon = state === "Verified" ? CheckCircle2 : state === "Blocked" ? CircleAlert : state === "In progress" ? CircleDot : Circle;
                const current = task.progress?.at(-1);
                const progress = current?.title || current?.text;
                const result = typeof task.result === "object" ? task.result : null;
                return <li key={task.id} data-stage={state}>
                  <Icon size={17} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <strong>{task.title || task.id}</strong><span className="roadmap-state">{state}</span>
                    </div>
                    {agent ? <Button variant="link" size="sm" className="h-auto p-0" onClick={() => open(agent)}>{name(agent)}</Button> : "Unassigned"}
                    {!!task.dependsOn?.length && <p>After {task.dependsOn.map(id => tasks.find(t => t.id === id)?.title || id).join(", ")}</p>}
                    {state === "In progress" && progress && <p>{progress}</p>}
                    {state !== "Verified" && <p className="roadmap-action">{action}</p>}
                    <Disclosure>
                      <DisclosureSummary>Acceptance criteria and evidence</DisclosureSummary>
                      <ul className="list-disc pl-5">{criteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul>
                      {!criteria.length && <p>No criteria recorded.</p>}
                      {result?.candidateCommit && <p>Candidate <code>{result.candidateCommit}</code></p>}
                      {result?.file && <p>Report <code>{result.file}</code></p>}
                      {!evidence.some(proof => proof.summary) && <p>No passing check recorded.</p>}
                      {evidence.map((proof, index) => proof.summary && proof.agent && <div key={index}>
                        <p className="whitespace-pre-wrap">{proof.summary}</p>
                        <Button size="sm" variant="outline" onClick={() => open(proof.agent!)}>Open check by {name(proof.agent)}</Button>
                      </div>)}
                    </Disclosure>
                  </div>
                </li>;
              })}
            </ol>
          </article>)}
        </section>
        <section aria-label="Agent connections">
          <h2>Agent connections</h2>
          {error && <p role="alert">{error}</p>}
          <RoadmapConnections links={links} name={name} open={open} />
          {earlier}
        </section>
      </div>
    </div>
  );
  return (
    <Dialog.Root open onOpenChange={visible => { if (!visible) close(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-[var(--resume-backdrop)]" />
        <Dialog.Popup className="hud-dialog project-activity fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 outline-none">
          <header className="activity-header">
            <Dialog.Title className="text-base font-semibold">Project activity</Dialog.Title>
            <div className="activity-actions">
              <CodebaseProjectPicker
                root={project}
                onChoose={choose}
                projects={[
                  { root: "", name: "All projects", usedAt: 0 },
                  ...Array.from(folders, ([root, label]) => ({ root, name: label, usedAt: 0 })),
                ]}
              />
              <Button size="sm" variant="outline" onClick={() => board()}>Plan on Board</Button>
            </div>
            <Dialog.Close
              render={<Button variant="ghost" size="icon-sm" />}
              aria-label="Close project activity"
              title="Close project activity"
            >
              <X aria-hidden />
            </Dialog.Close>
          </header>
          {body}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
