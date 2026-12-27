import type { ClientSocket, ClientState } from "./client-state.mts";
import type { readDesktopMessage, RpcResponse } from "./client-wire.mts";

type RequestId = string | number;
const MAX_EARLY_EVENTS = 32;
export type DesktopTurnOrigin =
  | { pending: Map<RequestId, string>; ended: Set<string> }
  | { turnId: string };

function refuse(socket: ClientSocket, id: RequestId) {
  // A socket closing during a reply cannot turn an acknowledged start into a failed send.
  try {
    socket.send(JSON.stringify({ id, result: {
      success: false, contentItems: [{ type: "inputText", text: "Sibling mailbox unavailable." }],
    } }));
  } catch { /* The disconnected client no longer owns this request. */ }
}

// A subscription, even one that reports a live turn, does not identify who started it.
export async function desktopStart(state: ClientState, threadId: string, start: () => Promise<RpcResponse<"turn/start">>) {
  const origin = { pending: new Map<RequestId, string>(), ended: new Set<string>() };
  const socket = state.socket;
  state.desktopTurns.set(threadId, origin);
  try {
    const result = await start();
    if (state.desktopTurns.get(threadId) === origin && !origin.ended.has(result.turn.id) &&
        (!("status" in result.turn) || result.turn.status === "inProgress")) {
      const active = { turnId: result.turn.id };
      state.desktopTurns.set(threadId, active);
      for (const [id, turnId] of origin.pending)
        if (turnId === active.turnId && state.desktopTurns.get(threadId) === active) refuse(socket, id);
    }
    return result;
  } finally {
    if (state.desktopTurns.get(threadId) === origin) state.desktopTurns.delete(threadId);
  }
}

export function observeDesktopTurn(state: ClientState, message: NonNullable<ReturnType<typeof readDesktopMessage>>) {
  const { threadId, turnId, tool, callId, namespace } = message.params;
  const origin = state.desktopTurns.get(threadId);
  if (!origin) return;
  if (message.method === "item/tool/call") {
    // Rust restores dynamic tools with a saved thread or fork. The original pair
    // cannot follow it. Answer only its unnamespaced, connection-local tools.
    if (message.id === undefined || !turnId || namespace !== null || typeof callId !== "string" || !callId ||
        (tool !== "session_inbox" && tool !== "session_message")) return;
    if ("pending" in origin) {
      // Retain just the identifiers of early requests until the start is acknowledged.
      if (origin.pending.size < MAX_EARLY_EVENTS) origin.pending.set(message.id, turnId);
    } else if (turnId === origin.turnId) refuse(state.socket, message.id);
  } else if (message.method === "serverRequest/resolved" && message.params.requestId !== undefined && "pending" in origin) {
    origin.pending.delete(message.params.requestId);
  } else if (message.method === "turn/completed" || message.method === "turn/aborted") {
    const ended = message.params.turn?.id ?? turnId;
    if ("pending" in origin && ended && origin.ended.size < MAX_EARLY_EVENTS) origin.ended.add(ended);
    else if ("pending" in origin || !ended || ended === origin.turnId) state.desktopTurns.delete(threadId);
  } else if (message.method === "thread/closed" || message.method === "thread/archived" || message.method === "thread/deleted" ||
      (message.method === "turn/started" && "turnId" in origin && (message.params.turn?.id ?? turnId) !== origin.turnId)) {
    state.desktopTurns.delete(threadId);
  }
}
