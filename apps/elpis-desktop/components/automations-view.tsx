"use client";
// Automations (6 Nov, Masih: "we need a schedule tab in Elpis ... mimic deepseek's"): prompts Elpis sends on a schedule,
// as DeepSeek Harness's "Automation tasks". The list filters by state; New and Edit open the same form; each task has
// Run now, Pause or Resume, Edit, Delete and its past runs, each opening the chat it ran in. bridge/schedule.mjs runs them.
// A task may hold its chat's model and effort, chosen with the message box's pickers (E26, 12 Nov).
import "@/components/automations-view.css";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronRight, Pause, Pencil, Play, Square, Trash2, Zap } from "lucide-react";
import { PlusIcon } from "@/components/elpis-icons";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { scheduleSummary } from "@/lib/schedule-summary";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDelete } from "@/components/confirm-delete";
import { EffortPicker, ModelPicker } from "@/components/model-picker";
import { Choice, Segmented, SettingsEmpty, SettingsHeader, SettingsNotice } from "@/components/settings/rows";
import {
  defaultTiming,
  rruleFromDraft,
  ScheduleFields,
  timingFromRule,
  timingIssue,
  type TimingDraft,
} from "@/components/schedule-editor";
import {
  agentModelLabel,
  api,
  choiceById,
  effortsOf,
  modelLabel,
  providerChoices,
  subscriptionOf,
  type Model,
  type ProviderChoice,
  type ProviderSettings,
  type Thread,
} from "@/lib/api";
import { Row } from "@/components/schedule-pickers";
import { useElpisSettings } from "@/lib/settings-store";
import { errorText } from "@/lib/error-text.mts";
import type { Project } from "@/lib/projects";
import type { CanvasGraph } from "@/lib/canvas";
import { DEFAULT_SCHEDULE_TARGET, type ScheduledRun as Run, type ScheduleTarget } from "@/lib/scheduled-run.mts";

/** `rule` is RFC 5545 text, one DTSTART and one RRULE (bridge/schedule-rules.mjs). */
/** A workflow scheduled from the Workflows board: its id and name, and on creation the board it replays. */
export type ScheduledWorkflow = { id: string; name: string; board?: CanvasGraph };
export type Automation = {
  background?: boolean;
  id: string;
  title: string;
  prompt: string;
  cwd: string | null;
  rule: string;
  target: ScheduleTarget;
  status: "active" | "paused" | "ended";
  workflow?: ScheduledWorkflow | null;
  /** The chat it keeps using, once there is one. */
  threadId?: string | null;
  /** Its chats' model, connection and effort; none: the app's default when it runs. */
  model?: string | null;
  provider?: string | null;
  effort?: string | null;
  nextRunAt: number | null;
  lastRunAt: number | null;
  runs: Run[];
  description: string;
};

type Draft = TimingDraft & {
  title: string;
  prompt: string;
  cwd: string;
  target: Automation["target"];
  workflow: ScheduledWorkflow | null;
  /** "" for the app's default; `choiceId` is the model picker's connection. */
  model: string;
  choiceId: string;
  effort: string;
};
/** What the board hands over when he presses Schedule: the workflow, its request and its project. */
export type WorkflowPrefill = { id: string; name: string; board: CanvasGraph; request: string; cwd?: string };
const FILTERS = [
  { value: "active", label: "Active", icon: <Play aria-hidden="true" data-status="active" /> },
  { value: "paused", label: "Paused", icon: <Pause aria-hidden="true" data-status="paused" /> },
  { value: "ended", label: "Ended", icon: <Square aria-hidden="true" data-status="ended" /> },
] as const;
type Filter = (typeof FILTERS)[number]["value"];

// Up and Down stay in the same column. Left and Right use the shared button navigation.
function moveScheduleFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const { target, key } = event;
  if (!(target instanceof HTMLButtonElement) || !target.closest(".automation-heading")) return;
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(
    target.matches(".automation-delete") ? ".automation-delete:enabled" : ".automation-summary",
  ));
  const index = buttons.indexOf(target);
  if (index < 0) return;
  event.preventDefault();
  const next = key === "Home" ? 0 : key === "End" ? buttons.length - 1 : index + (key === "ArrowDown" ? 1 : -1);
  buttons[next]?.focus();
}

