import { inboxRoute } from "./session-mail.mts";
import { AGENT_RUN_NOTICE } from "../lib/agent-runs.mts";
import { BridgeError, object, text, threadId } from "./validate.mts";
import { attachmentInput } from "./attachments.mts";
import {
  fastServiceTier,
  isOpenAISpeedProvider,
  isSpeedTierActive,
  serviceTierById,
  speedTierLabel,
} from "../lib/service-tier.mts";
import fs from "node:fs";
import { grantedPermissions } from "./client-approvals.mts";
import path from "node:path";
import { ragMessage } from "./rag-command.mts";
import { randomUUID } from "node:crypto";
import { archivedSession } from "./client-protocol.mts";
import { collaborationMode, modeOf, permissionMode, permissionSetting, reviewTarget } from "./client-permissions.mts";
import { internal_attach, internal_decorate } from "./client-thread-list.mts";
import { internal_browserOptions, internal_rpc, internal_forkOwned } from "./client-rpc.mts";
import { internal_chatModel } from "./client-context.mts";
import { delegationContext, internal_current, internal_effort, internal_startTurn } from "./client-rewind.mts";
import { internal_mutate } from "./client-mutation.mts";
import type { DesktopClient } from "./client.mts";
import type { ClientState } from "./client-state.mts";

/** An attributed notification only. Never unarchive, fork, steer, or change the recipient's model. */
export async function impl_requestInboxReply(this: DesktopClient, state: ClientState, to: string, from: string, item: string) {
  const notice = inboxRoute(from, item);
  return internal_mutate(state, to, async () => {
    const current = await this.readThreadMetadata(to);
    if (current.archived || current.status?.type === "active" || !current.desktopAccess.writable) return null;
    const thread = await internal_current.call(this, state, to);
    if (thread.status?.type !== "idle" || !thread.desktopAccess.writable) return null;
    const result = await state.inbox.start(to, item, notice, () => internal_startTurn.call(this, state, thread, {
      threadId: to,
      input: [{ type: "text", text: notice, text_elements: [] }],
      elpisPermissionSource: "automatic",
    }, "inbox"));
    if (!result.turn?.id) throw Error("Reply start unconfirmed");
    return result.turn.id;
  });
}

/** Writing in an archived chat brings it back first (with the agents archived with it), as a reply brings an archived mail thread back to the inbox. */
export async function impl_send(this: DesktopClient, clientState: ClientState, id: unknown, body: unknown, source?: "schedule") {
  try {
    return await internal_send.call(this, clientState, id, body, source);
  } catch (error) {
    if (!archivedSession(error)) throw error;
    await this.unarchiveThread(id, {});
    return internal_send.call(this, clientState, id, body, source);
  }
}

