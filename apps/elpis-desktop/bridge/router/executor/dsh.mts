import { WorkerRetries } from "./worker-retries.mts";

export { transient } from "./transient.mts";
import { WorkerSlots } from "./worker-slots.mts";
export { WorkerSlots } from "./worker-slots.mts";
import { WorkerSettlement } from "./settlement.mts";
import { prepareDirectory, PrepareFailed } from "./workspace.mts";
import {
  workerSessionId,
  ticketOfSession,
  sourceTrigger,
  ticketExecution,
  ASSIGNMENT_CHARS,
  capped,
  triggerMessage,
  batchLine,
  batchOf,
  RETRIED,
  inputResource,
  inputMessage,
} from "./messages.mts";
export {
  workerSessionId,
  ticketOfSession,
  sourceTrigger,
  mandateInstructions,
  ticketExecution,
  triggerMessage,
  batchLine,
  batchOf,
  inputResource,
  inputMessage,
} from "./messages.mts";
// Ported from dsh-superagent (MIT), src/executor/dsh.ts
/** DSH executor: manages one persistent worker session and workspace directory per ticket. */

import type { Context, Agent } from "./runtime.mts";
import { stat } from "node:fs/promises";

import { latestAssignment, liveTicket, runningAssignment, waitsForPerson } from "../core/index.mts";
import type {
  AssessmentOutcome,
  Assignment,
  EngineForExecutor,
  Executor,
  Ticket,
  TicketInput,
  Trigger,
} from "../core/index.mts";
import type { Deployment as Machine } from "../infra/types.mts";

import type { ExecutorStore as Store } from "./store.mts";
import { Later, type Effects } from "./effects.mts";
import { type Variable } from "./execution-environment.mts";
import type { Sessions } from "./sessions.mts";

import { resultRelay } from "../app/notices.mts";
import type { HealthEntry } from "../infra/health.mts";
import { cancelled } from "./background.mts";

const now = (): string => new Date().toISOString();
/** True when an input comes from a person (a non-context human trigger or a direct text input such as a status request). */
const fromPerson = (input?: TicketInput): boolean =>
  input?.kind === "trigger" ? !!input.human && !input.context : input?.kind === "text";
/** Host dependencies used by `DshExecutor`. */
export interface ExecutorHost {
  /** DSH Cordis context: agents and their events, and the subprocess service used to run prepare commands. */
  readonly context: Context;
  /** Where the Executor reports what happened to Assignments and Inputs. */
  readonly engine: Pick<
    EngineForExecutor,
    | "assignmentStarted"
    | "inputsDelivered"
    | "inputsRead"
    | "turnEnded" | "completeChatTicket"
    | "deliveryFailed"
    | "report"
    | "assignmentInterrupted"
  >;
  readonly store: Pick<Store, "tickets" | "triggers" | "settings" | "atomic" | "afterCommit">;
  /** Durable effect queue through which launches and input deliveries run. */
  readonly effects: Pick<Effects, "enqueue" | "handle">;
  /** The `worker` health entry, which reports whether background worker event handling failed. */
  readonly health: HealthEntry;
  readonly machine: Pick<Machine, "stateDir">;
  readonly lifetime: AbortSignal;
  /** Session manager for worker sessions and for relaying worker reports to the main Session. */
  readonly sessions: Pick<Sessions, "ensure" | "prompt" | "promptedId" | "relay" | "holds" | "releaseWorker">;
  closing(): boolean;
  /** Whether processing is paused, which holds launches and input deliveries. */
  paused(): boolean;
  /** Execution environment variables for `ticket`, passed to its workspace prepare command. */
  environment(ticket: Ticket): Variable[];
  processEnvironment?(): Record<string, string | undefined>;
  sourceLink(
    trigger: Trigger,
    signal?: AbortSignal,
  ): Promise<{ source_url?: string; source_url_read?: string; source_text?: string }>;
  /** Stored Trigger of the message `trigger` replies to, when it replies to one. */
  repliedTo(trigger: Trigger): Trigger | undefined;
  /** Shows a finished Elpis chat job's result to the person who asked, in the worker's own words. */
  deliverChatResult?(ticketId: string, text: string): void;
}

