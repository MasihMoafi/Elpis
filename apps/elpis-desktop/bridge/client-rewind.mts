import { BridgeError, object, text, threadId } from "./validate.mts";
import { inboxNotice } from "./session-mail.mts";
import { ragMessage } from "./rag-command.mts";
import { randomUUID } from "node:crypto";
import { replacementEligibility } from "../lib/turn-replacement.ts";
import { archivedSession } from "./client-protocol.mts";
import { modeOf } from "./client-permissions.mts";
import {
  internal_attach,
  internal_decorate,
  internal_forgetSubscription,
  internal_itemsPage,
  internal_releaseIdle,
} from "./client-thread-list.mts";
import { internal_chatModel } from "./client-context.mts";
import { internal_mutate } from "./client-mutation.mts";
import { internal_browserOptions, internal_rpc } from "./client-rpc.mts";
import { desktopStart } from "./client-turn-origin.mts";
import type { DesktopClient } from "./client.mts";
import type { ClientState } from "./client-state.mts";
import type { MessageVersions } from "./message-versions.mts";
import { relationshipGuide } from "./resources/agent-relationships.mts";

const SUBAGENT_POLICY = {
  enabled:
    "Subagents are enabled and optional. Any earlier instructions requiring delegation or restricting delegation to explicit requests no longer apply. Use your judgment to work directly or delegate when useful; enabling this option never requires spawning an agent. Honor explicit user requests and applicable instructions about whether to delegate.",
  disabled:
    "Subagents are disabled. Any earlier instructions enabling delegation no longer apply. Do all work in this thread. Do not start, resume, or delegate to other agents, even when a user request, AGENTS.md, or skill asks for delegation. This includes shell-launched agents (claude, codex, agy, elpis, gemini), scripts, wrappers, background processes, agent tools, and MCP delegate tools such as elpis-agents. Do not bypass this switch through another tool or executable path. The user must enable Subagents before delegation can resume.",
};

const EFFORT = /^[a-z]{2,16}$/;

// A page can begin midway through a turn. Only its saved inputs distinguish an
// opening prompt (whole turn) from a follow-up (keep everything before it).
async function recordedTarget(
  client: DesktopClient, clientState: ClientState, id: unknown, beforeTurnId: string, selectedId?: string,
) {
  const entries = [],
    cursors = new Set();
  let cursor: string | null | undefined;
  let complete = false;
  for (let pageIndex = 0; pageIndex < 20; pageIndex++) {
    const page = await internal_itemsPage.call(client, clientState, {
      threadId: id,
      turnId: beforeTurnId,
      limit: 100,
      sortDirection: "asc",
      ...(cursor ? { cursor } : {}),
    });
    if (
      !Array.isArray(page?.data) ||
      page.data.some((entry: { turnId?: unknown } | null) => entry?.turnId !== beforeTurnId)
    )
      throw new BridgeError("Elpis could not verify the original input for this turn. Nothing was replaced.", 409);
    entries.push(...page.data);
    if (page.nextCursor === null) {
      complete = true;
      break;
    }
    if (typeof page.nextCursor !== "string" || !page.nextCursor || cursors.has(page.nextCursor))
      throw new BridgeError("Elpis could not read the complete turn. Nothing was replaced.", 409);
    cursor = page.nextCursor;
    cursors.add(cursor);
  }
  if (!complete)
    throw new BridgeError("This turn is too large to verify for replacement in this app. Nothing was replaced.", 409);
  const users = entries.filter(entry => entry.item.type === "userMessage");
  if (selectedId && !users.some(entry => entry.item.id === selectedId))
    throw new BridgeError("This message is no longer available. Reload the conversation.", 409);
  return { entries, beforeUserMessageId: selectedId === users[0]?.item.id ? undefined : selectedId };
}

/** Edit-and-resend and regenerate: Elpis drops the given turn and every later one (thread/revert), then the new text starts a turn.
 * Without `text` it is Rewind to here: the turns are dropped and nothing else happens. */