const TARGETS = [
  { value: "reuse", label: "One chat, reused every run" },
  { value: "new", label: "A new chat every run" },
] as const;

const blank = (from?: WorkflowPrefill | null): Draft => ({
  ...defaultTiming(),
  title: from?.name ?? "",
  prompt: from?.request ?? "",
  cwd: from?.cwd ?? "",
  target: DEFAULT_SCHEDULE_TARGET,
  workflow: from ? { id: from.id, name: from.name, board: from.board } : null,
  model: "",
  choiceId: "",
  effort: "",
});
const draftOf = (task: Automation): Draft => ({
  ...timingFromRule(task.rule),
  title: task.title,
  prompt: task.prompt,
  cwd: task.cwd ?? "",
  target: task.target,
  workflow: task.workflow ?? null,
  model: task.model ?? "",
  choiceId: task.provider ?? subscriptionOf(task.model)?.prefix ?? "",
  effort: task.effort ?? "",
});
/** The model a task's next run uses, in words: its kept chat's own, its chosen one, or the app's default. */
function modelOf(task: Automation, models: Model[], threads: Thread[]) {
  if (task.background) return { badge: "Matilda", line: "Matilda reviews this in the background and brings decisions to her pin." };
  if (task.target === "telegram") return { badge: "Matilda", line: "Important previews go to Matilda’s pin." };
  if (task.target === "matilda") return { badge: "Matilda", line: "Appears on Matilda’s pin." };
  if (task.target === "reuse" && task.threadId) {
    const chat = threads.find(thread => thread.id === task.threadId);
    return { badge: chat ? agentModelLabel(chat, models) : "", line: `on its chat's own model${chat?.model ? `, ${agentModelLabel(chat, models)}` : ""}` };
  }
  if (!task.model) return { badge: "", line: "on the app's default model" };
  const named = [modelLabel(task.model, models), task.effort].filter(Boolean).join(" · ");
  return { badge: named, line: `on ${named}` };
}
const when = (ms: number, seconds = false) =>
  new Date(ms).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" } : {}),
  });

function excerpt(text: string, limit: number) {
  const line = text.trim().replace(/\s+/gu, " ");
  return line.length > limit ? Array.from(line).slice(0, limit).join("").trimEnd() + "…" : line;
}

function Instruction({ prompt }: { prompt: string }) {
  const [full, setFull] = useState(false);
  const id = useId();
  const preview = excerpt(prompt, 160);
  const long = prompt.trim().length > 160 || prompt.trim().split("\n").length > 3;
  return <div>
    <p id={id} dir="auto" className="automation-prompt">{long && !full ? preview : prompt}</p>
    {long && <Button variant="ghost" size="sm" aria-controls={id} aria-expanded={full} onClick={() => setFull(!full)}>
      {full ? "Show less" : "Show full instruction"}
    </Button>}
  </div>;
}

function RunHistory({ task, onOpenChat }: { task: Automation; onOpenChat: (id: string) => void }) {
  const [full, setFull] = useState(false);
  const id = useId();
  if (!task.runs.length) return <p className="automation-meta">Not run yet.</p>;
  return <div className="automation-history">
    <Button size="sm" variant="ghost" aria-controls={id} aria-expanded={full} onClick={() => setFull(!full)}>
      <ChevronRight aria-hidden="true" className={full ? "rotate-90" : undefined} />
      {full ? "Hide run history" : `Run history (${task.runs.length})`}
    </Button>
    <ul className="automation-runs" id={id}>
      {(full ? task.runs : task.runs.slice(0, 1)).map((run, index) => (
        <RunHistoryRow key={`${run.threadId}-${run.turnId ?? `${run.at}-${index}`}`} run={run}
          compact={!full} title={task.title} onOpenChat={task.background ? undefined : onOpenChat} />
      ))}
    </ul>
  </div>;
}