/**
 * Executes ticket assignments in persistent per-ticket DSH worker sessions and isolated workspace directories.
 * Queues launches and input deliveries through Effects, manages concurrency with WorkerSlots, listens for `agent/status`,
 * `agent/inbox/claimed`, `session/event` and `agent/error` events on the Cordis context, and reports status transitions back to Engine.
 * Runtime, Engine, worker tools, and management routes use this class to prepare, launch, deliver to, stop, and resume ticket assignments.
 */
export class DshExecutor implements Executor {
  private readonly disposers: (() => void)[] = [];
  private readonly slots: WorkerSlots;
  /** Registers the `launch` and `delivery` effect handlers; both are held (concurrency limit 0) while processing is paused. */
  private readonly retrying: WorkerRetries;
  private readonly settlement: WorkerSettlement;
  private readonly host: ExecutorHost;
  constructor(host: ExecutorHost) {
    this.host = host;
    this.retrying = new WorkerRetries(host, {
      running: ticket => this.running(ticket),
      reserve: id => this.slots.reserve(id, "wake"),
      free: id => this.slots.free(id),
      background: work => this.background(work),
      failed: (id, summary) => this.failed(id, summary),
    });
    this.settlement = new WorkerSettlement(
      host,
      work => this.background(work),
      id => this.retrying.has(id),
      id => this.retrying.reset(id),
    );
    this.slots = new WorkerSlots(
      () =>
        host.store.tickets
          .open()
          .filter(ticket => this.running(ticket))
          .map(ticket => ticket.id),
      () => host.store.settings().executor.maxWorkers,
    );
    // Each launch reserves a worker slot so launches run concurrently while slots are free.
    host.effects.handle("launch", payload => this.launchQueued(payload), {
      limit: () => (host.paused() ? 0 : this.slots.launches()),
      retry: [5000, 300_000],
    });
    // Failed input deliveries are recorded on the ticket itself rather than reported through the `delivery` effect health entry (`quiet: true`).
    host.effects.handle("delivery", payload => this.deliverQueued(payload.ticketId), {
      limit: () => (host.paused() ? 0 : 4),
      quiet: true,
    });
  }
  /** Populates a newly accepted ticket's `execution` attributes (worktree name, workspace directory, and assignment text). */
  prepare(ticket: Ticket, outcome: Extract<AssessmentOutcome, { kind: "accept" }>): Ticket {
    return {
      ...ticket,
      execution: ticketExecution(ticket, outcome, this.host.store.settings(), this.host.machine.stateDir),
    };
  }
  /** Enqueues a `launch` effect for an accepted or resumed assignment; launches start in queue order as worker slots free up. */
  start(ticket: Ticket, assignment: Assignment): void {
    this.host.effects.enqueue("launch", assignment.id, { ticketId: ticket.id, assignmentId: assignment.id });
  }
  /** Enqueues a `delivery` effect to steer pending inputs into `ticket`'s running worker session. */
  deliver(ticket: Ticket, _assignment: Assignment): void {
    this.host.effects.enqueue("delivery", ticket.id, { ticketId: ticket.id });
  }
  /** Launches a queued assignment unless its ticket ended or a newer assignment replaced it meanwhile. */
  private async launchQueued({ ticketId, assignmentId }: { ticketId: string; assignmentId: string }): Promise<void> {
    const ticket = this.host.store.tickets.get(ticketId);
    const assignment = ticket && latestAssignment(ticket);
    if (!ticket || !liveTicket(ticket) || assignment?.id !== assignmentId || assignment.state !== "pending") return;
    this.slots.reserve(ticketId, "launch");
    try {
      await this.launch(ticket, assignment);
      this.retrying.reset(`launch:${assignmentId}`);
    } catch (error) {
      // Shutdown or pause re-queues the launch for resume, and transient network/provider errors retry with backoff.
      // A failed prepare command is not retried automatically because an existing directory counts as prepared, so retrying
      // would treat whatever a failed prepare command left behind in the directory as a prepared workspace; instead the
      // ticket is marked failed and waits until new human input or an explicit retry arrives.
      if (this.host.closing() || error instanceof Later) throw error;
      if (!(error instanceof PrepareFailed) && this.retrying.retry(`launch:${assignmentId}`, error)) throw error;
      this.launchFailed(ticketId, assignmentId, error);
    } finally {
      this.slots.free(ticketId);
    }
  }
  /**
   * Delivers queued inputs to a running assignment one by one, re-reading ticket state before each delivery so delivery
   * stops immediately if the ticket ended or another assignment took over.
   */
  private async deliverQueued(ticketId: string): Promise<void> {
    // A stop of the worker's background work ends with a cancel, which would drop what is delivered meanwhile.
    await this.settlement.stopped(ticketId);
    const first = this.host.store.tickets.get(ticketId);
    const target = first && liveTicket(first) ? runningAssignment(first) : undefined;
    if (!first || !target || !first.undelivered.length) return;
    let woken = false;
    try {
      for (;;) {
        const ticket = this.host.store.tickets.get(ticketId);
        const assignment = ticket && liveTicket(ticket) ? runningAssignment(ticket) : undefined;
        const inputId = ticket?.undelivered[0];
        if (!ticket || !assignment || inputId === undefined) return;
        // Waking an idle worker reserves a slot (including the extra slot reserved for human follow-ups).
        const sessionId = workerSessionId(ticketId);
        if (!woken && !this.running(ticket)) {
          // A person's message wakes its worker ahead of new launches, in the slot kept for it.
          const person = ticket.undelivered.some(id => fromPerson(ticket.inputs.find(item => item.id === id)));
          this.slots.reserve(ticketId, person ? "person" : "wake");
          woken = true;
        }
        const input = ticket.inputs.find(item => item.id === inputId);
        try {
          // Recreate the worker session if it was externally deleted.
          if (!this.host.context.agents.get(sessionId)) {
            await this.host.sessions.ensure(sessionId, ticket.execution?.directory ?? "", ticket.title, "worker");
          }
          if (input) await this.deliverInput(ticket, assignment, input);
        } catch (error) {
          if (this.host.closing() || error instanceof Later) throw error;
          const current = this.host.store.tickets.get(ticketId);
          if (!current || !liveTicket(current) || runningAssignment(current)?.id !== assignment.id) return;
          this.host.engine.deliveryFailed(ticketId, assignment.id, String(error));
          throw error;
        }
        this.host.engine.inputsDelivered(ticketId, assignment.id, [inputId]);
      }
    } finally {
      if (woken) this.slots.free(ticketId);
    }
  }
  private async deliverInput(ticket: Ticket, assignment: Assignment, input: TicketInput): Promise<void> {
    // Re-check right before session delivery because the ticket may have ended while awaiting `sourceLink`.
    const live = () => {
      const current = this.host.store.tickets.get(ticket.id);
      if (!current || !liveTicket(current) || runningAssignment(current)?.id !== assignment.id)
        throw new Error("The ticket ended or another Assignment took it over");
      // A stop of the worker's background work that started meanwhile ends with a cancel, which would drop the Input.
      if (this.settlement.isStopping(ticket.id)) throw new Later("The worker's background work is stopping");
    };
    live();
    const trigger = input.kind === "trigger" ? await this.triggerCard(ticket, input.triggerId, input.note) : undefined;
    const message = inputMessage(input, trigger);
    if (message === undefined) return;
    const text =
      message.length > ASSIGNMENT_CHARS
        ? JSON.stringify(capped(message, ASSIGNMENT_CHARS, inputResource(ticket.id, input.id)))
        : message;
    await this.host.sessions.prompt(workerSessionId(ticket.id), input.id, text, "steer", live);
  }
  /** Formats a trigger on `ticket` for the worker, including a preview of the replied-to message when the worker has not yet seen it. */
  private async triggerCard(ticket: Ticket, triggerId: string, note?: string): Promise<object | undefined> {
    const trigger = this.host.store.triggers.get(triggerId);
    if (!trigger) return undefined;
    const parent = this.host.repliedTo(trigger);
    const seen =
      parent &&
      (parent.id === ticket.origin.triggerId ||
        ticket.inputs.some(item => item.kind === "trigger" && item.triggerId === parent.id));
    return triggerMessage(trigger, await this.host.sourceLink(trigger), note, seen ? undefined : parent);
  }
  /**
   * After the ending transaction commits (so a rollback leaves the worker working, and a launch the same transaction queued
   * starts after it): ends the look at its background work, cancels its turn unless its last word was a `ready` or `dropped`
   * report with no Input delivered since, and stops its shell jobs and subagents, including jobs it left to a person.
   */
  stop(ticket: Ticket, assignment: Assignment, reason: string): void {
    this.retrying.reset(assignment.id);
    this.retrying.reset(`launch:${assignment.id}`);
    const report = assignment.report;
    const busy = !!assignment.deliveredAt && !!report && assignment.deliveredAt >= report.at;
    const ownTurn = (report?.state === "ready" || report?.state === "dropped") && !busy;
    const sessionId = workerSessionId(ticket.id);
    this.host.store.afterCommit(() => {
      this.settlement.abort(ticket.id);
      if (!ownTurn) this.host.context.agents.get(sessionId)?.cancel({ kind: "user" }, { keepInbox: false });
      // Its shell jobs and subagents stop with it, also those of a worker that ends its own turn.
      const stopped = this.settlement.stopWork(ticket.id, reason);
      if (ticket.ended) this.host.sessions.releaseWorker(ticket.id, ticket.ended.at, stopped);
      this.settlement.forget(ticket.id);
    });
  }
  /** Number of open tickets whose worker holds a worker slot: its turn runs, or its shell jobs or subagents still run after its turn ended. */
  activeCount(): number {
    return this.host.store.tickets.open().filter(ticket => this.running(ticket)).length;
  }
  /** Whether a ticket's worker holds a worker slot: its turn runs, or its shell jobs or subagents do after its turn ended. */
  private running(ticket: Ticket): boolean {
    if (!runningAssignment(ticket)) return false;
    return (
      this.host.context.agents.get(workerSessionId(ticket.id))?.status === "running" ||
      this.settlement.isSettling(ticket.id)
    );
  }
  /** Marks a ticket failed after its launch fails; the ticket waits until new human input or an explicit retry arrives. */
  private launchFailed(ticketId: string, assignmentId: string, error: unknown): void {
    const ticket = this.host.store.tickets.get(ticketId);
    if (!ticket || !liveTicket(ticket) || latestAssignment(ticket)?.id !== assignmentId) return;
    this.failed(ticketId, String(error));
  }
  /** Records a `failed` report on the ticket and relays the failure to the main Session in one transaction. */
  private failed(ticketId: string, summary: string): void {
    this.host.store.atomic(() => {
      const updated = this.host.engine.report(ticketId, { state: "failed", summary });
      this.relay(resultRelay(updated, "failed", summary));
    });
  }
  private relay({ id, text }: { id: string; text: string }): void {
    this.host.sessions.relay(id, text);
  }
  private async launch(ticket: Ticket, assignment: Assignment): Promise<void> {
    const current = () => {
      if (this.host.closing()) throw new Error("dsh-superagent is stopping");
      if (this.host.paused()) throw new Later("Processing is paused");
      const stored = this.host.store.tickets.get(ticket.id);
      return !!stored && liveTicket(stored) && latestAssignment(stored)?.id === assignment.id;
    };
    const source = sourceTrigger(this.host, ticket);
    const workspace = ticket.execution?.directory ?? "";
    if (!current()) return;
    // Prepare the workspace directory once; an existing directory counts as already prepared, including worktrees created before `prepare` commands existed.
    if (
      !(await stat(workspace).then(
        () => true,
        () => false,
      ))
    ) {
      await prepareDirectory(this.host, ticket);
      if (!current()) return;
    }
    if (!current()) return;
    const sessionId = workerSessionId(ticket.id);
    const agent = await this.host.sessions.ensure(sessionId, workspace, ticket.title, "worker");
    if (!current()) return;
    // The background work of the Assignment this one replaces stops first, so its end does not clear this one's message.
    await this.settlement.stopped(ticket.id);
    if (!current()) return;
    // A message put back for this Assignment may still wait in the Session, kept by a restart's cancel or persisted across a
    // crash, where this launch's message would take it into a step beside the copy delivered next: that copy is the only one.
    for (const id of this.host.store.tickets.get(ticket.id)?.undelivered ?? [])
      agent.inbox.remove(this.host.sessions.promptedId(id));
    // The first message holds the assignment and the source Trigger; a later Assignment's says only what is new, unless the
    // Session lost the first, such as when someone deleted it.
    const first = `assignment:${ticket.id}`;
    const later = ticket.assignments.length > 1;
    const told = later && (await this.host.sessions.holds(sessionId, first));
    if (!current()) return;
    const retried = ticket.assignments.at(-2)?.endedReason === "retried" ? { note: RETRIED } : {};
    const assignmentText = ticket.execution?.assignment ?? "";
    const { text: brief, chars, read } = capped(assignmentText, ASSIGNMENT_CHARS, `ticket/${ticket.id}/assignment`);
    const card = told || !source ? undefined : await this.triggerCard(ticket, source.id);
    if (!current()) return;
    const batch = told ? [] : batchOf(this.host, ticket).map(batchLine);
    const text = told
      ? JSON.stringify({ ticket_id: ticket.id, assignment: ticket.assignments.length, ...retried })
      : JSON.stringify({
          ticket_id: ticket.id,
          title: ticket.title,
          ...(brief ? { assignment: brief } : {}),
          ...(read ? { assignment_chars: chars, assignment_read: read } : {}),
          ...(card ? { trigger: card } : {}),
          ...(batch.length ? { batch } : {}),
          ...retried,
        });
    const requestId = later ? `assignment:${ticket.id}:${assignment.id}` : first;
    await this.host.sessions.prompt(
      sessionId,
      requestId,
      text,
      "queue",
      () => {
        if (!current()) throw new Error("Launch authorization changed before worker delivery");
      },
      () => {
        this.host.engine.assignmentStarted(ticket.id, assignment.id);
      },
    );
    this.host.engine.assignmentStarted(ticket.id, assignment.id);
  }
  /** Returns the stored ticket for `agent` when it is a worker session, or undefined otherwise. */
  private ticketOf(agent: Agent): Ticket | undefined {
    const ticketId = ticketOfSession(agent.id);
    return ticketId === undefined ? undefined : this.host.store.tickets.get(ticketId);
  }
  /** Subscribes to host `agent/status`, `agent/inbox/claimed`, `session/event` and `agent/error` events for worker sessions. Call once at startup. */
  install(): void {
    const ctx = this.host.context;
    this.disposers.push(
      ctx.on("agent/status", ({ agent, status }) => {
        // A turn that starts ends the look at its worker's background work; the turn's own idle looks afresh.
        if (status === "running") {
          this.settlement.abort(ticketOfSession(agent.id) ?? "");
          return;
        }
        // The turn a stop of the worker's subagents woke and cancelled is no turn of the worker's.
        if (status !== "idle" || cancelled.delete(agent) || this.host.closing()) return;
        const ticket = this.ticketOf(agent);
        const assignment = ticket && runningAssignment(ticket);
        if (ticket && assignment && liveTicket(ticket))
          void this.background(this.settlement.workerIdle(ticket, assignment, agent));
      }),
    );
    // A person's message typed into a worker's Session, which the ticket does not record.
    this.disposers.push(
      ctx.on("agent/inbox/claimed", ({ agent, message }) => {
        const ticketId = ticketOfSession(agent.id);
        if (ticketId !== undefined && message.source.kind === "user") this.settlement.person(ticketId, now());
      }),
    );
    // The Inputs a message of dsh-superagent's carries, which its worker reads once the Session took the message into its
    // history: a step that claimed it may be cancelled or fail before, which drops it.
    this.disposers.push(
      ctx.on("session/event", (session, event) => {
        const ticketId = ticketOfSession(session.id);
        if (
          event.type !== "user/message" ||
          ticketId === undefined ||
          event.data.source.kind !== "dsh-superagent" ||
          this.host.closing()
        )
          return;
        const message = event.data;
        void this.background(
          Promise.resolve().then(() => {
            const read =
              this.host.store.tickets
                .get(ticketId)
                ?.inputs.filter(
                  input =>
                    input.kind === "trigger" && !input.readAt && this.host.sessions.promptedId(input.id) === message.id,
                )
                .map(input => input.id) ?? [];
            if (read.length) this.host.engine.inputsRead(ticketId, read);
          }),
        );
      }),
    );
    this.disposers.push(
      ctx.on("agent/error", ({ agent, error }) => {
        const ticket = this.ticketOf(agent);
        const assignment = ticket && runningAssignment(ticket);
        if (!ticket || !assignment || !liveTicket(ticket) || this.host.closing()) return;
        if (this.retrying.retry(assignment.id, error)) {
          this.retrying.resumeAfter(ticket.id, assignment.id, error);
          return;
        }
        void this.background(
          Promise.resolve().then(() => {
            this.failed(ticket.id, String(error));
          }),
        );
      }),
    );
  }
  /** Unsubscribes from host agent events and clears any pending transient-retry timers. */
  dispose(): void {
    for (const dispose of this.disposers.splice(0)) dispose();
    this.settlement.dispose();
    this.retrying.dispose();
  }
  /**
   * Reconciles running and pending assignments across open tickets after a host restart: notifies Engine of interrupted
   * running assignments and re-queues pending launches (which earlier versions may have kept outside the effect queue),
   * while failed launches (`waitsForPerson`) wait for a person's message or a retry.
   */
  resume(): void {
    // Launch pending tickets oldest first (in acceptance order).
    for (const ticket of this.host.store.tickets.open().sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      const running = runningAssignment(ticket),
        latest = latestAssignment(ticket);
      if (running) {
        // A restart within this process left DSH's Sessions, jobs and subagents running: they stop first. The inbox keeps an
        // Input that was handed over but not yet taken.
        this.host.context.agents.get(workerSessionId(ticket.id))?.cancel({ kind: "user" }, { keepInbox: true });
        void this.settlement.stopWork(ticket.id, "dsh-superagent restarted", true);
        this.host.engine.assignmentInterrupted(ticket.id, running.id);
      } else if (latest?.state === "pending" && !waitsForPerson(ticket)) this.start(ticket, latest);
    }
  }
  /** Runs background worker event handling and updates the `worker` health entry on failure or recovery. */
  private background(work: Promise<void>): Promise<void> {
    const { health } = this.host;
    return work.then(
      () => {
        if (health.get()?.state === "error")
          health.set({ state: "ready", detail: "Worker events are handled", at: now() });
      },
      (error: unknown) => {
        health.set({ state: "error", detail: String(error), at: now() });
      },
    );
  }
  async shutdown(): Promise<void> {
    await this.settlement.shutdown();
  }
}
