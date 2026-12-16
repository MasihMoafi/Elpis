"use client";

import { createContext, useContext, useMemo, type ComponentProps, type ReactNode } from "react";
import { agentLabel, taskOf, type Thread } from "@/lib/api";
import { recordedAgentName } from "@/lib/agent-runs.mts";
import { agentState, stateLabels } from "@/lib/agents";
import type { TaskPlan } from "@/components/task-list";
import { Tooltip } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

type Activity = {
  plans: Record<string, TaskPlan>;
  activeTurns: Record<string, string>;
  activity: Record<string, string>;
  workflowSteps: ReadonlyMap<string, { title: string }>;
  waitingIds: ReadonlySet<string>;
};
const Tasks = createContext<(Activity & { byId: ReadonlyMap<string, Thread> }) | null>(null);

export function AgentTasks({ children, threads, plans, activeTurns, activity, workflowSteps, waitingIds }: Activity & {
  children: ReactNode;
  threads: Thread[];
}) {
  const byId = useMemo(() => new Map(threads.map(thread => [thread.id, thread])), [threads]);
  const value = useMemo(() => ({ byId, plans, activeTurns, activity, workflowSteps, waitingIds }),
    [byId, plans, activeTurns, activity, workflowSteps, waitingIds]);
  return <Tasks.Provider value={value}>{children}</Tasks.Provider>;
}

// Activity strings may contain a command, prompt, message or search query. Only reuse the action.
export function agentAction(activity?: string) {
  if (!activity) return;
  if (/^(Thinking…|Writing…|Changing \d+ files?)$/.test(activity)) return activity;
  if (activity.startsWith("Running:")) return "Running a command";
  if (activity.startsWith("Using ")) return "Using a tool";
  if (activity.startsWith("Starting agent:")) return "Starting an agent";
  if (activity.startsWith("Searching:")) return "Searching the web";
}

function useTask(id: string, selected?: Thread) {
  const tasks = useContext(Tasks);
  const thread = tasks?.byId.get(id) ?? selected;
  const state = thread && agentState(thread, tasks?.waitingIds);
  const name = thread && recordedAgentName(thread);
  const named = thread && name && name !== thread.agentNickname && name !== agentLabel(thread) ? name : undefined;
  // A chat preview can be a private kickoff. Use only user-facing task fields.
  const recorded = tasks?.workflowSteps.get(id)?.title;
  const assignment = thread?.workflowTaskTitle?.trim() || (recorded !== "Step" && recorded) ||
    named || (thread && taskOf(thread)) || undefined;
  const plan = tasks?.plans[id];
  const turn = tasks?.activeTurns[id];
  const step = plan && turn === plan.turnId && plan.steps.find(entry => entry.status === "inProgress")?.step;
  const now = state === "working" ? step || agentAction(tasks?.activity[id]) : undefined;
  return { assignment, now, status: state && stateLabels[state], identity: thread && agentLabel(thread) };
}

function short(text: string, limit = 110) {
  const line = text.replace(/\s+/gu, " ").trim();
  const chars = Array.from(line);
  return chars.length <= limit ? line : chars.slice(0, limit - 1).join("").replace(/\s+\S*$/u, "") + "…";
}

export function AgentTaskTooltip({ id, metadata, children, keyboardFocused, taskTitle, sentence = false }: {
  sentence?: boolean;
  id: string;
  metadata: string;
  taskTitle?: string | undefined;
  children: ComponentProps<typeof Tooltip>["children"];
  keyboardFocused?: boolean | undefined;
}) {
  const { assignment: loaded, now, identity } = useTask(id);
  const assignment = loaded || taskTitle;
  return (
    <Tooltip keyboardFocused={keyboardFocused}
      content={<span className="wrap-anywhere" dir="auto">{assignment ? `Assigned · ${short(assignment, sentence ? 180 : 110)}` : identity || "Agent"}</span>}
      detail={<>
        {now && <span className="block wrap-anywhere text-foreground" dir="auto">Now · {short(now)}</span>}
        <span className="block wrap-anywhere" dir="auto">{[assignment && identity, metadata].filter(Boolean).join(" · ")}</span>
      </>}>
      {children}
    </Tooltip>
  );
}

export function AgentAssignment({ thread }: { thread: Thread }) {
  const { assignment, now, status } = useTask(thread.id, thread);
  if (!assignment && !now) return null;
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="link" size="xs" />}>Assignment</PopoverTrigger>
      <PopoverContent aria-label="Agent assignment" className="grid max-h-(--available-height) gap-2 overflow-auto p-3 text-sm wrap-anywhere">
        {assignment && <p dir="auto"><strong className="block">Assigned</strong><span>{assignment}</span></p>}
        {now && <p dir="auto"><strong className="block">Now</strong><span>{now}</span></p>}
        <span className="text-xs text-muted-foreground">{status}</span>
      </PopoverContent>
    </Popover>
  );
}