async function internal_send(this: DesktopClient, clientState: ClientState, id: unknown, raw: unknown, source?: "schedule") {
  const body = object(raw, [
    "text",
    "model",
    "effort",
    "continueAs",
    "attachments",
    "mentions",
    "permissions",
    "mode",
    "automatic",
  ]) as Record<string, unknown>;
  if (body.automatic !== undefined && typeof body.automatic !== "boolean")
    throw new BridgeError("automatic must be true or false");
  const input = attachmentInput(
    typeof body.text === "string" && body.text.trim() ? ragMessage(text(body.text, "message")) : body.text,
    body.attachments as Parameters<typeof attachmentInput>[1],
    body.mentions,
  );
  const effort = internal_effort.call(this, clientState, body.effort),
    permissions = permissionMode(body.permissions);
  return internal_mutate(
    clientState,
    id,
    async () => {
      const thread = await internal_current.call(this, clientState, id);
      if (!thread.desktopAccess.writable && !body.continueAs)
        throw new BridgeError(
          `${AGENT_RUN_NOTICE}. Choose Continue here after it finishes (continued conversation name required).`,
          409,
        );
      if (!thread.desktopAccess.writable && !thread.desktopAccess.canContinue)
        throw new BridgeError("Wait for this background run to finish before continuing here.", 409);
      const model = await internal_chatModel.call(this, clientState, body.model, thread.modelProvider);
      const overrides = {
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...permissionSetting(permissions),
        ...(permissions
          ? { elpisPermissionSource: "chat" }
          : body.automatic
            ? { elpisPermissionSource: "automatic" }
            : {}),
        ...collaborationMode(body.mode, model ?? thread.model, effort ?? thread.reasoningEffort),
      };
      if (thread.desktopAccess.mode === "continue") {
        // The agent's own thread refuses direct turns; a fork carries its whole history and recorded model.
        const name = text(body.continueAs, "continued conversation name", 200).trim();
        const browserSession = `pending-${randomUUID()}`;
        const fork = await internal_forkOwned(this, clientState, browserSession, {
          threadId: id,
          model: model ?? thread.model ?? undefined,
          modelProvider: thread.modelProvider,
          });
        const continued = { thread: internal_decorate.call(this, clientState, fork.thread), continuedFrom: id };
        try {
          await internal_rpc(this, clientState, "thread/name/set", { threadId: fork.thread.id, name });
        } catch (error) {
          return {
            ...continued,
            sendError: `Conversation created, but its name could not be confirmed: ${error instanceof Error ? error.message : String(error)} Your message was not sent.`,
          };
        }
        continued.thread.name = name;
        try {
          const started = await internal_startTurn.call(this, clientState, fork.thread, {
            threadId: fork.thread.id,
            input,
            ...overrides,
          });
          return { ...started, ...continued };
        } catch (error) {
          // The fork is acknowledged even when the first send fails or its outcome is unknown.
          // Return it so the app can inspect that conversation instead of creating another fork.
          return {
            ...continued,
            sendError: `Conversation created, but its first message was not confirmed: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
      }
      if (thread.status?.type === "active")
        throw new BridgeError("This conversation is running. Use Steer with its active turn ID.", 409);
      const start = () => internal_startTurn.call(this, clientState, thread, { threadId: id, input, ...overrides }, "send");
      return source === "schedule" && typeof body.text === "string"
        ? clientState.scheduledInputs.start(thread.id, body.text, start)
        : start();
    },
    true,
  );
}

async function runningTurnId(client: DesktopClient, state: ClientState, threadId: unknown) {
  const page = await internal_rpc(client, state, "thread/turns/list", {
    threadId, limit: 1, sortDirection: "desc", itemsView: "notLoaded",
  });
  return page.data?.find(turn => turn.status === "inProgress")?.id;
}

/** Change the current chat's speed through the engine; this never starts a model turn. */
export async function impl_setServiceTier(this: DesktopClient, clientState: ClientState, id: unknown, raw: unknown) {
  const body = object(raw, ["enabled", "serviceTier"]) as { enabled?: unknown; serviceTier?: unknown };
  if ("enabled" in body && typeof body.enabled !== "boolean") throw new BridgeError("Choose Fast on or off");
  if ("serviceTier" in body && typeof body.serviceTier !== "string") throw new BridgeError("Choose a valid speed tier");
  return internal_mutate(clientState, id, async () => {
    const thread = await internal_current.call(this, clientState, id);
    if (!thread.desktopAccess.writable) throw new BridgeError("Only this agent's parent can change its speed.", 409);
    const current = await internal_rpc(this, clientState, "thread/resume", {
      threadId: id,
      excludeTurns: true,
      ...internal_browserOptions.call(this, clientState, id as string),
    });
    if (!isOpenAISpeedProvider(current.modelProvider as string | undefined, current.model as string | undefined))
      throw new BridgeError("/fast is available for OpenAI models.", 409);
    let serviceTier: string;
    let tierLabel = "Standard speed";
    if (typeof body.serviceTier === "string") {
      const requested = body.serviceTier.trim().toLowerCase();
      if (requested === "default" || requested === "standard" || requested === "off") {
        serviceTier = "default";
      } else {
        const models = await this.models();
        const model = models.data?.find((item: { model?: unknown }) => item.model === current.model);
        const matched = serviceTierById(model as Parameters<typeof serviceTierById>[0], requested);
        if (!matched) {
          const wanted = requested === "priority" || requested === "fast" ? "Fast" : requested === "ultrafast" ? "Ultrafast" : body.serviceTier;
          throw new BridgeError(`${current.model} does not offer ${wanted} on this account.`, 409);
        }
        serviceTier = matched.id;
        tierLabel = matched.name;
      }
    } else {
      const enabled = body.enabled ?? !isSpeedTierActive(current.serviceTier as string);
      if (enabled) {
        const models = await this.models();
        const model = models.data?.find((item: { model?: unknown }) => item.model === current.model);
        const fastTier = fastServiceTier(model as Parameters<typeof fastServiceTier>[0]);
        if (!fastTier) throw new BridgeError(`${current.model} does not offer Fast on this account.`, 409);
        serviceTier = fastTier;
        tierLabel = speedTierLabel(model as Parameters<typeof speedTierLabel>[0], fastTier);
      } else {
        serviceTier = "default";
      }
    }
    // Capture the running turn before saving: a turn that ends during this change is never retargeted.
    const turnId = thread.status?.type === "active" ? await runningTurnId(this, clientState, id) : null;
    await internal_rpc(this, clientState, "thread/settings/update", { threadId: id, serviceTier });
    const applied = await internal_rpc(this, clientState, "thread/resume", {
      threadId: id,
      excludeTurns: true,
      ...internal_browserOptions.call(this, clientState, id as string),
    });
    if (applied.serviceTier !== serviceTier)
      throw new BridgeError("Elpis did not apply the requested speed. Try again.", 409);
    if (turnId) {
      try {
        const live = await internal_rpc(this, clientState, "turn/settings/update", {
          threadId: id,
          turnId,
          serviceTier,
        });
        if (live?.status === "applied") return { serviceTier, activeTurnApplied: true };
        if (live?.status !== "targetUnavailable") throw new Error("Elpis did not confirm the running turn’s speed.");
      } catch (error) {
        const reason =
          error instanceof Error
            ? (error as Error & { engineMessage?: string }).engineMessage || error.message
            : String(error);
        // The engine names the chat by its id when it no longer holds it: say so in words instead.
        const plain = /thread not found/i.test(reason)
          ? "The running turn has ended."
          : reason.replace(/\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "").trim();
        return {
          serviceTier,
          activeTurnApplied: false,
          warning: `${tierLabel} is saved for later turns, but the running turn could not change speed. ${plain.slice(0, 1000)}`.trim(),
        };
      }
    }
    return { serviceTier, activeTurnApplied: false };
  });
}

/** Saves a chat's reasoning effort the moment it is picked, so later turns and a restart keep it (the engine records
 * it; the Claude bridge stores it). A running native turn takes it now; a Claude turn from its next request. */
export async function impl_setEffort(this: DesktopClient, clientState: ClientState, id: unknown, raw: unknown) {
  const body = object(raw, ["effort"]) as { effort?: unknown };
  const effort = internal_effort.call(this, clientState, body.effort);
  if (!effort) throw new BridgeError("Choose a reasoning effort offered by the model");
  return internal_mutate(clientState, id, async () => {
    const thread = await internal_current.call(this, clientState, id);
    if (!thread.desktopAccess.writable) throw new BridgeError("Only this agent's parent can change its effort.", 409);
    const active = thread.status?.type === "active" && !/^(?:claude|agy)\//.test(thread.model ?? "");
    // Capture before the save. A turn that finishes during it must never be replaced as the target.
    const turnId = active ? await runningTurnId(this, clientState, id) : null;
    await internal_rpc(this, clientState, "thread/settings/update", { threadId: id, effort });
    const saved = { reasoningEffort: effort };
    if (!active) return saved;
    if (turnId) {
      try {
        const live = await internal_rpc(this, clientState, "turn/settings/update", { threadId: id, turnId, effort });
        if (live.status === "applied") return saved;
      } catch {
        // A failed live update does not undo the separately saved chat preference.
      }
    }
    return { ...saved, warning: `Saved ${effort} for future replies. Elpis could not confirm the change for this reply.` };
  });
}

async function awaitSettingsUpdate(
  client: DesktopClient,
  clientState: ClientState,
  id: unknown,
  params: Record<string, unknown>,
) {
  let resolveApplied!: (value: unknown) => void;
  const applied = new Promise(resolve => {
    resolveApplied = resolve;
  });
  const waiters = clientState.settingsWaiters.get(id) ?? new Set();
  waiters.add(resolveApplied);
  clientState.settingsWaiters.set(id, waiters);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await internal_rpc(client, clientState, "thread/settings/update", params);
    return await Promise.race([
      applied,
      new Promise(resolve => {
        timer = setTimeout(resolve, clientState.settingsConfirmMs, null);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    waiters.delete(resolveApplied);
    if (!waiters.size) clientState.settingsWaiters.delete(id);
  }
}

/** Changes a chat's permission mode now, as the terminal's /permissions does: the engine applies it to
 * the running turn and later ones, and a bridged (Claude, Antigravity) chat follows the engine's
 * thread/settings/updated. Returns the mode the engine reports, never the one asked for. */
export async function impl_setPermissions(this: DesktopClient, clientState: ClientState, id: unknown, raw: unknown) {
  const body = object(raw, ["permissions"]) as { permissions?: unknown };
  const mode = permissionMode(body.permissions);
  if (!mode) throw new BridgeError("Choose a permission mode: ask, auto, full or bypass");
  return internal_mutate(clientState, id, async () => {
    await internal_current.call(this, clientState, id);
    // The engine publishes settings only when they change; an unchanged mode is read back instead.
    const settings =
      (await awaitSettingsUpdate(this, clientState, id, {
        threadId: id,
        ...permissionSetting(mode),
        elpisPermissionSource: "chat",
      })) ??
      (await internal_rpc(this, clientState, "thread/resume", {
        threadId: id,
        excludeTurns: true,
        ...internal_browserOptions.call(this, clientState, id as string),
      }));
    const now = modeOf(settings as Parameters<typeof modeOf>[0]);
    if (now !== mode)
      throw new BridgeError(
        `Elpis did not apply ${mode} permissions to this chat; it is in ${now ?? "an unknown"} mode.`,
        409,
      );
    if (now === "full" || now === "bypass") internal_allowWaiting.call(this, clientState, id);
    return { permissions: now };
  });
}

/** Moves a chat to another folder for later turns through the engine's thread/settings/update `cwd`. The running turn
 * keeps its captured environment. Only an existing folder is accepted. Returns the folder the engine reports. */
export async function impl_setFolder(this: DesktopClient, clientState: ClientState, id: unknown, raw: unknown, previous?: string) {
  const body = object(raw, ["cwd"]) as { cwd?: unknown };
  if (typeof body.cwd !== "string" || !path.isAbsolute(body.cwd))
    throw new BridgeError("Choose a folder by its full path");
  let cwd: string;
  try {
    cwd = await fs.promises.realpath(body.cwd);
    if (!(await fs.promises.stat(cwd)).isDirectory()) throw new Error("not a folder");
  } catch {
    throw new BridgeError("That folder does not exist");
  }
  return internal_mutate(clientState, id, async () => {
    const current = await internal_current.call(this, clientState, id);
    if (previous && (current.cwd !== previous || current.status?.type === "active")) return { cwd: current.cwd };
    await awaitSettingsUpdate(this, clientState, id, { threadId: id, cwd });
    const { thread: now } = await internal_rpc(this, clientState, "thread/read", {
      threadId: id,
      includeTurns: false,
    });
    if (now?.cwd !== cwd) throw new BridgeError(`Elpis did not move this chat to ${cwd}.`, 409);
    return { cwd };
  });
}

/** Full access and Bypass permissions never ask, so what this chat was already asking when the person chose one
 * is answered as the new mode would have: allowed, once. Questions (forms, request_user_input) still wait for
 * the person, as do other chats' requests; "Approve for me" leaves requests already put to the person to them. */
function internal_allowWaiting(this: DesktopClient, clientState: ClientState, id: unknown) {
  for (const [key, pending] of [...clientState.approvals]) {
    if (pending.params?.threadId !== id) continue;
    let body;
    if (
      pending.method === "item/commandExecution/requestApproval" ||
      pending.method === "item/fileChange/requestApproval"
    )
      body = { decision: "accept" };
    else if (
      pending.method === "mcpServer/elicitation/request" &&
      pending.params._meta?.codex_approval_kind === "mcp_tool_call"
    )
      body = { action: "accept", content: null, _meta: null };
    else if (pending.method === "item/permissions/requestApproval")
      body = { permissions: grantedPermissions(pending.params.permissions ?? {}), scope: "turn" };
    else continue;
    // Only a decision the request offers is sent (answerApproval checks); anything else stays on its card.
    try {
      this.answerApproval(key, body);
    } catch {}
  }
}

export async function impl_steer(
  this: DesktopClient,
  clientState: ClientState,
  id: unknown,
  raw: unknown,
  { fallback = true }: { fallback?: unknown } = {},
) {
  const body = object(raw, ["text", "expectedTurnId", "attachments", "mentions", "effort"]) as Record<string, unknown>;
  // Only a new turn needs a choice. An in-progress reply keeps its own settings.
  const effort = internal_effort.call(this, clientState, body.effort);
  const input = attachmentInput(
    typeof body.text === "string" && body.text.trim() ? ragMessage(text(body.text, "message")) : body.text,
    body.attachments as Parameters<typeof attachmentInput>[1],
    body.mentions,
  );
  const params = { threadId: id, expectedTurnId: text(body.expectedTurnId, "turn ID", 200), input };
  return internal_mutate(clientState, id, async () => {
    const thread = await internal_current.call(this, clientState, id);
    if (thread.desktopAccess.mode === "continue")
      throw new BridgeError("Wait for this agent to finish; a message then continues it in a new conversation.", 409);
    await clientState.workflowRuns.noteManualSteer(id as string);
    const additionalContext = await delegationContext(this, clientState, thread.id);
    try {
      return await internal_rpc(this, clientState, "turn/steer", { ...params, additionalContext });
    } catch (error) {
      const failure = error as { code?: unknown; engineMessage: string };
      // A compaction cannot take a message (codex-rs turn_processor.rs): the app queues it for the compaction's end.
      if (fallback && failure.code === -32600 && /^cannot steer a compact turn/.test(failure.engineMessage ?? ""))
        return { compacting: true };
      // The turn the app saw has ended or another replaced it: the message joins the running
      // turn, or starts a new one, as in the terminal, instead of failing.
      if (
        !fallback ||
        failure.code !== -32600 ||
        !/^(no active turn to steer|expected active turn id)/.test(failure.engineMessage)
      )
        throw error;
      const running = await runningTurnId(this, clientState, id);
      if (running && running !== params.expectedTurnId)
        return internal_rpc(this, clientState, "turn/steer", { ...params, additionalContext, expectedTurnId: running });
      if (running) throw error;
      return internal_startTurn.call(this, clientState, thread, { threadId: id, input, ...(effort ? { effort } : {}) });
    }
  });
}

/** Stops the given turn, or the agent's running turn when the caller has not seen its start. */
export async function impl_interrupt(this: DesktopClient, clientState: ClientState, id: unknown, raw: unknown) {
  const body = object(raw, ["turnId"]) as { turnId?: unknown };
  threadId(id);
  if (clientState.workflowRuns.cancel(id as string)) return { interrupted: true };
  const target = body.turnId === undefined ? undefined : text(body.turnId, "turn ID", 200);
  const stop = async () => {
    // A Claude subagent's thread is read-only (the bridge refuses to resume it), yet Stop reaches it.
    await internal_attach.call(this, clientState, id).catch((error: unknown) => {
      if (!/read-only/.test((error as Error).message)) throw error;
    });
    const turnId = target ?? await runningTurnId(this, clientState, id);
    if (!turnId) throw new BridgeError("This agent is not running", 409);
    return internal_rpc(this, clientState, "turn/interrupt", { threadId: id, turnId });
  };
  // A known turn can be interrupted during a pending mutation without retargeting
  // its successor. Discovery must wait for an in-flight start on this chat only.
  if (target && clientState.mutating.has(id)) return stop();
  return internal_mutate(clientState, id, stop, true);
}

/** The chat, once it may take a command that runs its model: idle, and writable here (agents answer only to their parent). */
async function internal_idleChat(
  this: DesktopClient,
  clientState: ClientState,
  id: unknown,
  action: string,
  gerund: string,
) {
  const thread = await internal_current.call(this, clientState, id);
  if (thread.desktopAccess.mode === "continue")
    throw new BridgeError(`Only this agent's parent can ${action} it.`, 409);
  if (thread.status?.type === "active")
    throw new BridgeError(`Wait for the current turn to finish before ${gerund}.`, 409);
  return thread;
}

/** The terminal's /compact: the engine summarizes the chat's history now; `instructions` guides the summary. */
export async function impl_compact(this: DesktopClient, clientState: ClientState, id: unknown, raw: unknown) {
  const body = object(raw, ["instructions"]) as { instructions?: unknown };
  const instructions =
    body.instructions === undefined ? undefined : text(body.instructions, "compaction instructions", 32000).trim();
  return internal_mutate(clientState, id, async () => {
    await internal_idleChat.call(this, clientState, id, "compact", "compacting");
    return internal_rpc(this, clientState, "thread/compact/start", {
      threadId: id,
      ...(instructions ? { instructions } : {}),
    });
  });
}

/** The terminal's /review: an inline review turn of one of its four targets. */
export async function impl_review(this: DesktopClient, clientState: ClientState, id: unknown, raw: unknown) {
  const body = object(raw, ["target"]) as { target?: unknown };
  const target = reviewTarget(body.target);
  return internal_mutate(clientState, id, async () => {
    await internal_idleChat.call(this, clientState, id, "review", "starting a review");
    return internal_rpc(this, clientState, "review/start", { threadId: id, target, delivery: "inline" });
  });
}