function RunHistoryRow({ run, title, compact, onOpenChat }: {
  run: Run; title: string; compact: boolean; onOpenChat: ((id: string) => void) | undefined;
}) {
  const { threadId, result, error } = run;
  const outcome = error ? null
    : result === "completed" ? "Reply completed · outcome unverified"
    : result === "failed" ? "Reply failed"
    : result === "interrupted" ? "Reply interrupted"
    : threadId ? "Started · outcome unverified"
    : run.target === "telegram" ? "Checked locally"
    : run.target === "matilda" ? "Queued for Matilda"
    : "No chat recorded";
  return (
    <li>
      <div>
        {!compact && run.title && run.title !== title && <strong dir="auto">{run.title}</strong>}
        {compact ? <span>Last run · {when(run.at)} · </span> : <div>
          {run.scheduledFor === null ? `Manual run · ${when(run.at, true)}`
            : `Scheduled ${when(run.scheduledFor)} · Attempted ${when(run.at, true)}`}
        </div>}
        <span className={error || result === "failed" ? "automation-run-error" : "automation-meta"}>
          {error && compact ? excerpt(error, 100) : error || outcome}
        </span>
      </div>
      {threadId && onOpenChat && (
        <Button size="xs" variant="ghost" onClick={() => onOpenChat(threadId)}>
          Open chat
        </Button>
      )}
    </li>
  );
}

