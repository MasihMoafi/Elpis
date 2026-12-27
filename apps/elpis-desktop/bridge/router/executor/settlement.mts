// Ported from dsh-superagent (MIT), src/executor/dsh.ts
import { workerSessionId } from "./messages.mts";
import type { Agent } from "./runtime.mts";
import { chatWorkDone, latestReport, liveTicket, runningAssignment, waitsForPerson } from "../core/index.mts";
import type { Assignment, Ticket } from "../core/index.mts";
import { resultRelay } from "../app/notices.mts";
import { collectJob, killJobs, runningJobs, stopBackground, stopSubagents, until, untilQuiet } from "./background.mts";
import type { ExecutorHost } from "./dsh.mts";
const BACKGROUND_LIMIT_MS = 30 * 60000,
  SHUTDOWN_STOP_MS = 10000;
export class WorkerSettlement {
  private readonly host: Pick<
    ExecutorHost,
    "context" | "store" | "engine" | "sessions" | "lifetime" | "closing" | "deliverChatResult"
  >;
  private readonly background: (work: Promise<void>) => Promise<void>;
  private readonly retrying: (id: string) => boolean;
  private readonly resetRetry: (id: string) => void;
  constructor(
    host: WorkerSettlement["host"],
    background: WorkerSettlement["background"],
    retrying: WorkerSettlement["retrying"],
    resetRetry: WorkerSettlement["resetRetry"],
  ) {
    this.host = host;
    this.background = background;
    this.retrying = retrying;
    this.resetRetry = resetRetry;
  }
  isStopping(id: string) {
    return this.stopping.has(id);
  }
  isSettling(id: string) {
    return this.settling.has(id);
  }
  abort(id: string) {
    this.settling.get(id)?.abort();
  }
  forget(id: string) {
    this.left.get(id)?.collect.abort();
    this.left.delete(id);
    this.personal.delete(id);
  }
  person(id: string, at: string) {
    this.personal.set(id, at);
  }
  dispose() {
    for (const look of this.settling.values()) look.abort();
    for (const { collect } of this.left.values()) collect.abort();
  }
  /**
   * The looks at background work of workers that went idle, by ticket, which hold their slots; a look ends when its worker
   * runs again or its Assignment ends.
   */
  private readonly settling = new Map<string, AbortController>();
  /** The stops of tickets' background work that run, by ticket, which a launch or a delivery of the ticket waits for. */
  private readonly stopping = new Map<string, Promise<void>>();
  /** The jobs workers left to a person when they handed off, by ticket, and the collecting of their ends. */
  private readonly left = new Map<
    string,
    {
      jobs: Set<string>;
      collect: AbortController;
    }
  >();
  /** When a person's message typed into a worker's Session last started a turn, by ticket. */
  private readonly personal = new Map<string, string>();
  /** Stop what a ticket's worker runs in the background (see `stopBackground`). */
  stopWork(ticketId: string, reason: string, keepInbox = false): Promise<void> {
    return this.track(ticketId, stopBackground(this.host.context, workerSessionId(ticketId), reason, keepInbox));
  }
  /** Launches wait for all stops to settle. Releasing a worker also requires successful cleanup. */
  private track(ticketId: string, stop: Promise<void>): Promise<void> {
    const stopped = Promise.allSettled([this.stopping.get(ticketId), stop]).then(([, result]) => {
      if (result.status === "rejected") throw result.reason;
    });
    const entry = stopped.catch(() => {}).finally(() => {
      if (this.stopping.get(ticketId) === entry) this.stopping.delete(ticketId);
    });
    this.stopping.set(ticketId, entry);
    void this.background(stopped);
    return stopped;
  }
  /** Wait for a stop of the ticket's background work that runs, unless the host stops first. */
  async stopped(ticketId: string): Promise<void> {
    const stopping = this.stopping.get(ticketId);
    if (stopping) await until(stopping, this.host.lifetime);
  }
  /**
   * On a host stop, for a bounded time: stop each loaded worker's background work, keeping its inbox; then end the collecting
   * of the jobs left to a person, which were killed, and cancel a worker turn that started meanwhile, keeping its inbox.
   */
  async shutdown(): Promise<void> {
    const agents = this.host.store.tickets
      .list()
      .map(ticket => this.host.context.agents.get(workerSessionId(ticket.id)))
      .filter((agent): agent is Agent => agent !== undefined);
    const stop = async () => {
      await Promise.allSettled(
        agents.map(agent => stopBackground(this.host.context, agent.id, "dsh-superagent stopped", true)),
      );
      for (const { collect } of this.left.values()) collect.abort();
      const running = agents.filter(agent => agent.status !== "idle");
      for (const agent of running) agent.cancel({ kind: "user" }, { keepInbox: true });
      await Promise.allSettled(running.map(agent => agent.whenIdle()));
    };
    await until(stop(), undefined, SHUTDOWN_STOP_MS);
  }
  /**
   * A worker that handed off to a person frees its slot: its subagents stop, and its shell jobs, such as a server for the
   * person, are left to the person until the Assignment ends. They hold no slot and run past any limit; their ends are
   * collected, so none wakes the worker outside a slot, and the worker reads of each at its next turn.
   */
  private handOff(ticketId: string, agent: Agent): void {
    void this.track(ticketId, stopSubagents(this.host.context, agent, true));
    const left = this.left.get(ticketId) ?? { jobs: new Set<string>(), collect: new AbortController() };
    this.left.set(ticketId, left);
    for (const job of runningJobs(this.host.context, agent.id, left.jobs)) {
      left.jobs.add(job.id);
      void this.background(
        collectJob(this.host.context, agent.id, job, left.collect.signal).then(async ended => {
          if (!ended) return;
          const note = `Your background job ${ended.name} ended: ${ended.status}.`;
          await this.host.sessions.prompt(agent.id, `ended:${job.id}`, note, { inject: "Background job ended" });
        }),
      );
    }
  }
  private relay({ id, text }: { id: string; text: string }): void {
    this.host.sessions.relay(id, text);
  }
  async workerIdle(ticket: Ticket, idle: Assignment, agent: Agent): Promise<void> {
    await agent.whenIdle();
    // A turn that failed for a passing reason goes on after its backoff, which is no end of the turn.
    if (this.retrying(idle.id) || agent.status !== "idle") return;
    // A turn that ended as turns do starts the count of passing failures again.
    this.resetRetry(idle.id);
    // The ticket while the Assignment that went idle runs it.
    const live = () => {
      const stored = this.host.store.tickets.get(ticket.id);
      return stored && liveTicket(stored) && runningAssignment(stored)?.id === idle.id ? stored : undefined;
    };
    // A worker whose last word was its result, a question for a person, or a blocked or failed report handed off to a person;
    // an Input delivered after its result or question is new work.
    const handedOff = (stored: Ticket) => {
      const assignment = runningAssignment(stored),
        report = assignment?.report;
      const since = !!assignment?.deliveredAt && !!report && assignment.deliveredAt >= report.at;
      return ((report?.state === "ready" || !!stored.attention) && !since) || waitsForPerson(stored);
    };
    const before = live();
    if (!before || this.host.closing()) return;
    // A turn a person started in the Session is the person's work, which goes on in the background as any turn's does.
    const report = runningAssignment(before)?.report,
      person = this.personal.get(ticket.id);
    // The worker read what reached it before a turn that ended: one it handed off with, or one whose background work ended.
    if (handedOff(before) && !(report && person && person > report.at)) {
      // Decided on the ticket as it was: ending the turn below may already end a chat job, and a job that has ended
      // no longer reads as one whose result is owed (11 Nov: a worker reported "201 lines" as ready, and nothing came).
      const result = report?.state === "ready" && chatWorkDone(before) ? report.summary : undefined;
      this.host.engine.turnEnded(ticket.id, idle.id);
      this.handOff(ticket.id, agent);
      if (result !== undefined) {
        const stored = this.host.store.tickets.get(ticket.id);
        if (stored && chatWorkDone(stored)) this.host.engine.completeChatTicket(ticket.id);
        this.host.deliverChatResult?.(ticket.id, result);
      }
      return;
    }
    // Its turn ends once nothing runs for it in the background, which holds its slot meanwhile: at most for the limit from
    // this idle, and until the worker runs again or the Assignment ends.
    this.settling.get(ticket.id)?.abort();
    const look = new AbortController(),
      limit = new AbortController();
    this.settling.set(ticket.id, look);
    const timer = setTimeout(() => {
      limit.abort();
    }, BACKGROUND_LIMIT_MS);
    timer.unref?.();
    let quiet: boolean,
      woken = false;
    const left = this.left.get(ticket.id)?.jobs;
    try {
      // The shell jobs that still ran when its turn ended. Unlike DSH's, the Elpis engine wakes no worker when one ends,
      // so its last words were written before their result (14 Nov: "`sleep 240` is running. I'll reply done when it
      // finishes." reached him as the result, and no reply followed).
      await this.host.context.refresh?.(agent.id);
      const owed = runningJobs(this.host.context, agent.id, left);
      quiet = await untilQuiet(
        this.host.context,
        agent,
        AbortSignal.any([this.host.lifetime, look.signal, limit.signal]),
        left,
      );
      // Once they ended, the router wakes the worker to finish, and its next turn's last words are the result.
      if (quiet && owed.length && agent.status === "idle" && live() && !this.host.closing()) {
        const names = owed.map(job => job.name).join(", ");
        const note =
          `Your background job ${names} has ended, after your turn did. Finish the job now and give your result; ` +
          "if you need its output, run it again and wait for it with write_stdin in this turn.";
        // A wake that fails delivers the last words as before, rather than nothing.
        woken = await this.host.sessions
          .prompt(agent.id, `ended:${idle.id}:${owed.map(job => job.id).join(",")}`, note, "queue")
          .then(
            () => true,
            () => false,
          );
      }
    } finally {
      clearTimeout(timer);
      if (this.settling.get(ticket.id) === look) this.settling.delete(ticket.id);
    }
    if (woken) return;
    const current = live();
    if (
      this.host.closing() ||
      look.signal.aborted ||
      (!quiet && !limit.signal.aborted) ||
      !current ||
      this.retrying(idle.id)
    )
      return;
    if (quiet) this.host.engine.turnEnded(ticket.id, idle.id);
    let stopped = "";
    if (!quiet) {
      // Its shell jobs that ran past the limit are killed, which it is told at its next turn; its subagents, whose stop would
      // wake it, go on.
      const sessionId = workerSessionId(ticket.id),
        minutes = BACKGROUND_LIMIT_MS / 60000;
      const jobs = runningJobs(this.host.context, sessionId, left).map(job => job.name);
      if (jobs.length) {
        void this.background(killJobs(this.host.context, sessionId, "The job ran past its limit", left));
        const note = `Your background jobs ran ${minutes} minutes after your turn ended and were killed: ${jobs.join(", ")}.`;
        void this.background(
          this.host.sessions.prompt(sessionId, `killed:${jobs.join(",")}`, note, { inject: "Background jobs killed" }),
        );
      }
      stopped = jobs.length
        ? `Background jobs ran ${minutes} minutes after the worker's turn ended and were killed: ${jobs.join(", ")}.`
        : `Subagents still ran ${minutes} minutes after the worker's turn ended.`;
    }
    // The worker may have reported while its turn ended; a blocked or failed report a person's message has lifted is stale.
    if (handedOff(current)) return;
    const last = agent.session
      .snapshotEvents()
      .filter(event => event.type === "assistant/message")
      .at(-1);
    const text =
      last?.type === "assistant/message"
        ? last.data.message.content
            .filter(block => block.type === "text")
            .map(block => block.text)
            .join("\n")
            .trim()
        : "";
    const said = [text, stopped].filter(Boolean).join("\n\n");
    this.host.store.atomic(() => {
      const before = latestReport(current)?.summary ?? "";
      const updated = this.host.engine.report(ticket.id, { state: "waiting", summary: said || before });
      // A quiet final after orchestrator_report is not a new status or an empty handoff.
      if (said) this.relay(resultRelay(updated, "waiting", said, undefined, this.showsResult(updated)));
      else if (!before.trim()) {
        this.relay(
          resultRelay(
            updated,
            "waiting",
            "Worker ended without a status report. Use orchestrator_ticket_request_status to request one.",
          ),
        );
      }
    });
    if (said) this.finishChat(ticket.id, said);
  }
  /** Whether the host itself shows this ticket's result to the person: a finished job he asked for in the Elpis chat. */
  private showsResult(ticket: Ticket): boolean {
    return !!this.host.deliverChatResult && chatWorkDone(ticket);
  }
  /**
   * Ends a finished Elpis chat job and puts the worker's last words in his chat. The host does this itself: on 10 Nov
   * the main Session answered a finished job in its own hidden session, so the result never reached him.
   */
  private finishChat(ticketId: string, said: string): void {
    const stored = this.host.store.tickets.get(ticketId);
    if (!stored || !chatWorkDone(stored)) return;
    this.host.engine.completeChatTicket(ticketId);
    this.host.deliverChatResult?.(ticketId, said);
  }
}
