import { createInterface } from "node:readline";
import { existingSocket } from "../elpis-desktop/bridge/client-paths.mts";
import { backgroundConfig } from "../elpis-desktop/bridge/side-turn.mts";
import { wireObject } from "../../tools/elpis-claude/bridge-wire.mts";

type Id = "a" | "b";
type Event = { type: "ready" } | { type: "done"; id: Id } | { type: "delta" | "error"; id: Id; text: string };
type Call = (method: string, params: object) => Promise<unknown>;
type Message = { method?: string; params?: unknown };
type Run = { stopped: boolean; turnId: string | null; pending: Message[]; streamed: Set<string> };
const access = { approvalPolicy: "never", permissions: ":read-only" };

export function chatEngine(call: Call, emit: (event: Event) => void) {
  const threads = new Map<Id, string>();
  const active = new Map<Id, Run>();
  let closed = false;

  function finish(id: Id, run: Run, error?: string) {
    if (active.get(id) !== run) return;
    active.delete(id);
    emit(error ? { type: "error", id, text: error } : { type: "done", id });
  }

  function notify(message: Message) {
    const { method, params: p } = message;
    if (!wireObject(p) || typeof p.threadId !== "string") return;
    for (const [id, run] of active) {
      if (threads.get(id) !== p.threadId) continue;
      // Notifications can beat the turn/start response. Match its id before forwarding any text.
      if (!run.turnId) { run.pending.push(message); return; }
      if (method === "turn/completed" && wireObject(p.turn) && p.turn.id === run.turnId) {
        const status = p.turn.status;
        if (status === "inProgress") return;
        finish(id, run, status === "completed" || status === "interrupted" ? undefined : "Elpis could not finish the reply.");
      } else if (!run.stopped && p.turnId === run.turnId) {
        if (method === "item/agentMessage/delta" && typeof p.delta === "string" && p.delta) {
          run.streamed.add(String(p.itemId));
          emit({ type: "delta", id, text: p.delta });
        } else if (method === "item/completed" && wireObject(p.item) && p.item.type === "agentMessage"
          && typeof p.item.text === "string" && !run.streamed.has(String(p.item.id))) {
          emit({ type: "delta", id, text: p.item.text });
        }
      }
      return;
    }
  }

  async function interrupt(id: Id, run: Run) {
    if (!run.turnId) return;
    try {
      await call("turn/interrupt", { threadId: threads.get(id), turnId: run.turnId });
    } catch {
      finish(id, run, "Elpis could not confirm the stop.");
    }
  }

  async function input(value: unknown) {
    if (!wireObject(value) || (value.id !== "a" && value.id !== "b")) return;
    const id = value.id;
    const current = active.get(id);
    if (value.op === "stop" && current && !current.stopped) {
      current.stopped = true;
      return interrupt(id, current);
    }
    if (value.op !== "send" || current || typeof value.text !== "string" || !value.text.trim()) return;
    if (closed) return emit({ type: "error", id, text: "Elpis disconnected." });
    const run: Run = { stopped: false, turnId: null, pending: [], streamed: new Set() };
    active.set(id, run);
    try {
      let threadId = threads.get(id);
      if (!threadId) {
        const read = await call("config/read", { includeLayers: false });
        if (closed || run.stopped) return finish(id, run);
        if (!wireObject(read) || !wireObject(read.config)) throw Error();
        const servers = read.config.mcp_servers ?? {};
        if (!wireObject(servers)) throw Error();
        const started = await call("thread/start", {
          ephemeral: true, ...access, config: backgroundConfig(servers),
          developerInstructions: "Answer in text only. Do not use tools or perform actions.",
        });
        if (!wireObject(started) || !wireObject(started.thread) || started.thread.ephemeral !== true
          || typeof started.thread.id !== "string" || !started.thread.id || started.approvalPolicy !== "never"
          || !wireObject(started.sandbox) || started.sandbox.type !== "readOnly") {
          return finish(id, run, "Elpis did not confirm a temporary read-only chat.");
        }
        threadId = started.thread.id;
        threads.set(id, threadId);
      }
      if (closed || run.stopped) return finish(id, run);
      // The bridge otherwise reapplies the user's default permissions on every turn.
      const sent = await call("turn/start", {
        threadId, ...access, elpisPermissionSource: "chat",
        input: [{ type: "text", text: value.text, text_elements: [] }],
      });
      if (active.get(id) !== run) return;
      if (!wireObject(sent) || !wireObject(sent.turn) || typeof sent.turn.id !== "string" || !sent.turn.id) throw Error();
      run.turnId = sent.turn.id;
      for (const message of run.pending.splice(0)) notify(message);
      if (run.stopped && active.get(id) === run) await interrupt(id, run);
    } catch {
      finish(id, run, "Elpis could not start the reply.");
    }
  }

  function disconnect() {
    closed = true;
    for (const [id, run] of active) finish(id, run, "Elpis disconnected.");
  }
  return { input, notify, disconnect };
}

if (import.meta.main) {
  const { connectAppServer } = await import("../../tools/elpis-claude/app-server-connection.mts");
  const conn = connectAppServer({ url: "ws+unix://" + existingSocket() + ":/", name: "elpis-checkpoints-chat" });
  const emit = (event: Event) => { process.stdout.write(JSON.stringify(event) + "\n"); };
  const chat = chatEngine(conn.call, emit);
  conn.listeners.add(chat.notify);
  const timeout = setTimeout(() => conn.close(), 8000);
  try {
    await conn.ready;
    clearTimeout(timeout);
    const lines = createInterface({ input: process.stdin });
    conn.onClose(() => { chat.disconnect(); lines.close(); });
    emit({ type: "ready" });
    const pending = new Set<Promise<void>>();
    for await (const line of lines) {
      let command: unknown;
      try { command = JSON.parse(line); } catch { continue; }
      const task = chat.input(command);
      pending.add(task);
      void task.finally(() => pending.delete(task));
    }
    // A turn may still be waiting for its id when the window closes.
    const deadline = setTimeout(() => conn.close(), 3000);
    await Promise.all([...pending, ...["a", "b"].map(id => chat.input({ op: "stop", id }))]);
    clearTimeout(deadline);
  } finally {
    clearTimeout(timeout);
    conn.close();
  }
}
