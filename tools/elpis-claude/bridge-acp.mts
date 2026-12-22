import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { endGroup } from "./worker-lifecycle.mts";
import { redactedLines } from "./log-redaction.mts";
import { wireEnvelope,wireObject } from "./bridge-wire.mts";
import { readAcpEvent,validAcpReply } from "./bridge-acp-events.mts";
import type { ProviderAgent,AcpHandlers,AcpMessage,AcpResponses,AcpUpdate,AcpPermission } from "./bridge-types.mts";

function acpMessage(line: string): AcpMessage {
  const value: unknown = JSON.parse(line);
  if (!wireEnvelope(value)) throw new Error("Invalid ACP message envelope");
  return value;
}

function acpUpdate(value: unknown): AcpUpdate | null {
  if (!wireObject(value) || typeof value.sessionId !== "string") return null;
  const update = readAcpEvent(value.update);
  return update ? { sessionId: value.sessionId, update } : null;
}

function isAcpPermission(value: unknown): value is AcpPermission {
  if (!wireObject(value) || typeof value.sessionId !== "string" || !Array.isArray(value.options)
    || !value.options.every(option => wireObject(option) && typeof option.optionId === "string" && typeof option.kind === "string")
    || (value.toolCall !== undefined && (!wireObject(value.toolCall)
      || (value.toolCall.toolCallId !== undefined && typeof value.toolCall.toolCallId !== "string")
      || (value.toolCall.title != null && typeof value.toolCall.title !== "string")))) return false;
  return true;
}

export function lineReader(stream: { on: (event: "data", listener: (chunk: string | Buffer) => void) => unknown }, onLine: (line: string) => void) {
  let buf = "";
  stream.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onLine(line);
    }
  });
}


export class Acp {
  declare proc: ChildProcessWithoutNullStreams;
  declare nextId: number;
  declare pending: Map<string | number, { resolve: (value: unknown) => void; reject: (error: unknown) => void; method: string; sessionId: string | undefined }>;
  declare bySession: Map<string, AcpHandlers>;
  declare loading: Set<string>;
  declare dead: string | undefined;
  declare closing: boolean;
  declare discovering: number;
  declare ready: Promise<unknown>;
  declare log: (message: string) => void;
  constructor(agent: ProviderAgent, log: (message: string) => void) {
    this.log = log;
    this.closing = false;
    this.discovering = 0;
    // The adapter makes the provider requests. Only private native engines bypass the launcher proxy.
    const env = { ...process.env, ...agent.env };
    if (agent.key === "openai-credits" && (env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy)) {
      env.NODE_USE_ENV_PROXY = "1";
    }
    this.proc = spawn("node", [agent.adapter], { env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    this.proc.stdin.on("error", () => {});
    redactedLines(this.proc.stderr, clean => log(`${agent.key} acp stderr: ${clean.trim().slice(0, 300)}`));
    this.nextId = 1;
    this.pending = new Map();
    // Each session's own handlers: a chat's running turn (also under its Claude subagents'
    // sessions) or a hidden structured request. Chats run at once, so updates and approvals go
    // only to their session's turn; an approval asked by any other session is refused.
    this.bySession = new Map();
    this.loading = new Set(); // sessions being reloaded: their replayed history draws nowhere
    lineReader(this.proc.stdout, (line) => this.#handle(acpMessage(line)));
    this.proc.on("exit", (code) => {
      this.dead ??= `the ${agent.label} ACP adapter exited (code ${code}). Is it installed at ${agent.adapter}?`;
      if (this.proc.pid) void endGroup(this.proc.pid);
      for (const p of this.pending.values()) p.reject({ message: this.dead });
      this.pending.clear();
    });
    // `subagents`: each subagent Claude starts gets its own ACP session (subagent_update on its
    // parent's session, its updates under its own), which the bridge draws as an Elpis child thread.
    this.ready = this.call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, subagents: {} } });
  }
  send(msg: object) { this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n"); }
  call<K extends keyof AcpResponses>(method: K, params: { sessionId?: string; [key: string]: unknown }, timeoutMs?: number): Promise<AcpResponses[K]>;
  call(method: string, params: { sessionId?: string; [key: string]: unknown }, timeoutMs?: number): Promise<unknown>;
  call(method: string, params: { sessionId?: string; [key: string]: unknown }, timeoutMs = 0): Promise<unknown> {
    if (this.dead) return Promise.reject({ message: this.dead });
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = timeoutMs ? setTimeout(() => { this.pending.delete(id); reject({ message: 'Reading Claude context files timed out.' }); }, timeoutMs) : undefined;
      this.pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); }, method, sessionId: params?.sessionId });
      this.send({ id, method, params });
    });
  }
  settleRecorded(sessionId: string, method: string, result: unknown) {
    for (const [id, pending] of this.pending) if (pending.sessionId === sessionId && pending.method === method) {
      this.pending.delete(id);
      if (validAcpReply(pending.method, result)) pending.resolve(result);
      else pending.reject(new Error(`Invalid ACP response for ${pending.method}`));
    }
  }
  async #handle(msg: AcpMessage) {
    if (msg.id !== undefined && !msg.method) {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (p) {
        if (msg.error) p.reject(msg.error);
        else if (validAcpReply(p.method, msg.result)) p.resolve(msg.result);
        else p.reject(new Error(`Invalid ACP response for ${p.method}`));
      }
    } else if (msg.method === "session/update") {
      const params = acpUpdate(msg.params);
      if (params && !this.loading.has(params.sessionId)) this.bySession.get(params.sessionId)?.onUpdate?.(params);
    } else if (msg.method === "_claude/sdkMessage" && wireObject(msg.params) && wireObject(msg.params.message) && msg.params.message.subtype === "init") {
      // Claude Code's own list of the tools it has this turn.
      const tools = Array.isArray(msg.params.message.tools) ? msg.params.message.tools : [];
      this.log(`claude tools (session ${msg.params.sessionId}): ${tools.join(", ")}`);
    } else if (msg.method === "session/request_permission") {
      const params = isAcpPermission(msg.params) ? msg.params : null;
      const own = params ? this.bySession.get(params.sessionId) : undefined;
      if (!own) this.log(`approval asked by unknown session ${params?.sessionId} -> refused`);
      const optionId = own?.onPermission && params ? await own.onPermission(params) : null;
      this.send({ id: msg.id, result: { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } } });
    } else if (msg.id !== undefined) {
      this.send({ id: msg.id, error: { code: -32601, message: `client does not support ${msg.method}` } });
    }
  }
  kill() {
    this.closing = true;
    this.dead ??= "closed";
    for (const p of this.pending.values()) p.reject({ message: this.dead });
    this.pending.clear();
    try { this.proc.stdin.end(); } catch {}
    if (this.proc.pid) void endGroup(this.proc.pid);
    else this.proc.kill("SIGTERM");
  }
}