/** The timing comes first. The actions stay within reach even for a long instruction or custom rule. */
function AutomationForm({
  initial,
  editing,
  projects,
  models,
  choices,
  onSave,
  onCancel,
}: {
  initial: Draft;
  editing: boolean;
  projects: Project[];
  models: Model[];
  choices: ProviderChoice[];
  onSave: (draft: Draft) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initial),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const set = (patch: Partial<Draft>) => {
    setError("");
    setDraft(previous => ({ ...previous, ...patch }));
  };
  async function save() {
    setBusy(true);
    setError("");
    try {
      await onSave(draft);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  const hint = useId();
  const notice = draft.target === "matilda";
  const issue = !draft.title.trim()
    ? "Enter a name."
    : !draft.prompt.trim()
      ? draft.workflow ? "Enter a request." : "Enter an instruction."
      : timingIssue(draft);
  const heading = initial.workflow
    ? `Schedule the workflow “${initial.workflow.name}”`
    : editing
      ? "Edit automation"
      : "New automation";
  return (
    <section className="automation-form" aria-label={heading}>
      <div className="page-scroll" inert={busy}>
        <div className="automation-fields">
          <h2>{heading}</h2>
          <label className="automation-field">
            Name
            <Input
              autoFocus
              aria-label="Automation name"
              maxLength={120}
              value={draft.title}
              onChange={event => set({ title: event.target.value })}
              placeholder="Morning build check"
            />
          </label>
          {draft.target === "telegram" ? (
            <p className="automation-meta">{draft.prompt}</p>
          ) : <label className="automation-field">
            {notice ? "Reminder" : draft.workflow ? "Request" : "Instruction"}
            <Textarea
              aria-label={notice ? "Reminder" : "Automation instruction"}
              rows={3}
              value={draft.prompt}
              onChange={event => set({ prompt: event.target.value })}
              placeholder={notice ? "What should Matilda show you?" : "Check last night's CI runs and tell me what failed."}
            />
          </label>}
          <div className="automation-options">
            <ScheduleFields draft={draft} onChange={set} />
            {draft.target !== "telegram" && <section className="schedule-fields">
              <h3>{draft.workflow ? "Workspace" : notice ? "Delivery" : "Chat and model"}</h3>
              <div className="schedule-rows">
                <Row label="Run in">
                  <Choice<Automation["target"]>
                    label="Run in"
                    value={draft.target}
                    options={draft.workflow ? [...TARGETS] : [...TARGETS, { value: "matilda", label: "Matilda’s pin" }]}
                    onChange={target => set({ target })}
                  />
                </Row>
                {!notice && <Row label="Project">
                  <Choice
                    label="Project"
                    value={draft.cwd}
                    onChange={cwd => set({ cwd })}
                    options={[
                      { value: "", label: "No project" },
                      ...projects.map(project => ({ value: project.cwd, label: project.name })),
                    ]}
                  />
                </Row>}
                {/* A workflow's agents carry their own models on its board. */}
                {!draft.workflow && !notice && (
                  <Row label="Model">
                    <span className="automation-route">
                      <ModelPicker
                        choices={choices}
                        models={models}
                        model={draft.model}
                        choiceId={draft.choiceId}
                        disabled={busy}
                        onChange={choice => set({ model: choice.model, choiceId: choice.choiceId, effort: "" })}
                      />
                      {draft.model && effortsOf(draft.model, models).length > 0 && (
                        <EffortPicker
                          efforts={effortsOf(draft.model, models)}
                          value={draft.effort}
                          disabled={busy}
                          onChange={effort => set({ effort })}
                        />
                      )}
                      {draft.model && (
                        <Button variant="ghost" size="sm" disabled={busy} onClick={() => set({ model: "", choiceId: "", effort: "" })}>
                          Use the default
                        </Button>
                      )}
                    </span>
                  </Row>
                )}
              </div>
              {notice ? <p className="automation-meta">The reminder appears on Matilda’s pin without starting a chat.</p> : !draft.workflow && (
                <p className="automation-meta">
                  {draft.model
                    ? draft.target === "reuse"
                      ? "Its chat starts on this model at the first run; a chat it already uses keeps its own. " +
                        "If the model cannot run, the run fails and says why; it never uses another model."
                      : "Each run starts on this model. If the model cannot run, the run fails and says why; it never uses another model."
                    : "No model chosen: each run uses the app's default model at the time it runs."}
                </p>
              )}
            </section>}
          </div>
        </div>
      </div>
      <div className="automation-form-actions">
        <div id={hint} className="automation-meta" role={error ? "alert" : "status"}>
          {error || issue}
        </div>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          aria-describedby={hint}
          disabled={busy || !!issue}
          onClick={() => void save()}
        >
          {busy ? "Saving…" : editing ? "Save" : "Create"}
        </Button>
      </div>
    </section>
  );
}

/** `prefill` opens the form for a workflow the board handed over; `onPrefillUsed` clears it once taken. */
export function AutomationsView({
  projects,
  models,
  threads,
  onOpenChat,
  prefill,
  onPrefillUsed,
}: {
  projects: Project[];
  models: Model[];
  threads: Thread[];
  onOpenChat: (threadId: string) => void;
  prefill?: WorkflowPrefill | null;
  onPrefillUsed?: () => void;
}) {
  const [tasks, setTasks] = useState<Automation[] | null>(null),
    [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [filter, setFilter] = useState<Filter>("active"),
    [editing, setEditing] = useState<Automation | "new" | null>(null);
  const [open, setOpen] = useState<string | null>(null),
    [busy, setBusy] = useState<string | null>(null),
    [deleting, setDeleting] = useState<Automation | null>(null);
  const [fromBoard, setFromBoard] = useState<WorkflowPrefill | null>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const deleteOpener = useRef<HTMLButtonElement>(null);
  const listId = useId();
  function confirmDelete(task: Automation, opener: HTMLButtonElement) {
    deleteOpener.current = opener;
    setDeleting(task);
  }
  const previousEditor = useRef<typeof editing>(null);
  useLayoutEffect(() => {
    if (!editing && previousEditor.current) {
      (previousEditor.current === "new" ? newButton : editButton).current?.focus();
    }
    previousEditor.current = editing;
  }, [editing]);
  const settings = useElpisSettings().data;
  const choices = useMemo(() => providerChoices(models, settings as ProviderSettings | null), [models, settings]);
  // The board's Schedule button: open a new automation for that workflow, once.
  useEffect(() => {
    if (!prefill) return;
    setFromBoard(prefill);
    setEditing("new");
    onPrefillUsed?.();
  }, [prefill]);
  const load = useCallback(async () => {
    try {
      const result = await api<{ data: Automation[] }>("/automations");
      setTasks(result.data);
      setLoadError("");
    } catch (cause) {
      setLoadError(errorText(cause));
    }
  }, []);
  // A run changes a task (its next time, its runs); while the page is open it is read again every 20 seconds.
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 20_000);
    return () => clearInterval(timer);
  }, [load]);
  const replace = (task: Automation) =>
    setTasks(previous =>
      previous?.some(item => item.id === task.id)
        ? previous.map(item => (item.id === task.id ? task : item))
        : [task, ...(previous ?? [])],
    );
  async function act(task: Automation, body: Record<string, unknown>) {
    setBusy(task.id);
    setError("");
    try {
      const updated = await api<Automation>(`/automations/${task.id}`, body);
      replace(updated);
      // Keep the changed row and its next run in view after Pause or Resume.
      if (updated.status !== task.status) setFilter(current => current === task.status ? updated.status : current);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  }
  async function save(draft: Draft) {
    const fields = {
      title: draft.title,
      prompt: draft.prompt,
      cwd: draft.target === "matilda" ? null : draft.cwd || null,
      target: draft.target,
      rule: rruleFromDraft(draft, editing === "new"),
      ...(draft.target === "matilda"
        ? { model: null, provider: null, effort: null }
        : draft.workflow
        ? { workflow: draft.workflow }
        : {
            model: draft.model || null,
            provider: (draft.model && choiceById(choices, draft.choiceId)?.provider) || null,
            effort: (draft.model && draft.effort) || null,
          }),
    };
    const saved =
      editing === "new"
        ? await api<Automation>("/automations", fields)
        : await api<Automation>(`/automations/${(editing as Automation).id}`, { action: "update", ...fields });
    replace(saved);
    setEditing(null);
    setFromBoard(null);
    setOpen(saved.id);
    setFilter(saved.status);
  }
  const shown = (tasks ?? []).filter(task => task.status === filter);
  const count = tasks && `${shown.length} ${filter} ${shown.length === 1 ? "task" : "tasks"}`;
  if (editing) {
    return (
      <AutomationForm
        key={editing === "new" ? `new-${fromBoard?.id ?? ""}` : editing.id}
        initial={editing === "new" ? blank(fromBoard) : draftOf(editing)}
        editing={editing !== "new"}
        projects={projects}
        models={models}
        choices={choices}
        onSave={save}
        onCancel={() => {
          setEditing(null);
          setFromBoard(null);
        }}
      />
    );
  }
  return (
    <div className="automations page-scroll" aria-label="Scheduled">
      <SettingsHeader
        title="Scheduled"
        description="Tasks run while Elpis is open or in the tray. Missed tasks run once when Elpis reopens."
        action={
          <Button ref={newButton} onClick={() => setEditing("new")}>
            <PlusIcon aria-hidden="true" data-icon="inline-start" />
            New automation
          </Button>
        }
      />
      {loadError && <SettingsNotice tone="alert">
        {loadError} <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
      </SettingsNotice>}
      {error && <SettingsNotice tone="alert">{error}</SettingsNotice>}
      <div className="automation-filter">
        <Segmented label="Show" value={filter} onChange={setFilter} options={[...FILTERS]} />
        <span className="automation-count" role="status">
          {count ?? (!loadError && "Loading schedules…")}
        </span>
      </div>
      {tasks && !shown.length && (
        <SettingsEmpty
          title={tasks.length ? `No ${filter} automations` : "No automations yet"}
        >
          {tasks.length ? (
            <p>Choose another status to see its tasks.</p>
          ) : (
            <p>
              Create one here, or ask in any chat, for example “every weekday at 9, check the CI and tell me what
              failed”.
            </p>
          )}
        </SettingsEmpty>
      )}
      {shown.length > 0 && (
        <div className="settings-rows automation-list" onKeyDown={moveScheduleFocus}>
          <div className="automation-columns" aria-hidden="true">
            <span className="automation-title">Task</span>
            <span className="automation-cadence">Schedule</span>
            <span className="automation-when" id={`${listId}-next`}>Next run</span>
          </div>
          {shown.map(task => {
            const expanded = open === task.id,
              working = busy === task.id,
              route = modelOf(task, models, threads),
              project = task.cwd && (projects.find(item => item.cwd === task.cwd)?.name ?? task.cwd),
              timing = scheduleSummary(task),
              nextLabel = !working && timing.next ? `${listId}-next ` : "",
              detailId = `${listId}-${task.id}`;
            return (
              <div key={task.id} className="automation" data-automation-id={task.id} data-status={task.status}>
                <div className="automation-heading">
                  <Button
                    type="button"
                    variant="surface"
                    className="automation-summary"
                    aria-labelledby={`${detailId}-title`}
                    aria-describedby={`${detailId}-context ${detailId}-schedule ${nextLabel}${detailId}-when`}
                    aria-expanded={expanded}
                    aria-controls={expanded ? detailId : undefined}
                    onClick={() => setOpen(expanded ? null : task.id)}
                  >
                    <ChevronRight className="automation-chevron" aria-hidden="true" />
                    <span className="automation-identity">
                      <span className="automation-title" id={`${detailId}-title`} dir="auto">{task.title}</span>
                      <span className="automation-badges" id={`${detailId}-context`}>
                        {project && <span dir="auto">{project}</span>}
                        {task.workflow ? <span>Workflow</span> : route.badge && (
                          <span data-automation-model={task.model ?? ""} dir="auto">{route.badge}</span>
                        )}
                      </span>
                    </span>
                    <span className="automation-cadence" id={`${detailId}-schedule`}>
                      {timing.cadence}
                      {!timing.next && timing.zone && <span className="automation-zone">{timing.zone}</span>}
                    </span>
                    <span className="automation-when" id={`${detailId}-when`}>
                      {working ? <span className="automation-state">Updating…</span> : timing.next ? (
                        <span>
                          <span className="automation-next-label" aria-hidden="true">Next </span>
                          <span className="automation-next">{timing.next}</span>
                        </span>
                      ) : <span className="automation-state">
                        {task.status === "paused" ? "Paused" : task.status === "ended" ? "Ended" : "No next run"}
                      </span>}
                      {!working && timing.next && timing.zone && <span className="automation-zone">{timing.zone}</span>}
                    </span>
                  </Button>
                  <Tooltip content="Delete automation">
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      className="automation-delete"
                      aria-label={`Delete ${task.title}`}
                      disabled={working}
                      onClick={event => confirmDelete(task, event.currentTarget)}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </Tooltip>
                </div>
                {expanded && (
                  <div id={detailId} className="automation-detail" onKeyDown={event => {
                    if (event.key !== "Escape" || event.defaultPrevented) return;
                    event.preventDefault();
                    event.currentTarget.closest(".automation")?.querySelector<HTMLButtonElement>(".automation-summary")?.focus();
                    setOpen(null);
                  }}>
                    {!task.background && <Instruction prompt={task.prompt} />}
                    <p className="automation-meta">
                      {task.background || task.target === "telegram" || task.target === "matilda" ? route.line : (
                        <>
                          {task.target === "reuse" ? "Runs in one chat" : "A new chat each run"}
                          {task.workflow ? "" : ` ${route.line}`}
                        </>
                      )}
                      {project ? ` · ${project}` : ""}
                    </p>
                    <div className="automation-actions">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={working}
                        onClick={() => void act(task, { action: "run" })}
                      >
                        <Zap />
                        Run now
                      </Button>
                      {task.status !== "ended" && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={working}
                          onClick={() =>
                            void act(task, {
                              action: "update",
                              status: task.status === "active" ? "paused" : "active",
                            })
                          }
                        >
                          {task.status === "active" ? (
                            <>
                              <Pause />
                              Pause
                            </>
                          ) : (
                            <>
                              <Play />
                              Resume
                            </>
                          )}
                        </Button>
                      )}
                      <Button ref={editButton} size="icon-sm" variant="ghost" aria-label="Edit" title="Edit automation" disabled={working} onClick={() => setEditing(task)}>
                        <Pencil aria-hidden="true" />
                      </Button>
                      <Button size="sm" variant="ghost" disabled={working} onClick={event => confirmDelete(task, event.currentTarget)}>
                        <Trash2 />
                        Delete
                      </Button>
                    </div>
                    <RunHistory task={task} onOpenChat={onOpenChat} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      <ConfirmDelete
        request={deleting}
        names={deleting ? [deleting.title] : []}
        noun="automation"
        alwaysConfirm
        finalFocus={() => deleteOpener.current?.isConnected ? deleteOpener.current : newButton.current}
        description="Its schedule and run list go; the chats it ran in stay."
        onDelete={async task => {
          await api(`/automations/${task.id}`, { action: "delete" });
          setTasks(previous => previous?.filter(item => item.id !== task.id) ?? previous);
        }}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
}