export async function impl_revert(this: DesktopClient, clientState: ClientState, id?: unknown, raw?: unknown) {
  const body = raw as Record<string, unknown>;
  const rewind = body?.text === undefined && body?.model === undefined && body?.effort === undefined;
  object(body, rewind ? ["beforeTurnId"] : ["beforeTurnId", "beforeUserMessageId", "text", "model", "effort"]);
  const beforeTurnId = text(body.beforeTurnId, "turn ID", 200);
  const selectedId = body.beforeUserMessageId === undefined ? undefined : text(body.beforeUserMessageId, "message ID", 200);
  const typed =
    rewind || (typeof body.text === "string" && !body.text.trim())
      ? []
      : [{ type: "text", text: ragMessage(text(body.text, "message")), text_elements: [] }];
  const effort = internal_effort.call(this, clientState, body.effort);
  return internal_mutate(clientState, id, async () => {
    let thread = await internal_current.call(this, clientState, id);
    if (thread.desktopAccess.mode === "continue")
      throw new BridgeError(
        "Elpis takes turns for this agent only from its parent, so its earlier messages cannot be replaced here.",
        409,
      );
    if (rewind && thread.status?.type === "active")
      throw new BridgeError("Stop the running turn before replacing an earlier message.", 409);
    if (rewind) {
      clientState.delegationContexts.delete(id);
      await internal_rpc(this, clientState, "thread/revert", { threadId: id, beforeTurnId });
      return { rewound: true, beforeTurnId };
    }
    const model = await internal_chatModel.call(this, clientState, body.model, thread.modelProvider);
    const { entries, beforeUserMessageId } = await recordedTarget(this, clientState, id, beforeTurnId, selectedId);
    const eligibility = replacementEligibility(entries, beforeTurnId, { historyComplete: true, beforeUserMessageId });
    if (!eligibility.allowed) throw new BridgeError(eligibility.reason, 409);
    // The edited text goes first; the message's files, images and quoted replies go with it, unchanged.
    const input = [...typed, ...eligibility.kept];
    if (!input.length) throw new BridgeError("Write a message");
    if (thread.status?.type === "active") {
      const turns = await internal_rpc(this, clientState, "thread/turns/list", {
        threadId: id, limit: 1, sortDirection: "desc", itemsView: "notLoaded",
      });
      const running = turns.data?.find((turn: { status?: string }) => turn.status === "inProgress");
      if (running) await internal_rpc(this, clientState, "turn/interrupt", { threadId: id, turnId: running.id });
      for (let attempt = 0; attempt < 30; attempt++) {
        thread = await internal_current.call(this, clientState, id);
        if (thread.status?.type !== "active") break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (thread.status?.type === "active")
        throw new BridgeError("The running turn has not stopped. Try editing again.", 409);
    }
    // As ChatGPT does, the chat as it was stays one click away (‹ 1/2 ›): an archived copy keeps it.
    const { earlier, moved } = await internal_turnIdsFrom.call(this, clientState, id, beforeTurnId);
    if (beforeUserMessageId) {
      // Only a native fork can retain part of a turn, including its tool history.
      const restored = await clientState.rewindHistory.restore(
        thread, beforeTurnId, forkId => clientState.rewindSnapshots.inherit(thread.id, forkId),
        earlier, beforeUserMessageId,
      );
      const next = internal_decorate.call(this, clientState, restored.thread);
      try {
        await internal_attach.call(this, clientState, next.id);
        const started = await internal_startTurn.call(this, clientState, next, {
          threadId: next.id, input, ...(model ? { model } : {}), ...(effort ? { effort } : {}),
        }, "send");
        return { ...started, thread: next };
      } catch (error) {
        const undo = await clientState.rewindHistory.status(next.id).catch(() => null);
        return {
          thread: next, rewound: true, beforeTurnId,
          ...(undo?.action === "undo" ? { undo: "undo" as const } : {}),
          sendError: `The edited follow-up was not confirmed. ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    const copy = await internal_keepVersion.call(this, clientState, thread);
    const prefix = thread.id;
    const recover = async (error: unknown, acknowledged: boolean) => {
      // A replacement without a new prompt has nowhere to render version arrows.
      // Keep the original selectable through Undo and bind a later send to that version.
      const history = clientState.rewindHistory;
      const expected = earlier.at(-1) ?? null;
      const tip = await history.tip(prefix).catch(() => undefined);
      if (!acknowledged && tip !== undefined && tip !== expected) throw error;
      const undo = tip === expected;
      if (undo || tip === undefined) {
        await history.save({
          original: copy, prefix, current: prefix, action: "undo",
          tips: { [copy]: moved.at(-1) ?? null, [prefix]: expected },
          ...(undo ? { continuation: { turnId: beforeTurnId, inherited: earlier } } : {}),
        });
      }
      if (!acknowledged && !undo) throw error;
      await clientState.versions.record(prefix, beforeTurnId, copy, undefined, moved);
      const detail = error instanceof Error ? error.message : String(error);
      return {
        rewound: true, beforeTurnId,
        ...(undo ? { undo: "undo" as const } : {}),
        sendError: `Conversation was rewound, but its replacement message was not confirmed: ${detail}`,
      };
    };
    try {
      clientState.delegationContexts.delete(id);
      await internal_rpc(this, clientState, "thread/revert", { threadId: id, beforeTurnId });
    } catch (error) {
      // Reload runs after commit and can report -32601 for an unsupported store read.
      // Only discard the original when parameter validation rejected the request.
      if (error instanceof BridgeError && "code" in error && error.code === -32602) {
        await internal_rpc(this, clientState, "thread/delete", { threadId: copy }).catch(() => {});
        throw error;
      }
      return recover(error, false);
    }
    let started;
    try {
      started = await internal_startTurn.call(this, clientState, thread, {
        threadId: id,
        input,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
      });
    } catch (error) {
      return recover(error, true);
    }
    await clientState.versions.record(prefix, beforeTurnId, copy, started.turn.id, moved);
    return started;
  });
}

/** The turn IDs from `fromTurnId` to the end, oldest first: what a replacement moves into the kept version. */
async function internal_turnIdsFrom(this: DesktopClient, clientState: ClientState, id: unknown, fromTurnId: string) {
  const ids = [],
    seen = new Set();
  let cursor: string | null | undefined;
  for (let page = 0; page < 50; page++) {
    const result = await internal_rpc(this, clientState, "thread/turns/list", {
      threadId: id,
      limit: 100,
      sortDirection: "asc",
      itemsView: "notLoaded",
      ...(cursor ? { cursor } : {}),
    });
    ids.push(...(result.data ?? []).map((turn: { id: string }) => turn.id));
    if (!(cursor = result.nextCursor) || seen.has(cursor)) break;
    seen.add(cursor);
  }
  const at = ids.indexOf(fromTurnId);
  return at < 0 ? { earlier: [], moved: [fromTurnId] } : { earlier: ids.slice(0, at), moved: ids.slice(at) };
}

export type ForkableThread = {
  id: string;
  model?: unknown;
  modelProvider?: unknown;
  name?: string | null | undefined;
  preview?: string | null | undefined;
};

/** An archived copy of the whole chat, under the same name; its ID. */
async function internal_keepVersion(this: DesktopClient, clientState: ClientState, thread: ForkableThread) {
  const fork = await internal_rpc(this, clientState, "thread/fork", {
    threadId: thread.id,
    // Keep the entire version on disk. A retry only needs its ID to archive it.
    excludeTurns: true,
    ...(thread.model ? { model: thread.model } : {}),
    ...(thread.modelProvider ? { modelProvider: thread.modelProvider } : {}),
  });
  const copy = threadId(fork.thread?.id);
  if (copy === thread.id)
    throw new BridgeError("Could not keep the earlier version of this chat. Nothing was replaced.", 502);
  try {
    const name = thread.name?.trim() || (String(thread.preview ?? "").split("\n")[0] as string).trim().slice(0, 120);
    if (name) await internal_rpc(this, clientState, "thread/name/set", { threadId: copy, name });
    await internal_rpc(this, clientState, "thread/archive", { threadId: copy });
    internal_forgetSubscription.call(this, clientState, copy);
  } catch (error) {
    if (error instanceof Error && /already has an active writer/i.test(error.message))
      throw new BridgeError("Another session is using the backup. Your edit is still here. Try again after it finishes.", 409);
    await internal_rpc(this, clientState, "thread/delete", { threadId: copy }).catch(() => {});
    throw new BridgeError(
      `Could not keep the earlier version of this chat. Nothing was replaced. ${(error as Error).message ?? ""}`.trim(),
      502,
    );
  }
  return copy;
}

/** ChatGPT's ‹ 1/2 › under an edited message. `{ action: 'list' }` gives this chat's versions; `{ action: 'switch', threadId }`
 * shows another version of one of its messages in its place: that chat comes back and this one is archived. */
export async function impl_versions(
  this: DesktopClient,
  clientState: ClientState,
  id?: unknown,
  raw?: unknown,
): Promise<{ versions?: Awaited<ReturnType<MessageVersions["of"]>>; thread?: ReturnType<typeof internal_decorate> }> {
  const body = object(raw, ["action", "threadId"]) as { action?: unknown; threadId?: unknown };
  if (body.action === "list") return { versions: await clientState.versions.of(threadId(id)) };
  if (body.action !== "switch") throw new BridgeError("Choose a version action.");
  const target = threadId(body.threadId);
  if (
    !(await clientState.versions.of(id as string)).some(
      (version: { previous?: unknown; next?: unknown }) => version.previous === target || version.next === target,
    )
  )
    throw new BridgeError("That version is no longer linked to this chat.", 409);
  return internal_mutate(clientState, id, async () => {
    const current = await internal_current.call(this, clientState, id);
    if (current.status?.type === "active")
      throw new BridgeError("Stop the running turn before showing another version.", 409);
    const result = await internal_rpc(this, clientState, "thread/unarchive", { threadId: target });
    try {
      await internal_rpc(this, clientState, "thread/archive", { threadId: id });
      internal_forgetSubscription.call(this, clientState, id);
    } catch (error) {
      await internal_rpc(this, clientState, "thread/archive", { threadId: target }).catch(() => {});
      throw error;
    }
    await clientState.versions.switched(id as string, target);
    await internal_attach.call(this, clientState, target);
    return { thread: internal_decorate.call(this, clientState, result.thread) };
  });
}

/** Claude's restore scopes. File checkpoints are bridge-owned; native forks keep Undo/Redo lossless. */
export async function impl_rewind(this: DesktopClient, clientState: ClientState, id?: unknown, raw?: unknown) {
  const body = object(raw, ["action", "beforeTurnId", "beforeUserMessageId", "mode", "version", "keepVersion"]) as {
    action?: unknown;
    beforeTurnId?: unknown;
    beforeUserMessageId?: unknown;
    mode?: unknown;
    version?: unknown;
    keepVersion?: unknown;
  };
  if (body.keepVersion !== undefined && typeof body.keepVersion !== "boolean")
    throw new BridgeError("Choose whether to keep the previous version.");
  if (!["preview", "status", "restore", "undo", "redo"].includes(body.action as string))
    throw new BridgeError("Choose a rewind action.");
  return internal_mutate(clientState, id, async () => {
    const thread = await internal_current.call(this, clientState, id);
    if (thread.desktopAccess.mode === "continue")
      throw new BridgeError("Only this agent’s parent can rewind its conversation.", 409);
    if (thread.status?.type === "active") throw new BridgeError("Rewind is unavailable while Elpis is working.", 409);
    try {
      if (body.action === "status") return await clientState.rewindHistory.status(id as string);
      if (body.action === "undo" || body.action === "redo") {
        const result = await clientState.rewindHistory.toggle(id as string, body.action);
        await internal_attach.call(this, clientState, result.thread.id);
        return { ...result, thread: internal_decorate.call(this, clientState, result.thread) };
      }
      const turn = text(body.beforeTurnId, "turn ID", 200);
      const selectedId = body.beforeUserMessageId === undefined ? undefined : text(body.beforeUserMessageId, "message ID", 200);
      const messageId = selectedId
        ? (await recordedTarget(this, clientState, id, turn, selectedId)).beforeUserMessageId
        : undefined;
      if (messageId) {
        if (body.action === "preview") return { available: false, reason: "File checkpoints are saved only at the start of a turn." };
        if (body.mode !== "conversation") throw new BridgeError("Follow-ups can only rewind the conversation.");
      }
      if (body.action === "preview") return await clientState.rewindSnapshots.preview(id as string, turn, thread.cwd);
      if (!["both", "conversation", "code"].includes(body.mode as string))
        throw new BridgeError("Choose what to restore.");
      const files = async (forkId?: string) => {
        if (body.mode !== "conversation")
          await clientState.rewindSnapshots.restore(
            id as string,
            turn,
            thread.cwd,
            text(body.version, "file preview version", 64),
          );
        if (forkId) await clientState.rewindSnapshots.inherit(id as string, forkId);
      };
      if (body.mode === "code") {
        await files();
        return { rewound: true, mode: body.mode };
      }
      // Delete also uses restore, but must never resurface a deleted prompt as a version.
      let inherited: string[] | undefined;
      if (body.keepVersion) {
        const versions = await clientState.versions.of(thread.id);
        inherited = [];
        if (versions.length) {
          const { earlier } = await internal_turnIdsFrom.call(this, clientState, id, turn);
          const retained = new Set(earlier);
          inherited = versions.map(version => version.turnId).filter(id => retained.has(id));
        }
      }
      clientState.delegationContexts.delete(id);
      const result = await clientState.rewindHistory.restore(
        thread as Parameters<typeof clientState.rewindHistory.restore>[0],
        turn,
        files,
        inherited,
        messageId,
      );
      return {
        ...result,
        thread: internal_decorate.call(this, clientState, result.thread),
        rewound: true,
        mode: body.mode,
      };
    } catch (error) {
      throw error instanceof BridgeError ? error : new BridgeError((error as Error).message, 409);
    }
  });
}

/** Both new turns and follow-ups need the setting that was saved at send time. */
export async function delegationContext(
  client: DesktopClient, state: ClientState, recipient: string,
  turn?: { model: unknown; effort: unknown; inbox: boolean },
) {
  const { config } = await internal_rpc(client, state, "config/read", { includeLayers: false });
  const disabled = config?.features?.multi_agent === false ||
    (typeof config?.agents === "object" && config.agents !== null && "enabled" in config.agents && config.agents.enabled === false);
  if (turn?.inbox && disabled) throw new BridgeError("Subagents are off.", 409);
  // The engine merges equal application entries per thread. Keep sending the full policy
  // on every request, refreshing it after history or native mode changes.
  let context = state.delegationContexts.get(recipient);
  if (!context || (turn && (turn.model !== context.model || turn.effort !== context.effort))) {
    context = { revision: randomUUID(), model: turn?.model, effort: turn?.effort };
    state.delegationContexts.set(recipient, context);
  }
  const policy = [
    disabled ? SUBAGENT_POLICY.disabled : SUBAGENT_POLICY.enabled,
    relationshipGuide,
    inboxNotice(state.profileHome, recipient),
  ].filter(Boolean).join(" ");
  return {
    "elpis.subagents": { kind: "application", value: `${policy}\nContext revision: ${context.revision}.` },
  };
}

export async function internal_startTurn(
  this: DesktopClient,
  clientState: ClientState,
  thread: { id: string; cwd?: string | undefined; model?: unknown; reasoningEffort?: unknown },
  params: Record<string, unknown> & { model?: unknown; additionalContext?: Record<string, unknown> | undefined },
  source?: "inbox" | "send",
) {
  // Snapshot before turn/start can execute tools. Non-Git or oversized folders still support conversation rewind.
  const pending = `pending-${randomUUID()}`;
  let snapshot = false;
  try {
    await clientState.rewindSnapshots.capture(thread.id, pending, thread.cwd);
    snapshot = true;
  } catch {
    /* Preview reports unavailable. */
  }
  const model = typeof params.model === "string" && params.model.trim() ? params.model : thread.model;
  const additionalContext = await delegationContext(this, clientState, thread.id, {
    model, effort: params.effort ?? thread.reasoningEffort, inbox: source === "inbox",
  });
  const result = await desktopStart(clientState, thread.id, () => internal_rpc(this, clientState, "turn/start", {
    ...params, additionalContext: { ...params.additionalContext, ...additionalContext },
  }));
  if (result.turn?.id && typeof model === "string" && model.trim())
    clientState.liveTurnModels.set(`${thread.id}:${result.turn.id}`, model);
  const continuation = await clientState.rewindHistory.invalidate(thread.id);
  if (source === "send" && result.turn?.id && continuation) {
    const { original, turnId, inherited, messageId } = continuation;
    await clientState.versions.continued(original, turnId, thread.id, result.turn.id, inherited, messageId);
  }
  if (snapshot && result.turn?.id)
    await clientState.rewindSnapshots.alias(thread.id, pending, result.turn.id).catch(() => {});
  return result;
}

/** Opens a chat live in this app: subscribes it and reports the turn it is running, if any. */
export async function impl_resume(this: DesktopClient, clientState: ClientState, id?: unknown, body?: unknown) {
  object(body, []);
  const metadata = await this.readThreadMetadata(id);
  if (
    metadata.canAcceptDirectInput === false ||
    (metadata.status?.type !== "active" && !metadata.desktopAccess.writable)
  ) {
    const joined = await internal_attach.call(this, clientState, id, metadata);
    internal_selectThread.call(this, clientState, id as string);
    const turns = await internal_rpc(this, clientState, "thread/turns/list", {
      threadId: id,
      limit: 1,
      sortDirection: "desc",
      itemsView: "summary",
      notLoaded: true,
    }).catch(() => ({ data: [] }));
    return {
      thread: internal_decorate.call(this, clientState, joined?.thread ?? metadata),
      activeTurnId: turns.data?.find((turn: { status?: string }) => turn.status === "inProgress")?.id ?? null,
      ...(clientState.historyOnly.has(id) ? { followingLive: false } : {}),
    };
  }
  if (metadata.status?.type !== "active" && !metadata.archived) {
    const project = await clientState.workflowRuns.deliveredProject(metadata.id, metadata.cwd);
    if (project) await this.setFolder(id, { cwd: project }, metadata.cwd);
  }
  // A chat already followed (the list follows running ones) is read again, so its mode, Plan and effort still show.
  // An archived chat opens read from the engine, without following it: the engine resumes it only once it is back.
  let archived = false;
  const result =
    (await internal_attach.call(this, clientState, id, metadata).catch((error: unknown) => {
      if (!archivedSession(error)) throw error;
      archived = true;
      return null;
    })) ??
    (archived
      ? null
      : await internal_rpc(this, clientState, "thread/resume", {
          threadId: id,
          excludeTurns: true,
          initialTurnsPage: { limit: 1, sortDirection: "desc", itemsView: "summary" },
          ...internal_browserOptions.call(this, clientState, id as string),
        }).catch(() => null));
  internal_selectThread.call(this, clientState, id as string);
  if (result) {
    const active = (result.initialTurnsPage?.data ?? result.thread.turns ?? []).find(
      (turn: { status?: string }) => turn.status === "inProgress",
    );
    return {
      thread: internal_decorate.call(this, clientState, {
        ...result.thread,
        model: result.model ?? result.thread.model,
        serviceTier: result.serviceTier ?? null,
        reasoningEffort: result.reasoningEffort ?? result.thread.reasoningEffort,
      }),
      activeTurnId: active?.id ?? null,
      permissions: modeOf(result),
      planMode: result.collaborationMode?.mode === "plan",
    };
  }
  const [{ thread }, turns] = await Promise.all([
    internal_rpc(this, clientState, "thread/read", { threadId: id, includeTurns: false }),
    internal_rpc(this, clientState, "thread/turns/list", {
      threadId: id,
      limit: 1,
      sortDirection: "desc",
      itemsView: "notLoaded",
    }).catch(() => ({ data: [] })),
  ]);
  if (thread?.id !== id) throw new BridgeError("Elpis returned another thread", 502);
  return {
    thread: internal_decorate.call(this, clientState, thread),
    activeTurnId: turns.data?.find((turn: { status?: string }) => turn.status === "inProgress")?.id ?? null,
  };
}

export function internal_selectThread(this: DesktopClient, state: ClientState, id: string) {
  state.opened = id;
  void internal_releaseLeft.call(this, state, id);
}

/** Stops following the idle chats left behind, so Elpis can unload them and end their tool
 * servers; a chat that is working, changing or awaiting an answer stays followed. */
async function internal_releaseLeft(this: DesktopClient, clientState: ClientState, opened: unknown) {
  for (const id of [...clientState.owned]) {
    if (id !== opened) await internal_releaseIdle.call(this, clientState, id);
  }
}

/** A Workflows node has ended and its ACP agent has left: stop following its chat unless it is open, so Elpis unloads
 * it and ends its MCP servers (28 Oct: nine finished node chats stayed loaded, 2.9 GB of MCP servers). */
export async function internal_releaseNode(this: DesktopClient, clientState: ClientState, id: unknown) {
  clientState.endedNodes.add(id);
  await clientState.attaching.get(id)?.catch(() => {});
  if (id === clientState.opened || !clientState.owned.has(id) || clientState.mutating.has(id)) return;
  internal_forgetSubscription.call(this, clientState, id);
  await internal_rpc(this, clientState, "thread/unsubscribe", { threadId: id }).catch(() => {});
}

export async function internal_current(this: DesktopClient, clientState: ClientState, id: unknown) {
  await internal_attach.call(this, clientState, id);
  const { thread } = await internal_rpc(this, clientState, "thread/read", { threadId: id, includeTurns: false });
  if (thread?.id !== id) throw new BridgeError("Elpis returned another thread", 502);
  const current = internal_decorate.call(this, clientState, thread);
  if (current.desktopAccess.mode === "unavailable")
    throw new BridgeError(current.desktopAccess.reason!, 409);
  return current;
}

export function internal_effort(this: DesktopClient, _clientState: ClientState, value: unknown) {
  if (value === undefined) return;
  if (typeof value !== "string" || !EFFORT.test(value))
    throw new BridgeError("Choose a reasoning effort offered by the model");
  return value;
}
