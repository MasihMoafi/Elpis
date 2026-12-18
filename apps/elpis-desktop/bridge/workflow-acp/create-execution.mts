import type { AcpControl, ModelRoute } from "./types.mts";
import type { createRunOutputs } from "./create-run-outputs.mts";
import type { createRunStorage } from "./create-run-storage.mts";
import type { createNodeRouting } from "./create-node-routing.mts";
import type { createRunProgress } from "./create-run-progress.mts";
import type { createSupervision } from "./create-supervision.mts";
import type { createReplanning } from "./create-replanning.mts";
import type { createReview } from "./create-review.mts";
import fs from "node:fs/promises";
import path from "node:path";
import { PER_PARENT } from "../../lib/workflow-limits.mts";
import { checkLedgerStep } from "../project-ledger.mts";
import { BridgeError } from "../validate.mts";
import { WorkflowScopeError, workflowWorktrees } from "../workflow-worktrees.mts";
import type { StoredTask, WorkflowRecord, Root, WorkflowOptions } from "./types.mts";
import { ended, settled } from "./status.mts";
import { ledgerFile, projectFolder, requirePassingCheck } from "./validation.mts";

export function createExecution({
  handed,
  save,
  runNode,
  timeoutMs,
  permission,
  progress,
  controls,
  cancelCheckpoints,
  supervise,
  spill,
  queueSupervision,
  decide,
  reviewCompletion,
  logLine,
  budget,
  finishCheckpoints,
  reviewAndMerge,
  freeRun,
  progressTimers,
  supervision,
  routeSnapshots,
  exhaustedProviders,
  active,
  stateDir,
  records,
  onEnd,
}: {
  handed: ReturnType<typeof createRunOutputs>["handed"];
  save: ReturnType<typeof createRunStorage>["save"];
  runNode: ReturnType<typeof createNodeRouting>["runNode"];
  timeoutMs: WorkflowOptions["timeoutMs"];
  permission: ReturnType<typeof createRunProgress>["permission"];
  progress: ReturnType<typeof createRunProgress>["progress"];
  controls: Map<string, AcpControl>;
  cancelCheckpoints: ReturnType<typeof createSupervision>["cancelCheckpoints"];
  supervise: ReturnType<typeof createSupervision>["supervise"];
  spill: ReturnType<typeof createRunOutputs>["spill"];
  queueSupervision: ReturnType<typeof createSupervision>["queueSupervision"];
  decide: ReturnType<typeof createReplanning>["decide"];
  reviewCompletion: ReturnType<typeof createReplanning>["reviewCompletion"];
  logLine: ReturnType<typeof createRunProgress>["logLine"];
  budget: NonNullable<WorkflowOptions["budget"]>;
  finishCheckpoints: ReturnType<typeof createSupervision>["finishCheckpoints"];
  reviewAndMerge: ReturnType<typeof createReview>["reviewAndMerge"];
  freeRun: ReturnType<typeof createRunStorage>["freeRun"];
  progressTimers: Map<string, NodeJS.Timeout>;
  supervision: Map<string, Promise<unknown>>;
  routeSnapshots: Map<string, Promise<ModelRoute[]>>;
  exhaustedProviders: Map<string, Set<string>>;
  active: Map<string, AbortController>;
  stateDir: NonNullable<WorkflowOptions["stateDir"]>;
  records: Map<string, WorkflowRecord>;
  onEnd: WorkflowOptions["onEnd"];
}) {
  async function execute(record: WorkflowRecord, root: Root, controller: AbortController, resuming = false) {
    let isolation: Awaited<ReturnType<typeof workflowWorktrees>> | null = null;
    let prepared: WorkflowRecord["review"];
    const inflight = new Set<Promise<void>>();
    const childLimit = Math.min(record.maxConcurrency ?? PER_PARENT, PER_PARENT);
    // When the run deadline expires, stop all agents and record the reason.
    // Each agent also has its own maxRuntimeSeconds.
    let overTime = false;
    const endsAt = record.runLimitSeconds
      ? (resuming ? Date.now() : record.startedAt) + record.runLimitSeconds * 1000
      : null;
    const deadline = endsAt
      ? setTimeout(
          () => {
            overTime = true;
            controller.abort();
          },
          Math.max(0, endsAt - Date.now()),
        )
      : null;
    // Agents are told the time left, so they finish inside the limit instead of being cut off by it (29 Oct: "agents are,
    // should be, forced to finish in that designated time").
    const minutesLeft = () => {
      const n = Math.max(1, Math.floor((endsAt! - Date.now()) / 60000));
      return `${n} minute${n === 1 ? "" : "s"}`;
    };
    const timeLeft = () =>
      endsAt
        ? `Time left for the whole run: about ${minutesLeft()}. Finish well inside it; if time is short, return your best complete result now rather than start long work.`
        : null;
    try {
      isolation = record.isolation
        ? await workflowWorktrees(
            root.cwd,
            record.id,
            resuming ? (record as Parameters<typeof workflowWorktrees>[2]) : undefined,
          )
        : null;
      if (isolation) record.worktreeBase = isolation.base;
      let previous = new Map<string, { answer: string; file?: string }>();
      for (let round = resuming ? record.round : 1; round <= (record.roundLimit ?? 1); round++) {
        record.round = round;
        const answers = new Map<string, { answer: string; file?: string }>(),
          running = new Map<string, Promise<void>>();
        record.tasks.forEach(task => {
          if (task.cancelledBy === "mother") return;
          if (resuming && round === record.round && task.status === "succeeded") {
            answers.set(task.id, handed(task));
            return;
          }
          if (!resuming) {
            delete task.repairFindings;
            delete task.fixed;
          }
          task.status = "pending";
          task.failureReason = null;
          task.assignedThreadId = null;
          task.result = null;
        });
        // Rebuilt for each round; the Mother's additions join it as they come (decide, below).
        const byId = new Map(record.tasks.map(t => [t.id, t]));
        const routeFor = (task: StoredTask) => record.recovery?.model
          ? { model: record.recovery.model, provider: record.recovery.provider ?? root.modelProvider ?? "" }
          : task.model
            ? { model: task.model, provider: task.provider ?? root.modelProvider ?? "" }
            : record.defaults?.child
              ? { ...record.defaults.child }
              : { model: root.model ?? "", provider: root.modelProvider ?? "" };
        const paid = (task: StoredTask) => {
          const requested = routeFor(task);
          return [requested, task.routing?.actual].some(route =>
            route?.provider === "openai-credits" || route?.model.includes("credits/"));
        };
        const fixable = (task: StoredTask, error: unknown) => {
          if (task.kind !== "verify" || !(error instanceof Error) || !error.message.startsWith("Check failed:")) return;
          const steps = task.dependsOn.map(id => byId.get(id)).filter(step => step && step.kind !== "verify");
          const step = steps[0];
          if (steps.length !== 1 || step?.status !== "succeeded") return;
          if (task.ledgerOutcomeUnknown || step.ledgerOutcomeUnknown || paid(task) || paid(step)) return;
          // Recheck the assigned writer without allowing a Ledger run to add work or expand access.
          if (task.fixed && (!task.repairFindings || (!record.replan && !step.ledgerTaskId))) return;
          const findings = task.repairFindings ?? [];
          const finding = error.message.trim().replace(/\s+/g, " ").toLowerCase();
          if (findings.length >= 3 || findings.includes(finding)) return;
          return { step, finding };
        };
        const run = async (task: StoredTask) => {
          try {
            if (controller.signal.aborted) throw new BridgeError("Workflow cancelled", 409);
            task.status = "running";
            await save(record);
            const cwd = isolation ? await isolation.prepare(task, round) : root.cwd;
            task.cwd = cwd;
            if (isolation) {
              // Checkpoint before a worker can write, even if the desktop exits mid-turn.
              record.worktrees = isolation.paths().filter(place => place.start);
              task.worktree = record.worktrees.find(place => place.taskId === task.id && place.round === round);
              await save(record);
            }
            // An isolated task runs in its own worktree, where the agent folders are new again.
            for (const scope of task.writeScopes) {
              if (task.ledgerTaskId && task.ledgerFiles?.includes(scope)) {
                if (!await ledgerFile(cwd, scope))
                  throw new BridgeError("The assigned Ledger file is missing from the isolated project.", 409);
              } else await projectFolder(cwd, scope);
            }
            const scopes = task.writeScopes;
            // A check looks for the files its criteria name where the checked agents could write (27 Oct: a correct file in
            // the agent's own folder failed a check that looked only at the workspace root).
            const checked =
              task.kind === "verify" ? [...new Set(task.dependsOn.flatMap(id => byId.get(id)?.writeScopes ?? []))] : [];
            const instructions = [
              `Acceptance criteria:\n${task.acceptanceCriteria.map(c => `- ${c}`).join("\n")}`,
              scopes.length ? `Write only in: ${scopes.join(", ")}.` : "Read only. Do not change files.",
              task.kind === "verify"
                ? "You are the independent checker. Inspect the work yourself. Your verdict is the result of this check, not a prerequisite. Do not delegate."
                : "Complete your assignment yourself. Mother schedules any other agents and independent checks. Do not delegate.",
              ...(endsAt ? [timeLeft()] : []),
              ...(checked.length
                ? [
                    `The agents you check could write only in: ${checked.join(", ")}. Look for a file the criteria name there as well as at the path given.`,
                  ]
                : []),
              task.kind === "verify"
                ? 'Return only JSON: {"passed": true or false, "summary": "criteria and observed evidence"}. Set passed false if any criterion fails or cannot be checked.'
                : "Return your final answer with observed evidence.",
            ].join("\n\n");
            // A dependency the Mother cancelled has no answer; the agent goes on without it.
            const inputs = [
              ...task.dependsOn
                .filter(id => answers.has(id))
                .map(id => ({ name: byId.get(id)!.title, ...answers.get(id)! })),
              ...(round > 1
                ? (task.feedbackFrom ?? [])
                    .filter(id => previous.has(id))
                    .map(id => ({ name: `${byId.get(id)!.title} · round ${round - 1}`, ...previous.get(id)! }))
                : []),
            ];
            // A model he set on the agent wins; else the run's default for children (workflow-models.mts), else the chat's.
            const requested = routeFor(task);
            const attempt = async () => {
              if (task.kind === "join") {
                const inside = (rel: string) => {
                  const full = path.resolve(cwd, rel);
                  if (full !== cwd && !full.startsWith(`${cwd}${path.sep}`))
                    throw new BridgeError(`${rel} is outside the project`, 409);
                  return full;
                };
                const texts = await Promise.all(
                  task.parts!.map(async part => (await fs.readFile(inside(part), "utf8")).trim()),
                );
                const out = inside(task.output!);
                await fs.mkdir(path.dirname(out), { recursive: true });
                await fs.writeFile(
                  out,
                  `${texts.reduce((all, part) => (!all ? part : `${all}${task.flow && !/[.!?:;"”’)\]]$/.test(all) ? " " : "\n\n"}${part}`), "")}\n`,
                );
                const changes = isolation
                  ? await isolation.complete({ ...task, writeScopes: [path.dirname(task.output!)] }, round)
                  : {};
                return { result: { answer: `Joined ${task.parts!.length} parts into ${task.output}.` }, changes };
              }
              // Progress history is bounded and spans retries. Track only tools started in this attempt.
              const activeTools = task.ledgerTaskId ? new Set<string>() : null;
              const result = await runNode(
                record,
                task,
                requested,
                instructions,
                {
                  task:
                    (record.roundLimit ? `Round ${round} of ${record.roundLimit}.\n` : "") +
                    task.instruction +
                    (task.supervisorInstruction
                      ? `\n\nMother agent's corrective guidance:\n${task.supervisorInstruction}`
                      : ""),
                  inputs,
                },
                {
                  cwd,
                  signal: controller.signal,
                  timeoutMs: Math.min(timeoutMs ?? Infinity, (record.maxRuntimeSeconds ?? 1800) * 1000),
                  onPermission: request => permission(record, task, request),
                  onUpdate: update => {
                    const { sessionUpdate, toolCallId, status } = update;
                    if (
                      activeTools &&
                      toolCallId &&
                      (sessionUpdate === "tool_call" || sessionUpdate === "tool_call_update")
                    ) {
                      if (status === "in_progress") activeTools.add(toolCallId);
                      if (status === "completed" || status === "failed") activeTools.delete(toolCallId);
                    }
                    progress(record, task, update);
                  },
                  onControl: control => {
                    controls.set(`${record.id}:${task.id}`, control);
                  },
                },
              ).catch((error: unknown) => {
                if (activeTools?.size) task.ledgerOutcomeUnknown = true;
                throw error;
              });
              cancelCheckpoints(record, task, "The child turn ended before guidance could be delivered.");
              controls.delete(`${record.id}:${task.id}`);
              if (task.kind === "verify") requirePassingCheck(result.answer);
              const changes = isolation ? await isolation.complete(task, round) : {};
              return { result, changes };
            };
            let completed;
            await checkLedgerStep(record, task);
            try {
              completed = await attempt();
            } catch (error) {
              task.failureReason = (error as Error).message;
              if (task.ledgerOutcomeUnknown) throw error;
              // A Ledger boundary violation must remain visible, even when automatic repair is enabled.
              if (task.ledgerRevision && error instanceof WorkflowScopeError) throw error;
              // A failed check goes back to its step first (below); Mother is asked only once that fix is spent.
              if (fixable(task, error)) throw error;
              // A subscription without quota is his decision (wait, or choose another model); the Mother cannot change it,
              // and asking her would spend another subscription's quota (E17).
              if ((error as { quotaStop?: boolean }).quotaStop) throw error;
              if (!(await supervise(record, task, error, root, controller))) {
                // When the Mother cannot decide, a file saved outside the agent's folders still gets one plain correction
                // (1 Nov live run: Haiku saved answer-1.md at the project root, she gave up, and the whole Voting run failed).
                const misplaced = /changed files outside its write scopes: (.+?)\. Kept at /.exec(
                  (error as Error).message,
                )?.[1];
                if (!misplaced || task.scopeFixed || controller.signal.aborted) throw error;
                task.scopeFixed = true;
                task.supervisorInstruction = `You saved ${misplaced} outside your allowed folders (${task.writeScopes.join(", ")}). Move ${misplaced.includes(",") ? "them" : "it"} into ${task.writeScopes[0]} with the same name, leave nothing outside your allowed folders, and change nothing else.`;
              }
              await checkLedgerStep(record, task);
              completed = await attempt();
            }
            if (task.kind === "verify") await checkLedgerStep(record, task);
            const { result, changes } = completed;
            const passed = await spill(record, task, round, result.answer);
            answers.set(task.id, passed);
            task.result = { summary: result.answer, ...(passed.file ? { file: passed.file } : {}), ...changes };
            task.status = "succeeded";
            task.failureReason = null;
            if (!["verify", "join"].includes(task.kind)) afterSuccess(task);
          } catch (error) {
            const repair = !controller.signal.aborted && fixable(task, error);
            if (repair) {
              const { step, finding } = repair;
              (task.repairFindings ??= []).push(finding);
              task.fixed = true;
              task.status = "pending";
              task.failureReason = null;
              step.status = "pending";
              step.supervisorInstruction = `Your check found a problem: ${(error as Error).message.replace(/^Check failed: /, "")}\nFix exactly that in your files and change nothing else.`;
            } else {
              task.status = controller.signal.aborted ? "cancelled" : "failed";
              task.failureReason = (error as Error).message;
            }
          }
          cancelCheckpoints(record, task, "The child finished before guidance could be delivered.");
          controls.delete(`${record.id}:${task.id}`);
          await save(record);
        };
        // Re-plan after successful steps only if work remains. Serialize calls to the Mother
        // and batch any children that finish during a call into the next one.
        const replan: { waiting: string[]; pending: Promise<void> | null } = { waiting: [], pending: null };
        const afterSuccess = (task: StoredTask) => {
          if (!record.replan || controller.signal.aborted) return;
          replan.waiting.push(task.id);
          const kick = () => {
            if (replan.pending || !replan.waiting.length) return;
            replan.pending = queueSupervision(record, async () => {
              while (replan.waiting.length && !controller.signal.aborted)
                await decide(record, replan.waiting.splice(0), root, controller, byId);
            })
              .catch(error => logLine(record, `Mother agent could not re-plan: ${(error as Error).message}`))
              .finally(() => {
                replan.pending = null;
                kick();
              });
          };
          kick();
        };
        const repeated = new Set<string>();
        while (true) {
          if (!replan.pending && record.tasks.every(t => ended.has(t.status))) {
            if (controller.signal.aborted || !record.replan || record.motherModel?.reasoningEffort !== "persistent" ||
              round !== (record.roundLimit ?? 1) || !record.tasks.every(settled)) break;
            // Only independent, read-only leaves can safely repeat without invalidating later work.
            const repeatable = new Set(record.tasks.filter(t => t.status === "succeeded" && !repeated.has(t.id) &&
              (t.kind === "explore" || t.kind === "verify") && !t.writeScopes.length && !paid(t) && !t.ledgerTaskId &&
              !isolation && !record.tasks.some(other => other.dependsOn.includes(t.id))).map(t => t.id));
            // A previous refusal can leave an obsolete integration checkout. Build the new one
            // before Mother reads it, and keep it private until she accepts the evidence.
            if (isolation) prepared = await isolation.review(controller.signal);
            const candidate = prepared?.path && prepared.commit
              ? { path: prepared.path, commit: prepared.commit, base: prepared.base }
              : undefined;
            const retry = await reviewCompletion(record, root, controller, repeatable, candidate);
            if (!retry) break;
            const task = byId.get(retry.taskId)!;
            repeated.add(task.id);
            answers.delete(task.id);
            task.status = "pending";
            task.result = null;
            task.supervisorInstruction = retry.reason;
            await save(record);
          }
          for (const task of record.tasks.filter(t => t.status === "pending")) {
            if (controller.signal.aborted) {
              task.status = "cancelled";
              continue;
            }
            if (
              task.dependsOn.some(
                id => ["failed", "blocked", "cancelled"].includes(byId.get(id)!.status) && !settled(byId.get(id)!),
              )
            ) {
              task.status = "blocked";
              continue;
            }
            if (running.size >= childLimit || !task.dependsOn.every(id => settled(byId.get(id)!))) continue;
            if (
              !isolation &&
              record.tasks.some(
                other =>
                  running.has(other.id) &&
                  task.writeScopes.some(a =>
                    other.writeScopes.some(
                      b => a === "." || b === "." || a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`),
                    ),
                  ),
              )
            )
              continue;
            // One budget for every workflow in this process: a node slot and enough memory (bridge/memory-budget.mjs).
            const release = await budget
              .acquire(controller.signal, text => logLine(record, text))
              .catch(error => {
                if (controller.signal.aborted) return null;
                throw error;
              });
            if (!release) continue;
            // A check that failed during the wait sent its step back; that step finishes again first.
            if (task.status !== "pending" || !task.dependsOn.every(id => settled(byId.get(id)!))) {
              release();
              continue;
            }
            const promise = run(task).finally(() => {
              release();
              running.delete(task.id);
              inflight.delete(promise);
            });
            running.set(task.id, promise);
            inflight.add(promise);
          }
          if (running.size || replan.pending)
            await Promise.race([...running.values(), ...(replan.pending ? [replan.pending] : [])]);
        }
        await Promise.all(running.values());
        if (controller.signal.aborted || record.tasks.some(t => !settled(t))) break;
        previous = answers;
        resuming = false;
      }
      await finishCheckpoints(record, "The children finished before guidance could be delivered.");
      const status = controller.signal.aborted ? "cancelled" : record.tasks.every(settled) ? "succeeded" : "failed";
      if (status === "failed") record.error = record.tasks.find(task => task.failureReason)?.failureReason;
      if (status === "succeeded" && isolation) {
        record.review = prepared ?? await isolation.review(controller.signal);
        if ((record.autoMerge || record.next) && record.review.status === "ready")
          await reviewAndMerge(record, controller.signal);
        // Freed before the run shows as ended, so nothing it made outlives it.
        if (["merged", "empty"].includes(record.review.status)) {
          record.worktrees = isolation.paths();
          await freeRun(record);
        }
      }
      record.status = status;
      if (overTime) record.error = `Stopped at its ${Math.round(record.runLimitSeconds! / 60)}-minute time limit.`;
    } catch (error) {
      const cancelled = controller.signal.aborted;
      controller.abort();
      await Promise.allSettled(inflight);
      record.status = cancelled ? "cancelled" : "failed";
      record.error = overTime
        ? `Stopped at its ${Math.round(record.runLimitSeconds! / 60)}-minute time limit.`
        : (error as Error).message;
    } finally {
      clearTimeout(deadline as ReturnType<typeof setTimeout> | undefined);
      await finishCheckpoints(record, "The workflow ended before guidance could be delivered.");
      record.tasks.forEach(task => {
        if (!ended.has(task.status)) task.status = record.status === "cancelled" ? "cancelled" : "blocked";
      });
      record.endedAt = Date.now();
      clearTimeout(progressTimers.get(record.id));
      progressTimers.delete(record.id);
      if (isolation) record.worktrees = isolation.paths();
      const completed = { ...record };
      record.status = "running";
      try {
        await save(completed);
      } catch (error) {
        completed.status = "failed";
        completed.error = `Could not save the workflow result: ${(error as Error).message}`;
      } finally {
        supervision.delete(record.id);
        routeSnapshots.delete(record.id);
        exhaustedProviders.delete(record.id);
        active.delete(record.rootThreadId);
        await fs.unlink(path.join(stateDir, `${record.rootThreadId}.lock`)).catch(() => {});
        records.set(record.id, completed);
        if (onEnd)
          void Promise.resolve()
            .then(() => onEnd(structuredClone(completed)))
            .catch(error => console.error("Workflow next stage:", (error as Error).message));
      }
    }
  }
  return { execute };
}
