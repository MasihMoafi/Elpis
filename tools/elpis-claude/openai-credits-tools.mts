import { execFile } from "node:child_process";
import { dirname, isAbsolute, join } from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { McpServer } from "@agentclientprotocol/sdk";
import type { FunctionTool } from "openai/resources/responses/responses";
import type { ToolState } from "./bridge-types.mts";
import { workspaceTools, type CreditToolExecution, type CreditToolPrepared, type WorkspaceToolConfig } from "./openai-credits-workspace.mts";

export type CreditToolDecision = (info: {
  title: string;
  kind: "read" | "edit" | "execute" | "other";
  toolName: string;
  rawInput: ToolState["raw"];
  requiresApproval: boolean;
}) => Promise<boolean>;

// The two shipped proxies answer catalog requests without a desktop connection.
// Only send the scheduling help. Keep the capability and chat identity for approved calls.
type Stdio = Extract<McpServer, { command: string }>;
type Catalog = Awaited<ReturnType<Client["listTools"]>>["tools"];
function desktopCatalog(server: Stdio, cwd: string, signal: AbortSignal): Promise<Catalog> {
  const help = server.env.find(e => e.name === "ELPIS_SCHEDULE_RULE_HELP");
  const frames = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: identity } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
  ];
  return new Promise((resolve, reject) => {
    const child = execFile(server.command, server.args, {
      cwd, env: help ? { [help.name]: help.value } : {}, signal, timeout: 10000,
      killSignal: "SIGKILL", maxBuffer: 512 * 1024, encoding: "utf8",
    }, (error, stdout) => {
      if (error) return reject(error);
      try {
        const replies = stdout.trim().split("\n").map(line => JSON.parse(line));
        const [hello, page] = replies;
        const tools = page?.result?.tools;
        if (replies.length !== 2 || hello?.id !== 1 || hello.result?.serverInfo?.name !== server.name.replace("_", "-")
          || page?.id !== 2 || page.result?.nextCursor != null || !Array.isArray(tools)
          || !tools.every(tool => typeof tool?.name === "string" && tool.inputSchema?.type === "object"
            && (tool.description === undefined || typeof tool.description === "string"))) throw Error("Invalid desktop tool catalog.");
        resolve(tools);
      } catch (err) { reject(err); }
    });
    child.stdin?.on("error", reject).end(frames.map(frame => JSON.stringify(frame) + "\n").join(""));
  });
}

const identity = { name: "elpis-openai-credits", version: "1" };
async function openClient(server: McpServer, cwd: string, signal: AbortSignal) {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const client = new Client(identity);
  let transport;
  if ("command" in server) {
    const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
    transport = new StdioClientTransport({
      command: server.command,
      args: server.args,
      cwd,
      env: Object.fromEntries(server.env.map(entry => [entry.name, entry.value])),
      stderr: "ignore",
    });
  } else {
    const options = { requestInit: { headers: Object.fromEntries(server.headers.map(entry => [entry.name, entry.value])) } };
    const Transport = server.type === "sse"
      ? (await import("@modelcontextprotocol/sdk/client/sse.js")).SSEClientTransport
      : (await import("@modelcontextprotocol/sdk/client/streamableHttp.js")).StreamableHTTPClientTransport;
    transport = new Transport(new URL(server.url), options);
  }
  try {
    await client.connect(transport, { timeout: 10000, signal });
    return client;
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
}

export class CreditTools {
  readonly definitions: FunctionTool[] = [];
  private readonly handlers = new Map<string, (args: Record<string, unknown>) => CreditToolPrepared>();
  private readonly clients: Client[] = [];

  registerWorkspace(config: WorkspaceToolConfig) {
    for (const tool of workspaceTools(config)) {
      if (this.handlers.has(tool.definition.name)) continue;
      this.definitions.push(tool.definition);
      this.handlers.set(tool.definition.name, tool.prepare);
    }
  }

  async connect(servers: McpServer[], cwd: string, signal: AbortSignal) {
    for (const server of servers) {
      signal.throwIfAborted();
      const script = "command" in server && server.args.length === 1 ? server.args[0] : undefined;
      const transient = !!script && (
        (server.name === "elpis_browser" && script.endsWith("/bridge/browser-mcp.mts")) ||
        (server.name === "elpis_automations" && script.endsWith("/bridge/schedule-mcp.mts"))
      );
      const catalog = transient && script && isAbsolute(script) && "command" in server &&
        (server.command === process.execPath || server.command === join(dirname(script), "resources", "elpis-desktop-tool"))
        ? await desktopCatalog(server, cwd, signal) : undefined;
      const client = catalog ? undefined : await openClient(server, cwd, signal);
      if (client && !transient) this.clients.push(client);
      const tools: Catalog = catalog ?? [];
      if (client) {
        try {
          let cursor: string | undefined;
          do {
            const page = await client.listTools({ cursor }, { timeout: 10000, signal });
            tools.push(...page.tools);
            cursor = page.nextCursor;
          } while (cursor);
        } finally {
          if (transient) await client.close();
        }
      }
      for (const tool of tools) {
        const title = `${server.name} / ${tool.name}`;
        const name = `mcp_${this.handlers.size}_${tool.name.replace(/[^a-zA-Z0-9_-]/g, "_")}`.slice(0, 64);
        this.definitions.push({ type: "function", name, description: [title, tool.description].filter(Boolean).join("\n"), parameters: tool.inputSchema, strict: false });
        this.handlers.set(name, args => ({
          title,
          kind: "other",
          toolName: "MCP",
          rawInput: args as ToolState["raw"],
          requiresApproval: true,
          async run(runSignal) {
            const active = transient ? await openClient(server, cwd, runSignal) : client!;
            try {
              const result = await active.callTool({ name: tool.name, arguments: args }, undefined, { signal: runSignal, timeout: 60_000 });
              const output = JSON.stringify(result);
              return { output, failed: Boolean((result as { isError?: boolean }).isError), text: output };
            } finally {
              if (transient) await active.close().catch(() => {});
            }
          },
        }));
      }
    }
  }

  async run(name: string, raw: string, authorize: CreditToolDecision, signal: AbortSignal): Promise<CreditToolExecution> {
    const prepare = this.handlers.get(name);
    if (!prepare) return { output: JSON.stringify({ error: `Tool "${name}" is not available in this session.` }), failed: true, text: `Tool "${name}" is not available in this session.` };
    let args: unknown;
    try {
      args = JSON.parse(raw);
    } catch {
      return { output: JSON.stringify({ error: "Invalid tool arguments JSON." }), failed: true, text: "Invalid tool arguments JSON." };
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      return { output: JSON.stringify({ error: "Invalid tool arguments: expected JSON object." }), failed: true, text: "Invalid tool arguments: expected JSON object." };
    }
    let prepared: CreditToolPrepared;
    try {
      prepared = prepare(args as Record<string, unknown>);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { output: JSON.stringify({ error: message }), failed: true, text: message };
    }
    if (!await authorize({ title: prepared.title, kind: prepared.kind, toolName: prepared.toolName, rawInput: prepared.rawInput, requiresApproval: prepared.requiresApproval })) {
      return { output: "Permission denied.", failed: true, text: "Permission denied." };
    }
    signal.throwIfAborted();
    try {
      return await prepared.run(signal);
    } catch (error) {
      if (signal.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      return { output: JSON.stringify({ error: message }), failed: true, text: message };
    }
  }

  async close() {
    await Promise.allSettled(this.clients.map(client => client.close()));
  }
}
